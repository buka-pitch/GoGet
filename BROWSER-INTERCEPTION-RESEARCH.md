# Browser Download Interception Research for GoGet

How to make browsers on Linux hand their downloads to GoGet instead of saving files
themselves. Researched December 2026 against current official docs (Chrome for
Developers, MDN, Tauri v2 docs) and the shipping state of real download managers.

---

## 1. Summary table of mechanisms

| Mechanism | Chrome/Chromium | Firefox | Reliability | User install effort | Notes |
|---|---|---|---|---|---|
| Extension: `downloads.onCreated` + `cancel()` + forward to app | Yes (MV3) | Yes (WebExt) | Medium-high | Install extension + grant permissions | The only interception API both browsers expose. Race on small/fast downloads; must cancel *before* re-downloading. |
| Native messaging host (extension ↔ desktop app) | Yes | Yes | High | App installer must write manifest JSON per browser | Browser spawns the host binary itself; works even when the app isn't running (host can launch it). |
| Extension → localhost HTTP RPC (no native messaging) | Yes | Yes | Medium | App running + extension only | Motrix/aria2 model. Fails when app is down; MV3 needs `host_permissions` for `http://localhost/*`. |
| `goget://` deep link (custom protocol handler) | Yes | Yes | Medium | Automatic once GoGet registers scheme | No cookies/referrer; browser shows "open GoGet?" dialog; good manual fallback and "Add URL" path. |
| Downloads-folder watcher (inotify on `~/Downloads`) | n/a | n/a | Low | None | Sees only `.crdownload` / `.part` partials, no URL, races with browser rename. Do not build. |
| Enterprise policy / browser flag pointing at external DM | **Does not exist** | **Does not exist** | — | — | Chrome's `DownloadRestrictions` policy can only *block* downloads, never redirect them. |
| xdg-mime / xdg-desktop-portal hook for downloads | **Does not exist** | **Does not exist** | — | — | Portals mediate OpenURI etc.; there is no "hand this download off" portal interface. MIME/protocol handlers only fire for links the page navigates to, not the download pipeline. |

**Bottom line:** there is exactly one interception point that works on both target
browsers — a WebExtension using the `downloads` API — and it needs a transport to
the desktop app: native messaging or a local RPC endpoint. Everything else is a
fallback.

---

## 2. Per-browser reality check

### 2.1 Chrome / Chromium (MV3)

The `chrome.downloads` API is the whole toolkit:

- `chrome.downloads.onCreated` fires with a `DownloadItem` (id, url, filename,
  mime, referrer, totalBytes) **when the download begins**, i.e. after Chrome has
  already decided to download and started the transfer.
  <https://developer.chrome.com/docs/extensions/reference/api/downloads>
- `chrome.downloads.cancel(id)` aborts it; `chrome.downloads.erase({id})` removes
  it from the shelf/history.
- **The race:** `cancel()` cannot cancel a download that hasn't actually started
  transferring. Chromium issue 40327549 documents that calling `cancel()` inside
  the `onCreated` handler is "relatively slow and may be starting an http request";
  for small files the download can complete before the cancel lands, and for
  files with `saveAs` dialogs enabled the dialog can appear before cancel.
  <https://issues.chromium.org/issues/40327549>
- `onDeterminingFilename` exists only in Chrome and only lets you *rename/redirect
  the path* — it cannot hand off to an external process, and it interacts badly
  with the "ask where to save" setting. Do not rely on it.
- MV3 constraints: service worker can be killed, so use it only to react to events
  (events wake the worker). Fetching to `http://localhost/*` requires
  `host_permissions` in the manifest, and Google's Local Network Access rollout is
  tightening private-network access from the web — extension `host_permissions`
  remain the reliable route today.
