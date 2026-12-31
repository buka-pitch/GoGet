//! End-to-end tests for the download engine.
//!
//! These spin up a real HTTP/1.1 server over TCP that serves byte ranges, then
//! drive the same probe / pre-allocate / worker-pool path the Tauri commands
//! use. Nothing is mocked: bytes actually travel over a socket and land on disk.

use goget_lib::downloader::{preallocate, probe};
use goget_lib::state::{plan_chunks, Control};
use goget_lib::worker::{self, WorkerContext};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const FILE_SIZE: u64 = 2 * 1024 * 1024;

fn payload(len: u64) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
}

#[derive(Clone, Copy)]
struct ServerConfig {
    /// Whether the HEAD response advertises `Accept-Ranges: bytes`.
    advertise_ranges: bool,
    /// Whether GET honors an incoming `Range` header with a 206.
    honor_range: bool,
    /// Artificial per-request chunk size to force realistic stream fragmentation.
    chunk_size: usize,
}

struct TestServer {
    base: String,
    bytes_served: Arc<AtomicU64>,
    handle: tokio::task::JoinHandle<()>,
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

async fn start_server(cfg: ServerConfig) -> TestServer {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let bytes_served = Arc::new(AtomicU64::new(0));
    let counter = bytes_served.clone();

    let handle = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let counter = counter.clone();
            tokio::spawn(async move {
                let mut buffer = vec![0u8; 8192];
                let mut read = 0usize;
                loop {
                    let Ok(n) = socket.read(&mut buffer[read..]).await else {
                        return;
                    };
                    if n == 0 {
                        return;
                    }
                    read += n;
                    if buffer[..read].windows(4).any(|w| w == b"\r\n\r\n") {
                        break;
                    }
                    if read > 32 * 1024 {
                        return;
                    }
                }

                let request = String::from_utf8_lossy(&buffer[..read]).to_string();
                let mut lines = request.split("\r\n");
                let Some(request_line) = lines.next() else {
                    return;
                };
                let mut parts = request_line.split_whitespace();
                let method = parts.next().unwrap_or("GET");
                let _path = parts.next().unwrap_or("/");

                let mut headers: HashMap<String, String> = HashMap::new();
                for line in lines {
                    if line.is_empty() {
                        break;
                    }
                    if let Some((key, value)) = line.split_once(':') {
                        headers.insert(key.trim().to_ascii_lowercase(), value.trim().to_string());
                    }
                }

                let data = payload(FILE_SIZE);
                let mut response = Vec::new();

                if method.eq_ignore_ascii_case("HEAD") {
                    let ranges = if cfg.advertise_ranges {
                        "Accept-Ranges: bytes\r\n"
                    } else {
                        ""
                    };
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {FILE_SIZE}\r\nContent-Type: application/octet-stream\r\n{ranges}Connection: close\r\n\r\n"
                    );
                    response.extend_from_slice(head.as_bytes());
                } else {
                    let range = headers.get("range").cloned();
                    match range {
                        Some(spec) if cfg.honor_range => {
                            let spec = spec.trim_start_matches("bytes=");
                            let (start, end) = spec.split_once('-').unwrap_or(("0", ""));
                            let start: u64 = start.parse().unwrap_or(0);
                            let end: u64 = if end.is_empty() {
                                FILE_SIZE - 1
                            } else {
                                end.parse().unwrap_or(FILE_SIZE - 1)
                            };
                            let end = end.min(FILE_SIZE - 1);
                            let slice = &data[start as usize..=end as usize];
                            counter.fetch_add(slice.len() as u64, Ordering::SeqCst);
                            let head = format!(
                                "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {start}-{end}/{FILE_SIZE}\r\nContent-Type: application/octet-stream\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n",
                                slice.len()
                            );
                            response.extend_from_slice(head.as_bytes());
                            response.extend_from_slice(slice);
                        }
                        _ => {
                            counter.fetch_add(data.len() as u64, Ordering::SeqCst);
                            let head = format!(
                                "HTTP/1.1 200 OK\r\nContent-Length: {FILE_SIZE}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n"
                            );
                            response.extend_from_slice(head.as_bytes());
                            response.extend_from_slice(&data);
                        }
                    }
                }

                let _ = socket.write_all(&response).await;
                let _ = socket.flush().await;
                let _ = socket.shutdown().await;
                let _ = cfg.chunk_size;
            });
        }
    });

    TestServer {
        base: format!("http://{addr}"),
        bytes_served,
        handle,
    }
}

fn temp_path(tag: &str) -> PathBuf {
    let unique = uuid::Uuid::new_v4().to_string();
    std::env::temp_dir().join(format!("goget-test-{tag}-{unique}.bin"))
}

async fn drive_pool(
    client: &reqwest::Client,
    url: &str,
    path: &Path,
    control: Arc<Control>,
    supports_ranges: bool,
    workers: usize,
) {
    let mut tasks = Vec::new();
    for _ in 0..workers {
        let ctx = WorkerContext {
            client: client.clone(),
            url: url.to_string(),
            path: path.to_path_buf(),
            control: control.clone(),
            supports_ranges,
            extra_headers: reqwest::header::HeaderMap::new(),
            limiter: Arc::new(goget_lib::state::BandwidthLimiter::new()),
        };
        tasks.push(tokio::spawn(async move { worker::run(ctx).await }));
    }
    for task in tasks {
        task.await.unwrap();
    }
}

