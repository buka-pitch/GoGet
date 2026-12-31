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

#[cfg(feature = "torrent")]
use crate::state::DownloadKind;
#[cfg(feature = "torrent")]
use crate::torrent::TorrentEngine;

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

#[cfg(feature = "torrent")]
#[tauri::command]
pub async fn add_torrent(engine: State<'_, Engine>, source: String, torrent_bytes: Option<Vec<u8>>, save_path: String) -> Result<DownloadRecord, String> {
    if save_path.trim().is_empty() { return Err("Choose a destination folder.".into()); }
    let source = source.trim().to_string();
    let parsed_hash = if source.starts_with("magnet:") {
        let magnet = url::Url::parse(&source).map_err(|_| "The magnet URI is malformed.".to_string())?;
        let xt = magnet.query_pairs().find(|(key, _)| key == "xt").map(|(_, value)| value.to_string()).ok_or_else(|| "The magnet URI has no BitTorrent info hash.".to_string())?;
        let hash = xt.strip_prefix("urn:btih:").ok_or_else(|| "The magnet URI has an unsupported info hash.".to_string())?;
        if !(hash.len() == 40 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()) || hash.len() == 32 && hash.bytes().all(|byte| byte.is_ascii_alphanumeric())) {
            return Err("The magnet URI has an invalid BitTorrent info hash.".into());
        }
        Some(hash.to_ascii_lowercase())
    } else { None };
    if let Some(hash) = parsed_hash.as_deref() {
        if let Some(id) = engine.storage.find_info_hash(hash)? { return engine.get(&id).await.ok_or_else(|| "Torrent record disappeared".into()); }
    }
    let source = if source.starts_with("magnet:") { crate::torrent::TorrentSource::Magnet(source.clone()) } else { crate::torrent::TorrentSource::Bytes(torrent_bytes.ok_or_else(|| "Provide a magnet URI or .torrent file bytes.".to_string())?) };
    let destination = PathBuf::from(save_path.trim());
    tokio::fs::create_dir_all(&destination).await.map_err(|e| format!("Cannot create torrent destination: {e}"))?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_ms();
    let mut record = DownloadRecord { id: id.clone(), kind: DownloadKind::Torrent, info_hash: parsed_hash.clone(), seeders: None, leechers: None, availability: None,
        url: source_label(&source), save_path: destination.to_string_lossy().to_string(), file_name: "Resolving metadata...".into(), host: "torrent".into(), total_bytes: 0, downloaded_bytes: 0, uploaded_bytes: 0,
        status: DownloadStatus::Probing, threads: 1, supports_ranges: false, speed_bytes_per_sec: 0, eta_seconds: None, chunks: Vec::new(), content_type: None, created_at: now, completed_at: None, elapsed_seconds: 0, attempts: 0, error: None, via_bridge: false };
    engine.upsert(record.clone()).await;
    engine.emit(&record);
    let input_is_file = matches!(&source, crate::torrent::TorrentSource::Bytes(_));
    let result = tokio::time::timeout(Duration::from_secs(90), engine.torrent.add(source, &destination)).await;
    match result {
        Err(_) => { record.status = DownloadStatus::Failed; record.error = Some("Torrent metadata resolution timed out after 90 seconds.".into()); }
        Ok(Err(error)) if input_is_file => { engine.forget(&id).await; return Err(error); }
        Ok(Err(error)) => { record.status = DownloadStatus::Failed; record.error = Some(error); }
        Ok(Ok((handle, _))) => {
            let stats = handle.stats();
            let hash = handle.info_hash().as_string();
            let name = handle.name().unwrap_or_else(|| "torrent".into());
            if let Some(existing_id) = engine.storage.find_info_hash(&hash)? {
                if existing_id != id {
                    engine.forget(&id).await;
                    return engine.get(&existing_id).await.ok_or_else(|| "Existing torrent record disappeared".into());
                }
            }
            let total = stats.total_bytes;
            let piece_len = 512 * 1024;
            record.info_hash = Some(hash.clone()); record.file_name = name.clone(); record.total_bytes = total; record.uploaded_bytes = stats.uploaded_bytes;
            record.downloaded_bytes = stats.progress_bytes; record.chunks = crate::torrent::progress_chunks(total, piece_len, stats.progress_bytes);
            record.status = if stats.finished { DownloadStatus::Completed } else { DownloadStatus::Downloading };
            engine.storage.save_torrent_meta(&hash, &name, total)?;
        }
    }
    engine.upsert(record.clone()).await;
    engine.emit(&record);
    if record.status == DownloadStatus::Downloading { spawn_torrent_progress(engine.inner().clone(), record.clone()); }
    Ok(record)
}

