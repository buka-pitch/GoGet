# Torrent Support Research

> Research only — no implementation is proposed to land yet. This document
> answers: can GoGet support BitTorrent, what would it take, and how well does
> it fit the existing architecture?

## Executive summary

**Yes — and it is a unusually good architectural fit.** BitTorrent is, at its
core, the same problem GoGet already solves over HTTP: splitting a byte-space
into parallel chunks, pulling from many sources at once, checkpointing
progress, and resuming exactly where you left off. GoGet's chunk-map UI,
SQLite registry, and pause/resume machinery all map onto torrent concepts
almost one-to-one.

**Recommendation:** integrate [`librqbit`](https://github.com/ikatson/rqbit)
(the library behind the rqbit client) rather than implementing the protocol.
Notably, rqbit itself ships a desktop app built with **Tauri** — the exact
stack GoGet uses — which de-risks the combination considerably.

| Verdict | Library | Why |
| --- | --- | --- |
| **Use** | `librqbit` | tokio-native, actively maintained (v9.1.0, Oct 2026), magnet + DHT + PEX, session API with persistence, usable as an embedded library |
| Rejected | `cratetorrent` | Abandoned / unmaintained |
| Rejected | `vortex` | io_uring-based, Linux-only — conflicts with the Windows/macOS goals (issues #3, #4) |
| Rejected | Transmission daemon via RPC | Requires spawning/managing an external process; a different app pretending to be a feature |
| Rejected | Hand-rolling BEP-3 | DHT, uTP, PEX, encryption, tracker protocols alone are months of work with high bug risk |

## How torrent concepts map to GoGet today

| GoGet (HTTP) | BitTorrent equivalent | Reuse? |
| --- | --- | --- |
| Chunk (`start..end`, `current`) | Piece (fixed-size, hash-verified) | Chunk grid UI works as-is; pieces are just chunks with a hash |
| Work-stealing across HTTP ranges | Piece selection across peers | Engine swap, not UI change |
| `downloaded_bytes` checkpoint (~2s) | Piece bitfield checkpoint | Same UX; librqbit persists bitfields itself |
| Pause / resume from byte pointer | Pause / resume with re-verify | Same buttons, same flows |
| Per-connection speed, ETA | Per-peer speed, availability, seeds | New columns, additive |
| `registry.json` → SQLite `downloads`/`chunks` | Torrent metadata table (info-hash, trackers) | Extend schema additively |
| `download-progress` event payload | + peers, seeds, availability, ratio | Additive fields, non-breaking |

The most valuable observation: **the chunk map column we built is already a
piece map.** A torrent's 16 KiB–16 MiB pieces visualized in the same grid —
with completed pieces colored, in-flight pieces animating — is exactly the
component that exists today.

## Integration sketch (not an implementation)

1. **Input.** The Add dialog accepts:
   - `.torrent` files (drag-and-drop or file picker)
   - `magnet:?xt=urn:btih:...` URIs (DHT resolves metadata; show a
     "resolving metadata…" state — first resolution can take 10–60 s)
2. **Engine.** A `DownloadKind::{Http, Torrent}` enum. Torrent downloads run
   on a shared `librqbit::Session` (one per app) instead of per-download
   worker pools. librqbit handles peers, DHT, trackers, piece verification.
3. **Progress.** A bridge task polls the torrent handle ~2×/s (same cadence as
   the HTTP tick) and re-emits `download-progress` with existing fields filled
   plus optional torrent-only fields. The frontend ignores fields it does not
   know — the IPC contract survives unchanged.
4. **Persistence.** Two layers, deliberately:
   - librqbit's own session persistence for piece bitfields (must not
     re-verify the whole file on every restart)
   - GoGet's SQLite `downloads` table as the UI's source of truth, same as
     HTTP downloads (new nullable columns: `info_hash`, `seeders`,
     `leechers`, `availability`)
5. **UI.** Same table, same chunk grid, same pause/resume/remove. New
   columns/labels: Seeds, Peers, Ratio, and a "Torrent" kind badge.

## What changes vs. what does not

**Unchanged:** the entire download list, pagination, chunk map rendering,
network header stats aggregation, SQLite persistence pattern, pause/resume
semantics from the user's point of view.

**New code:** a `torrent.rs` module wrapping librqbit (roughly the size of
`downloader.rs`), an engine-dispatch layer in `state.rs`, a few additive IPC
fields, Add-dialog input handling for magnets/`.torrent`, and 2–3 new table
columns. No rewrites anywhere.

## Risks and mitigations

| Risk | Reality | Mitigation |
| --- | --- | --- |
| librqbit API churn | Major versions move fast (7→9 in ~2 years) | Wrap it behind an internal trait; pin exact version; upgrades become localized |
| Binary size | librqbit + deps add roughly 2–5 MB | Negligible next to the ~100 MB AppImage |
| Antivirus / firewall flags | Torrent clients trigger heuristics sometimes | Sign releases (ties into issues #3/#4); document the port-forwarding note |
| DHT first-run slowness | Magnet metadata resolution can take up to a minute | Explicit UI state + caching resolved metadata into the registry |
| Legal exposure | The client is content-neutral (same as any browser) | No bundled/default trackers of any specific content; clear policy in README; user chooses what to download |
| Cross-platform | librqbit builds on Windows/macOS/Linux | Aligns with #3 and #4 rather than conflicting with them |

## Legal and policy note

A BitTorrent client is a general-purpose tool (Linux ISOs, game updates,
datasets, media server use). Shipping one does not create liability for what
users download, but the project should: (a) never bundle default trackers or
content catalogs, (b) state a neutral policy in the README, (c) respond to
DMCA/takedown contact as with any GitHub project.

## Effort estimate

| Phase | Scope | Rough size |
| --- | --- | --- |
| **1 — MVP** | `.torrent` + magnet input, download with progress in the existing UI, pause/resume/remove, persistence across restarts | ~1–2 weeks of focused work; mostly new `torrent.rs` + dispatch glue |
| **2 — Polish** | Seeds/peers/ratio columns, sequential download mode (streaming while downloading), speed caps, DHT status indicator | ~1 week |
| **3 — Full client** | Seeding controls, per-torrent tracker lists, file selection inside multi-file torrents | ~1–2 weeks, can be community-driven |

Phase 1 alone makes GoGet usable as a torrent downloader; the UI work is
almost entirely reuse.

## Conclusion

Torrent support is possible, cheap relative to its value, and fits the
architecture so naturally that the chunk map — the UI's signature feature —
was practically designed for it. The one decision to make is committing to
librqbit as the engine dependency; everything else is additive, reversible,
and phased.
