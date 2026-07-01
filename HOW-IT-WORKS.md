# Bow-Thing — How It Works (a guided tour)

This document explains the **entire** Bow-Thing project so you actually understand
what you built — the libraries, the concepts, and the logic of every part. It's
written to be read top-to-bottom. The last section has ideas for showing it to a
cellist.

> TL;DR of the whole system: a motion sensor on a bow measures how it's oriented
> and how hard it's moving, sends those numbers over Bluetooth to a web page,
> the web page turns them into MIDI, and MIDI controls sound in Ableton.

---

## 1. The big picture

```
  ┌─────────────────────┐        ┌──────────────────────────────┐        ┌───────────┐
  │  ESP32 + BNO085      │  BLE   │  Web app (Chrome, localhost) │  MIDI  │  Ableton  │
  │  (on the bow)        │──────▶ │  motion math · 3D · mapping  │──────▶ │  (sound)  │
  │  measures motion     │ notify │  → makes MIDI                │ loop   │           │
  └─────────────────────┘        └──────────────────────────────┘  MIDI  └───────────┘
```

There are **two programs** you wrote:

1. **Firmware** — C++ running on the ESP32 microcontroller. Its whole job: read
   the motion sensor and broadcast the raw numbers over Bluetooth.
2. **Web app** — JavaScript running in Chrome. It receives those numbers, does all
   the "thinking" (smoothing, zeroing, mapping), draws the 3D visual, and emits MIDI.

This split is deliberate — we call it **"thin device, smart app."** The device stays
dumb and simple (just stream sensor data); all the logic lives in the app where it's
easy to change, needs no re-flashing, and can show a UI. Everything you tweak
(smoothing, sensitivity, which axis controls what) happens in the app.

---

## 2. Concepts primer (read this once, everything else clicks)

**IMU (Inertial Measurement Unit).** The BNO085 is a chip with three tiny sensors:
an accelerometer (measures acceleration incl. gravity), a gyroscope (measures rotation
speed), and a magnetometer (a compass). On its own each is noisy/incomplete.

**Sensor fusion.** The BNO085 has an on-chip processor that mathematically *fuses*
those three into one clean answer: "what orientation am I in right now?" This is huge —
it means we don't have to do the hard, drift-prone math ourselves. It hands us a stable
orientation ~100×/second. This is why we chose the BNO085 over a cheap raw IMU.

**Orientation as a quaternion.** The fused orientation comes out as a **quaternion** —
four numbers `(w, x, y, z)`. A quaternion is just a compact, glitch-free way to describe
"how something is rotated in 3D." You don't need to intuit the four numbers; you need two
facts: (a) it fully describes any 3D rotation, and (b) unlike other representations it
never hits "gimbal lock" (a failure where two axes collapse into one). That's why 3D
software and IMUs use quaternions internally.

**Euler angles (roll / pitch / yaw).** Humans think in three separate tilts:
- **roll** = tipping side to side (like a steering-wheel motion / barrel roll)
- **pitch** = nose up / nose down
- **yaw** = turning left / right (like shaking your head "no")