#[cfg(feature = "torrent")]
fn source_label(source: &crate::torrent::TorrentSource) -> String { match source { crate::torrent::TorrentSource::Magnet(uri) => uri.clone(), crate::torrent::TorrentSource::Bytes(_) => "torrent-file".into() } }

#[cfg(feature = "torrent")]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DhtStatus { pub enabled: bool, pub state: String, pub nodes: usize }

#[cfg(feature = "torrent")]
#[tauri::command]
pub async fn get_dht_status(engine: State<'_, Engine>) -> Result<DhtStatus, String> {
    let Some(session) = engine.torrent.existing_session() else {
        return Ok(DhtStatus { enabled: false, state: "idle".into(), nodes: 0 });
    };
    let Some(dht) = session.get_dht() else {
        return Ok(DhtStatus { enabled: false, state: "disabled".into(), nodes: 0 });
    };
    let stats = dht.stats();
    let nodes = stats.routing_table_size + stats.routing_table_size_v6;
    Ok(DhtStatus { enabled: true, state: if nodes == 0 { "bootstrapping" } else { "ready" }.into(), nodes })
}

#[cfg(feature = "torrent")]
#[tauri::command]
pub fn set_global_torrent_limits(engine: State<'_, Engine>, download_bps: Option<u32>, upload_bps: Option<u32>) {
    engine.torrent.set_limits(download_bps, upload_bps);
}

#[cfg(feature = "torrent")]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentFileDetail { pub index: usize, pub path: String, pub size: u64, pub downloaded: u64, pub selected: bool }

#[cfg(feature = "torrent")]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentDetails { pub files: Vec<TorrentFileDetail>, pub trackers: Vec<String>, pub seeders: Option<u32>, pub peers: Option<u32>, pub uploaded_bytes: u64 }

#[cfg(feature = "torrent")]
#[tauri::command]
pub async fn get_torrent_details(engine: State<'_, Engine>, id: String) -> Result<TorrentDetails, String> {
    let record = engine.get(&id).await.ok_or_else(|| "Download not found.".to_string())?;
    let hash = record.info_hash.as_deref().ok_or_else(|| "Torrent info hash is missing.".to_string())?;
    let handle = engine.torrent.handle(hash).ok_or_else(|| "Torrent session not found.".to_string())?;
    let stats = handle.stats();
    let selected = handle.only_files();
    let (files, _) = handle.with_metadata(|metadata| {
        let files = metadata.file_infos.iter().enumerate().map(|(index, file)| TorrentFileDetail {
            index, path: file.relative_filename.to_string_lossy().to_string(), size: file.len,
            downloaded: stats.file_progress.get(index).copied().unwrap_or(0),
            selected: selected.as_ref().map(|items| items.contains(&index)).unwrap_or(true),
        }).collect();
        (files, ())
    }).map_err(|e| format!("Cannot read torrent metadata: {e}"))?;
    let trackers = url::Url::parse(&record.url).ok().map(|uri| uri.query_pairs().filter(|(key, _)| key == "tr").map(|(_, value)| value.to_string()).collect()).unwrap_or_default();
    Ok(TorrentDetails { files, trackers, seeders: record.seeders, peers: record.leechers, uploaded_bytes: stats.uploaded_bytes })
}

#[cfg(feature = "torrent")]
#[tauri::command]
pub async fn set_torrent_files(engine: State<'_, Engine>, id: String, file_indices: Vec<usize>) -> Result<(), String> {
    let record = engine.get(&id).await.ok_or_else(|| "Download not found.".to_string())?;
    let hash = record.info_hash.as_deref().ok_or_else(|| "Torrent info hash is missing.".to_string())?;
    let handle = engine.torrent.handle(hash).ok_or_else(|| "Torrent session not found.".to_string())?;
    let count = handle.with_metadata(|metadata| metadata.file_infos.len()).map_err(|e| format!("Cannot read torrent metadata: {e}"))?;
    if file_indices.iter().any(|index| *index >= count) { return Err("A selected file index is invalid.".into()); }
    let session = engine.torrent.session().await?;
    session.update_only_files(&handle, &file_indices.into_iter().collect()).await.map_err(|e| format!("Cannot update selected files: {e:#}"))
}

