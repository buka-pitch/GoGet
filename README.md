# GoGet

A next-generation desktop download manager built with **Tauri v2**, **Rust**, and **React + TypeScript**.

GoGet replaces the fragile single-stream download experience of browsers with a work-stealing,
multi-connection engine that saturates available bandwidth and survives network drops, sleep, and
reboots — and it doubles as a BitTorrent client.

| Dark | Light |
| --- | --- |
| ![GoGet dark theme - network overview, live chunk maps, and the docked detail pane](docs/screenshots/goget-dark.png) | ![GoGet light theme - network overview, live chunk maps, and the docked detail pane](docs/screenshots/goget-light.png) |

---

## Why GoGet exists

Browsers lock a download into one sequential TCP stream. On a 300 Mbit connection a single stream
often tops out at a fraction of the available bandwidth, and any interruption can force a restart
from 0%.

GoGet treats an HTTP download as a **fluid byte-space**:

1. A `HEAD`/ranged-`GET` probe discovers the real size and whether the server honors
   `Accept-Ranges: bytes`.
2. The file is pre-allocated on disk with `set_len`, then split into parallel slices.
3. A pool of `tokio` workers streams each slice with its own HTTP range request.
4. When a worker runs dry, it **steals the upper half of the largest in-flight slice**, so no
   connection ever idles behind a slow one.
5. Every byte pointer is checkpointed to a sidecar `<file>.lock`, so resume continues from the exact
   offset - never from zero.

---

## Feature tour

| Pillar | Implementation |
| --- | --- |
| Blazing speed | 4-32 parallel range requests; dynamic work-stealing rebalances work mid-flight |
| Bulletproof resilience | Exponential backoff (2s, 4s, 8s... up to 30s), 8 retries, resume from byte pointer |
| Crash safety | SQLite library + per-file `.lock` chunk maps, checkpointed every ~2s |
| Live telemetry | 400ms Tauri events with per-chunk progress, EMA speed, ETA, active connection count |
| BitTorrent | Magnet URIs and `.torrent` files, DHT, per-file selection, recheck, seeding, session resume |
| Browser interception | WebExtension hands browser downloads to GoGet over an authenticated local bridge |
| Desktop integration | System tray (close-to-tray, bulk pause/resume) and OS notifications |
| Graceful degradation | Servers without range support still download, on a single managed stream |

### BitTorrent engine

