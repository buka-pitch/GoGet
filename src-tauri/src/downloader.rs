use crate::state::{derive_file_name, now_ms, Chunk, DownloadRecord, DownloadStatus, ProbeInfo};
use std::path::Path;
use url::Url;

pub fn validate_url(raw: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw.trim()).map_err(|_| "That does not look like a valid URL.".to_string())?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        other => Err(format!("Unsupported scheme '{other}'. Use http or https.")),
    }
}

fn header_str<'a>(headers: &'a reqwest::header::HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}

fn parse_content_length(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    headers
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok())
        .filter(|v| *v > 0)
}

fn ranges_supported(headers: &reqwest::header::HeaderMap) -> bool {
    header_str(headers, "accept-ranges")
        .map(|v| v.to_ascii_lowercase().contains("bytes"))
        .unwrap_or(false)
}

/// Probe a remote resource using a ranged GET.
///
/// A `HEAD` request is cheap, but plenty of CDNs lie or omit `Content-Length`
/// and `Accept-Ranges`. Falling back to `GET bytes=0-0` gives us the real story
/// and costs a single byte of transfer.
pub async fn probe(
    client: &reqwest::Client,
    raw_url: &str,
) -> Result<(ProbeInfo, Option<reqwest::header::HeaderMap>), String> {
    probe_with_headers(client, raw_url, &reqwest::header::HeaderMap::new()).await
}

/// Same probe, with extra headers (used by the handoff bridge to forward the
/// browser's cookies for authenticated URLs).
pub async fn probe_with_headers(
    client: &reqwest::Client,
    raw_url: &str,
    extra_headers: &reqwest::header::HeaderMap,
) -> Result<(ProbeInfo, Option<reqwest::header::HeaderMap>), String> {
    let url = validate_url(raw_url)?;

    let head = client
        .head(url.clone())
        .headers(extra_headers.clone())
        .send()
        .await;
    let mut fallback_headers = None;

    let (final_url, mut total, mut ranges, mut content_type, mut disposition) = match head {
        Ok(response) if response.status().is_success() => {
            let final_url = response.url().clone();
            let headers = response.headers();
            let total = parse_content_length(headers);
            let ranges = ranges_supported(headers);
            let content_type = header_str(headers, "content-type").map(str::to_string);
            let disposition = header_str(headers, "content-disposition").map(str::to_string);
            (final_url, total, ranges, content_type, disposition)
        }
        _ => (url.clone(), None, false, None, None),
    };

    if total.unwrap_or(0) == 0 || !ranges {
        let ranged = client
            .get(final_url.clone())
            .headers(extra_headers.clone())
            .header(reqwest::header::RANGE, "bytes=0-0")
            .send()
            .await
            .map_err(|e| format!("Could not reach the server: {e}"))?;

        let status = ranged.status();
        if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
            return Err("The server rejected the range request for this file.".into());
        }
        if !status.is_success() {
            return Err(format!(
                "Server responded with HTTP {} while probing the file.",
                status.as_u16()
            ));
        }

        let headers = ranged.headers().clone();
        if let Some(range) = header_str(&headers, "content-range") {
            // content-range: bytes 0-0/123456789
            if let Some(slash) = range.rsplit('/').next() {
                if let Ok(parsed) = slash.trim().parse::<u64>() {
                    total = Some(parsed);
                }
            }
        }
        if total.is_none() {
            total = parse_content_length(&headers);
        }
        ranges = status == reqwest::StatusCode::PARTIAL_CONTENT || ranges_supported(&headers);
        content_type = content_type.or_else(|| header_str(&headers, "content-type").map(str::to_string));
        disposition = disposition.or_else(|| header_str(&headers, "content-disposition").map(str::to_string));
        fallback_headers = Some(headers);
    }

    let total = total.ok_or_else(|| {
        "The server did not report a Content-Length, so GoGet cannot safely resume this download.".to_string()
    })?;

    let file_name = derive_file_name(final_url.as_str(), disposition.as_deref(), content_type.as_deref());
    let host = final_url.host_str().unwrap_or("unknown").to_string();

    Ok((
        ProbeInfo {
            url: raw_url.to_string(),
            final_url: final_url.to_string(),
            file_name,
            host,
            total_bytes: total,
            supports_ranges: ranges,
            content_type,
        },
        fallback_headers,
    ))
}

/// Pre-allocate the destination file so parallel workers can write at any offset.
pub async fn preallocate(path: &Path, total: u64) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Cannot create destination folder: {e}"))?;
    }
    let file = tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(path)
        .await
        .map_err(|e| format!("Cannot open destination file: {e}"))?;
    file.set_len(total)
        .await
        .map_err(|e| format!("Cannot pre-allocate {} bytes on disk: {e}", total))
}

pub fn build_record(
    probe: &ProbeInfo,
    save_path: String,
    threads: usize,
    chunks: Vec<Chunk>,
) -> DownloadRecord {
    DownloadRecord {
        id: uuid::Uuid::new_v4().to_string(),
        kind: crate::state::DownloadKind::Http,
        info_hash: None,
        seeders: None,
        leechers: None,
        availability: None,
        url: probe.url.clone(),
        save_path,
        file_name: probe.file_name.clone(),
        host: probe.host.clone(),
        total_bytes: probe.total_bytes,
        downloaded_bytes: 0,
        uploaded_bytes: 0,
        status: DownloadStatus::Queued,
        threads,
        supports_ranges: probe.supports_ranges,
        speed_bytes_per_sec: 0,
        eta_seconds: None,
        chunks,
        content_type: probe.content_type.clone(),
        created_at: now_ms(),
        completed_at: None,
        elapsed_seconds: 0,
        attempts: 0,
        error: None,
        via_bridge: false,
    }
}
