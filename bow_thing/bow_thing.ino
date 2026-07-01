/*
 * Bow Thing — ESP32 + Adafruit BNO085 motion → BLE MIDI controller
 * ---------------------------------------------------------------------------
 * Reads the BNO085's fused orientation (roll / pitch / yaw), and sends each
 * axis as a MIDI Control Change message over Bluetooth LE (BLE MIDI).
 *
 * A typed serial command ("r" + Enter) re-zeros the orientation to whatever
 * pose the device is currently in: that pose becomes the center value (64).
 * Tilting away from it moves the CC value up/down; returning to rest brings
 * the values back toward 64.
 *
 * Transport : BLE MIDI  (USB serial stays free for the reset command)
 * Sensor    : Adafruit BNO085 over I2C  (SDA=GPIO21, SCL=GPIO22)
 *
 * Libraries (install via Arduino Library Manager):
 *   - Adafruit BNO08x        (by Adafruit)
 *   - BLE-MIDI               (by lathoub)         -> provides BLEMIDI_CREATE_INSTANCE
 *   - MIDI Library           (by FortySevenEffects, pulled in by BLE-MIDI)
 *
 * Board: "DOIT ESP32 DEVKIT V1"  (esp32 by Espressif boards package)
 * ---------------------------------------------------------------------------
 */

#include <Wire.h>
#include <Adafruit_BNO08x.h>
#include <BLEMIDI_Transport.h>
#include <hardware/BLEMIDI_ESP32.h>

// ======================= CONFIG — edit here =================================
#define BLE_DEVICE_NAME "Bow Thing"  // name shown to the BLE MIDI host

#define MIDI_CHANNEL    1            // MIDI channel (1-16) for all three CCs
#define CC_X            20           // CC number for roll  (axis X)
#define CC_Y            21           // CC number for pitch (axis Y)
#define CC_Z            22           // CC number for yaw   (axis Z)
#define CC_SPEED        23           // CC number for motion intensity (0 at rest, rises with movement)

#define ANGLE_RANGE     90.0f        // degrees of tilt from zero = full 0..127 sweep

// ---- Motion-intensity ("speed") tuning ----
#define ACCEL_FULLSCALE 12.0f        // linear accel (m/s^2) that maps to value 127 (lower = more sensitive)
#define ACCEL_DEADZONE  0.40f        // ignore accel below this at rest (m/s^2), kills idle noise
#define ACCEL_ATTACK    0.50f        // how fast the value rises when moving (0..1, higher = snappier)
#define ACCEL_DECAY     0.06f        // how fast it falls back to 0 when slowing (0..1, lower = longer tail)

// ---- Anti-jitter / sensitivity tuning ----
#define SEND_THRESHOLD  2            // only send a CC if 0..127 value changed by >= this
#define DEADZONE_DEG    1.5f         // ignore tilt smaller than this from zero (kills resting hand-shake)
#define SMOOTHING       0.20f        // low-pass: 0..1, LOWER = smoother & steadier (more lag), HIGHER = snappier

#define I2C_SDA         21
#define I2C_SCL         22
#define BNO_I2C_ADDR    0x4A         // 0x4B if the address jumper is changed

#define LOOP_INTERVAL_MS 20          // ~50 Hz read/send rate (gentler on BLE + DAW)
// ===========================================================================

BLEMIDI_CREATE_INSTANCE(BLE_DEVICE_NAME, MIDI)

Adafruit_BNO08x bno;
sh2_SensorValue_t sensorValue;

// Current orientation (degrees)
float curRoll = 0, curPitch = 0, curYaw = 0;
// Zero reference captured on reset / auto-zero (degrees)
float zeroRoll = 0, zeroPitch = 0, zeroYaw = 0;

// Last CC value actually sent per axis (so we only send on change)
int lastX = -1, lastY = -1, lastZ = -1, lastSpeed = -1;

// Smoothed (low-pass filtered) angle deltas, in degrees
float smX = 0, smY = 0, smZ = 0;

// Motion-intensity envelope (m/s^2), follows linear-acceleration magnitude
float motionEnv = 0;

bool haveReading   = false;   // got at least one good sensor reading
bool autoZeroDone  = false;   // have we captured the boot auto-zero yet?
unsigned long bootMs;
unsigned long lastLoopMs = 0;

// Sensor-reset diagnostics (frequent resets usually mean a power problem)
unsigned long resetCount    = 0;
unsigned long lastResetMsgMs = 0;