Behind the `torrent` cargo feature, GoGet embeds [librqbit](https://github.com/ikatson/librqbit)
(the `rqbit` crate) as a full torrent client:

- **Add by magnet URI** (with DHT metadata resolution and a "Resolving metadata…" state) or by
  `.torrent` file (file picker or drag-and-drop onto the window).
- **Per-file selection** — choose which files inside a multi-file torrent to download; unselected
  file priorities are set to skip.
- **Force recheck** and integrity verification per torrent.
- **Global rate limits** for torrent download and upload bandwidth.
- **DHT status** (node count) surfaced in the UI.
- **Session persistence** — torrent state lives under `<app-data>/goget/torrents/`, so partially
  downloaded torrents resume across restarts, including seeding progress.
- **Multi-file torrents** keep their internal directory structure under the save path, so a torrent
  named *Big Buck Bunny* unpacks into its own folder instead of scattering files into `Downloads`.

### Browser interception extension

The WebExtension in [`extension/`](extension/) watches `downloads.onCreated` in your browser, POSTs
the URL (plus cookies and referrer when permitted) to GoGet over a local authenticated bridge at
`http://127.0.0.1:7497`, and cancels the browser's copy only after GoGet acknowledges. If GoGet
isn't running, the browser download continues untouched. Intercepted downloads are marked with a
`BROWSER` badge and trigger a "new download" desktop notification. See
[`extension/README.md`](extension/README.md) for the protocol and build instructions.

### Desktop integration

- **System tray** — closing the window hides GoGet to the tray; left-clicking the tray icon toggles
  the window, and the tray menu offers Show GoGet, Pause all, Resume all, and Quit. Downloads keep
  running while hidden.
- **Notifications** — desktop notifications fire when a download completes, fails, or is intercepted
  from the browser.

---

## Architecture

```
goget/
├── index.html
├── package.json
├── vite.config.ts
├── extension/                  # Browser integration extension (Manifest V3)
│   ├── background.js           # downloads.onCreated interception + bridge POST
│   ├── popup.js / options.js   # Bridge URL, token, per-site rules
│   └── manifest.json
├── src/                        # React + TypeScript frontend
│   ├── main.tsx
│   ├── App.tsx                 # Dashboard shell, filters, pagination, auto-queueing
│   ├── App.css                 # Design system (dark, glass, animated)
│   ├── types.ts                # Shared IPC contract
│   ├── hooks/
│   │   ├── useEngine.ts        # Command calls + `download-progress` subscription
│   │   ├── useAppearance.ts    # System/dark/light theme
│   │   └── ...                 # Network activity, telemetry tick, persistent state
│   ├── lib/
│   │   ├── client.ts           # Tauri IPC client / preview fallback switch
│   │   ├── mockClient.ts       # Simulated engine for browser-only preview
│   │   ├── columns.ts          # Column visibility persistence
│   │   └── format.ts           # Byte/speed/duration formatters
│   └── components/
│       ├── NetworkHeader.tsx   # Live network graph + aggregate stats
│       ├── DownloadRow.tsx     # Table row with per-chunk map and badges
│       ├── ChunkNodeMap.tsx    # Per-slice visualisation of the byte-space
│       ├── DetailPane.tsx      # Side detail view (files, peers, integrity)
│       ├── AddDialog.tsx       # URL / magnet / .torrent picker
│       ├── ImportDialog.tsx    # Bulk URL import
│       ├── SettingsDialog.tsx  # Folder, connections, concurrency, speed cap
│       ├── ContextMenu.tsx / Toolbar.tsx / StatusBar.tsx / Sparkline.tsx / ...
└── src-tauri/                  # Rust backend
    ├── Cargo.toml              # `torrent` feature flag (librqbit)
    ├── tauri.conf.json
    ├── capabilities/default.json
    └── src/
        ├── main.rs             # Thin binary entry
        ├── lib.rs              # Tauri builder, menus, tray, notifications
        ├── state.rs            # Engine, chunk planning, Control, limiter, event fan-out
        ├── downloader.rs       # Probing, range detection, pre-allocation
        ├── worker.rs           # Async pool, streaming, backoff, work-stealing
        ├── storage.rs          # SQLite persistence + legacy JSON migration
        ├── bridge.rs           # Local HTTP bridge for the browser extension
        ├── torrent.rs          # librqbit session wrapper (feature-gated)
        └── commands.rs         # #[tauri::command] handlers
```

### Rust module responsibilities

- **`state.rs`** - `DownloadRecord`, `Chunk` boundaries, `Control`
  (per-session atomics + mutex-guarded chunk map with `claim_next`, `steal`, `advance`, `release`),
  and `Engine` (the app-wide registry, HTTP client, bandwidth limiter, and desktop-notification
  fan-out). `plan_chunks` decides the initial split; `Control::steal` implements the work-stealing
  split at the midpoint of the largest active slice.
- **`downloader.rs`** - Probing is deliberately pessimistic: it issues a `HEAD` first, then a
  one-byte ranged `GET` when `Content-Length` or `Accept-Ranges` is missing, because many CDNs omit
  or misreport both. Also resolves the filename (Content-Disposition / URL / content-type) and
  pre-allocates the destination file.
- **`worker.rs`** - Each worker loops: claim an unclaimed slice, else steal; open a ranged stream;
  write at absolute offsets; checkpoint the pointer after every write; on failure retry from the
  current pointer with exponential backoff. Non-range servers get a single stream that discards
  already-held bytes after a reconnect.
- **`storage.rs`** - SQLite (`goget.sqlite3`) is the source of truth for the library and settings.
  A legacy `registry.json` is imported and renamed to `registry.json.migrated` on first run.
- **`bridge.rs`** - Authenticated JSON endpoint on `127.0.0.1:7497` used by the extension; the
  shared token lives at `<app-data>/goget/bridge-token`.
- **`torrent.rs`** - Wraps a librqbit session: add magnet/bytes, per-file priorities, recheck,
  rate limits, DHT status, and JSON session persistence for resume.
- **`commands.rs`** - Exposes the IPC surface; a ~400ms telemetry loop samples byte progress,
  computes EMA speed/ETA, updates the registry, emits `download-progress`, and checkpoints the
  `.lock` file every 5 ticks.

### Dynamic work-stealing in detail

```text
Worker A: [==============================]  <- slow link
Worker B: [===========|=====]               <- fast link, finishes its slice
Worker B: steals upper half of A's slice
Worker A: [=======]
Worker B:            [=======]              <- both now busy
```

A slice is stealable only when its remaining range exceeds `MIN_STEAL_BYTES` (1 MiB), and the total
chunk count is capped at `MAX_CHUNKS` (128) so the map cannot explode.

---

## IPC contract

### Commands (`invoke`)

| Command | Arguments | Returns |
| --- | --- | --- |
| `start_download` | `url`, `savePath`, `threads` | `DownloadRecord` |
| `probe_url` | `url` | `ProbeInfo` |
| `add_torrent` *(torrent)* | `source`, `torrentBytes?`, `savePath` | `DownloadRecord` |
| `get_torrent_details` *(torrent)* | `id` | `TorrentDetails` (files, peers, counters) |
| `set_torrent_files` *(torrent)* | `id`, `fileIndices` | `void` |
| `force_recheck_torrent` *(torrent)* | `id` | `void` |
| `set_global_torrent_limits` *(torrent)* | `downloadBps?`, `uploadBps?` | `void` |
| `get_dht_status` *(torrent)* | - | `DhtStatus` |
| `read_torrent_file` *(torrent)* | `path` | `number[]` |
| `pause_download` | `id` | `DownloadRecord` |
| `resume_download` | `id` | `DownloadRecord` |
| `cancel_download` | `id` | `DownloadRecord` |
| `remove_download` | `id` | `void` |
| `remove_download_with_data` | `id` | `void` |
| `get_downloads` | - | `DownloadRecord[]` |
| `get_engine_stats` | - | aggregate counters |
| `get_settings` / `set_setting` | `key`, `value` | map / `void` |
| `set_http_limit` | `capBps` | `void` |
| `bridge_status` | - | `boolean` |
| `download_file_exists` | `path` | `boolean` |
| `open_download_folder` / `open_download_file` | `id` | `void` |
| `default_download_dir` | - | `string` |

Note: Tauri v2 maps camelCase JS arguments to snake_case Rust parameters automatically, so
`savePath` on the frontend binds to `save_path` in Rust.

### Events (`listen("download-progress")`)

```json
{
  "downloadId": "8f2c...",
  "totalBytes": 5368709120,
  "downloadedBytes": 2147483648,
  "uploadedBytes": 0,
  "speedBytesPerSec": 142606336,
  "percentage": 40.0,
  "status": "downloading",
  "etaSeconds": 22,
  "activeChunks": 16,
  "elapsedSeconds": 63,
  "chunks": [{ "id": 0, "start": 0, "end": 335544320, "current": 201326592 }],
  "kind": "http",
  "seeders": null,
  "leechers": null,
  "availability": null,
  "error": null
}
```

The menu bar and tray emit `goget://menu` events with the item id (e.g. `new`, `pause-all`,
`category:failed`, `density:compact`), which the frontend translates into actions.

---

## Getting started

### Prerequisites

- Node.js 20+
- Rust stable (1.77+)
- Tauri v2 system dependencies:
  - Debian/Ubuntu: `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev libsoup-3.0-dev build-essential`
  - macOS: Xcode Command Line Tools
  - Windows: WebView2 (preinstalled on Win 11)

### Run the desktop app

```bash
npm install
npm run tauri dev
```

With torrent support (compile-time feature):

```bash
npm run tauri dev -- --features torrent
```

### Run the UI only (browser preview)

```bash
npm run dev
```

Without the Tauri host the app auto-detects the missing IPC bridge and mounts a **simulated engine**,
so the dashboard, chunk maps, speed graphs, pause/resume, and filters remain fully interactive. The
header shows a "Preview mode" chip and the footer states the Rust engine is not attached.

### Build a release bundle

```bash
npm run tauri build                      # HTTP engine only
npm run tauri build -- --features torrent   # with BitTorrent support
```

The binary lands at `src-tauri/target/release/goget`; platform bundles (deb/rpm/AppImage/MSI/dmg)
are written to `src-tauri/target/release/bundle/`.

### Tests and checks

```bash
# Rust unit + integration tests (chunk planning, work-stealing, storage, engine lifecycle)
cd src-tauri && cargo test

# Frontend typecheck + production build
npm run build
```

---

## State persistence

Two layers keep downloads durable:

1. **SQLite library** (`<app-data>/goget/goget.sqlite3`) — every download record (including chunk
   maps, torrent metadata, and per-download settings) lives in SQLite, written in single-row
   transactions so concurrent persists can never clobber each other. User preferences from the
   Settings dialog are stored in the same database. On startup, records left in an active state are
   downgraded to `paused`, so the UI never shows a download that is silently not running.
2. **`<destination>.lock` sidecars** — HTTP downloads additionally checkpoint their chunk pointers
   beside the output file. `.lock` files are deleted automatically on successful completion.
3. **Torrent sessions** — librqbit persists session state under `<app-data>/goget/torrents/`,
   restoring partial pieces and seeding state across restarts.

A legacy `registry.json` is migrated into SQLite automatically on first launch and renamed to
`registry.json.migrated`.

---

## Design notes

- **Dark, low-chrome UI** with an ambient gradient, glass panels, and a cyan-to-violet accent that
  encodes the brand's speed theme; system/light/dark appearance switching.
- **Network graph header** shows aggregate live throughput; per-download sparklines track the last
  ~36 seconds of activity.
- **Per-chunk map** renders the byte-space as colored segments so users can literally watch
  connections fan out and get stolen mid-flight.
- **Detail pane** sits alongside the list (not a popup) and can be hidden; it hosts torrent file
  trees, peer info, and integrity actions.
- **Status pills** are semantic and animated: downloading pulses, retrying blinks faster, completed
  turns mint green.
- **Reduced-motion support** via `prefers-reduced-motion`.

---

## Roadmap

- Windows and macOS release assets (packaging and CI)
- HLS/DASH and segmented media downloads
- Per-host concurrency limits and bandwidth scheduling
- Checksum verification and post-download actions
- Browser-extension polish: Firefox release, per-site rule UI in the app

---

## Contributing

Contributions are welcome — bug reports, docs, UI polish, and engine work all
help. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full guide: dev setup
(the UI previews in a plain browser with demo data, no Rust toolchain needed),
test expectations, PR guidelines, and where to start.
