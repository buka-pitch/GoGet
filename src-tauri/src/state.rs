use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::RwLock;

use crate::storage::{Storage, DB_FILE, REGISTRY_FILE};

/// A worker only steals when the remaining range is larger than this.
pub const MIN_STEAL_BYTES: u64 = 1024 * 1024;
/// Never carve a file into slices smaller than this.
pub const MIN_CHUNK_BYTES: u64 = 256 * 1024;
/// Hard ceiling for user requested connections.
pub const MAX_THREADS: usize = 32;
/// Do not let work-stealing explode the chunk map beyond this.
pub const MAX_CHUNKS: usize = 128;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn lock_path(save_path: &str) -> PathBuf {
    PathBuf::from(format!("{save_path}.lock"))
}

/// Derive a safe filename from a URL or Content-Disposition value.
pub fn derive_file_name(url: &str, disposition: Option<&str>, content_type: Option<&str>) -> String {
    if let Some(value) = disposition {
        for part in value.split(';') {
            let part = part.trim();
            if let Some(rest) = part.strip_prefix("filename*=") {
                let cleaned = rest.rsplit("''").next().unwrap_or(rest);
                if let Some(name) = sanitize_file_name(&percent_decode(cleaned.trim_matches('"'))) {
                    return name;
                }
            }
            if let Some(rest) = part.strip_prefix("filename=") {
                if let Some(name) = sanitize_file_name(rest.trim_matches('"')) {
                    return name;
                }
            }
        }
    }

    if let Ok(parsed) = url::Url::parse(url) {
        if let Some(segment) = parsed.path_segments().and_then(|mut s| s.next_back()) {
            if let Some(name) = sanitize_file_name(segment) {
                if name != "download" {
                    return name;
                }
            }
        }
    }

    let ext = match content_type {
        Some(ct) if ct.contains("zip") => "zip",
        Some(ct) if ct.contains("iso") => "iso",
        Some(ct) if ct.contains("pdf") => "pdf",
        Some(ct) if ct.contains("json") => "json",
        Some(ct) if ct.contains("html") => "html",
        _ => "bin",
    };
    format!("download-{}.{}", &uuid::Uuid::new_v4().to_string()[..8], ext)
}

