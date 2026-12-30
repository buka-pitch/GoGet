# Torrent Integration — Feature List & UAT Acceptance Plan

> Companion to `TORRENT-SUPPORT-RESEARCH.md`. This is the scope contract: the
> complete feature set torrent integration adds to GoGet, and the
> user-acceptance criteria a release must pass before we call it done.
>
> Status markers: **P0** = must pass for release, **P1** = should pass,
> **P2** = nice to have / post-release.

---

## Part 1 — Complete feature list after integration

### A. Adding torrents
| # | Feature | Priority |
| --- | --- | --- |
| A1 | Add via `.torrent` file (file picker) | P0 |
| A2 | Add via drag-and-drop of a `.torrent` onto the window | P1 |
| A3 | Add via `magnet:?xt=urn:btih:…` URI in the existing Add dialog | P0 |
| A4 | Add by pasting a bare info-hash (GoGet wraps it into a magnet) | P2 |
| A5 | Metadata resolution state: "Resolving peers & metadata…" with elapsed time, cancel button | P0 |
| A6 | Resolved metadata cached in the registry — reopening a magnet never re-resolves | P0 |
| A7 | Duplicate detection: adding the same torrent twice focuses the existing row | P0 |
| A8 | Reject malformed `.torrent` / dead magnets with a clear error (no silent row) | P0 |

### B. Downloading engine
| # | Feature | Priority |
| --- | --- | --- |
| B1 | Parallel download from multiple peers per torrent (piece pipelining) | P0 |
| B2 | DHT (tracker-less downloads), including bootstrap status indicator | P0 |
| B3 | HTTP(S) tracker announce/scrape | P0 |
| B4 | UDP tracker support | P1 |
| B5 | PEX (peer exchange) | P1 |
| B6 | uTP transport | P1 |
| B7 | Protocol encryption (MSE) | P1 |
| B8 | UPnP / NAT-PMP automatic port mapping, with "port open/closed" indicator | P1 |
| B9 | Endgame mode (request critical pieces from all peers) | P2 |
| B10 | Resume data: piece bitfield persisted; app restart does **not** re-verify the whole file | P0 |
| B11 | Force re-check command (recomputes all piece hashes, e.g. after external file change) | P1 |

### C. Progress & UI
| # | Feature | Priority |
| --- | --- | --- |
| C1 | Existing chunk grid renders torrent **pieces** (completed / in-flight / missing) | P0 |
| C2 | Progress %, total size, downloaded, speed, ETA — same columns as HTTP | P0 |
| C3 | New columns: **Seeds**, **Peers**, **Availability**, **Ratio** | P1 |
| C4 | "Torrent" kind badge in the table and detail pane | P0 |
| C5 | Torrent detail pane: tracker list + status, peer list (IP, client, down/up speed), piece availability heat | P1 |
| C6 | Filters work: All / Active / Completed / Failed include torrents correctly | P0 |
| C7 | Search by torrent name works like HTTP file names | P0 |
| C8 | Completion notification (system tray/OS) — same as HTTP completion | P2 |
| C9 | Integrity indicator: "verified" after final piece-check completes | P1 |

### D. Lifecycle controls
| # | Feature | Priority |
| --- | --- | --- |
| D1 | Pause — stops announcing/download, keeps bitfield | P0 |
| D2 | Resume — continues from bitfield, no re-verification | P0 |
| D3 | Remove — deletes record, keeps files | P0 |
| D4 | Remove **with data** — deletes record *and* files, with confirm dialog | P0 |
| D5 | Status transitions mirror HTTP: Queued → Downloading → Paused/Retrying/Completed/Failed | P0 |
| D6 | Speed limits: global and per-torrent download cap | P1 |
| D7 | Sequential download mode (stream-first piece order) per torrent | P1 |
| D8 | Queue position/respect for the existing global concurrency setting | P2 |

### E. Multi-file torrents
| # | Feature | Priority |
| --- | --- | --- |
| E1 | File tree view of torrent contents with per-file progress | P1 |
| E2 | Selective download: choose files before starting; can toggle later | P1 |
| E3 | Per-file "open" / "reveal in folder" like HTTP files | P0 (single-file) / P1 (per-file) |

### F. Seeding
| # | Feature | Priority |
| --- | --- | --- |
| F1 | Seeding toggle per torrent (default off) and globally (default off) | P1 |
| F2 | Stop seeding at ratio target or seed-time target | P2 |
| F3 | Upload speed cap (separate from download cap) | P1 |
| F4 | "Seeding" status distinct from "Completed" in the table | P1 |

### G. Persistence & stats
| # | Feature | Priority |
| --- | --- | --- |
| G1 | Torrents survive app restarts exactly like HTTP downloads (SQLite + bitfield) | P0 |
| G2 | `Downloads` table row shows aggregated torrent stats in the network header (aggregate throughput already works) | P0 |
| G3 | Session log shows DHT node count, listen port, announce errors | P2 |
| G4 | Registry schema migration is additive; existing HTTP-only databases upgrade in place with zero data loss | P0 |

