import { meshOf, rayMesh } from './mesh';
import { poseMatrix } from './pose';
import { Item, personShape } from './types';
import { Mat3, Vec3, mulMTV, mulMV, sub, v3 } from './vec';

/** An item with its rotation matrix cached for repeated ray tests. */
export interface Solid {
  item: Item;
  m: Mat3;
}

export const prepare = (item: Item): Solid => ({ item, m: poseMatrix(item) });

export interface Hit {
  /** Ray parameter: point = origin + t · dir. */
  t: number;
  /** World-space surface normal (unit, not necessarily facing the ray). */
  normal: Vec3;
}

const EPS = 1e-7;
const EDGE = 5e-4;

/**
 * Nearest intersection of the ray origin + t·dir (t > tMin) with a solid.
 * `dir` need not be normalised; t is in units of |dir|.
 */
export function raySolid(s: Solid, origin: Vec3, dir: Vec3, tMin = 1e-6): Hit | null {
  const it = s.item;
  if (it.type === 'projector' || it.type === 'plot' || it.type === 'measure') return null;
  const o = mulMTV(s.m, sub(origin, it.position));
  const d = mulMTV(s.m, dir);
  let hit: { t: number; n: Vec3 } | null = null;
  switch (it.type) {
    case 'screen':
      hit = rayRect(o, d, it.width, it.height, tMin);
      break;
    case 'box':
      hit = rayBox(o, d, -it.width / 2, 0, -it.depth / 2, it.width / 2, it.height, it.depth / 2, tMin);
      break;
    case 'model': {
      // Splats have no surfaces; a mesh that has not finished loading has none yet.
      const mesh = it.kind === 'mesh' ? meshOf(it.assetId, it.zUp) : null;
      if (!mesh) return null;
      const k = 1 / it.scale;
      hit = rayMesh(mesh, v3(o.x * k, o.y * k, o.z * k), v3(d.x * k, d.y * k, d.z * k), tMin);
      break;
    }
    case 'person': {
      const p = personShape(it.height);
      const a = rayCylinderY(o, d, p.bodyRadius, 0, p.bodyHeight, tMin);
      const b = raySphere(o, d, v3(0, p.headCentreY, 0), p.headRadius, tMin);
      hit = a && b ? (a.t <= b.t ? a : b) : a ?? b;
      break;
    }
  }
  return hit ? { t: hit.t, normal: mulMV(s.m, hit.n) } : null;
}

/** Rectangle in the local z = 0 plane, x ∈ [−w/2, w/2], y ∈ [0, h]. */
function rayRect(o: Vec3, d: Vec3, w: number, h: number, tMin: number) {
  if (Math.abs(d.z) < EPS) return null;
  const t = -o.z / d.z;
  if (!(t > tMin)) return null;
  const x = o.x + d.x * t, y = o.y + d.y * t;
  // Half a millimetre of slack so an image fitted exactly to the screen does not lose
  // its outermost rays to rounding.
  if (x < -w / 2 - EDGE || x > w / 2 + EDGE || y < -EDGE || y > h + EDGE) return null;
  return { t, n: v3(0, 0, 1) };
}

/** Axis-aligned box, slab method. If the origin is inside, returns the exit face. */
function rayBox(
  o: Vec3, d: Vec3,
  x0: number, y0: number, z0: number, x1: number, y1: number, z1: number,
  tMin: number,
) {
  let tNear = -Infinity, tFar = Infinity;
  let nNear = v3(), nFar = v3();
  const lo = [x0, y0, z0], hi = [x1, y1, z1];
  const oo = [o.x, o.y, o.z], dd = [d.x, d.y, d.z];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dd[i]) < EPS) {
      if (oo[i] < lo[i] || oo[i] > hi[i]) return null;
      continue;
    }
    let t0 = (lo[i] - oo[i]) / dd[i], t1 = (hi[i] - oo[i]) / dd[i];
    let s0 = -1, s1 = 1;
    if (t0 > t1) { [t0, t1] = [t1, t0]; s0 = 1; s1 = -1; }
    if (t0 > tNear) { tNear = t0; nNear = axis(i, s0); }
    if (t1 < tFar) { tFar = t1; nFar = axis(i, s1); }
    if (tNear > tFar) return null;
  }
  if (tNear > tMin) return { t: tNear, n: nNear };
  if (tFar > tMin && Number.isFinite(tFar)) return { t: tFar, n: nFar };
  return null;
}

const axis = (i: number, s: number): Vec3 => (i === 0 ? v3(s, 0, 0) : i === 1 ? v3(0, s, 0) : v3(0, 0, s));

/** Capped cylinder around the local Y axis, y ∈ [y0, y1]. */
function rayCylinderY(o: Vec3, d: Vec3, r: number, y0: number, y1: number, tMin: number) {
  let best: { t: number; n: Vec3 } | null = null;
  const a = d.x * d.x + d.z * d.z;
  if (a > EPS) {
    const b = 2 * (o.x * d.x + o.z * d.z);
    const c = o.x * o.x + o.z * o.z - r * r;
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      for (const t of [(-b - sq) / (2 * a), (-b + sq) / (2 * a)]) {
        if (t > tMin) {
          const y = o.y + d.y * t;
          if (y >= y0 && y <= y1) {
            best = { t, n: v3((o.x + d.x * t) / r, 0, (o.z + d.z * t) / r) };
            break;
          }
        }
      }
    }
  }
  if (Math.abs(d.y) > EPS) {
    for (const [yc, ny] of [[y0, -1], [y1, 1]] as const) {
      const t = (yc - o.y) / d.y;
      if (t > tMin && (!best || t < best.t)) {
        const x = o.x + d.x * t, z = o.z + d.z * t;
        if (x * x + z * z <= r * r) best = { t, n: v3(0, ny, 0) };
      }
    }
  }
  return best;
}

function raySphere(o: Vec3, d: Vec3, c: Vec3, r: number, tMin: number) {
  const oc = sub(o, c);
  const a = d.x * d.x + d.y * d.y + d.z * d.z;
  const b = 2 * (oc.x * d.x + oc.y * d.y + oc.z * d.z);
  const cc = oc.x * oc.x + oc.y * oc.y + oc.z * oc.z - r * r;
  const disc = b * b - 4 * a * cc;
  if (disc < 0 || a < EPS) return null;
  const sq = Math.sqrt(disc);
  for (const t of [(-b - sq) / (2 * a), (-b + sq) / (2 * a)]) {
    if (t > tMin) {
      const p = v3(oc.x + d.x * t, oc.y + d.y * t, oc.z + d.z * t);
      return { t, n: v3(p.x / r, p.y / r, p.z / r) };
    }
  }
  return null;
}

/** Ground plane y = 0, hit from above only. */
export function rayFloor(origin: Vec3, dir: Vec3, tMin = 1e-6): Hit | null {
  if (dir.y >= -EPS) return null;
  const t = -origin.y / dir.y;
  return t > tMin ? { t, normal: v3(0, 1, 0) } : null;
}
