// Preset storage in localStorage. A preset = { mapping, settings }.

const KEY = 'bowthing.presets.v1';
const LAST = 'bowthing.lastPreset';

function readAll() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; }
  catch { return {}; }
}
function writeAll(obj) {
  localStorage.setItem(KEY, JSON.stringify(obj));
}

export function listPresets() {
  return Object.keys(readAll()).sort();
}

export function savePreset(name, data) {
  const all = readAll();
  all[name] = structuredClone(data);
  writeAll(all);
  localStorage.setItem(LAST, name);
}

export function loadPreset(name) {
  const all = readAll();
  return all[name] ? structuredClone(all[name]) : null;
}

export function deletePreset(name) {
  const all = readAll();
  delete all[name];
  writeAll(all);
}

export function lastPresetName() {
  return localStorage.getItem(LAST) || null;
}

export function exportPreset(name, data) {
  const blob = new Blob([JSON.stringify({ name, ...data }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `bowthing-${name || 'preset'}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function importPreset(file) {
  const text = await file.text();
  const obj = JSON.parse(text);
  const name = obj.name || file.name.replace(/\.json$/i, '');
  const data = { mapping: obj.mapping, settings: obj.settings };
  savePreset(name, data);
  return name;
}