#[cfg(feature = "torrent")]
#[tauri::command]
pub async fn force_recheck_torrent(engine: State<'_, Engine>, id: String) -> Result<(), String> {
    let record = engine.get(&id).await.ok_or_else(|| "Download not found.".to_string())?;
    let hash = record.info_hash.as_deref().ok_or_else(|| "Torrent info hash is missing.".to_string())?;
    let handle = engine.torrent.handle(hash).ok_or_else(|| "Torrent session not found.".to_string())?;
    let bytes = handle.with_metadata(|metadata| metadata.torrent_bytes.to_vec()).map_err(|e| format!("Cannot read torrent metadata: {e}"))?;
    let output = handle.output_folder().to_path_buf();
    engine.torrent.remove(hash, false).await?;
    let (handle, _) = engine.torrent.add(crate::torrent::TorrentSource::Bytes(bytes), &output).await?;
    let updated = engine.mutate_persist(&id, |r| { r.downloaded_bytes = 0; r.chunks = crate::torrent::progress_chunks(r.total_bytes, 512 * 1024, 0); r.status = DownloadStatus::Downloading; r.error = None; }).await.ok_or_else(|| "Download not found.".to_string())?;
    engine.emit(&updated);
    spawn_torrent_progress(engine.inner().clone(), updated);
    let _ = handle;
    Ok(())
}

#[cfg(feature = "torrent")]
#[tauri::command]
pub async fn open_torrent_file(engine: State<'_, Engine>, id: String, index: usize, reveal: bool) -> Result<(), String> {
    let record = engine.get(&id).await.ok_or_else(|| "Download not found.".to_string())?;
    let hash = record.info_hash.as_deref().ok_or_else(|| "Torrent info hash is missing.".to_string())?;
    let handle = engine.torrent.handle(hash).ok_or_else(|| "Torrent session not found.".to_string())?;
    let (root, relative) = handle.with_metadata(|metadata| {
        let file = metadata.file_infos.get(index).ok_or_else(|| "Torrent file index is invalid.".to_string())?;
        if file.relative_filename.is_absolute() || file.relative_filename.components().any(|part| matches!(part, std::path::Component::ParentDir | std::path::Component::RootDir | std::path::Component::Prefix(_))) {
            return Err("Torrent file path is unsafe.".to_string());
        }
        Ok((handle.output_folder().to_path_buf(), file.relative_filename.clone()))
    }).map_err(|e| format!("Cannot read torrent metadata: {e}"))??;
    let path = root.join(relative);
    if reveal { opener::reveal(path).map_err(|e| format!("Could not reveal torrent file: {e}")) }
    else { opener::open(path).map_err(|e| format!("Could not open torrent file: {e}")) }
}

