'use strict';

const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:7497';
const DEFAULT_SETTINGS = {
  enabled: true,
  confirmBeforeHandoff: false,
  siteMode: 'all',
  sites: [],
  bridgeUrl: DEFAULT_BRIDGE_URL,
  token: '',
};

const fields = {
  enabled: document.getElementById('enabled'),
  confirmBeforeHandoff: document.getElementById('confirm'),
  siteMode: document.getElementById('site-mode'),
  sites: document.getElementById('sites'),
  bridgeUrl: document.getElementById('bridge-url'),
  token: document.getElementById('token'),
};

chrome.storage.sync.get(DEFAULT_SETTINGS).then((settings) => {
  fields.enabled.checked = settings.enabled;
  fields.confirmBeforeHandoff.checked = settings.confirmBeforeHandoff;
  fields.siteMode.value = settings.siteMode;
  fields.sites.value = settings.sites.join('\n');
  fields.bridgeUrl.value = settings.bridgeUrl;
  fields.token.value = settings.token;
});

document.getElementById('save').addEventListener('click', async () => {
  const sites = fields.sites.value
    .split('\n')
    .map((line) => line.trim().toLowerCase())
    .filter(Boolean);
  await chrome.storage.sync.set({
    enabled: fields.enabled.checked,
    confirmBeforeHandoff: fields.confirmBeforeHandoff.checked,
    siteMode: fields.siteMode.value,
    sites,
    bridgeUrl: fields.bridgeUrl.value.trim() || DEFAULT_BRIDGE_URL,
    token: fields.token.value.trim(),
  });
  const status = document.getElementById('save-status');
  status.textContent = 'Saved';
  setTimeout(() => (status.textContent = ''), 2000);
});

document.getElementById('test').addEventListener('click', async () => {
  const status = document.getElementById('test-status');
  const base = (fields.bridgeUrl.value.trim() || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
  status.textContent = 'Testing…';
  try {
    const response = await fetch(base + '/api/v1/ping');
    status.textContent = response.ok
      ? 'GoGet is reachable'
      : `Unexpected response: HTTP ${response.status}`;
  } catch {
    status.textContent = 'Could not reach GoGet — is the app running?';
  }
});
