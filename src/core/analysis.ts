import { Hit, Solid, prepare, rayFloor, raySolid } from './intersect';
import { contrastRatio, luminance, nitsToFootLamberts, pixelPitch } from './optics';
import { basisFromMatrix, poseMatrix } from './pose';
import { Item, Projector, Scene, Screen, aspectOf } from './types';
import { DEG, Vec3, add, addScaled, dot, len, mulMTV, mulMV, scale, sub, v3 } from './vec';

/** Everything needed to turn image coordinates into rays for one projector. */
export interface Optics {
  origin: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  /** Image width / height on a plane 1 m in front of the lens. */
  w1: number;
  h1: number;
  /** Offset of the image centre on that plane due to lens shift. */
  cx: number;
  cy: number;
}

export function opticsOf(p: Projector): Optics {
  const b = basisFromMatrix(poseMatrix(p));
  const w1 = 1 / p.throwRatio;
  const h1 = w1 / aspectOf(p);
  return { origin: p.position, ...b, w1, h1, cx: p.shiftH * w1, cy: p.shiftV * h1 };
}

/**
 * Ray through image coordinate (u, v); u = 0 left … 1 right, v = 0 bottom … 1 top.
 * The returned direction has a forward component of exactly 1, so the ray
 * parameter t equals depth along the lens axis in metres.
 */
export function rayDir(o: Optics, u: number, v: number): Vec3 {
  const x = o.cx + (u - 0.5) * o.w1;
  const y = o.cy + (v - 0.5) * o.h1;
  return add(o.forward, add(scale(o.right, x), scale(o.up, y)));
}

/** Inverse of rayDir: where in the image a world point falls (null if behind the lens). */
export function imageCoords(o: Optics, point: Vec3): { u: number; v: number; z: number } | null {
  const q = sub(point, o.origin);
  const z = dot(q, o.forward);
  if (z <= 1e-9) return null;
  return {
    u: (dot(q, o.right) / z - o.cx) / o.w1 + 0.5,
    v: (dot(q, o.up) / z - o.cy) / o.h1 + 0.5,
    z,
  };
}

/**
 * Illuminance (lux) at a surface point, assuming the projector spreads its
 * light evenly over a flat screen square to the lens axis:
 *   E = Φ · |n·q| / (w1 · h1 · z³),  q = point − lens, z = depth along the axis.
 * Reduces to Φ / (W·H) for a square-on screen.
 */
export function illuminanceAt(o: Optics, lumens: number, point: Vec3, normal: Vec3): number {
  const q = sub(point, o.origin);
  const z = dot(q, o.forward);
  if (z <= 1e-9) return 0;
  return (lumens * Math.abs(dot(normal, q))) / (o.w1 * o.h1 * z * z * z);
}

export type SampleKind =
  | 'target' // lands on a screen / mapping target
  | 'shadow' // lands on an obstruction that is in front of a target
  | 'spill' // lands on an obstruction with no target behind
  | 'floor'
  | 'miss'; // hits nothing within range

export interface Sample {
  kind: SampleKind;
  /** Item the light actually lands on. */
  itemId: string | null;
  point: Vec3;
  /** For 'shadow': the target that is being shadowed and where the shadow falls. */
  targetId?: string;
  targetPoint?: Vec3;
}

export interface ProjectorOnScreen {
  screenId: string;
  /** Projector is behind the screen (rear projection). */
  rear: boolean;
  /** Image corners on the screen plane in screen coordinates (x from centre, y from
   *  bottom edge): bottom-left, bottom-right, top-right, top-left as seen from the
   *  projector. Null if the beam does not reach the plane. */
  quad: [P2, P2, P2, P2] | null;
  widthTop: number;
  widthBottom: number;
  heightLeft: number;
  heightRight: number;
  /** Mean image width / height on the screen plane. */
  width: number;
  height: number;
  /** Lens axis angle off square to the screen, degrees (0 = square on). */
  angleH: number;
  angleV: number;
  /** Trapezoid distortion: ratio of longer to shorter opposite edge, minus 1. */
  keystoneH: number;
  keystoneV: number;
  /** Lens to screen plane along the lens axis. */
  throwDistance: number;
  /** Fraction of the screen area lit by this projector. */
  coverage: number;
  /** Fraction of the screen area inside the image but shadowed. */
  shadowed: number;
  /** Fraction of the projector's image that lands on this screen. */
  imageOnScreen: number;
  /** Mean over the lit part of the screen. */
  lux: number;
  nits: number;
  footLamberts: number;
  pixelPitch: number;
  /** Per screen-sample lux (0 where unlit). */
  luxMap: Float32Array;
}

