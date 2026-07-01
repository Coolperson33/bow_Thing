// Builds the mapping rows + settings sliders from state and wires them.
// Returns { meters } where meters[axisKey] is the meter-fill element to drive.

import { AXES } from './mapping.js';

const SETTINGS = [
  { key: 'smoothing',      label: 'SMOOTHING',          min: 0.02, max: 1,   step: 0.01, dp: 2 },
  { key: 'deadzone',       label: 'DEADZONE °',         min: 0,    max: 10,  step: 0.1,  dp: 1 },
  { key: 'angleRange',     label: 'TILT RANGE ° (full)',min: 20,   max: 180, step: 1,    dp: 0 },
  { key: 'accelDeadzone',  label: 'SPEED NOISE FLOOR',  min: 0,    max: 3,   step: 0.05, dp: 2 },
  { key: 'speedFullScale', label: 'SPEED FULL-SCALE',   min: 2,    max: 40,  step: 0.5,  dp: 1 },
  { key: 'speedAttack',    label: 'SPEED ATTACK',       min: 0.05, max: 1,   step: 0.01, dp: 2 },
  { key: 'speedDecay',     label: 'SPEED DECAY',        min: 0.01, max: 0.5, step: 0.01, dp: 2 },
];

const CURVES = ['lin', 'exp', 'log'];

export function buildUI(state, onChange) {
  const meters = {};

  // ---- Mapping rows ----
  const mapRoot = document.getElementById('map-rows');
  mapRoot.innerHTML = '';
  for (const ax of AXES) {
    const cfg = state.mapping[ax.key];
    const row = document.createElement('div');
    row.className = 'map-row';
    row.innerHTML = `
      <div class="map-row-head">
        <span class="map-row-name">${ax.name}</span>
        <label class="field field--check">
          <input type="checkbox" class="f-enabled" ${cfg.enabled ? 'checked' : ''}/> ON
        </label>
      </div>
      <div class="map-row-grid">
        <div class="field"><label>CC #</label><input type="number" class="f-cc" min="0" max="127" value="${cfg.cc}"/></div>
        <div class="field"><label>CHANNEL</label><input type="number" class="f-channel" min="1" max="16" value="${cfg.channel}"/></div>
        <div class="field"><label>MIN</label><input type="number" class="f-min" min="0" max="127" value="${cfg.min}"/></div>
        <div class="field"><label>MAX</label><input type="number" class="f-max" min="0" max="127" value="${cfg.max}"/></div>
        <div class="field"><label>CURVE</label><select class="f-curve">${CURVES.map((c) => `<option ${c === cfg.curve ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
        <label class="field field--check"><input type="checkbox" class="f-invert" ${cfg.invert ? 'checked' : ''}/> INVERT</label>
      </div>
      <div class="map-row-meter"><div class="meter"><div class="meter-fill"></div></div></div>
    `;
    mapRoot.appendChild(row);

    const num = (sel) => row.querySelector(sel);
    num('.f-enabled').addEventListener('change', (e) => { cfg.enabled = e.target.checked; onChange(); });
    num('.f-cc').addEventListener('input', (e) => { cfg.cc = clampInt(e.target.value, 0, 127); onChange(); });
    num('.f-channel').addEventListener('input', (e) => { cfg.channel = clampInt(e.target.value, 1, 16); onChange(); });
    num('.f-min').addEventListener('input', (e) => { cfg.min = clampInt(e.target.value, 0, 127); onChange(); });
    num('.f-max').addEventListener('input', (e) => { cfg.max = clampInt(e.target.value, 0, 127); onChange(); });
    num('.f-curve').addEventListener('change', (e) => { cfg.curve = e.target.value; onChange(); });
    num('.f-invert').addEventListener('change', (e) => { cfg.invert = e.target.checked; onChange(); });

    meters[ax.key] = row.querySelector('.meter-fill');
  }

  // ---- Settings sliders ----
  const setRoot = document.getElementById('settings');
  setRoot.innerHTML = '';
  for (const s of SETTINGS) {
    const wrap = document.createElement('div');
    wrap.className = 'setting';
    const val = state.settings[s.key];
    wrap.innerHTML = `
      <div class="setting-head"><span>${s.label}</span><span class="val">${fmt(val, s.dp)}</span></div>
      <input type="range" min="${s.min}" max="${s.max}" step="${s.step}" value="${val}"/>
    `;
    setRoot.appendChild(wrap);
    const slider = wrap.querySelector('input');
    const out = wrap.querySelector('.val');
    slider.addEventListener('input', (e) => {
      const v = parseFloat(e.target.value);
      state.settings[s.key] = v;
      out.textContent = fmt(v, s.dp);
      onChange();
    });
  }

  meters.speed = document.getElementById('speed-meter');
  return { meters };
}

function clampInt(v, lo, hi) {
  v = parseInt(v, 10);
  if (isNaN(v)) v = lo;
  return Math.max(lo, Math.min(hi, v));
}
function fmt(v, dp) { return Number(v).toFixed(dp); }
