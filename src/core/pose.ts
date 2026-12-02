import { DEG, Mat3, Vec3, clamp, mulMM, mulMV, v3 } from './vec';

/**
 * Orientation convention (matches three.js Euler order 'YXZ'):
 *   R = Ry(yaw) · Rx(pitch) · Rz(roll), angles in degrees.
 * An un-rotated object looks down −Z (upstage); +X is to its right, +Y is up.
 *   yaw   > 0 pans to the object's left (counter-clockwise seen from above)
 *   pitch > 0 tilts up
 *   roll  > 0 rolls counter-clockwise seen from behind the object
 */
export interface Pose {
  position: Vec3;
  yaw: number;
  pitch: number;
  roll: number;
}

export function rotationMatrix(yawDeg: number, pitchDeg: number, rollDeg: number): Mat3 {
  const a = yawDeg * DEG, b = pitchDeg * DEG, c = rollDeg * DEG;
  const ca = Math.cos(a), sa = Math.sin(a);
  const cb = Math.cos(b), sb = Math.sin(b);
  const cc = Math.cos(c), sc = Math.sin(c);
  const Ry: Mat3 = [ca, 0, sa, 0, 1, 0, -sa, 0, ca];
  const Rx: Mat3 = [1, 0, 0, 0, cb, -sb, 0, sb, cb];
  const Rz: Mat3 = [cc, -sc, 0, sc, cc, 0, 0, 0, 1];
  return mulMM(mulMM(Ry, Rx), Rz);
}

export const poseMatrix = (p: Pose): Mat3 => rotationMatrix(p.yaw, p.pitch, p.roll);

export interface Basis {
  right: Vec3;
  up: Vec3;
  /** Direction the object looks along (local −Z). */
  forward: Vec3;
}

export function basisFromMatrix(m: Mat3): Basis {
  return {
    right: mulMV(m, v3(1, 0, 0)),
    up: mulMV(m, v3(0, 1, 0)),
    forward: mulMV(m, v3(0, 0, -1)),
  };
}

/** Inverse of rotationMatrix. Returns degrees. */
export function eulerFromMatrix(m: Mat3): { yaw: number; pitch: number; roll: number } {
  const pitch = Math.asin(clamp(-m[5], -1, 1));
  let yaw: number, roll: number;
  if (Math.abs(m[5]) < 0.9999999) {
    yaw = Math.atan2(m[2], m[8]);
    roll = Math.atan2(m[3], m[4]);
  } else {
    // Gimbal lock (looking straight up/down): roll is folded into yaw.
    yaw = Math.atan2(-m[6], m[0]);
    roll = 0;
  }
  return { yaw: yaw / DEG, pitch: pitch / DEG, roll: roll / DEG };
}

/**
 * Pan and tilt that point an un-rotated item's facing direction (−Z) from one point at another.
 * Straight up or down keeps the pan given as `keepYaw`, where pan is otherwise undefined.
 */
export function aimAngles(from: Vec3, to: Vec3, keepYaw = 0): { yaw: number; pitch: number } {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const flat = Math.hypot(dx, dz);
  if (flat < 1e-9 && Math.abs(dy) < 1e-9) return { yaw: keepYaw, pitch: 0 };
  return {
    yaw: flat < 1e-9 ? keepYaw : Math.atan2(-dx, -dz) / DEG,
    pitch: Math.atan2(dy, flat) / DEG,
  };
}