export interface P2 {
  x: number;
  y: number;
}

export interface ProjectorAnalysis {
  id: string;
  optics: Optics;
  nu: number;
  nv: number;
  /** (nu+1) × (nv+1) samples, row-major from bottom-left of the image. */
  samples: Sample[];
  fractions: Record<SampleKind, number>;
  /** Obstructions casting shadows onto targets, worst first. */
  blockers: { id: string; fraction: number }[];
  /** Fraction of the image landing on each item. */
  landing: Record<string, number>;
  screens: Record<string, ProjectorOnScreen>;
  primaryScreenId: string | null;
}

export interface ScreenAnalysis {
  screenId: string;
  /** Fraction lit by at least one projector. */
  covered: number;
  /** Fraction lit by two or more (blend / stack zone). */
  overlap: number;
  /** Mean combined illuminance over the lit area. */
  lux: number;
  nits: number;
  footLamberts: number;
  /** Ambient light on the screen (layout level plus this screen's extra), lux. */
  ambientLux: number;
  /** Luminance of the unlit screen under that ambient light: the image's black level. */
  ambientNits: number;
  /** Image white against image black in that ambient light. Infinity in the dark, NaN if nothing lights the screen. */
  contrast: number;
  pairs: { a: string; b: string; areaFraction: number; width: number }[];
}

export interface Warning {
  level: 'error' | 'warn' | 'info';
  itemId: string;
  text: string;
}

export interface SceneAnalysis {
  projectors: Record<string, ProjectorAnalysis>;
  screens: Record<string, ScreenAnalysis>;
  warnings: Warning[];
}

export interface AnalysisOptions {
  /** Image sample grid (cells). */
  nu?: number;
  nv?: number;
  /** Screen sample grid. */
  su?: number;
  sv?: number;
  /** Rays that hit nothing are drawn out to this depth. */
  maxRange?: number;
}

export const SCREEN_SAMPLES_U = 96;
export const SCREEN_SAMPLES_V = 54;

const isTarget = (it: Item): boolean => it.type === 'screen' || ((it.type === 'box' || it.type === 'model') && it.isTarget);

