# Bow-Thing — Web App

A retro control-surface + 3D visualizer for the Bow-Thing motion controller.
Connects to the device over **Web Bluetooth**, lets you map each motion axis to
MIDI, tweak feel (smoothing/sensitivity), save presets, and sends MIDI on to
Ableton. *Made by Leah Richerson.*

---

## What you need

- The device flashed with **`bow_thing_ble/bow_thing_ble.ino`** (the streaming
  firmware — NOT the older `bow_thing.ino` BLE-MIDI sketch).
- **Chrome or Edge** (Web Bluetooth + Web MIDI are not in Firefox/Safari).
- **Node.js** installed (for `npm`).
- **loopMIDI** (free) to create a virtual MIDI port Ableton can listen to.

---

## Run it

```bash
cd "Bow thing/app"
npm install      # first time only
npm run dev
```

Open the printed URL (e.g. `http://localhost:5173`) in **Chrome/Edge**.

> ⚠️ Web Bluetooth only works over `http://localhost` or HTTPS. Do **not** open
> `index.html` by double-clicking it (`file://` won't connect).

---

## Connect & use

1. Power on the device (flashed with the streaming firmware). Its serial monitor
   should say `advertising as "Bow-Thing"`.
2. In the app, click **CONNECT** → pick **Bow-Thing** in the browser chooser.
   Status turns green and the 3D bow starts moving.
3. Hold the device in its rest pose and click **ZERO** to center the axes.
4. Tilt / rotate → the **X/Y/Z** meters move; move it fast → **SPEED** rises and
   the visualizer glows.

### Sending to Ableton
1. Install **loopMIDI** and create a port (e.g. "BowThing").
2. In the app's **MIDI OUT** dropdown, select that loopMIDI port (the app tries
   to auto-pick a port with "loop"/"bow" in the name).
3. In Ableton: Preferences → Link/Tempo/MIDI → enable **Remote** on the loopMIDI
   input. Then `Ctrl+M`, click a parameter, wiggle an axis to MIDI-learn it.
   You only do this **once per parameter** — after that, remap freely in the app.

### Mapping (in the app, no more MIDI-learn fiddling)
Each axis row (X/Y/Z/Speed) has:
- **ON** — enable/disable sending.
- **CC #** / **CHANNEL** — which MIDI Control Change it sends.
- **MIN / MAX** — output range (set MIN > MAX to invert via range).
- **CURVE** — `lin`, `exp` (slow start), or `log` (fast start).
- **INVERT** — flip direction.

### Settings (live feel)
- **SMOOTHING** — lower = smoother/steadier, higher = snappier.
- **DEADZONE °** — ignore tiny tilt around rest.
- **TILT RANGE °** — degrees of tilt for full-scale (lower = more sensitive).
- **SPEED NOISE FLOOR / FULL-SCALE / ATTACK / DECAY** — shape the speed value.

### Presets
Save / Save As / Delete store mappings + settings in the browser. Export/Import
move them as `.json` files. The last-used preset auto-loads on launch.

---

## Architecture

```
ESP32 + BNO085  --Web Bluetooth-->  this web app  --Web MIDI-->  loopMIDI  -->  Ableton
 (streams quat + accel)        (3D, mapping, settings, presets)
```

The device just streams raw motion; the app does all the processing. Settings
like smoothing are applied here in real time (no re-flashing).

## Troubleshooting
- **No "Bow-Thing" in the chooser** — device not powered / not flashed with the
  streaming firmware / already connected to another tab. Close other tabs.
- **Connects then drops** — power issue on the device; feed the BNO085 `VIN`
  from **5V**, not 3V3 (see the firmware notes).
- **No MIDI in Ableton** — confirm the loopMIDI port is selected in the app AND
  enabled as a Remote input in Ableton.
- **Fallback for a live demo** — the original `bow_thing.ino` + MIDIberry path
  still works if the app/Bluetooth misbehaves.
