'use strict';

const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:7497';

const enabledInput = document.getElementById('enabled');
const bridgeStatus = document.getElementById('bridge-status');

chrome.storage.sync
  .get({ enabled: true, bridgeUrl: DEFAULT_BRIDGE_URL, token: '' })
  .then((settings) => {
    enabledInput.checked = settings.enabled;
    checkBridge(settings.bridgeUrl);
  });

enabledInput.addEventListener('change', () => {
  chrome.storage.sync.set({ enabled: enabledInput.checked });
});

document.getElementById('open-options').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

async function checkBridge(bridgeUrl) {
  const base = (bridgeUrl || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
  try {
    const response = await fetch(base + '/api/v1/ping', { method: 'GET' });
    if (response.ok) {
      bridgeStatus.textContent = 'Reachable';
      bridgeStatus.className = 'status ok';
      return;
    }
  } catch {
    // fall through
  }
  bridgeStatus.textContent = 'Not running';
  bridgeStatus.className = 'status bad';
}
