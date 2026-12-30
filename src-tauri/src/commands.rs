use crate::downloader::{self, build_record, preallocate};
use crate::state::{
    now_ms, plan_chunks, Chunk, Control, DownloadRecord, DownloadStatus, Engine, ProbeInfo,
    Runtime, MAX_THREADS,
};
use crate::worker::{self, WorkerContext};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::State;
use tokio::task::JoinSet;

const TICK_MS: u64 = 400;
const LOCK_INTERVAL_TICKS: u64 = 5;
const SPEED_WINDOW_MS: u64 = 1_200;
const BRIDGE_DEFAULT_THREADS: usize = 16;

#[tauri::command]
pub async fn get_downloads(engine: State<'_, Engine>) -> Result<Vec<DownloadRecord>, String> {
    Ok(engine.list().await)
}

#[tauri::command]
pub async fn probe_url(engine: State<'_, Engine>, url: String) -> Result<ProbeInfo, String> {
    let (probe, _) = downloader::probe(&engine.client, &url).await?;
    Ok(probe)
}

#[tauri::command]
pub fn default_download_dir() -> String {
    dirs::download_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .to_string_lossy()
        .to_string()
}

/// Adds a download on behalf of the browser-extension handoff bridge.
/// Lands in the user's default download folder, honouring the suggested
/// filename; `cookie_header` (a raw Cookie header value, optional) is forwarded
/// to the probe and to the download workers so authenticated URLs work.
pub(crate) async fn add_from_bridge(
    engine: Engine,
    url: String,
    suggested_filename: Option<String>,
    cookie_header: Option<String>,
) -> Result<DownloadRecord, String> {
    let url = url.trim().to_string();
    if url.is_empty() {
        return Err("Missing URL.".into());
    }

    let mut extra_headers = reqwest::header::HeaderMap::new();
    if let Some(cookies) = cookie_header.as_deref().filter(|value| !value.trim().is_empty()) {
        if let Ok(value) = reqwest::header::HeaderValue::from_str(cookies) {
            extra_headers.insert(reqwest::header::COOKIE, value);
        }
    }

    let (mut probe, _) = downloader::probe_with_headers(&engine.client, &url, &extra_headers).await?;
    if let Some(name) = suggested_filename
        .as_deref()
        .map(sanitize_handoff_name)
        .filter(|name| !name.is_empty())
    {
        probe.file_name = name;
    }

    let save_dir = dirs::download_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."));
    let destination = resolve_destination(&save_dir.to_string_lossy(), &probe);
    let threads = BRIDGE_DEFAULT_THREADS.clamp(1, MAX_THREADS);
    let chunks = plan_chunks(probe.total_bytes, threads, probe.supports_ranges);
    preallocate(&destination, probe.total_bytes).await?;

    let save_path = destination.to_string_lossy().to_string();
    let mut record = build_record(&probe, save_path, threads, chunks);
    record.status = DownloadStatus::Downloading;
    engine.upsert(record.clone()).await;
    engine.persist_lock(&record).await;
    engine.emit(&record);

    spawn_session(engine.clone(), record.clone(), extra_headers);
    Ok(record)
}

/// Strips any directory components from an extension-supplied filename.
fn sanitize_handoff_name(name: &str) -> String {
    let normalized = name.trim().replace('\\', "/");
    let base = Path::new(&normalized)
        .file_name()
        .map(|part| part.to_string_lossy().to_string())
        .unwrap_or_default();
    if base == "." || base == ".." {
        String::new()
    } else {
        base
    }
}

