/*
 * Bow-Thing (BLE streaming firmware) — ESP32 + Adafruit BNO085
 * ---------------------------------------------------------------------------
 * Streams raw fused orientation (quaternion) + linear acceleration over a
 * CUSTOM BLE GATT service. The companion web app connects directly via Web
 * Bluetooth, does all the smoothing / zeroing / mapping / visualizing, and
 * forwards MIDI to the DAW.  ("thin device, smart app")
 *
 * This is a SEPARATE sketch from bow_thing.ino (the BLE-MIDI version), which
 * is kept untouched as a fallback.
 *
 * Libraries:
 *   - Adafruit BNO08x       (by Adafruit)
 *   - ESP32 BLE             (built into the esp32 core — no install needed)
 *
 * Board: "DOIT ESP32 DEVKIT V1"
 *
 * --- BLE contract (must match the web app) -------------------------------
 *   Device name : "Bow-Thing"
 *   Service UUID: 6f000001-b5a3-f393-e0a9-e50e24dcca9e
 *   Telemetry   : 6f000002-...  NOTIFY, 14-byte little-endian packet, ~50 Hz
 *                 int16 qw,qx,qy,qz  (quaternion * 32767, range +/-1)
 *                 int16 ax,ay,az     (linear accel  * 256,  m/s^2)
 *   Control     : 6f000003-...  WRITE, [cmd][payload...]
 *                 cmd 0x01 = set stream interval ms (payload: 1 byte)
 *                 cmd 0x02 = identify (blink onboard LED)
 * ---------------------------------------------------------------------------
 */

#include <Wire.h>
#include <Adafruit_BNO08x.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>

// ======================= CONFIG ============================================
#define DEVICE_NAME     "Bow-Thing"

#define I2C_SDA         21
#define I2C_SCL         22
#define BNO_I2C_ADDR    0x4A         // 0x4B if the address jumper is changed

#define LED_PIN         2            // onboard LED on most DevKit V1 boards

// Fixed UUIDs shared with the web app
#define SERVICE_UUID    "6f000001-b5a3-f393-e0a9-e50e24dcca9e"
#define TELEMETRY_UUID  "6f000002-b5a3-f393-e0a9-e50e24dcca9e"
#define CONTROL_UUID    "6f000003-b5a3-f393-e0a9-e50e24dcca9e"

// Packet scale factors (app divides by these)
#define QUAT_SCALE      32767.0f     // quaternion components are in [-1, 1]
#define ACCEL_SCALE     256.0f       // m/s^2 -> int16 (range ~ +/-128 m/s^2)
// ===========================================================================

Adafruit_BNO08x bno;
sh2_SensorValue_t sensorValue;

BLEServer        *server      = nullptr;
BLECharacteristic *telemetry  = nullptr;
bool deviceConnected = false;

// Latest sensor values
float qw = 1, qx = 0, qy = 0, qz = 0;   // quaternion (rotation vector)
float ax = 0, ay = 0, az = 0;           // linear acceleration (gravity removed)

unsigned long streamIntervalMs = 20;    // ~50 Hz (settable via control char)
unsigned long lastStreamMs = 0;

// Sensor-reset diagnostics (frequent resets => power problem: feed VIN from 5V)
unsigned long resetCount = 0;
unsigned long lastResetMsgMs = 0;

// --------------------------------------------------------------------------
// Clamp a float to int16 range and cast.
// --------------------------------------------------------------------------
int16_t toI16(float v) {
  if (v >  32767.0f) v =  32767.0f;
  if (v < -32768.0f) v = -32768.0f;
  return (int16_t)v;
}

// --------------------------------------------------------------------------
// Enable the BNO085 reports we stream.
// --------------------------------------------------------------------------
void enableReports() {
  if (!bno.enableReport(SH2_ROTATION_VECTOR)) {
    Serial.println("ERROR: could not enable Rotation Vector report");
  }
  if (!bno.enableReport(SH2_LINEAR_ACCELERATION)) {
    Serial.println("ERROR: could not enable Linear Acceleration report");
  }
}