fn sanitize_file_name(raw: &str) -> Option<String> {
    let base = raw.split(['?', '#']).next().unwrap_or(raw);
    let decoded = percent_decode(base);
    let cleaned: String = decoded
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        None
    } else {
        Some(trimmed)
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = u8::from_str_radix(&input[i + 1..i + 3], 16) {
                out.push(hex);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DownloadStatus {
    Queued,
    Probing,
    Downloading,
    Paused,
    Retrying,
    Completed,
    Failed,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DownloadKind {
    #[default]
    Http,
    Torrent,
}

impl DownloadStatus {
    pub fn is_active(&self) -> bool {
        matches!(
            self,
            Self::Queued | Self::Probing | Self::Downloading | Self::Retrying
        )
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chunk {
    pub id: usize,
    pub start: u64,
    /// Exclusive end offset into the file.
    pub end: u64,
    /// Next byte this chunk still needs to write.
    pub current: u64,
    /// Runtime-only: whether a worker currently owns this chunk.
    #[serde(skip)]
    pub claimed: bool,
}

impl Chunk {
    pub fn remaining(&self) -> u64 {
        self.end.saturating_sub(self.current)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRecord {
    pub id: String,
    #[serde(default)]
    pub kind: DownloadKind,
    #[serde(default)]
    pub info_hash: Option<String>,
    #[serde(default)]
    pub seeders: Option<u32>,
    #[serde(default)]
    pub leechers: Option<u32>,
    #[serde(default)]
    pub availability: Option<f64>,
    pub url: String,
    pub save_path: String,
    pub file_name: String,
    pub host: String,
    pub total_bytes: u64,
    pub downloaded_bytes: u64,
    #[serde(default)]
    pub uploaded_bytes: u64,
    pub status: DownloadStatus,
    pub threads: usize,
    pub supports_ranges: bool,
    pub speed_bytes_per_sec: u64,
    pub eta_seconds: Option<u64>,
    pub chunks: Vec<Chunk>,
    pub content_type: Option<String>,
    pub created_at: i64,
    pub completed_at: Option<i64>,
    pub elapsed_seconds: u64,
    pub attempts: u32,
    pub error: Option<String>,
    /// True when the download was handed off by the browser-extension bridge.
    #[serde(default)]
    pub via_bridge: bool,
}

impl DownloadRecord {
    pub fn progress(&self) -> f64 {
        if self.total_bytes == 0 {
            0.0
        } else {
            (self.downloaded_bytes as f64 / self.total_bytes as f64 * 100.0).clamp(0.0, 100.0)
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressPayload {
    pub download_id: String,
    pub total_bytes: u64,
    pub downloaded_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uploaded_bytes: Option<u64>,
    pub speed_bytes_per_sec: u64,
    pub percentage: f64,
    pub status: DownloadStatus,
    pub eta_seconds: Option<u64>,
    pub active_chunks: usize,
    pub elapsed_seconds: u64,
    pub chunks: Vec<Chunk>,
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<DownloadKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seeders: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub leechers: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub availability: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeInfo {
    pub url: String,
    pub final_url: String,
    pub file_name: String,
    pub host: String,
    pub total_bytes: u64,
    pub supports_ranges: bool,
    pub content_type: Option<String>,
}

/// Split a byte-space into the initial set of work units.
pub fn plan_chunks(total: u64, threads: usize, supports_ranges: bool) -> Vec<Chunk> {
    if total == 0 {
        return Vec::new();
    }
    let requested = threads.clamp(1, MAX_THREADS);
    let useful = (total / MIN_CHUNK_BYTES).max(1) as usize;
    let count = if supports_ranges {
        requested.min(useful)
    } else {
        1
    };

    if count <= 1 {
        return vec![Chunk {
            id: 0,
            start: 0,
            end: total,
            current: 0,
            claimed: false,
        }];
    }

    let base = total / count as u64;
    let mut chunks = Vec::with_capacity(count);
    let mut start = 0u64;
    for i in 0..count {
        let end = if i + 1 == count { total } else { start + base };
        chunks.push(Chunk {
            id: i,
            start,
            end,
            current: start,
            claimed: false,
        });
        start = end;
    }
    chunks
}

/// Shared, lock-protected live state for one download.
pub struct Control {
    pub pause: AtomicBool,
    pub cancel: AtomicBool,
    pub chunks: StdMutex<Vec<Chunk>>,
    pub active_workers: AtomicUsize,
    pub last_error: StdMutex<Option<String>>,
    pub retries: AtomicUsize,
    pub steals: AtomicUsize,
}

impl Control {
    pub fn new(mut chunks: Vec<Chunk>) -> Self {
        // Chunk ownership is runtime-only. A record loaded from memory or disk
        // may still carry `claimed = true` from a previous session, which would
        // leave those slices permanently unowned. Reset before starting.
        for chunk in chunks.iter_mut() {
            chunk.claimed = false;
            chunk.current = chunk.current.clamp(chunk.start, chunk.end);
        }
        Self {
            pause: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
            chunks: StdMutex::new(chunks),
            active_workers: AtomicUsize::new(0),
            last_error: StdMutex::new(None),
            retries: AtomicUsize::new(0),
            steals: AtomicUsize::new(0),
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::SeqCst);
    }

    pub fn is_paused(&self) -> bool {
        self.pause.load(Ordering::SeqCst)
    }

    pub fn snapshot(&self) -> Vec<Chunk> {
        self.chunks.lock().unwrap().clone()
    }

    pub fn downloaded(&self) -> u64 {
        self.chunks
            .lock()
            .unwrap()
            .iter()
            .map(|c| c.current.saturating_sub(c.start))
            .sum()
    }

    pub fn all_complete(&self) -> bool {
        let chunks = self.chunks.lock().unwrap();
        !chunks.is_empty() && chunks.iter().all(|c| c.current >= c.end)
    }

    pub fn fail(&self, message: impl Into<String>) {
        let mut err = self.last_error.lock().unwrap();
        if err.is_none() {
            *err = Some(message.into());
        }
    }

    pub fn take_error(&self) -> Option<String> {
        self.last_error.lock().unwrap().clone()
    }

    /// Claim the next unclaimed chunk for this worker.
    pub fn claim_next(&self) -> Option<Chunk> {
        let mut chunks = self.chunks.lock().unwrap();
        for chunk in chunks.iter_mut() {
            if !chunk.claimed && chunk.remaining() > 0 {
                chunk.claimed = true;
                return Some(chunk.clone());
            }
        }
        None
    }

    /// Dynamic work-stealing: split the largest active chunk and take the upper half.
    pub fn steal(&self) -> Option<Chunk> {
        let mut chunks = self.chunks.lock().unwrap();
        if chunks.len() >= MAX_CHUNKS {
            return None;
        }
        let mut best: Option<usize> = None;
        let mut best_remaining = MIN_STEAL_BYTES;
        for (idx, chunk) in chunks.iter().enumerate() {
            let remaining = chunk.remaining();
            if chunk.claimed && remaining > best_remaining {
                best_remaining = remaining;
                best = Some(idx);
            }
        }

        let idx = best?;
        let target = &chunks[idx];
        let midpoint = target.current + (target.end - target.current) / 2;
        let stolen = Chunk {
            id: chunks.iter().map(|c| c.id).max().unwrap_or(0) + 1,
            start: midpoint,
            end: target.end,
            current: midpoint,
            claimed: true,
        };
        chunks[idx].end = midpoint;
        chunks.push(stolen.clone());
        Some(stolen)
    }

    /// Persist a worker's byte pointer for a chunk. Returns the applied pointer.
    pub fn advance(&self, id: usize, current: u64) -> u64 {
        let mut chunks = self.chunks.lock().unwrap();
        if let Some(chunk) = chunks.iter_mut().find(|c| c.id == id) {
            chunk.current = current.min(chunk.end);
            chunk.current
        } else {
            current
        }
    }

    pub fn release(&self, id: usize) {
        let mut chunks = self.chunks.lock().unwrap();
        if let Some(chunk) = chunks.iter_mut().find(|c| c.id == id) {
            chunk.claimed = false;
        }
    }

    pub fn bounds(&self, id: usize) -> Option<(u64, u64)> {
        let chunks = self.chunks.lock().unwrap();
        chunks
            .iter()
            .find(|c| c.id == id)
            .map(|c| (c.current, c.end))
    }

}

pub struct Runtime {
    pub control: Arc<Control>,
}

/// Shared token-bucket rate limiter capping aggregate HTTP download speed.
/// A cap of 0 means unlimited.
pub struct BandwidthLimiter {
    cap_bps: std::sync::atomic::AtomicU64,
    bucket: tokio::sync::Mutex<Bucket>,
}

struct Bucket {
    tokens: f64,
    last: std::time::Instant,
}

impl BandwidthLimiter {
    pub fn new() -> Self {
        Self {
            cap_bps: std::sync::atomic::AtomicU64::new(0),
            bucket: tokio::sync::Mutex::new(Bucket { tokens: 0.0, last: std::time::Instant::now() }),
        }
    }

    pub fn set_cap(&self, bps: u64) {
        self.cap_bps.store(bps, std::sync::atomic::Ordering::SeqCst);
    }

    pub async fn acquire(&self, bytes: usize) {
        loop {
            let cap = self.cap_bps.load(std::sync::atomic::Ordering::SeqCst);
            if cap == 0 || bytes == 0 {
                return;
            }
            let wait = {
                let mut bucket = self.bucket.lock().await;
                let now = std::time::Instant::now();
                let elapsed = now.duration_since(bucket.last).as_secs_f64();
                bucket.last = now;
                bucket.tokens = (bucket.tokens + elapsed * cap as f64).min(cap as f64);
                if bucket.tokens >= bytes as f64 {
                    bucket.tokens -= bytes as f64;
                    return;
                }
                ((bytes as f64 - bucket.tokens) / cap as f64).clamp(0.01, 0.25)
            };
            tokio::time::sleep(std::time::Duration::from_secs_f64(wait)).await;
        }
    }
}

/// Application-wide download engine. Cloned handles share all state.
#[derive(Clone)]
pub struct Engine {
    app: AppHandle,
    records: Arc<RwLock<HashMap<String, DownloadRecord>>>,
    runtimes: Arc<StdMutex<HashMap<String, Runtime>>>,
    pub(crate) storage: Arc<Storage>,
    pub client: reqwest::Client,
    pub(crate) limiter: Arc<BandwidthLimiter>,
    /// Last status per id seen by `emit`, for desktop-notification transitions.
    notified_status: Arc<StdMutex<HashMap<String, DownloadStatus>>>,
    #[cfg(feature = "torrent")]
    pub(crate) torrent: Arc<crate::torrent::LibrqbitEngine>,
}

impl Engine {
    pub fn new(app: AppHandle) -> Result<Self, String> {
        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("Cannot resolve app data directory: {e}"))?
            .join("goget");
        std::fs::create_dir_all(&data_dir)
            .map_err(|e| format!("Cannot create app data directory: {e}"))?;
        let storage = Arc::new(Storage::open(&data_dir.join(DB_FILE))?);
        // One-time migration from the legacy whole-file registry.
        match storage.migrate_legacy_json(&data_dir.join(REGISTRY_FILE)) {
            Ok(0) => {}
            Ok(n) => eprintln!("goget: migrated {n} records from registry.json to SQLite"),
            Err(err) => eprintln!("goget: legacy registry migration failed: {err}"),
        }
        let mut records = storage
            .load_all()
            .map_err(|e| format!("Cannot load download registry: {e}"))?;
        prepare_loaded_records(&mut records);

        let client = reqwest::Client::builder()
            .user_agent(format!("GoGet/{} work-stealing downloader", env!("CARGO_PKG_VERSION")))
            .connect_timeout(std::time::Duration::from_secs(15))
            .read_timeout(std::time::Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::limited(10))
            .build()
            .map_err(|e| format!("Cannot build HTTP client: {e}"))?;

        Ok(Self {
            app,
            records: Arc::new(RwLock::new(records)),
            runtimes: Arc::new(StdMutex::new(HashMap::new())),
            notified_status: Arc::new(StdMutex::new(HashMap::new())),
            storage: storage.clone(),
            limiter: Arc::new(BandwidthLimiter::new()),
            #[cfg(feature = "torrent")]
            torrent: Arc::new(crate::torrent::LibrqbitEngine::new(data_dir.join("torrents"))),
            client,
        })
    }

    pub async fn list(&self) -> Vec<DownloadRecord> {
        let records = self.records.read().await;
        let mut values: Vec<DownloadRecord> = records.values().cloned().collect();
        values.sort_by_key(|record| std::cmp::Reverse(record.created_at));
        values
    }

    pub async fn get(&self, id: &str) -> Option<DownloadRecord> {
        self.records.read().await.get(id).cloned()
    }

    pub async fn upsert(&self, record: DownloadRecord) {
        let is_new = {
            let mut records = self.records.write().await;
            let is_new = !records.contains_key(&record.id);
            records.insert(record.id.clone(), record.clone());
            is_new
        };
        // New records (e.g. handed off by the browser bridge) must reach the
        // running UI immediately; progress events only update known rows.
        if is_new {
            let _ = self.app.emit("download-added", &record);
        }
        self.persist_record(&record).await;
    }

    pub async fn mutate<F>(&self, id: &str, f: F) -> Option<DownloadRecord>
    where
        F: FnOnce(&mut DownloadRecord),
    {
        let mut records = self.records.write().await;
        let record = records.get_mut(id)?;
        f(record);
        Some(record.clone())
    }

    /// Mutate a record and durably record the change in the registry.
    /// Use for status transitions; per-tick progress stays on `mutate`.
    pub async fn mutate_persist<F>(&self, id: &str, f: F) -> Option<DownloadRecord>
    where
        F: FnOnce(&mut DownloadRecord),
    {
        let record = self.mutate(id, f).await?;
        self.persist_record(&record).await;
        Some(record)
    }

    pub async fn forget(&self, id: &str) {
        {
            let mut records = self.records.write().await;
            records.remove(id);
        }
        if let Err(err) = self.storage.delete_record(id) {
            eprintln!("goget: registry delete failed for {id}: {err}");
        }
    }

    pub fn control(&self, id: &str) -> Option<Arc<Control>> {
        self.runtimes
            .lock()
            .unwrap()
            .get(id)
            .map(|runtime| runtime.control.clone())
    }

    pub fn track(&self, id: String, runtime: Runtime) {
        self.runtimes.lock().unwrap().insert(id, runtime);
    }

    pub fn untrack(&self, id: &str) {
        self.runtimes.lock().unwrap().remove(id);
    }

    pub fn is_running(&self, id: &str) -> bool {
        self.runtimes.lock().unwrap().contains_key(id)
    }

    pub fn notify_desktop(&self, title: &str, body: &str) {
        use tauri_plugin_notification::NotificationExt;
        let _ = self
            .app
            .notification()
            .builder()
            .title(title)
            .body(body)
            .show();
    }

    pub fn emit(&self, record: &DownloadRecord) {
        // Fire desktop notifications only on real status transitions, since
        // emit runs on every progress tick.
        let prev = self
            .notified_status
            .lock()
            .unwrap()
            .insert(record.id.clone(), record.status.clone());
        if prev.is_some() && prev.as_ref() != Some(&record.status) {
            match record.status {
                DownloadStatus::Completed => self.notify_desktop(
                    "Download complete",
                    &format!("{} finished downloading", record.file_name),
                ),
                DownloadStatus::Failed => self.notify_desktop(
                    "Download failed",
                    &record
                        .error
                        .as_deref()
                        .map(|e| format!("{}: {e}", record.file_name))
                        .unwrap_or_else(|| record.file_name.clone()),
                ),
                _ => {}
            }
        }
        let payload = ProgressPayload {
            download_id: record.id.clone(),
            total_bytes: record.total_bytes,
            downloaded_bytes: record.downloaded_bytes,
            uploaded_bytes: Some(record.uploaded_bytes),
            speed_bytes_per_sec: record.speed_bytes_per_sec,
            percentage: record.progress(),
            status: record.status.clone(),
            eta_seconds: record.eta_seconds,
            active_chunks: record.chunks.iter().filter(|c| c.claimed).count(),
            elapsed_seconds: record.elapsed_seconds,
            chunks: record.chunks.clone(),
            error: record.error.clone(),
            kind: Some(record.kind.clone()),
            seeders: record.seeders,
            leechers: record.leechers,
            availability: record.availability,
        };
        let _ = self.app.emit("download-progress", payload);
    }

    /// Durably write one record. Each call is a single-row transaction, so
    /// concurrent persists cannot truncate or clobber each other.
    pub async fn persist_record(&self, record: &DownloadRecord) {
        if let Err(err) = self.storage.upsert_record(record) {
            eprintln!("goget: registry persist failed for {}: {err}", record.id);
        }
    }

    /// Reconcile the whole in-memory map into the database. Used on app exit.
    pub async fn persist_all(&self) {
        let snapshot: Vec<DownloadRecord> = {
            let records = self.records.read().await;
            records.values().cloned().collect()
        };
        for record in &snapshot {
            self.persist_record(record).await;
        }
    }

    pub async fn persist_lock(&self, record: &DownloadRecord) {
        if let Ok(json) = serde_json::to_string_pretty(record) {
            let _ = tokio::fs::write(lock_path(&record.save_path), json).await;
        }
    }

    pub async fn remove_lock(&self, save_path: &str) {
        let _ = tokio::fs::remove_file(lock_path(save_path)).await;
    }
}

/// Reset runtime-only state on records loaded from disk. A record that was
/// mid-download when the app closed resumes as Paused, never as active.
fn prepare_loaded_records(map: &mut HashMap<String, DownloadRecord>) {
    for record in map.values_mut() {
        for chunk in record.chunks.iter_mut() {
            chunk.claimed = false;
            chunk.current = chunk.current.clamp(chunk.start, chunk.end);
        }
        if record.status.is_active() {
            record.status = DownloadStatus::Paused;
        }
        record.speed_bytes_per_sec = 0;
        record.eta_seconds = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_splits_evenly_and_covers_whole_file() {
        let chunks = plan_chunks(10 * 1024 * 1024, 4, true);
        assert_eq!(chunks.len(), 4);
        assert_eq!(chunks.first().unwrap().start, 0);
        assert_eq!(chunks.last().unwrap().end, 10 * 1024 * 1024);
        for pair in chunks.windows(2) {
            assert_eq!(pair[0].end, pair[1].start);
        }
    }

    #[test]
    fn plan_uses_single_chunk_without_ranges() {
        let chunks = plan_chunks(10 * 1024 * 1024, 16, false);
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].end, 10 * 1024 * 1024);
    }

    #[test]
    fn plan_never_creates_tiny_slices() {
        let chunks = plan_chunks(300 * 1024, 16, true);
        assert_eq!(chunks.len(), 1);
    }

    #[test]
    fn stealing_splits_an_active_chunk_at_the_midpoint() {
        let total = 8 * 1024 * 1024;
        let control = Control::new(plan_chunks(total, 2, true));
        let first = control.claim_next().unwrap();
        let second = control.claim_next().unwrap();
        assert!(control.claim_next().is_none());

        // Pretend both connections consumed 1 MiB.
        control.advance(first.id, first.current + 1024 * 1024);
        control.advance(second.id, second.current + 512 * 1024);

        let before = control.snapshot();
        let stolen = control.steal().expect("a slice should be stolen");
        let snapshot = control.snapshot();
        assert_eq!(snapshot.len(), before.len() + 1);
        assert!(snapshot.iter().any(|c| c.id == stolen.id));
        assert_eq!(stolen.current, stolen.start);
        assert!(stolen.end > stolen.start);

        // The donor is the slice that had the most remaining work (the second
        // one), and its end is trimmed to the stolen midpoint.
        let donor = snapshot
            .iter()
            .find(|c| c.id == second.id)
            .expect("donor chunk");
        assert_eq!(donor.end, stolen.start);
        assert_eq!(stolen.end, second.end);

        // Splitting never loses or duplicates bytes.
        let covered: u64 = snapshot.iter().map(|c| c.end - c.start).sum();
        assert_eq!(covered, total);

        let completed: u64 = snapshot.iter().map(|c| c.current - c.start).sum();
        assert_eq!(completed, 1024 * 1024 + 512 * 1024);
    }

    #[test]
    fn stealing_skips_ranges_at_or_below_threshold() {
        let control = Control::new(vec![Chunk {
            id: 0,
            start: 0,
            end: MIN_STEAL_BYTES,
            current: 0,
            claimed: true,
        }]);
        assert!(control.steal().is_none());
    }

    #[test]
    fn all_complete_requires_every_chunk_finished() {
        let control = Control::new(plan_chunks(4 * 1024 * 1024, 2, true));
        assert!(!control.all_complete());
        if let Some(chunk) = control.claim_next() {
            control.advance(chunk.id, chunk.end);
        }
        let remaining: Vec<_> = control
            .snapshot()
            .into_iter()
            .filter(|c| c.remaining() > 0)
            .collect();
        for chunk in remaining {
            control.advance(chunk.id, chunk.end);
        }
        assert!(control.all_complete());
    }

    #[test]
    fn derives_name_from_content_disposition() {
        let name = derive_file_name(
            "https://cdn.example.com/download?id=42",
            Some("attachment; filename=\"installer.dmg\""),
            None,
        );
        assert_eq!(name, "installer.dmg");
    }

    #[test]
    fn derives_name_from_url_path() {
        let name = derive_file_name(
            "https://releases.example.org/os/ubuntu-24.04.iso",
            None,
            None,
        );
        assert_eq!(name, "ubuntu-24.04.iso");
    }

    #[test]
    fn sanitizes_dangerous_characters() {
        let name = derive_file_name("https://x.test/", Some("attachment; filename=\"../evil.sh\""), None);
        assert!(!name.contains('/'));
        assert!(!name.starts_with('.'));
    }
}