### H. Cross-platform
| # | Feature | Priority |
| --- | --- | --- |
| H1 | Linux: feature-complete parity with HTTP downloads | P0 |
| H2 | Windows: builds and passes P0 scenarios (issue #3 flow) | P1 |
| H3 | macOS: builds and passes P0 scenarios (issue #4 flow) | P1 |

---

## Part 2 — UAT acceptance test plan

**How to read this.** Each scenario is executed by a human on a real machine
(VM OK, real network required — do not mock peers). A scenario **passes** when
every "expected" bullet is observed. A release with any **P0** failure does not
ship. Record: OS, GoGet build, date, pass/fail per scenario.

**Test fixtures.** Use legal, public torrents only. Suggested: a Linux distro
ISO via official torrent (Ubuntu/Fedora publish `.torrent` + magnets), a
small multi-file torrent you create yourself with a local
`transmission-create`/`mktorrent` seeded by a local seedbox instance, and a
deliberately corrupted `.torrent`.

### UAT-1 — Add a `.torrent` (P0)
Steps: launch GoGet → Add download → pick a valid `.torrent`.
Expected: row appears with resolved name and size within 5 s; status transitions Queued → Downloading; pieces appear in the chunk grid within 30 s; no probe errors.

### UAT-2 — Add a magnet URI (P0)
Steps: Add download → paste magnet for a well-seeded legal torrent.
Expected: row appears immediately in "Resolving metadata…" state; name/size fill in within 60 s; download starts automatically; second app restart with the same magnet resolves **instantly** from cache (A6).

### UAT-3 — Pause / resume mid-download (P0)
Steps: let a download reach ~10% → Pause → wait 10 s → Resume.
Expected: speed drops to 0 on pause; Resume continues from the same %; no re-verification pass; chunk grid keeps prior filled pieces.

### UAT-4 — Restart survival (P0)
Steps: download to ~25% → close the app (window close) → relaunch.
Expected: torrent listed with ~25% and Paused; Resume continues without re-verify (no long "checking" pause); SQLite row intact. Repeat with `kill -9` on the process instead of a clean close.

### UAT-5 — Tracker-less download via DHT only (P1)
Steps: add a torrent whose trackers are stripped (magnet, DHT only).
Expected: DHT indicator shows bootstrap → nodes > 0; peers found; download progresses.

### UAT-6 — Multi-file selective download (P1)
Steps: add a multi-file torrent → open file tree → deselect 2 of 5 files → start.
Expected: only selected files allocated/downloaded; per-file progress visible; disk usage matches selection, not the full torrent size.

### UAT-7 — Sequential / stream mode (P1)
Steps: enable sequential on a video torrent → open the partial file in a player when the head pieces are done.
Expected: first pieces of the file complete before the rest; playback of the head works while the tail still downloads.

### UAT-8 — Seeding and ratio (P1)
Steps: enable seeding on a completed torrent (upload cap 200 KB/s) → observe as a second local client downloads from GoGet.
Expected: status shows Seeding; upload flows; ratio increases; hitting the stop-ratio target returns the torrent to Completed.

### UAT-9 — Remove with and without data (P0)
Steps: Remove a downloading torrent (files kept) → verify files remain on disk and row disappears → re-add it → verify it resumes from existing bytes → Remove with data → verify files deleted after confirm.

### UAT-10 — Corrupt / hostile input (P0)
Steps: add a truncated `.torrent`; add a magnet with an invalid info-hash; add the same torrent twice.
Expected: clear error, no ghost row (UAT-10a/b); second add focuses the existing row, no duplicate (UAT-10c).

### UAT-11 — Disk full mid-download (P1)
Steps: start a torrent larger than free space on the target drive.
Expected: status → Failed with an actionable disk-space error; app does not crash; other downloads unaffected; after freeing space, force re-check + resume works.

### UAT-12 — External file modification + re-check (P1)
Steps: pause a torrent → modify the file externally → Resume.
Expected: piece verification fails for affected pieces; after Force re-check, progress reflects actual valid data; download completes correctly.

### UAT-13 — Network loss resilience (P0)
Steps: mid-download, disconnect the network for 60 s → reconnect.
Expected: retry/backoff visible; download resumes automatically; no duplicate rows; final state Completed with all pieces verified.

### UAT-14 — Mixed workload & UI coherence (P0)
Steps: run 3 HTTP downloads and 3 torrents concurrently.
Expected: network header aggregates both kinds' throughput; filters, search, sorting, and pagination handle both kinds; performance of the UI stays smooth with 20+ rows.

### UAT-15 — Cross-platform smoke (P1)
Steps: run UAT-1, UAT-3, UAT-4 on Windows (per issue #3) and macOS (per issue #4).
Expected: all pass on each platform; reveal-in-folder and default download dir behave natively on each OS.

### UAT-16 — Privacy & policy checks (P1)
Steps: inspect outbound traffic on a fresh install with no torrents added.
Expected: no tracker or DHT traffic before a torrent is added; no default trackers bundled; no telemetry beyond existing app behavior.

---

## Sign-off checklist

- [ ] All P0 scenarios pass on Linux
- [ ] All P1 scenarios pass or have accepted, documented deviations
- [ ] UAT-15 executed on Windows and macOS (or explicitly deferred with issue links)
- [ ] Registry migration tested against a real pre-torrent database (HTTP history preserved)
- [ ] README feature table + artifacts updated
- [ ] Legal/policy note (no default trackers) verified in the shipped build