These are easy to reason about but suffer gimbal lock, so we keep quaternions for the
3D visual and convert to roll/pitch/yaw only when we need human-friendly numbers to map
to MIDI. Converting quaternion → Euler is a standard formula (it's in `motion.js`).

**I²C.** The wire protocol the ESP32 uses to talk to the BNO085 — just two signal wires
(SDA = data, SCL = clock) plus power and ground. "Address 0x4A" is the sensor's ID on
that little 2-wire bus.

**MIDI + Control Change (CC).** MIDI is the decades-old language musical gear uses to talk.
A **Control Change** message says "knob #N is now at value V (0–127)." That's it. Reverb,
filter, volume — in a DAW they're all just "some CC number I chose to map." We send four
CCs (one per motion axis). 0–127 is the classic 7-bit MIDI range; 64 is the middle.

**BLE (Bluetooth Low Energy) + GATT.** BLE organizes data as a **service** (a labeled
container) holding **characteristics** (individual data slots), each identified by a long
unique ID called a **UUID**. A characteristic can **notify** (push new values to whoever's
subscribed) or be **written** to. We made one service with two characteristics:
*telemetry* (the device notifies motion data) and *control* (the app writes commands).

**Web Bluetooth / Web MIDI.** Modern Chrome/Edge let a *web page* talk to Bluetooth devices
and MIDI ports directly from JavaScript — no installed app. That's the whole reason this can
be a website instead of a native program.

**EMA smoothing (exponential moving average).** A one-line way to smooth jittery numbers:
`smoothed += factor * (new - smoothed)`. A small factor = heavy smoothing (slow, steady);
a large factor = light smoothing (fast, twitchy). We use it so tiny sensor jitter doesn't
spam the output.

**Envelope follower.** A way to track "how much is happening right now" that rises quickly
and falls slowly. We use it for the **speed** value so movement swells up fast and eases
back to zero — musical, like a volume swell.

**Fixed-point packing (int16).** Floats are 4 bytes; Bluetooth packets are tiny by default.
So we multiply each float by a scale and store it as a 2-byte integer (`int16`), then divide
back on the other side. Smaller packets = reliable, fast streaming.

---

## 3. Hardware & wiring

| BNO085 pin | ESP32 DevKit V1 | Why |
|-----------|-----------------|-----|
| VIN       | **5V**          | The breakout regulates 5V→3.3V itself; feeding 5V gives clean, stable power (this fixed the reset/brown-out problem). |
| GND       | GND             | Common ground. |
| SDA       | GPIO 21         | I²C data. |
| SCL       | GPIO 22         | I²C clock. |
| 3Vo, RST, INT, PS0/PS1 | unconnected | Not needed; defaults select I²C. |

The big hardware lesson we learned: **powering the sensor from 3.3V caused it to brown out
and reset repeatedly the moment Bluetooth turned on** (the radio's current spike sagged the
rail). Moving VIN to **5V** — so the sensor's own regulator makes clean 3.3V locally — fixed it.

---

## 4. Firmware deep-dive — `bow_thing_ble/bow_thing_ble.ino`

**Language/tooling:** C++ (Arduino), uploaded with the Arduino IDE, board "DOIT ESP32 DEVKIT V1".

**Libraries used:**
- **Adafruit BNO08x** — talks to the sensor and gives us the fused reports. (Adafruit's
  wrapper around Hillcrest/CEVA's "SH2" driver.)
- **ESP32 built-in BLE** (`BLEDevice.h`, `BLEServer.h`, `BLEUtils.h`, `BLE2902.h`) — ships with
  the ESP32 Arduino core, so no install. `BLE2902` is the standard descriptor that lets a client
  *subscribe* to notifications.

**What the code does, in order:**

1. **`setup()`**
   - Starts serial (for debug messages), starts I²C on pins 21/22, and calls
     `bno.begin_I2C(0x4A)` to find the sensor.
   - `enableReports()` turns on the two data streams we want:
     - `SH2_ROTATION_VECTOR` → the fused **quaternion** (orientation).
     - `SH2_LINEAR_ACCELERATION` → acceleration **with gravity removed** (~0 at rest, spikes when moved). This is what "speed" is built from.
   - **BLE setup:** `BLEDevice::init("Bow-Thing")` names the device, then we create a
     `BLEServer`, a service with our fixed `SERVICE_UUID`, and two characteristics:
     - **telemetry** (`NOTIFY`) with a `BLE2902` descriptor so the app can subscribe.
     - **control** (`WRITE`) with a callback so the app can send commands.
   - Start advertising so the app can find it.

2. **`loop()`** (runs thousands of times/second)
   - `bno.wasReset()` — if the sensor rebooted (e.g. power glitch), re-enable the reports.
     We throttle the warning print and count resets, because *frequent* resets = the power
     problem above.
   - `bno.getSensorEvent(&sensorValue)` — grabs the next reading. Depending on its type we
     store either the quaternion (`qw,qx,qy,qz`) or the acceleration (`ax,ay,az`).
   - **Streaming:** every `streamIntervalMs` (default 20 ms ≈ 50 Hz), we pack the latest
     values and `notify()` them.

3. **The packet (why it looks the way it does).** BLE's default packet payload is ~20 bytes.
   Seven floats would be 28 bytes — too big. So we convert each to `int16`:
   - quaternion × 32767 (quaternion parts are within ±1, so this uses the full int16 range)
   - acceleration × 256 (gives ~±128 m/s² range, plenty)
   - 7 × 2 bytes = **14 bytes** — comfortably under the limit, no fancy negotiation needed.
   The app reverses this exactly (divide by the same scales).

4. **Control characteristic.** `ControlCallbacks::onWrite` reads a small command:
   `0x01` sets the stream rate, `0x02` blinks the onboard LED to "identify." (Most tuning
   lives in the app, so this stays minimal — but the two-way channel exists for future use.)
   *Note:* `getValue()` returns an Arduino `String` on ESP32 core 3.x.

**The fallback sketch — `bow_thing/bow_thing.ino`.** This is the *original* firmware, kept
untouched as a safety net. It uses a different approach: the **BLE-MIDI** library by *lathoub*
(which itself uses the **FortySevenEffects MIDI** library) so the ESP32 appears directly as a
Bluetooth *MIDI* device, and it does the roll/pitch/yaw→CC mapping **on the device**, bridged
into Ableton via MIDIberry + loopMIDI. We hit one snag: on ESP32 core 3.x, a line in the
BLE-MIDI library assumed `getValue()` returned `std::string`; we patched it to
`getValue().c_str()`. We moved away from this design because the new "stream raw data, let the
app think" approach is simpler and unlocks the 3D + live settings — but this sketch still works
as a Plan B for a live demo.

---

## 5. Web app deep-dive

**Tooling:** **Vite** (a dev server + bundler — gives instant reload and lets us use `import`),
and **Three.js** (the standard library for 3D in the browser). Plain JavaScript modules, no
framework. Run with `npm run dev` (must be `localhost` — Web Bluetooth refuses `file://`).

The app is a handful of small files, each with one job. Data flows:
`ble.js → motion.js → (mapping.js → midiout.js) + (viz.js)`, coordinated by `main.js`.

### `ble.js` — the Bluetooth link
- `connect()` calls `navigator.bluetooth.requestDevice({ filters:[{name:'Bow-Thing'}] })`,
  which pops the browser's device chooser. After connecting it grabs the service and the two
  characteristics, and calls `startNotifications()` on telemetry.
- Every notification fires `_handlePacket(dataView)`, which **decodes the 14 bytes** back into
  `{ quat:{w,x,y,z}, accel:{x,y,z} }` (reading `int16` little-endian and dividing by the same
  scales the firmware used). It hands that object to a callback (`onTelemetry`).
- It also exposes `setStreamInterval()` / `identify()` (writes to the control characteristic).

### `motion.js` — the brain (this is where the real logic is)
Holds `settings` (smoothing, deadzone, sensitivity, speed shaping) and turns raw telemetry
into usable control values. `update(tele)` each frame:

1. **Zeroing (relative orientation).** We store `refInv` = the *conjugate* (inverse) of the
   orientation at the moment you pressed ZERO. Multiplying that by the current quaternion gives
   the rotation **relative to your rest pose**: `rel = refInv × current`. So "zero" literally
   means "call wherever it is now the center." (Quaternion multiply is order-sensitive; the
   conjugate of a unit quaternion is just negating x,y,z — that's the whole trick.)
2. **Quaternion → Euler.** `quatToEuler(rel)` gives human `roll/pitch/yaw` in degrees.
3. **Deadzone.** Angles smaller than `deadzone` are forced to 0, so resting-hand jitter doesn't
   leak out.
4. **Axis remap.** Because of how the sensor is physically mounted, the sensor's roll/pitch/yaw
   don't line up with the *bow's* roll/pitch/yaw. So we deliberately route
   `X←yaw, Y←roll, Z←pitch` for the output values (found by testing which motion moved which
   meter, then correcting).
5. **Normalize + smooth.** Each angle is divided by `angleRange` to become −1..+1 (so tilting to
   `angleRange` degrees = full-scale), then run through **EMA smoothing**.
6. **Speed.** Take the magnitude of the (gravity-free) acceleration vector, apply a small noise
   floor, then an **envelope follower**: rises fast (`speedAttack`), falls slowly (`speedDecay`),
   scaled by `speedFullScale` into 0..1.
7. **A separate quaternion for the 3D.** The visualizer needs the orientation too, but its axes
   are arranged differently again, so we build `relQuat` with its own component swap
   (`x:rel.y, y:rel.z, z:rel.x`) — derived the same way, by watching which physical motion caused
   which on-screen motion and correcting until they matched.

`out = { x, y, z, speed }` (the −1..1 axes and 0..1 speed) is what everything downstream reads.

### `mapping.js` — turn motion into a MIDI number
For each axis you configure `{ enabled, cc, channel, min, max, curve, invert }`. `mapAxis()`:
- Converts the axis value to a 0..1 range (bipolar axes: `(v+1)/2`; speed is already 0..1).
- Applies **invert** (`1 - t`) and a **curve** (`exp` = slow start, `log` = fast start, or linear).
- Scales into your `min..max` and rounds to an integer 0–127.
This is why you can set everything in the interface instead of Ableton's MIDI-learn.

### `midiout.js` — emit MIDI
Uses **Web MIDI** (`navigator.requestMIDIAccess`). You pick an output port (a **loopMIDI**
virtual port that Ableton listens to). `send(channel, cc, value)` builds the three MIDI bytes —
`[0xB0 | (channel-1), cc, value]` (0xB0 = "Control Change") — and only sends when a value actually
changed, to avoid flooding.

### `viz.js` — the 3D visualizer (Three.js)
- Builds a scene: a **bow** (a long thin cylinder) with a glowing **icosahedron core** at the
  IMU end and small tip spheres. The bow parts live in an inner group offset so the model
  **pivots from its left/IMU end** — matching how the sensor sits on the real bow.
- Each frame, `setOrientation(relQuat)` sets a target rotation and `render(speed)` **slerps**
  (smoothly interpolates) toward it, so motion looks fluid even at 50 Hz.
- **Speed drives the look:** brighter emissive glow, a scale pulse, and stronger **bloom**
  (the neon-glow post-processing via `UnrealBloomPass`). A static wireframe cage sits behind for
  a sense of reference/rotation.

### `presets.js` — save/recall setups
Stores `{ mapping, settings }` under names in the browser's **localStorage** (persists across
reloads). Also export/import as `.json`. The last-used preset auto-loads on launch.

### `ui.js` + `main.js` — wiring it together
- `ui.js` builds the mapping rows and settings sliders from a list of definitions and binds each
  control to the shared `state`. It returns the meter elements so the loop can animate them.
- `main.js` is the conductor: creates the BLE/motion/MIDI/viz objects, wires the buttons
  (CONNECT, ZERO, MIDI port, presets), and runs the **render loop** (`requestAnimationFrame`):
  read `motion.out` → update the 3D → update the meters → send MIDI. It also flips the status
  LED and text on connect/disconnect.

---

## 6. End-to-end: what happens when you tilt the bow

1. You tilt. The BNO085 fuses its sensors and updates its quaternion.
2. ~50×/sec the ESP32 packs quaternion+accel into 14 bytes and **notifies** over BLE.
3. `ble.js` decodes the bytes into floats.
4. `motion.js` computes orientation **relative to your ZERO**, converts to roll/pitch/yaw,
   applies deadzone + smoothing + the axis remap, and computes speed.
5. `mapping.js` turns each axis into a 0–127 value using your range/curve/invert.
6. `midiout.js` sends a MIDI **Control Change** into the loopMIDI port.
7. Ableton, having MIDI-learned that CC once, moves the mapped parameter → the **sound changes**.
8. Meanwhile `viz.js` rotates the on-screen bow and glows with your speed.

All of that, continuously, with a few milliseconds of latency.

---

## 7. Glossary (quick reference)

- **BNO085** — the motion sensor (IMU with on-chip fusion).
- **Quaternion** — 4-number, glitch-free description of a 3D rotation.
- **Euler / roll-pitch-yaw** — human-friendly 3-tilt description of rotation.
- **I²C** — 2-wire protocol between ESP32 and sensor.
- **BLE / GATT / characteristic / UUID** — Bluetooth Low Energy and how it labels data.
- **Notify** — a BLE characteristic pushing new values to a subscriber.
- **MIDI CC** — "set knob N to value V (0–127)."
- **loopMIDI** — a virtual MIDI cable so the browser can feed Ableton.
- **EMA** — one-line smoothing filter.
- **Envelope follower** — tracks "intensity now," fast up / slow down.
- **Three.js / bloom / slerp** — browser 3D library / neon-glow effect / smooth rotation blend.
- **Vite** — the dev server/bundler that runs the app.

---

## 8. Things to try / extend (to keep learning)

- **Add a 5th control** by enabling another BNO085 report (e.g. gyro = rotation *speed*) and
  streaming it — good practice in the packet format + mapping.
- **Two-way settings:** have the app write smoothing/deadzone back to the firmware via the
  control characteristic (the plumbing is already there).
- **Higher-res 3D:** negotiate a larger BLE MTU and send full floats for buttery motion.
- **A Max for Live version** if you ever want to map directly to named Ableton params without
  the one-time MIDI-learn.

---

## 9. Showcasing it to a cellist

The goal: make it feel like a **natural extension of bowing**, not a gadget bolted on. A pro
cellist already has a deep gestural vocabulary — bow speed, contact point, tilt, direction
changes. Map to *that* intuition and it'll feel musical instantly.

### Mappings that "make sense" to a string player
- **Bow tilt (roll) → timbre / brightness (filter).** Physically, tilting the bow changes how
  much hair contacts the string (a real timbral tool). Mapping tilt to a filter mirrors the
  sul tasto ↔ sul ponticello brightness they already feel.
- **Bow height / angle (pitch axis) → reverb or space.** Lifting "opens up the room" — an
  intuitive spatial gesture.
- **Bow speed (motion intensity) → energy / swell.** Fast, vigorous bowing pushes an effect
  (grit, volume, a shimmer) harder; slow bowing lets it settle to nothing. This one lands
  emotionally because it matches how bow speed already relates to intensity.
- **Yaw (turning) → pitch-shift / harmonizer or delay feedback** for the more experimental moments.

### How to run the demo (a staged arc)
1. **Play acoustic first.** Let them play normally so everyone hears the instrument untouched.
2. **Introduce ONE mapping** — ideally bow-speed→swell. One expressive axis is far more musical
   than four fighting at once. This is the single most important tip: **start with one parameter.**
3. **Layer a second** (tilt→timbre) once they've got the feel.
4. **End on a "wow" gesture** — a big slow bow sweep that triggers a dramatic swell/space bloom.
   One memorable moment beats a busy demo.

### Presets to prepare (using the app's preset system)
- **"Subtle"** — gentle timbre + a touch of reverb; feels like a slightly enhanced cello.
- **"Dramatic"** — big swells, generous space, obvious response for the audience.
- **"Experimental"** — pitch-shift/delay on yaw for the adventurous section.
Save them ahead of time so you can switch instantly and never fumble mid-demo.

### Practical/production notes
- **Mounting & balance:** keep the sensor near the **frog** (where they hold) so you don't add
  weight at the tip and disturb the bow's balance and their technique. Secure, but removable.
- **The zeroing ritual:** have them hold a neutral rest pose, hit **ZERO**, *then* play — so the
  controls start centered and predictable. Rehearse this so it's smooth on the day.
- **Put the visualizer on a second screen** facing the audience. The glowing 3D bow moving with
  the music is a strong visual hook and makes the invisible (motion→sound) legible.
- **Latency & reliability:** it's low, but test the room's Bluetooth. Keep the **fallback** ready
  (the old BLE-MIDI + MIDIberry path) in case Web Bluetooth is fussy on the demo laptop.
- **Co-design with the player.** The best mappings will come from asking *them* what expressive
  move they wish they could make — then wiring the bow to it. That collaboration is the real
  magic, and it makes them a co-creator rather than a test subject.
- **Record it.** A short, well-lit video of a real cellist playing it is worth more than any
  description — for your portfolio and for pitching the idea further.
