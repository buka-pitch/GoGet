use crate::state::{Chunk, Control};
use futures_util::StreamExt;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncSeekExt, AsyncWriteExt};

const BASE_BACKOFF_MS: u64 = 2_000;
const MAX_BACKOFF_MS: u64 = 30_000;
const MAX_ATTEMPTS: u32 = 8;
const IDLE_POLL_MS: u64 = 150;

pub struct WorkerContext {
    pub client: reqwest::Client,
    pub url: String,
    pub path: PathBuf,
    pub control: Arc<Control>,
    pub supports_ranges: bool,
    /// Optional headers (e.g. forwarded cookies from the handoff bridge).
    pub extra_headers: reqwest::header::HeaderMap,
    /// Shared HTTP bandwidth limiter (0 = unlimited).
    pub limiter: Arc<crate::state::BandwidthLimiter>,
}

/// One async worker in the pool.
///
/// A worker repeatedly claims work. When no unclaimed slice remains, it steals
/// the upper half of the largest in-flight slice, so a fast connection is never
/// left idling behind a slow one.
pub async fn run(ctx: WorkerContext) {
    let mut file = match tokio::fs::OpenOptions::new()
        .write(true)
        .open(&ctx.path)
        .await
    {
        Ok(file) => file,
        Err(err) => {
            ctx.control.fail(format!("Cannot open destination file: {err}"));
            return;
        }
    };

    ctx.control.active_workers.fetch_add(1, Ordering::SeqCst);
    let mut idle_rounds = 0u32;

    loop {
        if halted(&ctx.control) {
            break;
        }

        let claimed = ctx.control.claim_next().or_else(|| {
            let stolen = ctx.control.steal();
            if stolen.is_some() {
                ctx.control.steals.fetch_add(1, Ordering::SeqCst);
            }
            stolen
        });

        match claimed {
            Some(chunk) => {
                idle_rounds = 0;
                if let Err(err) = stream_chunk(&ctx, &mut file, chunk).await {
                    if !halted(&ctx.control) {
                        ctx.control.fail(err);
                    }
                    break;
                }
            }
            None => {
                if ctx.control.all_complete() {
                    break;
                }
                idle_rounds += 1;
                if idle_rounds > 40 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(IDLE_POLL_MS)).await;
            }
        }
    }

    let _ = file.flush().await;
    ctx.control.active_workers.fetch_sub(1, Ordering::SeqCst);
}

fn halted(control: &Control) -> bool {
    control.is_paused() || control.is_cancelled()
}