export function analyzeScene(scene: Scene, opts: AnalysisOptions = {}): SceneAnalysis {
  const nu = opts.nu ?? 96, nv = opts.nv ?? 60;
  const su = opts.su ?? SCREEN_SAMPLES_U, sv = opts.sv ?? SCREEN_SAMPLES_V;
  const maxRange = opts.maxRange ?? 40;

  const visible = scene.items.filter((i) => i.visible);
  const solids = visible.filter((i) => i.type !== 'projector' && i.type !== 'plot' && i.type !== 'measure').map(prepare);
  const screens = solids.filter((s) => s.item.type === 'screen');
  const projectors = visible.filter((i): i is Projector => i.type === 'projector');
  const nameOf = (id: string) => scene.items.find((i) => i.id === id)?.name ?? id;

  const out: SceneAnalysis = { projectors: {}, screens: {}, warnings: [] };

  for (const p of projectors) {
    const o = opticsOf(p);
    const samples: Sample[] = new Array((nu + 1) * (nv + 1));
    const fractions: Record<SampleKind, number> = { target: 0, shadow: 0, spill: 0, floor: 0, miss: 0 };
    const landing: Record<string, number> = {};
    const blockers: Record<string, number> = {};
    const total = nu * nv;

    for (let j = 0; j <= nv; j++) {
      for (let i = 0; i <= nu; i++) {
        const d = rayDir(o, i / nu, j / nv);
        const s = castSample(o.origin, d, solids, maxRange);
        samples[j * (nu + 1) + i] = s;
        // Trapezoid weights so that edge samples count for half a cell.
        const w = ((i === 0 || i === nu ? 0.5 : 1) * (j === 0 || j === nv ? 0.5 : 1)) / total;
        fractions[s.kind] += w;
        if (s.itemId) landing[s.itemId] = (landing[s.itemId] ?? 0) + w;
        if (s.kind === 'shadow' && s.itemId) blockers[s.itemId] = (blockers[s.itemId] ?? 0) + w;
      }
    }

    const perScreen: Record<string, ProjectorOnScreen> = {};
    for (const s of screens)
      perScreen[s.item.id] = projectorOnScreen(p, o, s, solids, su, sv, landing[s.item.id] ?? 0);

    let primary: string | null = null;
    if (p.targetId && perScreen[p.targetId]) primary = p.targetId;
    else {
      let best = 0;
      for (const s of screens) {
        const f = landing[s.item.id] ?? 0;
        if (f > best) { best = f; primary = s.item.id; }
      }
    }

    out.projectors[p.id] = {
      id: p.id, optics: o, nu, nv, samples, fractions, landing,
      blockers: Object.entries(blockers).map(([id, fraction]) => ({ id, fraction })).sort((a, b) => b.fraction - a.fraction),
      screens: perScreen, primaryScreenId: primary,
    };
  }

  for (const s of screens) {
    const scr = s.item as Screen;
    const n = su * sv;
    const sum = new Float32Array(n);
    const count = new Uint8Array(n);
    const lit: { id: string; map: Float32Array }[] = [];
    for (const p of projectors) {
      const map = out.projectors[p.id].screens[scr.id].luxMap;
      let any = false;
      for (let k = 0; k < n; k++) if (map[k] > 0) { sum[k] += map[k]; count[k]++; any = true; }
      if (any) lit.push({ id: p.id, map });
    }
    let covered = 0, overlap = 0, luxSum = 0;
    for (let k = 0; k < n; k++) {
      if (count[k] > 0) { covered++; luxSum += sum[k]; }
      if (count[k] > 1) overlap++;
    }
    const lux = covered ? luxSum / covered : 0;
    const nits = luminance(lux, scr.gain);
    const pairs: ScreenAnalysis['pairs'] = [];
    for (let a = 0; a < lit.length; a++)
      for (let b = a + 1; b < lit.length; b++) {
        const rows: number[] = [];
        let area = 0;
        for (let j = 0; j < sv; j++) {
          let c = 0;
          for (let i = 0; i < su; i++) if (lit[a].map[j * su + i] > 0 && lit[b].map[j * su + i] > 0) c++;
          if (c) rows.push(c);
          area += c;
        }
        if (!area) continue;
        rows.sort((x, y) => x - y);
        pairs.push({ a: lit[a].id, b: lit[b].id, areaFraction: area / n, width: (rows[rows.length >> 1] * scr.width) / su });
      }
    const ambientLux = (scene.ambientLux ?? 0) + (scr.extraLux ?? 0);
    out.screens[scr.id] = {
      screenId: scr.id, covered: covered / n, overlap: overlap / n, lux, nits, footLamberts: nitsToFootLamberts(nits),
      ambientLux, ambientNits: luminance(ambientLux, scr.gain), contrast: covered ? contrastRatio(lux, ambientLux) : NaN, pairs,
    };
  }

  out.warnings = buildWarnings(scene, out, nameOf);
  return out;
}

function castSample(origin: Vec3, d: Vec3, solids: Solid[], maxRange: number): Sample {
  let near: Hit | null = null, nearSolid: Solid | null = null;
  let tgt: Hit | null = null, tgtSolid: Solid | null = null;
  for (const s of solids) {
    const h = raySolid(s, origin, d);
    if (!h) continue;
    if (!near || h.t < near.t) { near = h; nearSolid = s; }
    if (isTarget(s.item) && (!tgt || h.t < tgt.t)) { tgt = h; tgtSolid = s; }
  }
  const floor = rayFloor(origin, d);
  if (floor && (!near || floor.t < near.t)) {
    return { kind: 'floor', itemId: null, point: addScaled(origin, d, floor.t) };
  }
  if (!near || !nearSolid) return { kind: 'miss', itemId: null, point: addScaled(origin, d, maxRange) };
  const point = addScaled(origin, d, near.t);
  if (isTarget(nearSolid.item)) return { kind: 'target', itemId: nearSolid.item.id, point };
  if (tgt && tgtSolid && (!floor || tgt.t < floor.t))
    return { kind: 'shadow', itemId: nearSolid.item.id, point, targetId: tgtSolid.item.id, targetPoint: addScaled(origin, d, tgt.t) };
  return { kind: 'spill', itemId: nearSolid.item.id, point };
}