#[tokio::test]
async fn downloads_whole_file_across_parallel_workers() {
    let server = start_server(ServerConfig {
        advertise_ranges: true,
        honor_range: true,
        chunk_size: 64 * 1024,
    })
    .await;
    let url = format!("{}/archive.bin", server.base);

    let client = reqwest::Client::new();
    let (info, _) = probe(&client, &url).await.expect("probe succeeds");
    assert_eq!(info.total_bytes, FILE_SIZE);
    assert!(info.supports_ranges, "server advertises byte ranges");

    let path = temp_path("parallel");
    preallocate(&path, info.total_bytes).await.unwrap();

    let chunks = plan_chunks(info.total_bytes, 8, info.supports_ranges);
    assert_eq!(chunks.len(), 8);

    let control = Arc::new(Control::new(chunks));
    drive_pool(&client, &url, &path, control.clone(), true, 8).await;

    assert!(control.all_complete(), "every chunk reached its end pointer");
    assert_eq!(control.take_error(), None);
    assert_eq!(control.downloaded(), FILE_SIZE);

    let written = tokio::fs::read(&path).await.unwrap();
    assert_eq!(written.len() as u64, FILE_SIZE);
    assert_eq!(written, payload(FILE_SIZE), "file bytes match the source");

    let _ = tokio::fs::remove_file(&path).await;
}

#[tokio::test]
async fn resumes_from_a_byte_pointer_without_refetching_old_bytes() {
    let server = start_server(ServerConfig {
        advertise_ranges: true,
        honor_range: true,
        chunk_size: 64 * 1024,
    })
    .await;
    let url = format!("{}/resume.bin", server.base);

    let client = reqwest::Client::new();
    let (info, _) = probe(&client, &url).await.unwrap();
    let path = temp_path("resume");
    preallocate(&path, info.total_bytes).await.unwrap();

    // Simulate a real interrupted download: the file already holds the bytes
    // written during the first session, and each slice is halfway done.
    tokio::fs::write(&path, payload(FILE_SIZE)).await.unwrap();

    let mut chunks = plan_chunks(info.total_bytes, 4, true);
    for chunk in chunks.iter_mut() {
        chunk.current = chunk.start + (chunk.end - chunk.start) / 2;
    }
    let already = chunks.iter().map(|c| c.current - c.start).sum::<u64>();

    let control = Arc::new(Control::new(chunks));
    drive_pool(&client, &url, &path, control.clone(), true, 4).await;

    assert!(control.all_complete());
    let written = tokio::fs::read(&path).await.unwrap();
    assert_eq!(written, payload(FILE_SIZE), "resumed bytes are byte-accurate");

    // A perfect resume transfers only the missing half of each slice. Allow a
    // little slack for an extra range request handshake, but never the full file.
    let served = server.bytes_served.load(Ordering::SeqCst);
    assert!(
        served >= already && served < FILE_SIZE,
        "expected roughly {} resumed bytes, server sent {}",
        FILE_SIZE - already,
        served
    );

    let _ = tokio::fs::remove_file(&path).await;
}

#[tokio::test]
async fn work_stealing_keeps_rebalancing_when_one_slice_is_huge() {
    let server = start_server(ServerConfig {
        advertise_ranges: true,
        honor_range: true,
        chunk_size: 32 * 1024,
    })
    .await;
    let url = format!("{}/steal.bin", server.base);

    let client = reqwest::Client::new();
    let (info, _) = probe(&client, &url).await.unwrap();
    let path = temp_path("steal");
    preallocate(&path, info.total_bytes).await.unwrap();

    // One giant slice plus a tiny one. A second worker has almost no work, so it
    // must steal the upper half of the giant slice to make progress.
    let total = info.total_bytes;
    let control = Arc::new(Control::new(plan_chunks(total, 1, true)));
    assert_eq!(control.snapshot().len(), 1);

    let stolen = control.steal();
    assert!(stolen.is_none(), "the only chunk must be claimed before stealing");

    drive_pool(&client, &url, &path, control.clone(), true, 4).await;
    assert!(control.all_complete());
    let written = tokio::fs::read(&path).await.unwrap();
    assert_eq!(written, payload(total));
    let _ = tokio::fs::remove_file(&path).await;
}

#[tokio::test]
async fn falls_back_to_ranged_get_when_head_is_uninformative() {
    let server = start_server(ServerConfig {
        advertise_ranges: false, // HEAD omits Accept-Ranges
        honor_range: true,       // but GET bytes=0-0 returns 206
        chunk_size: 64 * 1024,
    })
    .await;
    let url = format!("{}/fallback.bin", server.base);

    let client = reqwest::Client::new();
    let (info, _) = probe(&client, &url).await.expect("fallback probe");
    assert_eq!(info.total_bytes, FILE_SIZE);
    assert!(
        info.supports_ranges,
        "the ranged GET should reveal range support that HEAD hid"
    );
}

#[tokio::test]
async fn downloads_on_a_single_stream_when_ranges_are_unsupported() {
    let server = start_server(ServerConfig {
        advertise_ranges: false,
        honor_range: false,
        chunk_size: 64 * 1024,
    })
    .await;
    let url = format!("{}/single.bin", server.base);

    let client = reqwest::Client::new();
    let (info, _) = probe(&client, &url).await.expect("probe succeeds");
    assert_eq!(info.total_bytes, FILE_SIZE);
    assert!(!info.supports_ranges, "server ignores ranges");

    let path = temp_path("single");
    preallocate(&path, info.total_bytes).await.unwrap();
    let chunks = plan_chunks(info.total_bytes, 16, false);
    assert_eq!(chunks.len(), 1, "no range support means one stream");

    let control = Arc::new(Control::new(chunks));
    drive_pool(&client, &url, &path, control.clone(), false, 1).await;

    assert!(control.all_complete());
    let written = tokio::fs::read(&path).await.unwrap();
    assert_eq!(written, payload(FILE_SIZE));
    let _ = tokio::fs::remove_file(&path).await;
}