#[tauri::command]
pub async fn start_download(
    engine: State<'_, Engine>,
    url: String,
    save_path: String,
    threads: usize,
) -> Result<DownloadRecord, String> {
    let url = url.trim().to_string();
    if url.is_empty() {
        return Err("Enter a URL to download.".into());
    }
    if save_path.trim().is_empty() {
        return Err("Choose a destination folder.".into());
    }

    let (probe, _) = downloader::probe(&engine.client, &url).await?;

    let destination = resolve_destination(&save_path, &probe);
    let threads = threads.clamp(1, MAX_THREADS);
    let chunks = plan_chunks(probe.total_bytes, threads, probe.supports_ranges);
    preallocate(&destination, probe.total_bytes).await?;

    let save_path = destination.to_string_lossy().to_string();
    let mut record = build_record(&probe, save_path, threads, chunks);
    record.status = DownloadStatus::Downloading;
    engine.upsert(record.clone()).await;
    engine.persist_lock(&record).await;
    engine.emit(&record);

    spawn_session(
        engine.inner().clone(),
        record.clone(),
        reqwest::header::HeaderMap::new(),
    );
    Ok(record)
}

#[tauri::command]
pub async fn resume_download(
    engine: State<'_, Engine>,
    id: String,
) -> Result<DownloadRecord, String> {
    if engine.is_running(&id) {
        // A pause request may still be unwinding its worker pool.
        await_session_stop(&engine, &id, 40).await;
        if engine.is_running(&id) {
            return Err("This download is still stopping. Try again in a moment.".into());
        }
    }
    let record = engine
        .get(&id)
        .await
        .ok_or_else(|| "Download not found.".to_string())?;

    let chunks = if record.chunks.is_empty() {
        plan_chunks(record.total_bytes, record.threads, record.supports_ranges)
    } else {
        record.chunks.clone()
    };
    preallocate(&PathBuf::from(&record.save_path), record.total_bytes).await?;

    let updated = engine
        .mutate_persist(&id, |rec| {
            rec.status = DownloadStatus::Downloading;
            rec.error = None;
            rec.speed_bytes_per_sec = 0;
            rec.eta_seconds = None;
            rec.chunks = chunks;
        })
        .await
        .ok_or_else(|| "Download not found.".to_string())?;

    engine.persist_lock(&updated).await;
    engine.emit(&updated);
    spawn_session(
        engine.inner().clone(),
        updated.clone(),
        reqwest::header::HeaderMap::new(),
    );
    Ok(updated)
}

#[tauri::command]
pub async fn pause_download(
    engine: State<'_, Engine>,
    id: String,
) -> Result<DownloadRecord, String> {
    if let Some(control) = engine.control(&id) {
        control.pause.store(true, Ordering::SeqCst);
        await_session_stop(&engine, &id, 40).await;
    }
    let updated = engine
        .mutate_persist(&id, |rec| {
            if rec.status != DownloadStatus::Completed {
                rec.status = DownloadStatus::Paused;
            }
            rec.speed_bytes_per_sec = 0;
            rec.eta_seconds = None;
        })
        .await
        .ok_or_else(|| "Download not found.".to_string())?;
    engine.persist_lock(&updated).await;
    engine.emit(&updated);
    Ok(updated)
}