function projectorOnScreen(
  p: Projector, o: Optics, s: Solid, solids: Solid[], su: number, sv: number, imageOnScreen: number,
): ProjectorOnScreen {
  const scr = s.item as Screen;
  const normal = mulMV(s.m, v3(0, 0, 1));
  const localOrigin = mulMTV(s.m, sub(o.origin, scr.position));
  const rear = localOrigin.z < 0;

  // Where the four image corners meet the (infinite) screen plane.
  const cornerUV: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const quad: P2[] = [];
  for (const [u, v] of cornerUV) {
    const d = mulMTV(s.m, rayDir(o, u, v));
    const t = Math.abs(d.z) > 1e-9 ? -localOrigin.z / d.z : -1;
    if (t > 0) quad.push({ x: localOrigin.x + d.x * t, y: localOrigin.y + d.y * t });
  }
  const full = quad.length === 4;
  const e = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.y - b.y);
  const widthBottom = full ? e(quad[0], quad[1]) : NaN;
  const widthTop = full ? e(quad[3], quad[2]) : NaN;
  const heightLeft = full ? e(quad[0], quad[3]) : NaN;
  const heightRight = full ? e(quad[1], quad[2]) : NaN;
  const ratio = (a: number, b: number) => Math.max(a, b) / Math.min(a, b) - 1;

  const fwd = mulMTV(s.m, o.forward);
  const tAxis = Math.abs(fwd.z) > 1e-9 ? -localOrigin.z / fwd.z : NaN;

  // Sample the screen surface: which parts are inside the image and unobstructed?
  const luxMap = new Float32Array(su * sv);
  let lit = 0, shadow = 0, luxSum = 0;
  const right = mulMV(s.m, v3(1, 0, 0)), up = mulMV(s.m, v3(0, 1, 0));
  for (let j = 0; j < sv; j++) {
    for (let i = 0; i < su; i++) {
      const x = ((i + 0.5) / su - 0.5) * scr.width;
      const y = ((j + 0.5) / sv) * scr.height;
      const pt = add(scr.position, add(scale(right, x), scale(up, y)));
      const ic = imageCoords(o, pt);
      if (!ic || ic.u < 0 || ic.u > 1 || ic.v < 0 || ic.v > 1) continue;
      const d = scale(sub(pt, o.origin), 1 / ic.z);
      let blocked = false;
      for (const other of solids) {
        if (other === s) continue;
        const h = raySolid(other, o.origin, d);
        if (h && h.t < ic.z - 1e-6) { blocked = true; break; }
      }
      if (!blocked) {
        const f = rayFloor(o.origin, d);
        if (f && f.t < ic.z - 1e-6) blocked = true;
      }
      if (blocked) { shadow++; continue; }
      const lux = illuminanceAt(o, p.lumens, pt, normal);
      luxMap[j * su + i] = lux;
      luxSum += lux;
      lit++;
    }
  }
  const n = su * sv;
  const lux = lit ? luxSum / lit : 0;
  const nits = luminance(lux, scr.gain);
  const width = (widthTop + widthBottom) / 2;

  return {
    screenId: scr.id, rear,
    quad: full ? (quad as [P2, P2, P2, P2]) : null,
    widthTop, widthBottom, heightLeft, heightRight,
    width, height: (heightLeft + heightRight) / 2,
    angleH: Math.atan2(fwd.x, Math.abs(fwd.z)) / DEG,
    angleV: Math.atan2(fwd.y, Math.abs(fwd.z)) / DEG,
    keystoneH: full ? ratio(widthTop, widthBottom) : NaN,
    keystoneV: full ? ratio(heightLeft, heightRight) : NaN,
    throwDistance: tAxis > 0 ? tAxis * len(o.forward) : NaN,
    coverage: lit / n, shadowed: shadow / n, imageOnScreen,
    lux, nits, footLamberts: nitsToFootLamberts(nits),
    pixelPitch: pixelPitch(width, p.resX),
    luxMap,
  };
}

const fmtLux = (v: number) => (v < 10 ? String(Math.round(v * 100) / 100) : String(Math.round(v)));
const pct = (f: number) => (f > 0 && f < 0.01 ? '<1%' : `${Math.round(f * 100)}%`);

