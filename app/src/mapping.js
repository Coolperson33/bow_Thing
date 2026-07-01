// Per-axis mapping: normalized motion value -> MIDI CC value (0..127).

export const AXES = [
  { key: 'x',     name: 'X · ROLL',  bipolar: true  },
  { key: 'y',     name: 'Y · PITCH', bipolar: true  },
  { key: 'z',     name: 'Z · YAW',   bipolar: true  },
  { key: 'speed', name: 'SPEED',     bipolar: false },
];

export function defaultMapping() {
  return {
    x:     { enabled: true, cc: 20, channel: 1, min: 0, max: 127, curve: 'lin', invert: false },
    y:     { enabled: true, cc: 21, channel: 1, min: 0, max: 127, curve: 'lin', invert: false },
    z:     { enabled: true, cc: 22, channel: 1, min: 0, max: 127, curve: 'lin', invert: false },
    speed: { enabled: true, cc: 23, channel: 1, min: 0, max: 127, curve: 'lin', invert: false },
  };
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// raw: -1..1 for bipolar axes, 0..1 for speed. Returns 0..127 or null if disabled.
export function mapAxis(raw, cfg, bipolar) {
  if (!cfg.enabled) return null;

  let t = bipolar ? (raw + 1) / 2 : raw;   // -> 0..1
  t = clamp(t, 0, 1);
  if (cfg.invert) t = 1 - t;

  if (cfg.curve === 'exp') t = t * t;
  else if (cfg.curve === 'log') t = Math.sqrt(t);

  const lo = clamp(cfg.min, 0, 127);
  const hi = clamp(cfg.max, 0, 127);
  return Math.round(lo + t * (hi - lo));
}