/// Wait (bounded) for a session's worker pool to fully unwind.
async fn await_session_stop(engine: &Engine, id: &str, max_ticks: u32) {
    for _ in 0..max_ticks {
        if !engine.is_running(id) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[tauri::command]
pub async fn cancel_download(
    engine: State<'_, Engine>,
    id: String,
) -> Result<DownloadRecord, String> {
    if let Some(control) = engine.control(&id) {
        control.cancel();
        control.pause.store(true, Ordering::SeqCst);
    }
    let updated = engine
        .mutate_persist(&id, |rec| {
            rec.status = DownloadStatus::Paused;
            rec.speed_bytes_per_sec = 0;
            rec.eta_seconds = None;
        })
        .await
        .ok_or_else(|| "Download not found.".to_string())?;
    engine.persist_lock(&updated).await;
    engine.emit(&updated);
    Ok(updated)
}

#[tauri::command]
pub async fn remove_download(
    engine: State<'_, Engine>,
    id: String,
    delete_file: Option<bool>,
) -> Result<(), String> {
    if let Some(control) = engine.control(&id) {
        control.cancel();
        control.pause.store(true, Ordering::SeqCst);
        await_session_stop(&engine, &id, 40).await;
    }
    if let Some(record) = engine.get(&id).await {
        engine.remove_lock(&record.save_path).await;
        if delete_file.unwrap_or(false) {
            let _ = tokio::fs::remove_file(&record.save_path).await;
        }
    }
    engine.forget(&id).await;
    Ok(())
}

#[tauri::command]
pub async fn download_file_exists(
    engine: State<'_, Engine>,
    id: String,
) -> Result<bool, String> {
    let Some(record) = engine.get(&id).await else {
        return Ok(false);
    };
    Ok(tokio::fs::metadata(&record.save_path)
        .await
        .map(|meta| meta.is_file())
        .unwrap_or(false))
}

#[tauri::command]
pub async fn get_engine_stats(engine: State<'_, Engine>) -> Result<serde_json::Value, String> {
    let records = engine.list().await;
    let active = records.iter().filter(|r| r.status.is_active()).count();
    let total_speed: u64 = records.iter().map(|r| r.speed_bytes_per_sec).sum();
    Ok(serde_json::json!({
        "activeDownloads": active,
        "totalDownloads": records.len(),
        "totalSpeedBytesPerSec": total_speed,
    }))
}

#[tauri::command]
pub async fn open_download_folder(
    engine: State<'_, Engine>,
    id: String,
) -> Result<(), String> {
    let record = engine
        .get(&id)
        .await
        .ok_or_else(|| "Download not found.".to_string())?;
    let path = PathBuf::from(&record.save_path);
    let target = path.parent().unwrap_or(&path);
    opener::open(target).map_err(|e| format!("Could not open folder: {e}"))
}

#[tauri::command]
pub async fn open_download_file(
    engine: State<'_, Engine>,
    id: String,
) -> Result<(), String> {
    let record = engine
        .get(&id)
        .await
        .ok_or_else(|| "Download not found.".to_string())?;
    opener::open(&record.save_path).map_err(|e| format!("Could not open file: {e}"))
}

fn resolve_destination(save_path: &str, probe: &ProbeInfo) -> PathBuf {
    let candidate = PathBuf::from(save_path.trim());
    let trailing_sep = save_path.trim_end().ends_with('/') || save_path.trim_end().ends_with('\\');
    let looks_like_file = !trailing_sep
        && candidate
            .file_name()
            .map(|name| name.to_string_lossy().contains('.'))
            .unwrap_or(false)
        && !candidate.is_dir();

    if looks_like_file {
        if let Some(parent) = candidate.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        candidate
    } else {
        let _ = std::fs::create_dir_all(&candidate);
        candidate.join(&probe.file_name)
    }
}

pub(crate) fn spawn_session(
    engine: Engine,
    record: DownloadRecord,
    extra_headers: reqwest::header::HeaderMap,
) {
    tauri::async_runtime::spawn(async move {
        let id = record.id.clone();
        let total_bytes = record.total_bytes;
        let control = Arc::new(Control::new(record.chunks.clone()));
        engine.track(id.clone(), Runtime { control: control.clone() });

        if record.chunks.iter().all(|c| c.remaining() == 0) {
            let updated = finalize(&engine, &id, DownloadStatus::Completed).await;
            engine.untrack(&id);
            if let Some(updated) = updated {
                engine.remove_lock(&updated.save_path).await;
                engine.emit(&updated);
            }
            return;
        }

        let workers = worker::worker_count(&record.chunks, record.threads);
        let mut tasks: JoinSet<()> = JoinSet::new();
        for _ in 0..workers {
            let ctx = WorkerContext {
                client: engine.client.clone(),
                url: record.url.clone(),
                path: PathBuf::from(&record.save_path),
                control: control.clone(),
                supports_ranges: record.supports_ranges,
                extra_headers: extra_headers.clone(),
            };
            tasks.spawn(async move { worker::run(ctx).await });
        }

        let started = Instant::now();
        let mut last_bytes = control.downloaded();
        let mut last_sample = Instant::now();
        let mut speed_history: Vec<u64> = Vec::new();
        let mut ticks: u64 = 0;
        let mut last_emitted = Instant::now();

        loop {
            tokio::select! {
                _ = tasks.join_next() => {}
                _ = tokio::time::sleep(Duration::from_millis(TICK_MS)) => {}
            }

            ticks += 1;
            let downloaded = control.downloaded();
            let elapsed = last_sample.elapsed().as_secs_f64().max(0.001);
            let instant = ((downloaded.saturating_sub(last_bytes)) as f64 / elapsed).round() as u64;
            last_bytes = downloaded;
            last_sample = Instant::now();

            let paused = control.is_paused();
            let cancelled = control.is_cancelled();
            let complete = control.all_complete();
            let failure = control.take_error();

            if !paused && !complete && failure.is_none() {
                speed_history.push(instant);
                if speed_history.len() > (SPEED_WINDOW_MS / TICK_MS) as usize {
                    speed_history.remove(0);
                }
            }
            let speed = if paused || complete {
                0
            } else {
                let sum: u64 = speed_history.iter().sum();
                sum / speed_history.len().max(1) as u64
            };

            let status = if complete {
                DownloadStatus::Completed
            } else if let Some(_err) = &failure {
                DownloadStatus::Failed
            } else if cancelled || paused {
                DownloadStatus::Paused
            } else if !tasks.is_empty() {
                DownloadStatus::Downloading
            } else {
                DownloadStatus::Retrying
            };

            let remaining = total_bytes.saturating_sub(downloaded);
            let eta = if speed > 8 * 1024 && remaining > 0 && !complete && !paused {
                Some(remaining / speed.max(1))
            } else {
                None
            };

            let snapshot = control.snapshot();
            let updated = engine
                .mutate(&id, |rec| {
                    rec.downloaded_bytes = downloaded;
                    rec.chunks = snapshot;
                    rec.speed_bytes_per_sec = speed;
                    rec.eta_seconds = eta;
                    rec.status = status;
                    rec.elapsed_seconds = started.elapsed().as_secs();
                })
                .await;

            if let Some(rec) = &updated {
                if last_emitted.elapsed() >= Duration::from_millis(TICK_MS) {
                    engine.emit(rec);
                    last_emitted = Instant::now();
                }
            }

            if ticks % LOCK_INTERVAL_TICKS == 0 {
                if let Some(rec) = &updated {
                    engine.persist_lock(rec).await;
                    engine.persist_record(rec).await;
                }
            }

            if complete || cancelled || paused || failure.is_some() || tasks.is_empty() {
                break;
            }
        }

        // Let any stragglers notice the stop flag.
        tasks.abort_all();
        while tasks.join_next().await.is_some() {}

        let downloaded = control.downloaded();
        let complete = control.all_complete();
        let failure = control.take_error();
        let stopped = control.is_paused() || control.is_cancelled();

        let final_status = if complete {
            DownloadStatus::Completed
        } else if failure.is_some() && !stopped {
            DownloadStatus::Failed
        } else {
            DownloadStatus::Paused
        };

        let mut final_record = engine
            .mutate(&id, |rec| {
                rec.status = final_status.clone();
                rec.downloaded_bytes = if complete { rec.total_bytes } else { downloaded };
                rec.chunks = control.snapshot();
                rec.speed_bytes_per_sec = 0;
                rec.eta_seconds = None;
                rec.error = failure;
                if final_status == DownloadStatus::Completed {
                    rec.completed_at = Some(now_ms());
                }
            })
            .await;

        if let Some(rec) = final_record.as_mut() {
            if final_status == DownloadStatus::Completed {
                engine.remove_lock(&rec.save_path).await;
            } else {
                engine.persist_lock(rec).await;
            }
            engine.upsert(rec.clone()).await;
            engine.emit(rec);
        }

        engine.untrack(&id);
    });
}

async fn finalize(engine: &Engine, id: &str, status: DownloadStatus) -> Option<DownloadRecord> {
    engine
        .mutate(id, |rec| {
            rec.status = status;
            rec.speed_bytes_per_sec = 0;
            rec.eta_seconds = None;
        })
        .await
}

#[allow(dead_code)]
fn remaining_of(chunks: &[Chunk]) -> u64 {
    chunks.iter().map(|c| c.remaining()).sum()
}
