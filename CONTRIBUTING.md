# Contributing to GoGet

Thanks for your interest in improving GoGet — contributions of every size are
welcome: bug reports, docs, tests, UI polish, and features. This page gets you
from clone to merged pull request.

## Ways to contribute

- **Triage and bugs** — reproduce issues, add missing details, confirm fixes.
- **Documentation** — the README is the front door; corrections and new guides
  (packaging, distro-specific notes) are high-value.
- **UI/UX** — the frontend lives in `src/` and previews in a plain browser with
  demo data, so you do not need Rust to work on it.
- **Engine work** — the downloader core in `src-tauri/src/`: chunking,
  work-stealing, retry/backoff, persistence.
- **BitTorrent** — the librqbit integration behind the `torrent` cargo feature
  (`src-tauri/src/torrent.rs`): per-file selection, recheck, rate limits, DHT.
- **Browser extension** — the WebExtension in `extension/` that intercepts
  browser downloads and hands them to GoGet over the local bridge.
- **Desktop integration** — system tray, notifications, and native menus
  (`src-tauri/src/lib.rs`).
- **Roadmap items** — see the Roadmap section of the README. Windows/macOS
  release packaging and localization are open areas.

## Getting started

Prerequisites: **Rust 1.77+** (`rustup`), **Node 18+** and npm, plus the Tauri
v2 Linux dependencies (`webkit2gtk-4.1`, `build-essential`, `libssl-dev`,
`libgtk-3-dev` — see the Tauri docs for your distro).

```bash
git clone https://github.com/buka-pitch/GoGet.git
cd GoGet
npm install

npm run tauri dev                      # full desktop app with the Rust engine
npm run tauri dev -- --features torrent   # with BitTorrent support
npm run dev                            # UI only in a browser - no Rust needed
```

The browser preview runs against a mock client that simulates the engine.
Append `?demo=12` to the URL for a populated list, or `?empty=1` for an empty
state — handy for UI screenshots and layout work.

## Tests and checks

CI expectations for every pull request:

```bash
cargo test                      # engine unit tests + integration tests (src-tauri/)
cargo check --features torrent  # compile-check the BitTorrent feature
npx tsc --noEmit                # typecheck the frontend
npm run build                   # production frontend build (runs tsc + vite)
```

If you touch the engine, please add or extend a test in
`src-tauri/src/state.rs`, `src-tauri/src/storage.rs`, or
`src-tauri/tests/engine.rs` — the existing suite is deliberately
small and fast, and it is what keeps resume/steal behavior safe to refactor.

## Architecture in 60 seconds

- `src-tauri/src/downloader.rs` — ranged-GET streaming, preallocation.
- `src-tauri/src/worker.rs` — the work-stealing worker pool.
- `src-tauri/src/state.rs` — `Engine`, shared record/control state, IPC glue.
- `src-tauri/src/storage.rs` — SQLite persistence (downloads, chunks, settings).
- `src-tauri/src/bridge.rs` — authenticated local HTTP bridge for the extension.
- `src-tauri/src/torrent.rs` — librqbit session wrapper (behind `--features torrent`).
- `src-tauri/src/lib.rs` — Tauri builder, native menus, tray, notifications.
- `src/lib/mockClient.ts` — browser demo client; mirrors the real IPC contract.
- `src/components/` — React UI: table, chunk maps, network header, dialogs.

The IPC contract (commands and the `download-progress` event payload) is
documented in the README — treat changes to it as breaking and call them out
in your PR description.

## Pull requests

1. Fork, then create a branch from `main`
   (`feat/<short-name>` or `fix/<short-name>`).
2. Keep the change focused. If you find an unrelated bug, open an issue for it
   rather than expanding the diff.
3. Run the checks above and mention any you could not run.
4. Write commit messages in plain imperative form ("Add retry jitter", not
   "Added..."). Small, honest commits are fine; we squash-merge.
5. Describe **what changed and why**, and include screenshots or a short clip
   for UI changes.

First-time contributors: tag your PR with `good first issue` context in the
description and someone will walk you through the review.

## Reporting bugs

Open a GitHub issue and include:

- OS, desktop environment, and how you installed GoGet (deb/rpm/AppImage)
- GoGet version (`v2` or the commit hash)
- What you did, what you expected, what happened
- Console output if available: run the AppImage from a terminal, or
  `npm run tauri dev` for a dev build

For download bugs, the URL's response headers (`curl -sI <url>`) help a lot.

## Code style

- Rust: `cargo fmt` and clippy-clean (`cargo clippy`); errors returned as
  `Result<_, String>` like the rest of the engine.
- TypeScript/React: match the existing component patterns; no new runtime
  dependencies without discussion.

## Licensing

By contributing you agree that your contributions will be licensed under the
project's license. Note: a LICENSE file is not yet in the repository — pick an
open license with the maintainer before submitting substantial work.
