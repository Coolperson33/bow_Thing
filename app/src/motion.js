// Turns raw device telemetry into usable control values.
// Mirrors the math the firmware used to do, but app-side so it's tunable live.
//
// Outputs per frame:
//   axes  x/y/z : -1..1   (roll/pitch/yaw relative to the zeroed pose)
//   speed        :  0..1   (motion intensity, 0 at rest)
//   relQuat      : quaternion relative to the zeroed pose (for the 3D view)

const RAD2DEG = 57.29577951308232;
const DEG2RAD = 0.017453292519943295;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// --- 3D visual orientation mapping -----------------------------------------
// The visualizer's bow lies along X. Visual axes: X = barrel roll,
// Y = left/right (yaw), Z = up/down (pitch). We drive each from the
// physically-correct angle. If any axis rotates the right way but reversed,
// flip its sign here (only place you need to touch).
const VIZ_SIGN = { roll: 1, pitch: 1, yaw: -1 };

// Build a quaternion from a rotation of `angleRad` about a unit axis.
function axisQ(ax, ay, az, angleRad) {
  const h = angleRad / 2, s = Math.sin(h), c = Math.cos(h);
  return { w: c, x: ax * s, y: ay * s, z: az * s };
}

function qConjugate(q) { return { w: q.w, x: -q.x, y: -q.y, z: -q.z }; }

function qMultiply(a, b) {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

// Quaternion -> Euler angles in degrees (roll x, pitch y, yaw z).
function quatToEuler(q) {
  const { w, x, y, z } = q;
  const roll  = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
  let sinp = 2 * (w * y - z * x);
  sinp = clamp(sinp, -1, 1);
  const pitch = Math.asin(sinp);
  const yaw   = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
  return { roll: roll * RAD2DEG, pitch: pitch * RAD2DEG, yaw: yaw * RAD2DEG };
}

export const DEFAULT_SETTINGS = {
  smoothing: 0.20,       // EMA factor for the axes (lower = smoother)
  deadzone: 1.5,         // degrees around rest treated as zero
  angleRange: 90,        // degrees of tilt that map to full-scale (lower = more sensitive)
  accelDeadzone: 0.40,   // m/s^2 noise floor for the speed value
  speedFullScale: 12,    // m/s^2 that maps speed to 1.0 (lower = more sensitive)
  speedAttack: 0.50,     // how fast speed rises (0..1)
  speedDecay: 0.06,      // how fast speed falls back to 0 (0..1)
};

export class MotionProcessor {
  constructor() {
    this.settings = { ...DEFAULT_SETTINGS };
    this.refInv = { w: 1, x: 0, y: 0, z: 0 };  // inverse of the zeroed pose
    this.lastQuat = { w: 1, x: 0, y: 0, z: 0 };
    this.sm = { x: 0, y: 0, z: 0 };            // smoothed axes
    this.env = 0;                               // speed envelope
    this.relQuat = { w: 1, x: 0, y: 0, z: 0 };
    this.out = { x: 0, y: 0, z: 0, speed: 0 };
  }

  // Capture the current pose as the new zero reference.
  zero() {
    this.refInv = qConjugate(this.lastQuat);
    this.sm = { x: 0, y: 0, z: 0 };
  }

  update(tele) {
    this.lastQuat = tele.quat;

    // Orientation relative to the zeroed pose.
    const rel = qMultiply(this.refInv, tele.quat);
    let { roll, pitch, yaw } = quatToEuler(rel);

    // Build the 3D orientation from the physically-correct angles (the same
    // ones the menu uses), so the visualizer matches the real device.
    //   physical roll  = computed yaw   -> barrel roll (visual X)
    //   physical pitch = computed roll  -> up/down     (visual Z)
    //   physical yaw   = computed pitch -> left/right  (visual Y)
    const qRoll  = axisQ(1, 0, 0, VIZ_SIGN.roll  * yaw   * DEG2RAD);
    const qPitch = axisQ(0, 0, 1, VIZ_SIGN.pitch * roll  * DEG2RAD);
    const qYaw   = axisQ(0, 1, 0, VIZ_SIGN.yaw   * pitch * DEG2RAD);
    this.relQuat = qMultiply(qMultiply(qYaw, qPitch), qRoll);

    const s = this.settings;
    if (Math.abs(roll)  < s.deadzone) roll  = 0;
    if (Math.abs(pitch) < s.deadzone) pitch = 0;
    if (Math.abs(yaw)   < s.deadzone) yaw   = 0;

    // Axis reassignment: the sensor's mounting means computed roll/pitch/yaw
    // don't line up with the physical roll/pitch/yaw. Remap so each labeled
    // output matches the real motion (roll->pitch, pitch->yaw, yaw->roll).
    const nx = clamp(yaw   / s.angleRange, -1, 1);   // X / ROLL  <- computed yaw
    const ny = clamp(roll  / s.angleRange, -1, 1);   // Y / PITCH <- computed roll
    const nz = clamp(pitch / s.angleRange, -1, 1);   // Z / YAW   <- computed pitch

    const a = s.smoothing;
    this.sm.x += a * (nx - this.sm.x);
    this.sm.y += a * (ny - this.sm.y);
    this.sm.z += a * (nz - this.sm.z);

    // Speed: enveloped magnitude of (gravity-free) acceleration.
    let mag = Math.hypot(tele.accel.x, tele.accel.y, tele.accel.z);
    if (mag < s.accelDeadzone) mag = 0;
    const coeff = mag > this.env ? s.speedAttack : s.speedDecay;
    this.env += coeff * (mag - this.env);
    const speed = clamp(this.env / s.speedFullScale, 0, 1);

    this.out = { x: this.sm.x, y: this.sm.y, z: this.sm.z, speed };
    return this.out;
  }
}
