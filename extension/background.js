// GoGet download interception: onCreated -> POST to the GoGet local bridge ->
// on ack cancel + erase the browser's copy (ack-then-cancel). Any failure
// leaves the browser download untouched.
'use strict';

const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:7497';
const MENU_LINK_ID = 'goget-download-link';
const NOTIFY_FAIL_COOLDOWN_MS = 30_000;

const DEFAULT_SETTINGS = {
  enabled: true,
  confirmBeforeHandoff: false,
  siteMode: 'all', // 'all' | 'except' | 'only'
  sites: [],
  bridgeUrl: DEFAULT_BRIDGE_URL,
  token: '',
};

const pendingByNotification = new Map(); // notificationId -> downloadId
let lastFailureNotifyAt = 0;

function getSettings() {
  return chrome.storage.sync.get(DEFAULT_SETTINGS);
}

function normalizeHost(entry) {
  return String(entry || '').trim().toLowerCase().replace(/^\*\./, '').replace(/\/.*$/, '');
}

function hostMatches(hostname, entry) {
  const host = normalizeHost(entry);
  if (!host) return false;
  return hostname === host || hostname.endsWith('.' + host);
}

function siteAllowed(hostname, settings) {
  if (settings.siteMode === 'only') {
    return settings.sites.some((entry) => hostMatches(hostname, entry));
  }
  if (settings.siteMode === 'except') {
    return !settings.sites.some((entry) => hostMatches(hostname, entry));
  }
  return true;
}

function parseUrl(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function isInterceptableUrl(url) {
  const parsed = parseUrl(url);
  if (!parsed) return false;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  // Never hand off loopback traffic; avoids handoff loops through the bridge.
  return host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]' && host !== '0.0.0.0';
}

function basename(path) {
  if (!path) return '';
  const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return idx >= 0 ? path.slice(idx + 1) : path;
}

async function collectCookies(url) {
  try {
    const cookies = await chrome.cookies.getAll({ url });
    return cookies.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path }));
  } catch {
    // Host permission for the download URL was not granted; hand off without cookies.
    return [];
  }
}

function notifyFailureOnce(message) {
  const now = Date.now();
  if (now - lastFailureNotifyAt < NOTIFY_FAIL_COOLDOWN_MS) return;
  lastFailureNotifyAt = now;
  chrome.notifications
    .create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: 'GoGet',
      message,
    })
    .catch(() => {});
}

const TOKEN_SETUP_NOTIFICATION = 'goget-token-setup';
let lastSetupNotifyAt = 0;

// The bridge token cannot be discovered automatically (WebExtensions have no
// filesystem access and the token must never be served unauthenticated), so
// when it is missing or rejected we surface a prompt that opens the options
// page where the token from GoGet's settings can be pasted.
function notifySetupNeeded(message) {
  const now = Date.now();
  if (now - lastSetupNotifyAt < NOTIFY_FAIL_COOLDOWN_MS) return;
  lastSetupNotifyAt = now;
  chrome.notifications
    .create(TOKEN_SETUP_NOTIFICATION, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: 'Connect GoGet',
      message,
      buttons: [{ title: 'Add the token' }],
    })
    .catch(() => {});
}

function openSetup() {
  chrome.runtime.openOptionsPage().catch(() => {});
}

async function sendToAdd(settings, item) {
  const url = item.finalUrl || item.url;
  const base = (settings.bridgeUrl || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
  const body = {
    url,
    finalUrl: item.finalUrl || '',
    filename: basename(item.filename || ''),
    referrer: item.referrer || '',
    cookies: await collectCookies(url),
  };
  if (!settings.token) {
    notifySetupNeeded(
      'Add your GoGet pairing token to intercept downloads. This download continues in the browser.',
    );
    return false;
  }
  let response;
  try {
    response = await fetch(base + '/api/v1/add', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GoGet-Token': settings.token || '',
      },
      body: JSON.stringify(body),
    });
  } catch {
    notifyFailureOnce('GoGet is not reachable. Download left in the browser.');
    return false;
  }
  if (!response.ok) {
    if (response.status === 401) {
      notifySetupNeeded(
        'GoGet rejected the handoff token. Copy the current token from the GoGet app settings.',
      );
    } else {
      notifyFailureOnce('GoGet could not take this download. It continues in the browser.');
    }
    return false;
  }
  return true;
}

async function handoff(item) {
  const settings = await getSettings();
  const accepted = await sendToAdd(settings, item);
  if (!accepted) return; // Browser download continues untouched.

  // Ack-then-cancel: re-check the item; never cancel something that already
  // finished (the file would sit in both places).
  try {
    const [current] = await chrome.downloads.search({ id: item.id });
    if (current && (current.state === 'complete' || current.state === 'interrupted')) return;
    await chrome.downloads.cancel(item.id);
    await chrome.downloads.erase({ id: item.id });
  } catch {
    // The download finished before the cancel landed; leave everything as is.
  }
}

async function handleCreated(item) {
  const settings = await getSettings();
  if (!settings.enabled) return;
  const url = item.finalUrl || item.url;
  if (!isInterceptableUrl(url)) return;
  const parsed = parseUrl(url);
  if (!siteAllowed(parsed.hostname.toLowerCase(), settings)) return;

  if (settings.confirmBeforeHandoff) {
    try {
      const notificationId = await chrome.notifications.create({
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/icon128.png'),
        title: 'Download with GoGet?',
        message: basename(item.filename || url) || url,
        buttons: [{ title: 'Send to GoGet' }, { title: 'Keep in browser' }],
      });
      pendingByNotification.set(notificationId, item.id);
    } catch {
      await handoff(item);
    }
    return;
  }

  await handoff(item);
}

chrome.downloads.onCreated.addListener((item) => {
  handleCreated(item).catch(() => {});
});

chrome.notifications.onButtonClicked.addListener((notificationId, buttonIndex) => {
  if (notificationId === TOKEN_SETUP_NOTIFICATION) {
    if (buttonIndex === 0) openSetup();
    return;
  }
  const downloadId = pendingByNotification.get(notificationId);
  pendingByNotification.delete(notificationId);
  chrome.notifications.clear(notificationId).catch(() => {});
  if (downloadId === undefined || buttonIndex !== 0) return;
  chrome.downloads
    .search({ id: downloadId })
    .then(([item]) => {
      if (item) return handoff(item);
    })
    .catch(() => {});
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (notificationId === TOKEN_SETUP_NOTIFICATION) openSetup();
});

chrome.notifications.onClosed.addListener((notificationId) => {
  pendingByNotification.delete(notificationId);
});

// Manual fallback: deep link, no cookies, browser asks before launching GoGet.
chrome.runtime.onInstalled.addListener((details) => {
  chrome.contextMenus.removeAll().catch(() => {});
  chrome.contextMenus.create({
    id: MENU_LINK_ID,
    title: 'Download with GoGet',
    contexts: ['link'],
  });
  // First run: walk the user straight to pairing.
  if (details.reason === 'install') openSetup();
});

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId !== MENU_LINK_ID || !info.linkUrl) return;
  const parsed = parseUrl(info.linkUrl);
  if (!parsed || !isInterceptableUrl(info.linkUrl)) return;
  const deepLink =
    'goget://add?url=' + encodeURIComponent(info.linkUrl) +
    '&filename=' + encodeURIComponent(basename(parsed.pathname));
  chrome.tabs.create({ url: deepLink }).catch(() => {
    notifyFailureOnce('Could not open the GoGet deep link. Copy the link into GoGet instead.');
  });
});
