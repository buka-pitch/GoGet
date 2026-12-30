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
}

#[cfg(feature = "torrent")]
impl LibrqbitEngine {
    pub(crate) fn new(output: std::path::PathBuf) -> Self {
        Self { output, session: tokio::sync::OnceCell::new() }
    }
}

#[cfg(feature = "torrent")]
impl TorrentEngine for LibrqbitEngine {
    fn session(&self) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<std::sync::Arc<librqbit::Session>, String>> + Send + '_>> {
        Box::pin(async move {
            self.session.get_or_try_init(|| async {
                librqbit::Session::new(self.output.clone()).await.map_err(|e| format!("Cannot start torrent session: {e}"))
            }).await.cloned()
        })
    }
}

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