async fn stream_chunk(
    ctx: &WorkerContext,
    file: &mut tokio::fs::File,
    chunk: Chunk,
) -> Result<(), String> {
    ctx.control.advance(chunk.id, chunk.current);
    let mut attempts = 0u32;

    loop {
        if halted(&ctx.control) {
            ctx.control.release(chunk.id);
            return Ok(());
        }

        let Some((start, end)) = ctx.control.bounds(chunk.id) else {
            return Ok(());
        };
        if start >= end {
            ctx.control.release(chunk.id);
            return Ok(());
        }

        let mut request = ctx.client.get(&ctx.url);
        if ctx.supports_ranges {
            let stop = end.saturating_sub(1);
            request = request.header(reqwest::header::RANGE, format!("bytes={start}-{stop}"));
        }
        for (name, value) in &ctx.extra_headers {
            request = request.header(name, value);
        }

        match request.send().await {
            Ok(response) => {
                let status = response.status();
                if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
                    ctx.control.advance(chunk.id, end);
                    ctx.control.release(chunk.id);
                    return Ok(());
                }
                if !status.is_success() {
                    attempts += 1;
                    ctx.control.retries.fetch_add(1, Ordering::SeqCst);
                    if attempts >= MAX_ATTEMPTS {
                        return Err(format!(
                            "Server kept responding with HTTP {} after {} attempts.",
                            status.as_u16(),
                            attempts
                        ));
                    }
                    if backoff(&ctx.control, attempts).await {
                        ctx.control.release(chunk.id);
                        return Ok(());
                    }
                    continue;
                }

                let mut pointer = start;
                let mut stream = response.bytes_stream();
                let mut failure: Option<String> = None;

                // Without range support the server always sends the whole file
                // from byte 0, so a reconnecting worker must discard the bytes
                // it already has before writing again.
                if !ctx.supports_ranges && start > 0 {
                    let mut to_skip = start;
                    while to_skip > 0 {
                        match stream.next().await {
                            Some(Ok(bytes)) => {
                                if (bytes.len() as u64) <= to_skip {
                                    to_skip -= bytes.len() as u64;
                                    continue;
                                }
                                let offset = to_skip as usize;
                                to_skip = 0;
                                let tail = &bytes[offset..];
                                if let Err(err) = file.seek(std::io::SeekFrom::Start(pointer)).await {
                                    return Err(format!("Disk seek failed: {err}"));
                                }
                                if let Err(err) = file.write_all(tail).await {
                                    return Err(format!("Disk write failed: {err}"));
                                }
                                pointer += tail.len() as u64;
                                ctx.control.advance(chunk.id, pointer);
                            }
                            _ => {
                                failure = Some(
                                    "Connection dropped while seeking to the resume offset.".into(),
                                );
                                break;
                            }
                        }
                    }
                    if let Some(message) = failure.take() {
                        attempts += 1;
                        ctx.control.retries.fetch_add(1, Ordering::SeqCst);
                        if attempts >= MAX_ATTEMPTS {
                            return Err(message);
                        }
                        if backoff(&ctx.control, attempts).await {
                            ctx.control.release(chunk.id);
                            return Ok(());
                        }
                        continue;
                    }
                }

                while let Some(next) = stream.next().await {
                    if halted(&ctx.control) {
                        let _ = file.flush().await;
                        ctx.control.release(chunk.id);
                        return Ok(());
                    }

                    let Some((_, latest_end)) = ctx.control.bounds(chunk.id) else {
                        break;
                    };

                    match next {
                        Ok(bytes) => {
                            if bytes.is_empty() {
                                continue;
                            }
                            let allowed = latest_end.saturating_sub(pointer) as usize;
                            if allowed == 0 {
                                break;
                            }
                            let slice = &bytes[..bytes.len().min(allowed)];
                            ctx.limiter.acquire(slice.len()).await;
                            if let Err(err) = file.seek(std::io::SeekFrom::Start(pointer)).await {
                                return Err(format!("Disk seek failed: {err}"));
                            }
                            if let Err(err) = file.write_all(slice).await {
                                return Err(format!("Disk write failed: {err}"));
                            }
                            pointer += slice.len() as u64;
                            ctx.control.advance(chunk.id, pointer);
                        }
                        Err(err) => {
                            failure = Some(format!("Connection dropped mid-stream: {err}"));
                            break;
                        }
                    }
                }

                let _ = file.flush().await;

                if let Some(message) = failure {
                    attempts += 1;
                    ctx.control.retries.fetch_add(1, Ordering::SeqCst);
                    if attempts >= MAX_ATTEMPTS {
                        return Err(format!("{message} (gave up after {attempts} attempts)"));
                    }
                    if backoff(&ctx.control, attempts).await {
                        ctx.control.release(chunk.id);
                        return Ok(());
                    }
                    continue;
                }

                let Some((current, latest_end)) = ctx.control.bounds(chunk.id) else {
                    return Ok(());
                };
                if current >= latest_end {
                    ctx.control.release(chunk.id);
                    return Ok(());
                }

                // The stream closed cleanly but short of the requested end:
                // a truncated response. Resume from the byte pointer.
                attempts += 1;
                ctx.control.retries.fetch_add(1, Ordering::SeqCst);
                if attempts >= MAX_ATTEMPTS {
                    return Err("The server closed the stream early repeatedly.".into());
                }
                if backoff(&ctx.control, attempts).await {
                    ctx.control.release(chunk.id);
                    return Ok(());
                }
            }
            Err(err) => {
                attempts += 1;
                ctx.control.retries.fetch_add(1, Ordering::SeqCst);
                if attempts >= MAX_ATTEMPTS {
                    return Err(format!("Network unreachable after {attempts} attempts: {err}"));
                }
                if backoff(&ctx.control, attempts).await {
                    ctx.control.release(chunk.id);
                    return Ok(());
                }
            }
        }
    }
}

/// Exponential backoff (2s, 4s, 8s ...). Returns `true` if the download was
/// stopped while waiting, so the caller can unwind cleanly.
async fn backoff(control: &Control, attempt: u32) -> bool {
    let delay = (BASE_BACKOFF_MS * 2u64.pow(attempt.saturating_sub(1))).min(MAX_BACKOFF_MS);
    let mut waited = 0u64;
    while waited < delay {
        if halted(control) {
            return true;
        }
        let step = IDLE_POLL_MS.min(delay - waited);
        tokio::time::sleep(Duration::from_millis(step)).await;
        waited += step;
    }
    halted(control)
}

/// How many connections are worth launching for a plan.
pub fn worker_count(chunks: &[Chunk], requested: usize) -> usize {
    let usable = chunks.iter().filter(|c| c.remaining() > 0).count();
    requested.max(1).min(usable.max(1))
}