#[cfg(feature = "torrent")]
fn spawn_torrent_progress(engine: Engine, record: DownloadRecord) {
    tauri::async_runtime::spawn(async move {
        let Some(hash) = record.info_hash.clone() else { return; };
        let mut last = 0u64; let mut last_at = Instant::now();
        loop {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let Some(handle) = engine.torrent.handle(&hash) else { break; };
            let stats = handle.stats(); let now = Instant::now();
            let speed = stats.progress_bytes.saturating_sub(last) / now.duration_since(last_at).as_secs().max(1);
            last = stats.progress_bytes; last_at = now;
            let piece_length = handle.with_metadata(|m| m.info.info().piece_length as u64).ok().filter(|pl| *pl > 0);
            let chunks = match engine.torrent.existing_session().zip(piece_length).and_then(|(session, pl)| {
                crate::torrent::have_pieces(&session, &hash).map(|(completed, _)| crate::torrent::pieces_to_chunks(stats.total_bytes, pl, &completed))
            }) {
                Some(chunks) => chunks,
                None => crate::torrent::progress_chunks(stats.total_bytes, 512 * 1024, stats.progress_bytes),
            };
            let status = if stats.finished { DownloadStatus::Completed } else { match stats.state.to_string().as_str() { "paused" => DownloadStatus::Paused, "error" => DownloadStatus::Failed, _ => DownloadStatus::Downloading } };
            if status == DownloadStatus::Completed { let _ = engine.torrent.pause(&hash).await; }
            let peer_counts = stats.live.as_ref().map(|live| (live.snapshot.peer_stats.live_seeders, live.snapshot.peer_stats.live.saturating_sub(live.snapshot.peer_stats.live_seeders)));
            let updated = engine.mutate_persist(&record.id, |r| { r.total_bytes=stats.total_bytes; r.downloaded_bytes=stats.progress_bytes; r.uploaded_bytes=stats.uploaded_bytes; r.chunks=chunks.clone(); r.speed_bytes_per_sec=speed; r.eta_seconds=if speed > 0 { Some(stats.total_bytes.saturating_sub(stats.progress_bytes)/speed) } else { None }; r.status=status.clone(); if let Some((seeders, peers)) = peer_counts { r.seeders=Some(seeders); r.leechers=Some(peers); } if status == DownloadStatus::Failed { r.error=stats.error.clone().or(Some("Torrent engine failed.".into())); } if status == DownloadStatus::Completed { r.completed_at=Some(now_ms()); } }).await;
            if let Some(r) = updated { engine.emit(&r); if matches!(r.status, DownloadStatus::Completed | DownloadStatus::Failed | DownloadStatus::Paused) { break; } } else { break; }
        }
    });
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
    record.via_bridge = true;
    engine.upsert(record.clone()).await;
    engine.persist_lock(&record).await;
    engine.emit(&record);
    engine.notify_desktop("GoGet — new download", &record.file_name);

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

    #[cfg(feature = "torrent")]
    if record.kind == DownloadKind::Torrent {
        let hash = record.info_hash.as_deref().ok_or_else(|| "Torrent info hash is missing.".to_string())?;
        engine.torrent.resume(hash).await?;
        let updated = engine.mutate_persist(&id, |r| { r.status = DownloadStatus::Downloading; r.error = None; r.speed_bytes_per_sec = 0; r.eta_seconds = None; }).await.ok_or_else(|| "Download not found.".to_string())?;
        spawn_torrent_progress(engine.inner().clone(), updated.clone());
        engine.emit(&updated);
        return Ok(updated);
    }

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
    #[cfg(feature = "torrent")]
    if let Some(record) = engine.get(&id).await.filter(|r| r.kind == DownloadKind::Torrent) {
        if let Some(hash) = record.info_hash.as_deref() { engine.torrent.pause(hash).await?; }
        let updated = engine.mutate_persist(&id, |r| { r.status = DownloadStatus::Paused; r.speed_bytes_per_sec = 0; r.eta_seconds = None; }).await.ok_or_else(|| "Download not found.".to_string())?;
        engine.emit(&updated); return Ok(updated);
    }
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
    #[cfg(feature = "torrent")]
    if let Some(record) = engine.get(&id).await.filter(|r| r.kind == DownloadKind::Torrent) {
        if let Some(hash) = record.info_hash.as_deref() { engine.torrent.remove(hash, delete_file.unwrap_or(false)).await?; }
        engine.forget(&id).await; return Ok(());
    }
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
pub async fn remove_download_with_data(engine: State<'_, Engine>, id: String) -> Result<(), String> {
    remove_download(engine, id, Some(true)).await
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
pub fn get_settings(engine: State<'_, Engine>) -> Result<std::collections::HashMap<String, String>, String> {
    engine.storage.get_settings()
}

#[tauri::command]
pub fn set_setting(engine: State<'_, Engine>, key: String, value: String) -> Result<(), String> {
    if key.is_empty() || key.len() > 64 || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        return Err("Invalid setting key.".into());
    }
    if value.len() > 4096 {
        return Err("Setting value is too long.".into());
    }
    engine.storage.set_setting(&key, &value)
}

/// Caps aggregate HTTP download speed. `cap_bps` of 0 removes the cap.
#[tauri::command]
pub fn set_http_limit(engine: State<'_, Engine>, cap_bps: u64) {
    engine.limiter.set_cap(cap_bps);
}

/// Whether GoGet launches automatically at login (OS-managed autostart).
#[tauri::command]
pub fn get_autostart(app: tauri::AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

/// Enables or disables launch-at-login.
#[tauri::command]
pub fn set_autostart(app: tauri::AppHandle, enable: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let autostart = app.autolaunch();
    if enable {
        autostart.enable().map_err(|e| e.to_string())
    } else {
        autostart.disable().map_err(|e| e.to_string())
    }
}

/// Reads a .torrent file picked or dropped onto the window so it can be
/// handed to `add_torrent` as bytes.
#[cfg(feature = "torrent")]
#[tauri::command]
pub async fn read_torrent_file(path: String) -> Result<Vec<u8>, String> {
    let path = PathBuf::from(path.trim());
    if path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("torrent")) != Some(true) {
        return Err("Not a .torrent file.".into());
    }
    let metadata = tokio::fs::metadata(&path).await.map_err(|e| format!("Cannot read the torrent file: {e}"))?;
    if metadata.len() > 16 * 1024 * 1024 {
        return Err("The .torrent file is too large.".into());
    }
    tokio::fs::read(&path).await.map_err(|e| format!("Cannot read the torrent file: {e}"))
}

/// Whether the browser-extension handoff bridge is listening.
#[tauri::command]
pub fn bridge_status() -> bool {
    crate::bridge::LISTENING.load(std::sync::atomic::Ordering::SeqCst)
}

/// The shared secret the browser extension must present. Manual by design:
/// the bridge is reachable by any local web page, so the token can never be
/// served over an unauthenticated endpoint.
#[tauri::command]
pub fn bridge_token(app: tauri::AppHandle) -> Result<String, String> {
    crate::bridge::load_or_create_token(&app)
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
    // Torrent records point save_path at the destination folder itself, HTTP
    // records at the output file - open whichever the path actually is.
    let target = if path.is_dir() {
        path
    } else {
        path.parent().unwrap_or(&path).to_path_buf()
    };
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
                limiter: engine.limiter.clone(),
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
