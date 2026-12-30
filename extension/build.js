// Validates manifest.json and every asset it references. No dependencies.
'use strict';

const fs = require('fs');
const path = require('path');

const root = __dirname;
let failures = 0;

function fail(message) {
  console.error(`error: ${message}`);
  failures += 1;
}

function referencedFiles(manifest) {
  const files = new Set();
  const add = (value) => {
    if (typeof value === 'string') files.add(value);
  };
  for (const icon of Object.values(manifest.icons || {})) add(icon);
  const action = manifest.action || {};
  add(action.default_popup);
  for (const icon of Object.values(action.default_icon || {})) add(icon);
  if (manifest.options_ui && manifest.options_ui.page) add(manifest.options_ui.page);
  const background = manifest.background || {};
  add(background.service_worker);
  for (const script of background.scripts || []) add(script);
  return files;
}

function htmlAssetRefs(filePath) {
  const refs = new Set();
  const source = fs.readFileSync(path.join(root, filePath), 'utf8');
  for (const match of source.matchAll(/(?:src|href)="([^"#:]+)"/g)) {
    if (!/^(https?:)?\/\//.test(match[1])) refs.add(match[1]);
  }
  return refs;
}

const manifestPath = path.join(root, 'manifest.json');
let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch (err) {
  fail(`manifest.json is not valid JSON: ${err.message}`);
  process.exit(1);
}

if (manifest.manifest_version !== 3) fail('manifest_version must be 3');
if (!manifest.name) fail('missing name');
if (!manifest.version) fail('missing version');
for (const required of ['downloads', 'storage', 'notifications']) {
  if (!(manifest.permissions || []).includes(required)) fail(`missing permission: ${required}`);
}
if (!manifest.background || !manifest.background.service_worker) {
  fail('missing background.service_worker');
}

for (const file of referencedFiles(manifest)) {
  if (!fs.existsSync(path.join(root, file))) fail(`manifest references missing file: ${file}`);
}

for (const page of ['popup.html', 'options.html']) {
  const pagePath = path.join(root, page);
  if (!fs.existsSync(pagePath)) {
    fail(`missing page: ${page}`);
    continue;
  }
  for (const ref of htmlAssetRefs(page)) {
    if (!fs.existsSync(path.join(root, ref))) fail(`${page} references missing file: ${ref}`);
  }
}

for (const script of ['background.js', 'popup.js', 'options.js']) {
  const source = fs.readFileSync(path.join(root, script), 'utf8');
  new Function(source); // Syntax check (background.js is also a valid classic script).
}

if (failures > 0) {
  console.error(`build failed with ${failures} error(s)`);
  process.exit(1);
}
console.log(`goget extension ${manifest.version}: manifest and assets OK`);
