// Web Bluetooth link to the Bow-Thing device.
// Must match the firmware's UUIDs and packet format (bow_thing_ble.ino).

const SERVICE_UUID   = '6f000001-b5a3-f393-e0a9-e50e24dcca9e';
const TELEMETRY_UUID = '6f000002-b5a3-f393-e0a9-e50e24dcca9e';
const CONTROL_UUID   = '6f000003-b5a3-f393-e0a9-e50e24dcca9e';

const QUAT_SCALE  = 32767;
const ACCEL_SCALE = 256;

export class BowThingBLE {
  constructor() {
    this.device = null;
    this.control = null;
    this.connected = false;
    // Callbacks set by main.js
    this.onTelemetry = null;   // ({quat:{w,x,y,z}, accel:{x,y,z}}) => void
    this.onConnect = null;
    this.onDisconnect = null;
  }

  get supported() {
    return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
  }

  async connect() {
    if (!this.supported) {
      throw new Error('Web Bluetooth not supported. Use Chrome or Edge over http://localhost.');
    }
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ name: 'Bow-Thing' }],
      optionalServices: [SERVICE_UUID],
    });
    this.device.addEventListener('gattserverdisconnected', () => {
      this.connected = false;
      this.onDisconnect && this.onDisconnect();
    });

    const server  = await this.device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE_UUID);
    const tele    = await service.getCharacteristic(TELEMETRY_UUID);
    this.control  = await service.getCharacteristic(CONTROL_UUID);

    await tele.startNotifications();
    tele.addEventListener('characteristicvaluechanged', (e) =>
      this._handlePacket(e.target.value));

    this.connected = true;
    this.onConnect && this.onConnect();
  }

  disconnect() {
    if (this.device && this.device.gatt.connected) this.device.gatt.disconnect();
  }

  // Decode the 14-byte little-endian int16 telemetry packet.
  _handlePacket(dv) {
    if (dv.byteLength < 14) return;
    const quat = {
      w: dv.getInt16(0, true)  / QUAT_SCALE,
      x: dv.getInt16(2, true)  / QUAT_SCALE,
      y: dv.getInt16(4, true)  / QUAT_SCALE,
      z: dv.getInt16(6, true)  / QUAT_SCALE,
    };
    const accel = {
      x: dv.getInt16(8, true)  / ACCEL_SCALE,
      y: dv.getInt16(10, true) / ACCEL_SCALE,
      z: dv.getInt16(12, true) / ACCEL_SCALE,
    };
    this.onTelemetry && this.onTelemetry({ quat, accel });
  }

  // ---- Control commands (optional, device-side) ----
  async setStreamInterval(ms) {
    if (!this.control) return;
    await this.control.writeValue(new Uint8Array([0x01, Math.max(5, Math.min(200, ms))]));
  }
  async identify() {
    if (!this.control) return;
    await this.control.writeValue(new Uint8Array([0x02]));
  }
}