// --------------------------------------------------------------------------
// Ask the BNO085 for the fused Rotation Vector report (the absolute quaternion)
// --------------------------------------------------------------------------
void enableReports() {
  if (!bno.enableReport(SH2_ROTATION_VECTOR)) {
    Serial.println("ERROR: could not enable Rotation Vector report");
  }
  // Linear acceleration = acceleration with gravity removed (~0 at rest)
  if (!bno.enableReport(SH2_LINEAR_ACCELERATION)) {
    Serial.println("ERROR: could not enable Linear Acceleration report");
  }
}

// --------------------------------------------------------------------------
// Convert a unit quaternion to Euler angles (degrees): roll, pitch, yaw.
// --------------------------------------------------------------------------
void quaternionToEuler(float qr, float qi, float qj, float qk,
                       float &roll, float &pitch, float &yaw) {
  float sqr = qr * qr;
  float sqi = qi * qi;
  float sqj = qj * qj;
  float sqk = qk * qk;

  roll  = atan2f(2.0f * (qi * qj + qk * qr), (sqi - sqj - sqk + sqr));
  float sinp = -2.0f * (qi * qk - qj * qr) / (sqi + sqj + sqk + sqr);
  sinp = constrain(sinp, -1.0f, 1.0f);          // guard against domain errors
  pitch = asinf(sinp);
  yaw   = atan2f(2.0f * (qi * qr + qj * qk), (-sqi - sqj + sqk + sqr));

  const float RAD2DEG = 57.29577951308232f;
  roll  *= RAD2DEG;
  pitch *= RAD2DEG;
  yaw   *= RAD2DEG;
}

// --------------------------------------------------------------------------
// Wrap an angle delta into the range [-180, 180] so yaw crossing ±180 behaves.
// --------------------------------------------------------------------------
float wrap180(float deg) {
  while (deg > 180.0f)  deg -= 360.0f;
  while (deg < -180.0f) deg += 360.0f;
  return deg;
}

// --------------------------------------------------------------------------
// Map a signed angle delta to a 0..127 CC value (center = 64).
// --------------------------------------------------------------------------
int angleToCC(float delta) {
  float v = 64.0f + (delta / ANGLE_RANGE) * 63.0f;
  return (int)constrain(v, 0.0f, 127.0f);
}

// --------------------------------------------------------------------------
// Capture the current orientation as the new zero reference.
// --------------------------------------------------------------------------
void captureZero() {
  zeroRoll  = curRoll;
  zeroPitch = curPitch;
  zeroYaw   = curYaw;
  smX = smY = smZ = 0;   // reset the smoothing filter to center
  Serial.println("Zeroed. roll/pitch/yaw reference captured.");
}

// --------------------------------------------------------------------------
// Handle typed serial commands:  r = reset/zero,  p = print current values.
// --------------------------------------------------------------------------
void handleSerial() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == 'r' || c == 'R') {
      if (haveReading) captureZero();
      else Serial.println("No sensor reading yet — cannot zero.");
    } else if (c == 'p' || c == 'P') {
      Serial.printf("roll=%.1f pitch=%.1f yaw=%.1f | zero r/p/y=%.1f/%.1f/%.1f\n",
                    curRoll, curPitch, curYaw, zeroRoll, zeroPitch, zeroYaw);
    }
    // any other char (including newline) is ignored
  }
}

