use crate::state::Chunk;

/// Stable protocol boundary used by the download engine.
#[cfg(feature = "torrent")]
pub(crate) trait TorrentEngine: Send + Sync {
    fn session(&self) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<std::sync::Arc<librqbit::Session>, String>> + Send + '_>>;
}

/// One lazily-created librqbit session. Constructing this value opens no
/// listener or DHT socket; the Session is created on the first torrent call.
#[cfg(feature = "torrent")]
pub(crate) struct LibrqbitEngine {
    output: std::path::PathBuf,
    session: tokio::sync::OnceCell<std::sync::Arc<librqbit::Session>>,
    handles: std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<librqbit::ManagedTorrent>>>,
    limits: std::sync::Mutex<(Option<std::num::NonZeroU32>, Option<std::num::NonZeroU32>)>,
}

#[cfg(feature = "torrent")]
impl LibrqbitEngine {
    pub(crate) fn existing_session(&self) -> Option<std::sync::Arc<librqbit::Session>> { self.session.get().cloned() }
    pub(crate) fn set_limits(&self, download_bps: Option<u32>, upload_bps: Option<u32>) {
        let limits = (download_bps.and_then(std::num::NonZeroU32::new), upload_bps.and_then(std::num::NonZeroU32::new));
        *self.limits.lock().unwrap() = limits;
        if let Some(session) = self.existing_session() {
            session.ratelimits.set_download_bps(limits.0);
            session.ratelimits.set_upload_bps(limits.1);
        }
    }
    pub(crate) async fn restore_handles(&self) -> Result<(), String> {
        let session = self.session().await?;
        let restored = session.with_torrents(|items| items.map(|(_, handle)| (handle.info_hash().as_string(), handle.clone())).collect::<Vec<_>>());
        let mut handles = self.handles.lock().unwrap();
        for (hash, handle) in restored { handles.insert(hash, handle); }
        Ok(())
    }

    pub(crate) fn new(output: std::path::PathBuf) -> Self {
        Self { output, session: tokio::sync::OnceCell::new(), handles: std::sync::Mutex::new(std::collections::HashMap::new()), limits: std::sync::Mutex::new((None, None)) }
    }
}

#[cfg(feature = "torrent")]
impl TorrentEngine for LibrqbitEngine {
    fn session(&self) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<std::sync::Arc<librqbit::Session>, String>> + Send + '_>> {
        Box::pin(async move {
            self.session.get_or_try_init(|| async {
                std::fs::create_dir_all(&self.output).map_err(|e| format!("Cannot create torrent session directory: {e}"))?;
                let mut options = librqbit::SessionOptions::default();
                let limits = *self.limits.lock().unwrap();
                options.ratelimits = librqbit::limits::LimitsConfig { download_bps: limits.0, upload_bps: limits.1 };
                options.persistence = Some(librqbit::SessionPersistenceConfig::Json { folder: Some(self.output.join("session")) });
                librqbit::Session::new_with_opts(self.output.clone(), options).await.map_err(|e| format!("Cannot start torrent session: {e}"))
            }).await.cloned()
        })
    }
}

#[cfg(feature = "torrent")]
impl LibrqbitEngine {
    pub(crate) async fn add(&self, source: TorrentSource, output: &std::path::Path) -> Result<(std::sync::Arc<librqbit::ManagedTorrent>, bool), String> {
        let session = self.session().await?;
        let add = match source {
            TorrentSource::Magnet(uri) => librqbit::AddTorrent::from_url(uri),
            TorrentSource::Bytes(bytes) => librqbit::AddTorrent::from_bytes(bytes),
        };
        let opts = librqbit::AddTorrentOptions { output_folder: Some(output.to_string_lossy().to_string()), overwrite: true, ..Default::default() };
        let response = session.add_torrent(add, Some(opts)).await.map_err(|e| format!("Torrent error: {e:#}"))?;
        let duplicate = matches!(&response, librqbit::AddTorrentResponse::AlreadyManaged(..));
        let handle = response.into_handle().ok_or_else(|| "Torrent metadata was not resolved".to_string())?;
        let hash = handle.info_hash().as_string();
        self.handles.lock().unwrap().insert(hash, handle.clone());
        Ok((handle, duplicate))
    }