- Cookies: with the `"cookies"` permission plus host permissions, the extension
  can read the session cookies for the download URL and forward them, so the
  external manager can download authenticated files. This is exactly what
  Aria2-Explorer does ("automatically forward cookies and custom request
  headers"): <https://chromewebstore.google.com/detail/aria2-explorer/mpkodccbngfoacfalldjimigbofkhgjn>
- **There is no flag, enterprise policy, or native setting to redirect downloads
  to an external program.** Chrome's `DownloadRestrictions` enterprise policy can
  block or warn on downloads, never delegate them:
  <https://chromeenterprise.google/policies/download-restrictions/>

### 2.2 Firefox

- Same `browser.downloads` API surface (promise-based; the `chrome.downloads`
  alias also works): `onCreated`, `cancel`, `erase`, `search`, `onChanged`.
  <https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/downloads>
- **No `onDeterminingFilename`** — Firefox has never shipped it, so extensions
  cannot even rename during determination; intercept-and-cancel is the only
  technique. <https://webextension.org/listing/download-with.html>
- Extensions must declare a fixed add-on ID
  (`browser_specific_settings.gecko.id`) — required for native messaging manifests
  to name them via `allowed_extensions`.
- History: the deep integration era ended with FlashGot. FlashGot hooked Firefox's
  internal download manager via legacy XUL APIs and was discontinued when Firefox
  57 shipped WebExtensions-only ("the new WebExtensions API doesn't allow the kind
  of native messaging and system integration that FlashGot required"):
  <https://flashgot.net/>, <https://filegrab.io/best-firefox-download-manager-alternative>
- **Today there is no supported "external download manager" hook in Firefox.**
  Every working product uses the WebExtension `downloads` intercept + native
  messaging or a local socket, same as Chrome.

### 2.3 Desktop integration on Linux (what does *not* exist)

- **xdg portals:** `xdg-desktop-portal` exposes OpenURI, Screenshot, etc. There is
  no download-handoff interface. <https://github.com/flatpak/xdg-desktop-portal>
- **Custom URL scheme handlers** (`x-scheme-handler/goget` in a `.desktop` file +
  `xdg-mime default`) *are* a standard mechanism — but they only fire when
  something explicitly opens a `goget://` URL. Browsers will show an "External
  protocol request" confirmation dialog the first time (Chrome:
  <https://stackoverflow.com/questions/35705619/>). This is a viable *receiving*
  mechanism, not an interception mechanism.
- GNOME/KDE have no download hooks either; "default browser" style handlers stop
  at protocol/MIME associations.

---

## 3. How real products do it (verified, 2024–2026)

| Product | Interception | Transport to app | Install steps |
|---|---|---|---|
| **Motrix** | Separate browser extension captures downloads | None (extension → aria2 JSON-RPC over `http://localhost:16800/jsonrpc` exposed by Motrix) | Install app + extension; set RPC URL. Motrix 2 (Oct 2026) moved to its own MDXP protocol and a matching "Motrix Next" extension. |
| **XDM 9** | `downloads` API intercept | **Native messaging** to launch the app and send URL/headers ("The extension uses downloads api to intercept downloads from the browser and native messaging to launch the XDM desktop application") | App + "XDM Integration Module" extension. |
| **Free Download Manager** | Official extension; community "Download with FDM" (belaviyo) watches downloads, pauses/cancels them | Native client (`belaviyo/native-client`) installed on demand at first use — a generic native-messaging host | App + extension. |
| **Persepolis** | WebExtension forked from uGet-chrome-wrapper | Native messaging host (`com.persepolis.pdmchromewrapper.json` in `~/.mozilla/native-messaging-hosts`) | App + extension. |
| **uGet** | Extension | Official `uget-integrator` native messaging host | App + extension + integrator. |
| **Aria2-Explorer** (standalone pattern) | MV3 extension: `downloads.onCreated` → cancel → `addUri` to aria2 JSON-RPC with cookies + Referer + UA | HTTP RPC to `localhost:6800` | aria2 running with `--enable-rpc` + extension. |

Sources: <https://github.com/subhra74/xdm-integration-module> ·
<https://chromewebstore.google.com/detail/motrix-extension/ddhhndabdigikilkpplfbnbhbmkhidjc> ·
<https://addons.mozilla.org/en-US/firefox/addon/aria2-extension/> ·
<https://github.com/baptistecdr/aria2-extensions> ·
<https://addons.mozilla.org/en-GB/firefox/addon/download-with-fdm/> ·
<https://github.com/persepolisdm/Persepolis-WebExtension> ·
<https://github.com/ugetdm/uget-integrator> ·
<https://github.com/alexhua/Aria2-Explorer>

**Pattern synthesis:** every surviving product = WebExtension intercept + one of
{native messaging, localhost RPC}. None rely on folder watching or OS hooks.
Two lessons worth stealing:

1. **Aria2-Explorer / Motrix prove the "no native messaging" model works** and is
   dramatically easier to install — the app just exposes a local HTTP API.
2. ** belaviyo's "Download with X" family proves the on-demand native client
   model works** (extension walks the user through installing a small host at
   first run) — good for Firefox, where no app-side port is needed.

---

## 4. Native messaging deep dive (Linux, Tauri v2 / Rust)

### 4.1 Wire format

- Extension opens a port with `chrome.runtime.connectNative("com.goget.helper")`
  (or `sendNativeMessage` for one-shot).
- Browser spawns the host binary declared in the manifest, passing **one
  argument**: for Chrome `chrome-extension://<extension-id>/`, for Firefox the
  add-on ID (and since Firefox 55, the path to the manifest, as a second arg).
- Frames both ways: **4-byte native-endian `uint32` length + UTF-8 JSON bytes**.
  Limits: browser→host up to 4 GB; host→browser capped at 64 MB per message in
  Chrome. **Never write anything except frames to stdout** — logs go to stderr
  (surfaced in the browser's extension console).
- Browser kills the host process when the port disconnects.

Docs: <https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging> ·
<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging>

### 4.2 Host manifest format

Chrome-family (`com.goget.helper.json`):

```json
{
  "name": "com.goget.helper",
  "description": "GoGet browser integration",
  "path": "/usr/local/bin/goget-nm-host",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://<32-char-extension-id>/"]
}
```

- `allowed_origins` cannot contain wildcards; you must pin the extension ID
  (Chrome assigns the ID from the signing key — use a fixed key in the unpacked
  manifest or rely on the CWS-assigned ID).

Firefox (`com.goget.helper.json`, same file, different key):

```json
{
  "name": "com.goget.helper",
  "path": "/usr/local/bin/goget-nm-host",
  "type": "stdio",
  "allowed_extensions": ["goget-extension@goget.app"]
}
```

Docs: <https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_manifests>

### 4.3 Manifest install locations on Linux

Per-user (no root needed):

| Browser | User dir |
|---|---|
| Google Chrome | `~/.config/google-chrome/NativeMessagingHosts/` |
| Chromium | `~/.config/chromium/NativeMessagingHosts/` |
| Microsoft Edge | `~/.config/microsoft-edge/NativeMessagingHosts/` |
| Brave | `~/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts/` |
| Vivaldi | `~/.config/vivaldi/NativeMessagingHosts/` |
| Firefox | `~/.mozilla/native-messaging-hosts/` |

System-wide (root, e.g. from a `.deb`/`.rpm` postinst):

| Browser | System dir |
|---|---|
| Google Chrome | `/etc/opt/chrome/native-messaging-hosts/` |
| Chromium | `/etc/chromium/native-messaging-hosts/` |
| Microsoft Edge | `/etc/opt/edge/native-messaging-hosts/` |
| Firefox | `/usr/lib/mozilla/native-messaging-hosts/` (and `/usr/lib64/...` on 64-bit distros) |

One JSON per browser-family key (Chrome and Firefox manifests differ only in
`allowed_origins` vs `allowed_extensions` — ship both files, or merge into two
files with the same `name`).

### 4.4 Store review considerations

- **Chrome Web Store:** the `nativeMessaging` permission triggers heightened
  review scrutiny; the host binary itself is never uploaded or reviewed — it is
  installed by the app, so review only covers the extension side. Keep the
  extension's use of native messaging minimal and documented in the listing.
- **Firefox AMO:** same model — host binary lives outside the add-on and isn't
  reviewed; add-on must be signed (listed or self-distributed unlisted both get
  signed). Disclose what the native host does in the listing to smooth review.
  A fixed `gecko.id` is mandatory.
- Practical consequence: distributing the extension outside stores is possible
  (Chrome: unpacked + fixed key + user-side install; Firefox: unlisted AMO
  signing), but for users, store listings are by far the lowest friction.

### 4.5 Host side in Rust / Tauri v2

Options, best first:

1. **Separate small helper binary** (recommended): a second `[[bin]]` in the
   GoGet workspace, e.g. `goget-nm-host`, that speaks the framing protocol on
   stdin/stdout and forwards requests to GoGet's local API (or spawns the main
   app if it isn't running). Keeping it out of the Tauri binary avoids the
   WebView event loop interfering with stdio handling and keeps the process
   disposable.
2. **Main binary with a flag**: `goget --native-messaging` runs a stdio loop
   instead of the GUI. Works, but couples GUI lifecycle to browser-spawned
   process lifetime.

Existing crates (do not hand-roll unless trivial):

- **`native_messaging`** (crates.io / docs.rs, async): frame codec ("4-byte
  native-endian length + JSON bytes", 64 MiB inbound guard) **plus a manifest
  installer** that knows the per-browser locations above for Chrome, Chromium,
  Edge, Brave, Vivaldi, Firefox, LibreWolf on Linux/macOS/Windows.
  <https://crates.io/crates/native_messaging> · <https://docs.rs/native-messaging> ·
  <https://github.com/IberAI/native-messaging>
- Hand-rolling is ~50 lines with `serde_json` if you prefer zero deps: read
  exactly 4 bytes from stdin (`LittleEndian u32`), read N bytes, parse, write
  frames back the same way to stdout with a flush.
- Reference implementations in JS for protocol details:
  <https://github.com/simov/native-messaging>

**Tauri plugins relevant to the receiving side:**

- **`tauri-plugin-deep-link`** — registers `goget://` (static config under
  `plugins.deep-link.desktop.schemes`, or `register()` at runtime on
  Linux/Windows). On Linux, registration writes a `.desktop` file with
  `x-scheme-handler/goget`. <https://v2.tauri.app/plugin/deep-linking/>
- **`tauri-plugin-single-instance`** — **required on Linux/Windows**: without it,
  a `goget://` link spawns a second app instance with the URL as a CLI arg
  (single-instance plugin's `deep-link` feature forwards it to the running
  instance). <https://v2.tauri.app/reference/javascript/deep-link/>
- **Known bug to watch:** the Tauri bundler's generated `.desktop` `Exec` line
  historically lacked `%u`/`%F`, so OS-launched URLs never reached the app
  (tauri issue #16014). Verify the generated `.desktop` in your bundle; patch the
  postinst if needed. <https://github.com/tauri-apps/tauri/issues/16014>

---

## 5. Fallbacks, honestly assessed

### 5.1 `goget://` deep link (recommended as the universal fallback)

- Extension context-menu item "Download with GoGet" (and a web-page button on
  GoGet's site) opens `goget://add?url=<encoded>&filename=<suggested>`.
- No native messaging, no RPC, no manifests — just the deep-link plugin +
  single-instance plugin. Works identically in Chrome and Firefox.
- **Limitations:** no cookies, no referrer, no POST bodies → authenticated
  downloads fail unless the user adds headers manually in GoGet; Chrome shows a
  per-launch "Open GoGet?" confirmation dialog (rememberable per site; Firefox
  asks per scheme). Keep URLs short — the payload rides in `argv`.
- **When GoGet isn't running:** `xdg-open` launches it with the URL in argv —
  this is effectively free "queued handoff" if GoGet parses args at startup.

### 5.2 Clipboard / "Add from clipboard"

- Cheap to build (GoGet-side only: a hotkey/menu item that parses the clipboard
  for URLs). XDM, Motrix, and aria2 frontends all ship this.
- It's a *manual* flow, not interception — fine as a complement, never the answer.

### 5.3 inotify watcher on `~/Downloads` (documented so nobody builds it)

- Chromium writes `<name>.crdownload`, Firefox writes `<name>.part`, then
  `rename(2)`s to the final name on completion
  (<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/downloads/DownloadItem> —
  and see <https://filetypedb.com/web/crdownload/>).
- Why it fails as interception: (a) you see the file **after** the browser has
  downloaded it with its single connection — you gain nothing; (b) you never get
  the original URL or cookies; (c) create-event watchers fire on partials and
  treat them as complete (a recurring bug class even in purpose-built watchers:
  <https://github.com/browser-use/browser-use/issues/5515>); (d) Chrome sometimes
  stages files outside the final directory. The only defensible use is a "import
  finished downloads from ~/Downloads" convenience feature.

### 5.4 Extension-only, no native messaging (simplest viable path)

- Extension does: `onCreated` → cancel → `chrome.runtime.sendNativeMessage`? No —
  without native messaging it opens `goget://add?url=...` instead (deep link).
- Zero app-side plumbing beyond deep-link registration. The cost is the browser's
  external-protocol confirmation dialog and no cookie forwarding.
- This + clipboard + manual paste covers ~90% of the value for ~10% of the effort.

---

## 6. Recommendation for GoGet

### Ranked architectures

| # | Architecture | User effort | Dev effort | Chrome+Firefox reliability | Maintenance | When GoGet is closed |
|---|---|---|---|---|---|---|
| A | **Local HTTP API + extension** (Motrix model): GoGet serves `127.0.0.1:<port>`; MV3/Firefox extension intercepts (`onCreated`+`cancel`+cookies) and POSTs to it | Low: install extension, that's it | Medium (API exists already-ish; extension is shared code) | High — one extension codebase, both browsers; no per-browser manifests | Low — port collision + auth token only | Extension can't reach API → **do not cancel**; show a notification and let the browser download normally |
| B | **A + native messaging helper** (`goget-nm-host` via `native_messaging` crate; manifests written per-browser at install/first-run) | Low-medium: app installer writes 2 manifest files | Medium-high (helper bin, manifest installer, store review) | Highest — no localhost-fetch/MV3 private-network caveats; works when app is closed (helper spawns it, handoff queued) | Medium — extension ID pinning, manifest paths per browser | Browser spawns helper → helper launches/queues into GoGet. True offline handoff. |
| C | **Extension-free deep link** (`goget://`) as universal fallback + clipboard import | Trivial | Low | Medium — manual per download; no cookies | Very low | `xdg-open` launches GoGet with URL in argv → natural queued handoff |

**Recommendation: ship C first (1–2 days), then A (the core), and add B later
only if users demand closed-app handoff.** Rationale:

- A is what the entire surviving competitive field converged on (Motrix,
  Aria2-Explorer, XDM 9, FDM, Persepolis all use extension + {RPC or NM}), and
  A's RPC flavor is strictly easier than NM to install and debug.
- The cancel-race mitigation is the one subtle piece: **ack-then-cancel** — the
  extension POSTs the URL to GoGet and only calls `downloads.cancel(id)` +
  `erase({id})` after GoGet confirms it accepted (and re-verifies the download
  didn't already complete). This is the pattern used by the afflux prototype
  ("cancelled+erased the browser copy only after ack"):
  <https://github.com/rockerrishabh/afflux/pull/6>. Small/complete downloads and
  API downtime both degrade gracefully to the browser's normal download.
- B's native messaging only pays off when GoGet must receive downloads while
  closed. The deep link (C) already covers closed-app *manual* handoff, which is
  usually enough.

### Phased plan

**Phase 0 — quick win (days): `goget://` + single-instance.**
- Add `tauri-plugin-deep-link` (static scheme `goget`) + `tauri-plugin-single-instance`
  (with its `deep-link` feature) on Linux.
- Parse `goget://add?url=...&filename=...` on startup (`getCurrent()`) and on
  `on_open_url`.
- Verify the bundled `.desktop` file contains `%u` in `Exec` (tauri issue #16014).
- Add "Copy GoGet link" / "Add URL" UI. Nothing else to install; works from any
  browser, file manager, or script.

**Phase 1 — the real integration (1–2 weeks): intercepting extension → local API.**
- Expose `POST 127.0.0.1:<port>/api/v1/add` (URL, cookies, referrer, filename,
  headers) with a per-install token generated by GoGet and pasted once into the
  extension's options (mirrors aria2's `--rpc-secret` UX).
- One extension codebase (plain JS/WXT) targeting MV3 (Chrome/Edge/Brave) and
  Firefox (`browser.downloads`), permissions: `downloads`, `cookies`,
  `notifications`, `host_permissions: ["http://localhost/*", "http://127.0.0.1/*"]`
  + optional per-site for cookie reading.
- Behavior: `onCreated` → POST → on ack `cancel()+erase()`; on failure leave the
  browser download untouched and notify. Respect a per-site whitelist/blacklist
  in options (huge files → GoGet; small files/streaming → browser).
- Publish: Chrome Web Store + AMO (AMO needs fixed `gecko.id`).

**Phase 2 — optional: native messaging helper.**
- Add `goget-nm-host` binary using the `native_messaging` crate (codec + manifest
  installer for all Chromium-family browsers + Firefox).
- Install manifests for the user at first run (or `.deb` postinst for system-wide),
  reusing the same extension with `connectNative` when available and RPC as
  fallback.
- Gains: closed-app handoff with queued add, immunity to future MV3
  private-network restrictions. Costs: extension ID pinning (fixed key / CWS ID),
  per-browser manifest paths, store review notes.

### Assumptions / open questions
- GoGet currently has (or will add) a local HTTP API with auth token — Phase 1
  depends on it.
- Chrome-assigned extension IDs pin the NM manifest's `allowed_origins`; the
  exact ID is only known after first store upload (use a fixed unpacked key for
  development).
- The extension cannot capture downloads started outside the browser (wget,
  other apps) under any architecture.
