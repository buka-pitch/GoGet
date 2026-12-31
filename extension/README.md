# GoGet Browser Integration Extension

A WebExtension that intercepts browser downloads and hands them to the GoGet
desktop app. Chromium-first (Manifest V3), Firefox-compatible at low cost.

## Approach

There is exactly one interception point that works on both target browsers: the
WebExtension `downloads` API. The extension watches `downloads.onCreated`,
sends the download's URL (plus cookies and referrer when permitted) to GoGet
over a local HTTP bridge, and only cancels the browser's copy after GoGet
acknowledges the handoff (**ack-then-cancel**). If GoGet is not running, or the
bridge rejects the request, the extension does nothing: the browser download
continues untouched, which is the graceful-degradation path.

| Piece | Choice |
| --- | --- |
| Interception | `downloads.onCreated` → handoff → on ack `downloads.cancel(id)` + `downloads.erase({id})` |
| Transport | Local HTTP bridge served by the GoGet app at `http://127.0.0.1:7497` |
| Fallback | Context-menu "Download with GoGet" opens a `goget://add?url=…` deep link (no cookies; browser asks before launching GoGet) |
| Cancel race | Mitigated by ack-then-cancel; if the browser download already completed, it is left alone |
| Degradation | Bridge unreachable / token wrong / site disabled → browser downloads normally |
| Pairing | Token is pasted once in the options page (from GoGet Settings → "Copy pairing token"); a missing or rejected token triggers a "Connect GoGet" notification whose button opens the options page, and the options page opens automatically on first install |

## Permission model

| Permission | Why |
| --- | --- |
| `downloads` | Observe and cancel the browser's download (the interception itself) |
| `storage` | Save settings (enabled state, per-site rules, bridge URL/token) |
| `notifications` | Confirm-before-handoff prompt and handoff failure notices |
| `contextMenus` | Manual "Download with GoGet" fallback on links |
| `host_permissions: http://localhost/*, http://127.0.0.1/*` | POST to the local GoGet bridge from the service worker |
| `cookies` + optional host permissions (`http://*/*`, `https://*/*`) | Forward session cookies so GoGet can download authenticated files. Granted only if the user opts in via the browser's permission prompt; without it, handoffs simply omit cookies. |

The extension needs no access to web page content: there are no content
scripts, and it never reads page data.

## Handoff protocol (GoGet desktop bridge)

The GoGet app (src-tauri) serves a minimal authenticated JSON API on
`127.0.0.1` while it runs. The listener is additive: existing Tauri commands
and the HTTP download engine are untouched.

```
GET  /api/v1/ping
     → 200 {"ok":true,"app":"goget","version":"…"}
     Used by the popup to show whether GoGet is reachable.

POST /api/v1/add
     Headers: X-GoGet-Token: <token>   (see "Token pairing" below)
     Body:    {"url":"https://…","filename":"suggested.ext","referrer":"https://…",
               "finalUrl":"https://…","cookies":[{"name":"…","value":"…"}]}
     → 202 {"ok":true,"id":"<download id>"}   (GoGet accepted; safe to cancel)
     → 4xx/5xx {"ok":false,"error":"…"}       (extension leaves the download alone)
```

GoGet probes the URL, resolves the destination under the user's default
download folder (honouring the suggested filename), and starts the download
with the normal multi-connection engine. Cookies are currently recorded in the
handoff payload; the engine applies them to the probe/download requests when
present.

### Token pairing

The bridge requires a per-install token, stored by the app at
`<app-data-dir>/goget/bridge-token` (on Linux:
`~/.local/share/dev.goget.desktop/goget/bridge-token`). The app generates it on
first launch. Paste it once into the extension's options page together with the
bridge URL (default `http://127.0.0.1:7497`). Requests without a valid token
are rejected with 401; the extension then leaves the browser download alone.

## Extension behavior and settings

Popup:

- Global enable/disable switch (instant; applies to new downloads).
- Bridge status (reachable/unreachable) with the configured URL.
- Button to open the options page.

Options page:

- **Enabled**: master switch for interception.
- **Per-site mode**: `All sites` (default) / `All except…` / `Only…`, with a
  list of hostnames. A site entry matches its subdomains (`example.com` also
  matches `cdn.example.com`).
- **Confirm before handoff**: when on, a notification with
  *Send to GoGet* / *Keep in browser* buttons is shown for each download
  instead of handing off automatically.
- **Bridge URL** and **GoGet token**.

Downloads from `localhost`/`127.0.0.1` are always ignored (avoids handoff
loops), as are non-`http(s)` URLs.

## Browser targets

- **Chromium (Chrome, Edge, Brave, Chromium)**: Manifest V3 service worker.
  Primary target; load unpacked for development.
- **Firefox**: same codebase as an MV3 add-on. The manifest carries
  `browser_specific_settings.gecko.id` and a `background.scripts` entry in
  addition to `service_worker` (Firefox 121+ ignores the service worker and
  runs the event page; Chrome ignores `scripts`). Cookies and
  `downloads.cancel` behave the same; the deep-link fallback works unchanged.

## Repository layout

```
extension/            this extension (plain JS, no build toolchain)
  manifest.json       MV3 manifest (Chromium-first, Firefox-compatible)
  background.js       service worker: interception, handoff, notifications
  popup.html/.js      quick toggle + bridge status
  options.html/.js    per-site rules, confirm toggle, bridge settings
  build.js            manifest/asset validation (npm run build)
src-tauri/src/bridge.rs   additive localhost handoff listener (GoGet side)
```

## Development

```
cd extension
npm run build        # validates manifest.json and referenced assets
```

Load in Chrome/Chromium: `chrome://extensions` → Developer mode →
*Load unpacked* → select `extension/`.

Manual test: see `docs` section below.

## Manual test checklist

1. Build GoGet (`npm run tauri dev` or a packaged build) and leave it running.
2. Copy the token from `~/.local/share/dev.goget.desktop/goget/bridge-token`
   into the extension options, keep the default bridge URL, save.
3. Popup shows "GoGet is reachable".
4. Download any public file (e.g. a Linux ISO or `https://speed.hetzner.de/10MB.bin`).
   Expected: the entry appears in GoGet and starts with multiple connections;
   the browser's download is cancelled and disappears from the shelf.
5. Disable GoGet (quit the app), download again. Expected: the browser download
   proceeds normally; no errors surfaced.
6. Options → mode "All except…" with the current site → download. Expected:
   browser downloads normally.
7. Enable "Confirm before handoff", download. Expected: a notification with
   two buttons; "Keep in browser" leaves the download running, "Send to GoGet"
   hands it off.
8. Right-click a link → "Download with GoGet". Expected: the browser asks to
   open GoGet; after confirming, GoGet starts the download (no cookies sent).