    pub(crate) fn handle(&self, hash: &str) -> Option<std::sync::Arc<librqbit::ManagedTorrent>> {
        self.handles.lock().unwrap().get(hash).cloned()
    }

    pub(crate) async fn pause(&self, hash: &str) -> Result<(), String> {
        let session = self.session().await?;
        let handle = self.handle(hash).ok_or_else(|| "Torrent session not found".to_string())?;
        session.pause(&handle).await.map_err(|e| format!("Torrent error: {e:#}"))
    }

    pub(crate) async fn resume(&self, hash: &str) -> Result<(), String> {
        let session = self.session().await?;
        let handle = self.handle(hash).ok_or_else(|| "Torrent session not found".to_string())?;
        session.unpause(&handle).await.map_err(|e| format!("Torrent error: {e:#}"))
    }

    pub(crate) async fn remove(&self, hash: &str, delete_files: bool) -> Result<(), String> {
        let session = self.session().await?;
        if let Some(handle) = self.handle(hash) {
            session.delete(handle.id().into(), delete_files).await.map_err(|e| format!("Torrent error: {e:#}"))?;
        }
        self.handles.lock().unwrap().remove(hash);
        Ok(())
    }
}

#[cfg(feature = "torrent")]
pub(crate) enum TorrentSource { Magnet(String), Bytes(Vec<u8>) }

/// Map a torrent's piece bitfield into the byte-range shape used by GoGet's
/// existing chunk grid. Piece IDs are their permanent indices.
pub fn pieces_to_chunks(total: u64, piece_length: u64, completed: &[bool]) -> Vec<Chunk> {
    if total == 0 || piece_length == 0 { return Vec::new(); }
    let count = total.div_ceil(piece_length) as usize;
    (0..count).map(|id| {
        let start = id as u64 * piece_length;
        let end = total.min(start.saturating_add(piece_length));
        Chunk { id, start, end, current: if completed.get(id).copied().unwrap_or(false) { end } else { start }, claimed: false }
    }).collect()
}

pub fn progress_chunks(total: u64, piece_length: u64, downloaded: u64) -> Vec<Chunk> {
    if total == 0 || piece_length == 0 { return Vec::new(); }
    let count = total.div_ceil(piece_length) as usize;
    let complete = (downloaded.min(total) / piece_length) as usize;
    let mut chunks = pieces_to_chunks(total, piece_length, &vec![true; complete.min(count)]);
    if let Some(c) = chunks.get_mut(complete.min(count.saturating_sub(1))) {
        if complete < count { c.current = c.start + (downloaded.min(total) - complete as u64 * piece_length).min(c.end - c.start); }
    }
    chunks
}

/// Fetch a torrent's real have-piece bitfield through librqbit's API.
/// Returns (completed per piece index, total pieces), or None when the
/// torrent is initializing/paused (metadata or tracker state not ready).
#[cfg(feature = "torrent")]
pub(crate) fn have_pieces(session: &std::sync::Arc<librqbit::Session>, hash: &str) -> Option<(Vec<bool>, u32)> {
    let id = librqbit::api::TorrentIdOrHash::parse(hash).ok()?;
    let api = librqbit::Api::new(session.clone(), None);
    let (bitfield, total_pieces) = api.api_dump_haves(id).ok()?;
    let completed = (0..total_pieces as usize)
        .map(|i| bitfield.get(i).map(|bit| *bit).unwrap_or(false))
        .collect();
    Some((completed, total_pieces))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn piece_mapping_covers_total_and_keeps_ids_stable() {
        let a = pieces_to_chunks(23, 8, &[true, false, true]);
        let b = pieces_to_chunks(23, 8, &[false, true, false]);
        assert_eq!(a.iter().map(|c| c.end - c.start).sum::<u64>(), 23);
        assert_eq!(a.iter().map(|c| c.id).collect::<Vec<_>>(), b.iter().map(|c| c.id).collect::<Vec<_>>());
        assert_eq!(a.iter().map(|c| (c.start, c.end)).collect::<Vec<_>>(), vec![(0, 8), (8, 16), (16, 23)]);
    }
}
