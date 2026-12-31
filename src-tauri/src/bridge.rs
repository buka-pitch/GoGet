//! Local handoff bridge: a small HTTP listener on 127.0.0.1 that lets the
//! GoGet browser extension hand downloads to the running app. Entirely
//! additive: existing Tauri commands and the download engine are untouched.
//!
//! Endpoints:
//!   GET  /api/v1/ping        liveness probe
//!   POST /api/v1/add         {url, filename?, cookies?: [{name, value}...]}
//! Both (except ping) require the X-GoGet-Token header to match the token the
//! app persists at <app-data-dir>/goget/bridge-token.

use crate::commands;
use crate::state::Engine;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::PathBuf;
use tauri::Manager;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::net::TcpStream;
use tokio::time::{timeout, Duration};

const DEFAULT_PORT: u16 = 7497;
const MAX_BODY_BYTES: usize = 1024 * 1024;
const IO_TIMEOUT: Duration = Duration::from_secs(10);

/// Whether the handoff bridge listener came up (bind succeeded).
pub static LISTENING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn spawn(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Err(err) = serve(app).await {
            eprintln!("goget bridge disabled: {err}");
        }
    });
}

fn port() -> u16 {
    std::env::var("GOGET_BRIDGE_PORT")
        .ok()
        .and_then(|value| value.trim().parse().ok())
        .unwrap_or(DEFAULT_PORT)
}

fn token_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("cannot resolve app data directory: {e}"))?
        .join("goget");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("cannot create app data directory: {e}"))?;
    Ok(dir.join("bridge-token"))
}

pub(crate) fn load_or_create_token(app: &tauri::AppHandle) -> Result<String, String> {
    let path = token_path(app)?;
    if let Ok(contents) = std::fs::read_to_string(&path) {
        let token = contents.trim().to_string();
        if !token.is_empty() {
            return Ok(token);
        }
    }
    let token = uuid::Uuid::new_v4().to_string();
    std::fs::write(&path, &token)
        .map_err(|e| format!("cannot write bridge token file {}: {e}", path.display()))?;
    Ok(token)
}

async fn serve(app: tauri::AppHandle) -> Result<(), String> {
    let token = load_or_create_token(&app)?;
    let addr = SocketAddr::from(([127, 0, 0, 1], port()));
    let listener = TcpListener::bind(addr)
        .await
        .map_err(|e| format!("cannot bind handoff bridge on {addr}: {e}"))?;
    LISTENING.store(true, std::sync::atomic::Ordering::SeqCst);
    eprintln!("goget bridge: listening on http://{addr} (token in {})", token_path(&app)?.display());

    loop {
        let (stream, _) = match listener.accept().await {
            Ok(accepted) => accepted,
            Err(err) => {
                eprintln!("goget bridge: accept failed: {err}");
                continue;
            }
        };
        let app = app.clone();
        let token = token.clone();
        tauri::async_runtime::spawn(async move {
            let mut stream = stream;
            if let Err(err) = handle_connection(&mut stream, app, token).await {
                eprintln!("goget bridge: {err}");
            }
        });
    }
}

struct Request {
    method: String,
    path: String,
    token: Option<String>,
    body: Vec<u8>,
}

async fn handle_connection(
    stream: &mut TcpStream,
    app: tauri::AppHandle,
    token: String,
) -> Result<(), String> {
    let request = match read_request(stream).await {
        Ok(Some(request)) => request,
        Ok(None) => return Ok(()),
        Err(err) => {
            respond(stream, 400, "Bad Request", &json!({"ok": false, "error": err}))
                .await?;
            return Ok(());
        }
    };

    if request.method == "OPTIONS" {
        respond_options(stream).await?;
        return Ok(());
    }

    match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/api/v1/ping") => {
            let body = json!({"ok": true, "app": "goget", "version": env!("CARGO_PKG_VERSION")});
            respond(stream, 200, "OK", &body).await
        }
        ("POST", "/api/v1/add") => {
            if !request_authorized(&request, &token) {
                return respond(
                    stream,
                    401,
                    "Unauthorized",
                    &json!({"ok": false, "error": "Missing or invalid GoGet token."}),
                )
                .await;
            }
            handle_add(stream, app, &request).await
        }
        _ => {
            respond(
                stream,
                404,
                "Not Found",
                &json!({"ok": false, "error": "Unknown endpoint."}),
            )
            .await
        }
    }?;
    Ok(())
}

async fn respond_options(stream: &mut TcpStream) -> Result<(), String> {
    // CORS is not required for the extension (its host_permissions bypass it),
    // but permissive headers keep the endpoints testable from web pages.
    write_response(
        stream,
        204,
        "No Content",
        "Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Access-Control-Allow-Headers: Content-Type, X-GoGet-Token, Authorization\r\n",
        "",
        b"",
    )
    .await
}

fn request_authorized(request: &Request, token: &str) -> bool {
    let supplied = request
        .token
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    match supplied {
        Some(value) => value == token,
        None => false,
    }
}