function buildWarnings(scene: Scene, a: SceneAnalysis, nameOf: (id: string) => string): Warning[] {
  const w: Warning[] = [];
  for (const it of scene.items) {
    if (it.type !== 'screen' || !it.visible) continue;
    const sa = a.screens[it.id];
    if (!sa || !(sa.ambientLux > 0) || !Number.isFinite(sa.contrast)) continue;
    const c = sa.contrast < 10 ? sa.contrast.toFixed(1) : String(Math.round(sa.contrast));
    if (sa.contrast < 7)
      w.push({ level: 'error', itemId: it.id, text: `Washed out: only ${c}:1 contrast in ${fmtLux(sa.ambientLux)} lux of ambient light. It needs at least 7:1 to be readable.` });
    else if (sa.contrast < 15)
      w.push({ level: 'warn', itemId: it.id, text: `Low contrast: ${c}:1 in ${fmtLux(sa.ambientLux)} lux of ambient light. Enough for bold content, but text and slides want 15:1.` });
  }
  for (const it of scene.items) {
    if (it.type !== 'projector' || !it.visible) continue;
    const pa = a.projectors[it.id];
    if (!pa) continue;
    const eps = 1e-6;
    if (it.throwRatio < it.zoomMin - eps || it.throwRatio > it.zoomMax + eps)
      w.push({ level: 'error', itemId: it.id, text: `Throw ratio ${it.throwRatio.toFixed(2)}:1 is outside the lens range ${it.zoomMin.toFixed(2)}–${it.zoomMax.toFixed(2)}:1.` });
    if (Math.abs(it.shiftV) > it.shiftVMax + eps)
      w.push({ level: 'error', itemId: it.id, text: `Vertical lens shift ${Math.round(it.shiftV * 100)}% exceeds the lens limit of ±${Math.round(it.shiftVMax * 100)}%.` });
    if (Math.abs(it.shiftH) > it.shiftHMax + eps)
      w.push({ level: 'error', itemId: it.id, text: `Horizontal lens shift ${Math.round(it.shiftH * 100)}% exceeds the lens limit of ±${Math.round(it.shiftHMax * 100)}%.` });

    const onTarget = pa.fractions.target + pa.fractions.shadow;
    if (onTarget < 0.005) {
      w.push({ level: 'error', itemId: it.id, text: 'The beam does not land on any screen or projection target.' });
      continue;
    }
    for (const b of pa.blockers) {
      if (b.fraction < 0.002) continue;
      const blocker = scene.items.find((i) => i.id === b.id);
      w.push({
        level: 'error', itemId: it.id,
        text: `${nameOf(b.id)} blocks ${pct(b.fraction)} of the image and casts a shadow on the target.` +
          (blocker?.type === 'person' ? ' The beam also hits this person (glare).' : ''),
      });
    }
    for (const other of scene.items) {
      if (other.type !== 'person' || !other.visible) continue;
      if ((pa.landing[other.id] ?? 0) > 0.002 && !pa.blockers.some((b) => b.id === other.id))
        w.push({ level: 'warn', itemId: it.id, text: `The beam hits ${other.name} (glare).` });
    }
    const off = 1 - onTarget;
    if (off > 0.02) w.push({ level: 'warn', itemId: it.id, text: `${pct(off)} of the image misses the target (overshoot / spill).` });

    const ps = pa.primaryScreenId ? pa.screens[pa.primaryScreenId] : null;
    if (ps && ps.quad) {
      const k = Math.max(ps.keystoneH, ps.keystoneV);
      const ang = Math.max(Math.abs(ps.angleH), Math.abs(ps.angleV));
      if (k > 0.02)
        w.push({
          level: ang > 15 ? 'error' : 'warn', itemId: it.id,
          text: `Lens axis is ${ang.toFixed(1)}° off square to ${nameOf(ps.screenId)}: the image is keystoned by ${pct(k)}` +
            (ang > 15 ? ' and focus will fall off across it.' : '.') + ' Square up and use lens shift, or allow for keystone correction.',
        });
      if (ps.coverage + ps.shadowed < 0.98 && ps.imageOnScreen > 0.02)
        w.push({ level: 'info', itemId: it.id, text: `Image fills ${pct(ps.coverage + ps.shadowed)} of ${nameOf(ps.screenId)}.` });
    }
  }
  return w;
}
