# bow_Thing

A motion-controlled MIDI instrument for a bow. An **ESP32 + BNO085** motion sensor
mounts on the bow and streams its orientation and movement over Bluetooth to a
**retro web app**, which turns your gestures into MIDI to control sound in a DAW
(e.g. Ableton) - with a live 3D visualizer.

*Created by Leah Richerson.*

---

## What it does

- **Tilt / roll / turn the bow** → three independent MIDI controls (map each to reverb,
  filter, pitch - anything).
- **Move faster / slower** → a fourth "speed" control that swells up and eases back to 0.
- **Map everything in the app's interface** (CC number, range, curve, invert) instead of
  fiddly DAW MIDI-learn.
- **Live 3D visualizer** of the bow, glowing with your motion.
- **Save/load presets**, tweak smoothing/sensitivity live.

## How it's built

```
ESP32 + BNO085  --Web Bluetooth-->  web app  --Web MIDI-->  loopMIDI  -->  Ableton
 (streams motion)               (3D + mapping + presets)
```

**Tech:** ESP32 (Arduino/C++), Adafruit BNO085 IMU, custom BLE GATT service,
Web Bluetooth, Web MIDI, Three.js, Vite.

## Repo layout

| Path | What |
|------|------|
| `bow_thing_ble/` | **Main firmware** - streams motion over a custom BLE service. |
| `bow_thing/` | Fallback firmware - device appears directly as a BLE-MIDI controller. |
| `app/` | The web app (Vite + Three.js). See `app/README.md` to run it. |
| `HOW-IT-WORKS.md` | Full guided explanation of the whole codebase + showcase ideas. |

## Quick start

1. **Firmware:** open `bow_thing_ble/bow_thing_ble.ino` in the Arduino IDE, install the
   *Adafruit BNO08x* library, select board **DOIT ESP32 DEVKIT V1**, and upload.
   Wire the BNO085: VIN→5V, GND→GND, SDA→GPIO21, SCL→GPIO22.
2. **App:**
   ```bash
   cd app
   npm install
   npm run dev
   ```
   Open the localhost URL in **Chrome/Edge**, click **CONNECT**, pick **Bow-Thing**.
3. Route the app's MIDI out to Ableton via a **loopMIDI** virtual port (see `app/README.md`).

## Learn how it works

Read **[HOW-IT-WORKS.md](HOW-IT-WORKS.md)** - a detailed, beginner-friendly tour of the
concepts (IMU, quaternions, BLE, MIDI), the firmware, every web-app module, and ideas for
performing with it.
