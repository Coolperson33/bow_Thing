// Bow-Thing — orchestrates BLE -> motion -> visualizer + meters + MIDI out.

import { BowThingBLE } from './ble.js';
import { MotionProcessor } from './motion.js';
import { Visualizer } from './viz.js';
import { MidiOut } from './midiout.js';
import { AXES, defaultMapping, mapAxis } from './mapping.js';
import { buildUI } from './ui.js';
import {
  listPresets, savePreset, loadPreset, deletePreset,
  lastPresetName, exportPreset, importPreset,
} from './presets.js';

const ble    = new BowThingBLE();
const motion = new MotionProcessor();
const midi   = new MidiOut();
const viz    = new Visualizer(document.getElementById('viz'));

const state = {
  mapping: defaultMapping(),
  settings: motion.settings,   // same reference — sliders mutate it live
};

let ui = buildUI(state, () => {});   // onChange not needed (state mutated in place)

// ---- DOM refs ----
const $ = (id) => document.getElementById(id);
const statusEl = $('status');

function setStatus(text, cls) {
  statusEl.textContent = text;
  statusEl.className = 'status status--' + cls;
}

// ---------------- BLE ----------------
ble.onTelemetry = (tele) => motion.update(tele);
ble.onConnect = () => {
  setStatus('CONNECTED', 'on');
  $('led').classList.add('led--on');
  $('btn-zero').disabled = false;
  $('btn-connect').textContent = 'DISCONNECT';
  motion.zero();   // start centered on the current pose
};
ble.onDisconnect = () => {
  setStatus('DISCONNECTED', 'off');
  $('led').classList.remove('led--on');
  $('btn-zero').disabled = true;
  $('btn-connect').textContent = 'CONNECT';
};

$('btn-connect').addEventListener('click', async () => {
  if (ble.connected) { ble.disconnect(); return; }
  try {
    setStatus('CONNECTING…', 'off');
    await ble.connect();
  } catch (err) {
    console.error(err);
    setStatus('BLE ERROR', 'err');
  }
});

$('btn-zero').addEventListener('click', () => motion.zero());

// ---------------- MIDI out ----------------
async function initMidi() {
  try {
    const outs = await midi.init();
    midi.onPortsChanged = populateMidi;
    populateMidi(outs);
  } catch (err) {
    console.error(err);
    const sel = $('midi-out');
    sel.innerHTML = '<option>— Web MIDI unavailable —</option>';
  }
}
function populateMidi(outs) {
  const sel = $('midi-out');
  const prev = sel.value;
  sel.innerHTML = '';
  if (!outs.length) {
    sel.innerHTML = '<option value="">— no MIDI outputs —</option>';
    return;
  }
  for (const o of outs) {
    const opt = document.createElement('option');
    opt.value = o.id; opt.textContent = o.name;
    sel.appendChild(opt);
  }
  // prefer a loopMIDI-style port by default
  const loop = outs.find((o) => /loop|bow|virtual/i.test(o.name));
  sel.value = outs.some((o) => o.id === prev) ? prev : (loop ? loop.id : outs[0].id);
  midi.select(sel.value);
}
$('midi-out').addEventListener('change', (e) => midi.select(e.target.value));
$('btn-midi-refresh').addEventListener('click', () => populateMidi(midi.listOutputs()));

// ---------------- Presets ----------------
function applyState(data) {
  if (data.mapping) {
    for (const ax of AXES) {
      if (data.mapping[ax.key]) Object.assign(state.mapping[ax.key], data.mapping[ax.key]);
    }
  }
  if (data.settings) Object.assign(state.settings, data.settings);
  ui = buildUI(state, () => {});   // rebuild controls to reflect loaded values
}
function snapshot() {
  return { mapping: structuredClone(state.mapping), settings: structuredClone(state.settings) };
}
function refreshPresetList(selectName) {
  const sel = $('preset-select');
  const names = listPresets();
  sel.innerHTML = names.length ? '' : '<option value="">— none —</option>';
  for (const n of names) {
    const opt = document.createElement('option');
    opt.value = n; opt.textContent = n;
    sel.appendChild(opt);
  }
  if (selectName && names.includes(selectName)) sel.value = selectName;
}
$('preset-select').addEventListener('change', (e) => {
  const data = loadPreset(e.target.value);
  if (data) applyState(data);
});
$('btn-preset-save').addEventListener('click', () => {
  const name = $('preset-select').value;
  if (!name) return $('btn-preset-saveas').click();
  savePreset(name, snapshot());
});
$('btn-preset-saveas').addEventListener('click', () => {
  const name = prompt('Preset name:');
  if (!name) return;
  savePreset(name, snapshot());
  refreshPresetList(name);
});
$('btn-preset-delete').addEventListener('click', () => {
  const name = $('preset-select').value;
  if (name && confirm(`Delete preset "${name}"?`)) { deletePreset(name); refreshPresetList(); }
});
$('btn-preset-export').addEventListener('click', () => {
  exportPreset($('preset-select').value || 'preset', snapshot());
});
$('btn-preset-import').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const name = await importPreset(file);
    refreshPresetList(name);
    const data = loadPreset(name);
    if (data) applyState(data);
  } catch (err) { console.error(err); alert('Could not import preset.'); }
  e.target.value = '';
});

// ---------------- Render / output loop ----------------
function tick() {
  const out = motion.out;

  viz.setOrientation(motion.relQuat);
  viz.render(out.speed);

  // meters + MIDI
  for (const ax of AXES) {
    const raw = out[ax.key];
    const cfg = state.mapping[ax.key];
    const val = mapAxis(raw, cfg, ax.bipolar);
    // Drive the bar from the actual mapped value, so INVERT (and range/curve)
    // visibly flips the bar direction — obvious feedback for what invert does.
    if (ui.meters[ax.key]) {
      const pct = val == null ? 0 : (val / 127) * 100;
      ui.meters[ax.key].style.width = Math.max(0, Math.min(100, pct)) + '%';
    }
    if (val != null) midi.send(cfg.channel, cfg.cc, val);
  }

  requestAnimationFrame(tick);
}

// ---------------- Boot ----------------
if (!ble.supported) setStatus('NO WEB BLUETOOTH', 'err');
refreshPresetList(lastPresetName());
const last = lastPresetName();
if (last) { const d = loadPreset(last); if (d) applyState(d); }
initMidi();
requestAnimationFrame(tick);
