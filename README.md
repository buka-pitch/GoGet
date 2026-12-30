# GoGet

A next-generation desktop download manager built with **Tauri v2**, **Rust**, and **React + TypeScript**.

GoGet replaces the fragile single-stream download experience of browsers with a work-stealing,
multi-connection engine that saturates available bandwidth and survives network drops, sleep, and
reboots.

| Dark | Light |
| --- | --- |
| ![GoGet dark theme - dashboard header, live chunk maps, and download history](docs/screenshots/goget-dark.png) | ![GoGet light theme - dashboard header, live chunk maps, and download history](docs/screenshots/goget-light.png) |

---

## Why GoGet exists

Browsers lock a download into one sequential TCP stream. On a 300 Mbit connection a single stream
often tops out at a fraction of the available bandwidth, and any interruption can force a restart
from 0%.

GoGet treats a file as a **fluid byte-space**:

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
| Crash safety | Atomic `.lock` + registry writes every ~2s; chunk pointers survive process death |
| Live telemetry | 400ms Tauri events with per-chunk progress, EMA speed, ETA, active connection count |
| Graceful degradation | Servers without range support still download, on a single managed stream |

---

## Architecture

```
goget/
├── index.html
├── package.json
├── vite.config.ts
├── src/                        # React + TypeScript frontend
│   ├── main.tsx
│   ├── App.tsx                 # Dashboard shell, filters, aggregate telemetry
│   ├── App.css                 # Design system (dark, glass, animated)
│   ├── types.ts                # Shared IPC contract
│   ├── hooks/
│   │   └── useEngine.ts        # Command calls + `download-progress` subscription
│   ├── lib/
│   │   ├── client.ts           # Tauri IPC client / preview fallback switch
│   │   ├── mockClient.ts       # Simulated engine for browser-only preview
│   │   └── format.ts           # Byte/speed/duration formatters
│   └── components/
│       ├── AddDownloadPanel.tsx
│       ├── DownloadCard.tsx
│       ├── ChunkMap.tsx        # Per-slice visualisation of the byte-space
│       ├── Sparkline.tsx
│       └── StatusPill.tsx
└── src-tauri/                  # Rust backend
    ├── Cargo.toml
    ├── tauri.conf.json
    ├── capabilities/default.json
    └── src/
        ├── main.rs             # Thin binary entry
        ├── lib.rs              # Tauri builder, plugin + command registration
        ├── state.rs            # Records, chunk planning, Control, Engine, persistence
        ├── downloader.rs       # Probing, range detection, pre-allocation
        ├── worker.rs           # Async pool, streaming, backoff, work-stealing
        └── commands.rs         # #[tauri::command] handlers + telemetry loop
```

### Rust module responsibilities

- **`state.rs`** - `DownloadRecord` (serialized to `.lock`), `Chunk` boundaries, `Control`
  (per-session atomics + mutex-guarded chunk map with `claim_next`, `steal`, `advance`, `release`),
  and `Engine` (the app-wide registry plus HTTP client). `plan_chunks` decides the initial split;
  `Control::steal` implements the work-stealing split at the midpoint of the largest active slice.
- **`downloader.rs`** - Probing is deliberately pessimistic: it issues a `HEAD` first, then a
  one-byte ranged `GET` when `Content-Length` or `Accept-Ranges` is missing, because many CDNs omit
  or misreport both. Also resolves the filename (Content-Disposition / URL / content-type) and
  pre-allocates the destination file.
- **`worker.rs`** - Each worker loops: claim an unclaimed slice, else steal; open a ranged stream;
  write at absolute offsets; checkpoint the pointer after every write; on failure retry from the
  current pointer with exponential backoff. Non-range servers get a single stream that discards
  already-held bytes after a reconnect.
- **`commands.rs`** - Exposes the IPC surface and owns the ~400ms telemetry loop that samples byte
  progress, computes EMA speed/ETA, updates the registry, emits `download-progress`, and checkpoints
  the `.lock` file every 5 ticks.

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
| `pause_download` | `id` | `DownloadRecord` |
| `resume_download` | `id` | `DownloadRecord` |
| `cancel_download` | `id` | `DownloadRecord` |
| `remove_download` | `id` | `void` |
| `get_downloads` | - | `DownloadRecord[]` |
| `get_engine_stats` | - | aggregate counters |
| `open_download_folder` | `id` | `void` |
| `default_download_dir` | - | `string` |

Note: Tauri v2 maps camelCase JS arguments to snake_case Rust parameters automatically, so
`savePath` on the frontend binds to `save_path` in Rust.

### Events (`listen("download-progress")`)

```json
{
  "downloadId": "8f2c...",
  "totalBytes": 5368709120,
  "downloadedBytes": 2147483648,
  "speedBytesPerSec": 142606336,
  "percentage": 40.0,
  "status": "downloading",
  "etaSeconds": 22,
  "activeChunks": 16,
  "elapsedSeconds": 63,
  "chunks": [{ "id": 0, "start": 0, "end": 335544320, "current": 201326592 }],
  "error": null
}
```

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

### Run the UI only (browser preview)

```bash
npm run dev
```

Without the Tauri host the app auto-detects the missing IPC bridge and mounts a **simulated engine**,
so the dashboard, chunk maps, speed graphs, pause/resume, and filters remain fully interactive. The
header shows a "Preview mode" chip and the footer states the Rust engine is not attached.

### Build a release bundle

```bash
npm run tauri build
```

### Tests and checks

```bash
# Rust unit tests (chunk planning, work-stealing invariants, filename sanitisation)
cd src-tauri && cargo test

# Frontend typecheck + production build
npm run build
```

---

## State persistence

Two layers keep downloads durable:

1. **`<destination>.lock`** - a full `DownloadRecord` snapshot written beside the output file. If the
   app dies mid-download, the record (including every chunk's `current` pointer) is intact and
   `resume_download` continues seamlessly.
2. **Registry** (`<app_data>/goget/registry.json`) - the library of all downloads, written atomically
   via a temp file + rename so a crash can never leave a half-written JSON document.

On startup any record left in an active state is downgraded to `paused`, ensuring the UI never shows
a download that is silently not running.

`.lock` files are deleted automatically on successful completion.

---

## Design notes

- **Dark, low-chrome UI** with an ambient gradient, glass panels, and a cyan-to-violet accent that
  encodes the brand's speed theme.
- **Per-chunk map** renders the byte-space as colored segments so users can literally watch
  connections fan out and get stolen mid-flight.
- **Speed sparkline** tracks the last ~36 seconds of throughput per download, plus an aggregate
  graph in the header.
- **Status pills** are semantic and animated: downloading pulses, retrying blinks faster, completed
  turns mint green.
- **Reduced-motion support** via `prefers-reduced-motion`.

---

## Roadmap

- Browser extension / clipboard watcher for one-click capture
- Multi-file (HLS/DASH) and segmented media downloads
- Bandwidth scheduling and per-host concurrency limits
- Checksum verification and post-download actions
- System tray + notifications on completion

---

## Contributing

Contributions are welcome — bug reports, docs, UI polish, and engine work all
help. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full guide: dev setup
(the UI previews in a plain browser with demo data, no Rust toolchain needed),
test expectations, PR guidelines, and where to start.