// --------------------------------------------------------------------------
// BLE connection callbacks — keep advertising after a disconnect.
// --------------------------------------------------------------------------
class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer *s) override {
    deviceConnected = true;
    Serial.println("App connected.");
  }
  void onDisconnect(BLEServer *s) override {
    deviceConnected = false;
    Serial.println("App disconnected — re-advertising.");
    BLEDevice::startAdvertising();
  }
};

// --------------------------------------------------------------------------
// Control characteristic — receive commands from the app.
// --------------------------------------------------------------------------
class ControlCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *c) override {
    String v = c->getValue();
    if (v.length() < 1) return;
    uint8_t cmd = (uint8_t)v[0];
    switch (cmd) {
      case 0x01:  // set stream interval (ms)
        if (v.length() >= 2) {
          streamIntervalMs = constrain((uint8_t)v[1], 5, 200);
          Serial.printf("Stream interval set to %lu ms\n", streamIntervalMs);
        }
        break;
      case 0x02:  // identify: quick LED blink
        for (int i = 0; i < 6; i++) {
          digitalWrite(LED_PIN, !digitalRead(LED_PIN));
          delay(80);
        }
        break;
      default:
        break;
    }
  }
};

// ==========================================================================
void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("\nBow-Thing (BLE streaming) starting...");

  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);

  Wire.begin(I2C_SDA, I2C_SCL);
  if (!bno.begin_I2C(BNO_I2C_ADDR, &Wire)) {
    Serial.println("ERROR: BNO085 not found! Check wiring/address (0x4A).");
    while (true) { delay(1000); }
  }
  Serial.println("BNO085 detected.");
  enableReports();

  // ---- BLE setup ----
  BLEDevice::init(DEVICE_NAME);
  server = BLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());

  BLEService *service = server->createService(SERVICE_UUID);

  telemetry = service->createCharacteristic(
      TELEMETRY_UUID,
      BLECharacteristic::PROPERTY_NOTIFY);
  telemetry->addDescriptor(new BLE2902());   // lets the client subscribe

  BLECharacteristic *control = service->createCharacteristic(
      CONTROL_UUID,
      BLECharacteristic::PROPERTY_WRITE);
  control->setCallbacks(new ControlCallbacks());

  service->start();

  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(SERVICE_UUID);
  adv->setScanResponse(true);
  BLEDevice::startAdvertising();

  Serial.println("BLE advertising as \"" DEVICE_NAME "\". Waiting for the web app...");
}

void loop() {
  // Re-enable reports if the sensor browned out (power dip — feed VIN from 5V).
  if (bno.wasReset()) {
    resetCount++;
    unsigned long now = millis();
    if (now - lastResetMsgMs > 1000) {
      Serial.printf("BNO085 reset (x%lu). If this repeats: POWER ISSUE — feed sensor VIN from 5V.\n",
                    resetCount);
      lastResetMsgMs = now;
    }
    enableReports();
  }

  // Pull the latest sensor events (may be several per loop).
  if (bno.getSensorEvent(&sensorValue)) {
    switch (sensorValue.sensorId) {
      case SH2_ROTATION_VECTOR:
        qw = sensorValue.un.rotationVector.real;
        qx = sensorValue.un.rotationVector.i;
        qy = sensorValue.un.rotationVector.j;
        qz = sensorValue.un.rotationVector.k;
        break;
      case SH2_LINEAR_ACCELERATION:
        ax = sensorValue.un.linearAcceleration.x;
        ay = sensorValue.un.linearAcceleration.y;
        az = sensorValue.un.linearAcceleration.z;
        break;
    }
  }

  // Stream a packet at the configured rate while connected.
  unsigned long now = millis();
  if (deviceConnected && (now - lastStreamMs >= streamIntervalMs)) {
    lastStreamMs = now;

    int16_t pkt[7];
    pkt[0] = toI16(qw * QUAT_SCALE);
    pkt[1] = toI16(qx * QUAT_SCALE);
    pkt[2] = toI16(qy * QUAT_SCALE);
    pkt[3] = toI16(qz * QUAT_SCALE);
    pkt[4] = toI16(ax * ACCEL_SCALE);
    pkt[5] = toI16(ay * ACCEL_SCALE);
    pkt[6] = toI16(az * ACCEL_SCALE);

    telemetry->setValue((uint8_t *)pkt, sizeof(pkt));   // 14 bytes, little-endian
    telemetry->notify();
  }
}