// --------------------------------------------------------------------------
// Compute deltas, map to CC, and send if changed.
// --------------------------------------------------------------------------
void updateAndSendMIDI() {
  float dRoll  = wrap180(curRoll  - zeroRoll);
  float dPitch = wrap180(curPitch - zeroPitch);
  float dYaw   = wrap180(curYaw   - zeroYaw);

  // Deadzone: treat tiny movements around the rest pose as exactly zero,
  // so resting-hand jitter doesn't spam value changes.
  if (fabsf(dRoll)  < DEADZONE_DEG) dRoll  = 0;
  if (fabsf(dPitch) < DEADZONE_DEG) dPitch = 0;
  if (fabsf(dYaw)   < DEADZONE_DEG) dYaw   = 0;

  // Low-pass smoothing (exponential moving average) to settle sensor noise.
  smX += SMOOTHING * (dRoll  - smX);
  smY += SMOOTHING * (dPitch - smY);
  smZ += SMOOTHING * (dYaw   - smZ);

  int x = angleToCC(smX);
  int y = angleToCC(smY);
  int z = angleToCC(smZ);

  if (lastX < 0 || abs(x - lastX) >= SEND_THRESHOLD) {
    MIDI.sendControlChange(CC_X, x, MIDI_CHANNEL);
    lastX = x;
  }
  if (lastY < 0 || abs(y - lastY) >= SEND_THRESHOLD) {
    MIDI.sendControlChange(CC_Y, y, MIDI_CHANNEL);
    lastY = y;
  }
  if (lastZ < 0 || abs(z - lastZ) >= SEND_THRESHOLD) {
    MIDI.sendControlChange(CC_Z, z, MIDI_CHANNEL);
    lastZ = z;
  }

  // Motion intensity ("speed"): envelope -> 0..127, 0 at rest.
  int s = (int)constrain(motionEnv / ACCEL_FULLSCALE * 127.0f, 0.0f, 127.0f);
  if (lastSpeed < 0 || abs(s - lastSpeed) >= SEND_THRESHOLD) {
    MIDI.sendControlChange(CC_SPEED, s, MIDI_CHANNEL);
    lastSpeed = s;
  }
}

// ==========================================================================
void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("\nBow Thing starting...");

  Wire.begin(I2C_SDA, I2C_SCL);

  if (!bno.begin_I2C(BNO_I2C_ADDR, &Wire)) {
    Serial.println("ERROR: BNO085 not found! Check wiring/address (0x4A).");
    while (true) { delay(1000); }   // halt — nothing to do without the sensor
  }
  Serial.println("BNO085 detected.");
  enableReports();

  MIDI.begin(MIDI_CHANNEL);                 // start BLE MIDI advertising
  Serial.println("BLE MIDI advertising as \"" BLE_DEVICE_NAME "\".");
  Serial.println("Connect from your host, then type 'r' + Enter to zero.");

  bootMs = millis();
}

void loop() {
  MIDI.read();          // service the BLE-MIDI stack (also keeps BLE happy)
  handleSerial();

  // Re-enable reports if the sensor was reset (e.g. power glitch).
  // Repeated resets almost always mean the BNO085's supply is dipping —
  // power its VIN from 5V (not 3V3) and use a solid USB supply.
  if (bno.wasReset()) {
    resetCount++;
    unsigned long now = millis();
    if (now - lastResetMsgMs > 100) {   // throttle so it can't flood the monitor
      Serial.printf("BNO085 reset (x%lu). If this repeats: POWER ISSUE — feed sensor VIN from 5V.\n",
                    resetCount);
      lastResetMsgMs = now;
    }
    enableReports();
  }

  if (bno.getSensorEvent(&sensorValue)) {
    if (sensorValue.sensorId == SH2_ROTATION_VECTOR) {
      quaternionToEuler(sensorValue.un.rotationVector.real,
                        sensorValue.un.rotationVector.i,
                        sensorValue.un.rotationVector.j,
                        sensorValue.un.rotationVector.k,
                        curRoll, curPitch, curYaw);
      haveReading = true;

      // Auto-zero ~2s after boot once we have a stable first reading,
      // so the device starts centered without needing the serial command.
      if (!autoZeroDone && (millis() - bootMs > 2000)) {
        captureZero();
        autoZeroDone = true;
        Serial.println("(auto-zeroed at startup)");
      }
    }
    else if (sensorValue.sensorId == SH2_LINEAR_ACCELERATION) {
      // Magnitude of gravity-free acceleration = how hard it's moving right now.
      float ax = sensorValue.un.linearAcceleration.x;
      float ay = sensorValue.un.linearAcceleration.y;
      float az = sensorValue.un.linearAcceleration.z;
      float mag = sqrtf(ax * ax + ay * ay + az * az);
      if (mag < ACCEL_DEADZONE) mag = 0;

      // Envelope follower: rise fast on movement (attack), ease back to 0 (decay).
      float coeff = (mag > motionEnv) ? ACCEL_ATTACK : ACCEL_DECAY;
      motionEnv += coeff * (mag - motionEnv);
    }
  }

  // Throttle MIDI output to a steady rate
  unsigned long now = millis();
  if (haveReading && (now - lastLoopMs >= LOOP_INTERVAL_MS)) {
    lastLoopMs = now;
    updateAndSendMIDI();
  }
}