async fn handle_add(
    stream: &mut TcpStream,
    app: tauri::AppHandle,
    request: &Request,
) -> Result<(), String> {
    let payload: Value = match serde_json::from_slice(&request.body) {
        Ok(value) => value,
        Err(err) => {
            return respond(
                stream,
                400,
                "Bad Request",
                &json!({"ok": false, "error": format!("Invalid JSON body: {err}")}),
            )
            .await;
        }
    };

    let url = payload
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return respond(
            stream,
            400,
            "Bad Request",
            &json!({"ok": false, "error": "url must be an http(s) URL."}),
        )
        .await;
    }

    let filename = payload
        .get("filename")
        .and_then(Value::as_str)
        .map(str::to_string);
    let cookie_header = cookie_header_from(&payload);

    // Clone the engine out of state before awaiting so the borrow ends here.
    let engine = app.state::<Engine>().inner().clone();
    match commands::add_from_bridge(engine, url, filename, cookie_header).await {
        Ok(record) => {
            respond(
                stream,
                202,
                "Accepted",
                &json!({"ok": true, "id": record.id, "fileName": record.file_name}),
            )
            .await
        }
        Err(err) => {
            respond(
                stream,
                502,
                "Bad Gateway",
                &json!({"ok": false, "error": err}),
            )
            .await
        }
    }
}

fn cookie_header_from(payload: &Value) -> Option<String> {
    let cookies = payload.get("cookies")?.as_array()?;
    let pairs: Vec<String> = cookies
        .iter()
        .filter_map(|cookie| {
            let name = cookie.get("name")?.as_str()?.trim();
            let value = cookie.get("value")?.as_str()?;
            if name.is_empty() || name.contains([';', '=', ' ', ',']) {
                return None;
            }
            Some(format!("{name}={value}"))
        })
        .collect();
    if pairs.is_empty() {
        None
    } else {
        Some(pairs.join("; "))
    }
}

async fn read_request(stream: &mut TcpStream) -> Result<Option<Request>, String> {
    let mut buffer: Vec<u8> = Vec::with_capacity(1024);
    let mut chunk = [0u8; 4096];

    // Read until the end of the headers.
    let header_end;
    loop {
        if let Some(position) = find_subslice(&buffer, b"\r\n\r\n") {
            header_end = position;
            break;
        }
        if buffer.len() > 64 * 1024 {
            return Err("Request headers too large.".to_string());
        }
        let read = timeout(IO_TIMEOUT, stream.read(&mut chunk))
            .await
            .map_err(|_| "Timed out waiting for request.".to_string())?
            .map_err(|e| format!("read failed: {e}"))?;
        if read == 0 {
            if buffer.is_empty() {
                return Ok(None); // Client closed without sending anything.
            }
            return Err("Connection closed mid-request.".to_string());
        }
        buffer.extend_from_slice(&chunk[..read]);
    }

    let head = String::from_utf8_lossy(&buffer[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_uppercase();
    let path = parts.next().unwrap_or("/").to_string();
    if method.is_empty() {
        return Err("Malformed request line.".to_string());
    }

    let mut content_length = 0usize;
    let mut token = None;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        let name = name.trim().to_ascii_lowercase();
        let value = value.trim();
        match name.as_str() {
            "content-length" => {
                content_length = value.parse().map_err(|_| "Invalid Content-Length.")?;
            }
            "x-goget-token" => token = Some(value.to_string()),
            "authorization" if token.is_none() => {
                token = value.strip_prefix("Bearer ").map(str::to_string);
            }
            _ => {}
        }
    }

    if content_length > MAX_BODY_BYTES {
        return Err("Request body too large.".to_string());
    }

    let mut body = buffer[header_end + 4..].to_vec();
    while body.len() < content_length {
        let read = timeout(IO_TIMEOUT, stream.read(&mut chunk))
            .await
            .map_err(|_| "Timed out waiting for request body.".to_string())?
            .map_err(|e| format!("read failed: {e}"))?;
        if read == 0 {
            return Err("Connection closed mid-body.".to_string());
        }
        body.extend_from_slice(&chunk[..read]);
    }
    body.truncate(content_length);

    Ok(Some(Request {
        method,
        path,
        token,
        body,
    }))
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

async fn respond(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    body: &Value,
) -> Result<(), String> {
    let payload = serde_json::to_vec(body).unwrap_or_else(|_| b"{\"ok\":false}".to_vec());
    let cors = "Access-Control-Allow-Origin: *\r\n\
                Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
                Access-Control-Allow-Headers: Content-Type, X-GoGet-Token, Authorization\r\n";
    write_response(stream, status, reason, cors, "application/json", &payload).await
}

async fn write_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    extra_headers: &str,
    content_type: &str,
    body: &[u8],
) -> Result<(), String> {
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {}\r\n\
         {extra_headers}\
         Connection: close\r\n\
         \r\n",
        body.len()
    );
    let mut bytes = response.into_bytes();
    bytes.extend_from_slice(body);
    timeout(IO_TIMEOUT, stream.write_all(&bytes))
        .await
        .map_err(|_| "Timed out writing response.".to_string())?
        .map_err(|e| format!("write failed: {e}"))?;
    let _ = stream.flush().await;
    Ok(())
}
