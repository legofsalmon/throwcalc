/**
 * Where a press on a venue is meant to land: on a corner that is near it, or
 * an edge, or straight along the building from the last point, and only then
 * on whatever is under it.
 *
 * Every hard edge of the building is looked at, not just the triangle under
 * the press, so a press beside a corner, on the floor or on nothing at all,
 * still takes it.
 */
import * as THREE from 'three';
import type { VenueLook } from './look';

export interface Snap {
  at: THREE.Vector3;
  /** `straight` is along the building's own length, width or height from where it was measured from. */
  on: 'corner' | 'edge' | 'straight' | 'surface';
}

export interface SnapIn {
  camera: THREE.Camera;
  canvas: HTMLElement;
  solid: () => THREE.Object3D[];
  look: VenueLook | null;
}

/** Two faces that meet at less than this make no edge: a curved wall is not all corners. */
const HARD_DEG = 20;
/** A part with more triangles than this is asked only for the corners under the press, as finding its edges would stop the page. */
const MOST = 150_000;
/** A corner is looked for behind this many others that turn out to be hidden, nearest first. */
const TRIES = 10;
/** How far off a surface, in metres, a point held straight may be. */
const OFF_M = 0.5;

const kept = new WeakMap<THREE.BufferGeometry, Float32Array | null>();

/** The ends of each hard edge, two points after another. Null when there are too many to look for. */
function edgesOf(o: THREE.Mesh | THREE.LineSegments): Float32Array | null {
  const g = o.geometry;
  let has = kept.get(g);
  if (has !== undefined) return has;
  const position = g.getAttribute('position');
  has = null;
  if (position && (g.index?.count ?? position.count) / 3 <= MOST) {
    const lines = (o as THREE.LineSegments).isLineSegments ? (g.index ? g.toNonIndexed() : g) : new THREE.EdgesGeometry(g, HARD_DEG);
    const p = lines.getAttribute('position');
    has = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) has.set([p.getX(i), p.getY(i), p.getZ(i)], i * 3);
    if (lines !== g) lines.dispose();
  }
  kept.set(g, has);
  return has;
}

/** Each hard edge in sight of `roots`, where it stands. */
function eachEdge(roots: THREE.Object3D[], each: (edges: Float32Array, matrix: THREE.Matrix4) => void) {
  const walk = (o: THREE.Object3D) => {
    if (!o.visible || o.userData.venueGhost) return;
    if ((o as THREE.Mesh).isMesh || (o as THREE.LineSegments).isLineSegments) {
      const edges = edgesOf(o as THREE.Mesh);
      if (edges?.length) {
        if ((o as THREE.InstancedMesh).isInstancedMesh) {
          const many = o as THREE.InstancedMesh;
          const own = new THREE.Matrix4();
          for (let i = 0; i < many.count; i++) {
            many.getMatrixAt(i, own);
            each(edges, own.premultiply(o.matrixWorld));
          }
        } else each(edges, o.matrixWorld);
      }
    }
    o.children.forEach(walk);
  };
  roots.forEach(walk);
}

/**
 * The building's own length, width and height. A scan stands at whatever angle
 * the phone was held at, so they are taken from which way most of it runs.
 */
export function mainWays(building: THREE.Object3D | null): THREE.Vector3[] {
  let [x, y, total] = [0, 0, 0];
  const [a, b] = [new THREE.Vector3(), new THREE.Vector3()];
  if (building) {
    building.updateWorldMatrix(true, true);
    eachEdge([building], (edges, matrix) => {
      for (let i = 0; i < edges.length; i += 6) {
        a.fromArray(edges, i).applyMatrix4(matrix);
        b.fromArray(edges, i + 3).applyMatrix4(matrix).sub(a);
        const along = Math.hypot(b.x, b.z);
        if (along < 0.2 || Math.abs(b.y) > along * 0.05) continue;
        // Four times the angle, so the two ways across a square corner count as one.
        const four = 4 * Math.atan2(b.z, b.x);
        x += along * Math.cos(four);
        y += along * Math.sin(four);
        total += along;
      }
    });
  }
  const turn = total && Math.hypot(x, y) > total * 0.3 ? Math.atan2(y, x) / 4 : 0;
  return [new THREE.Vector3(Math.cos(turn), 0, Math.sin(turn)), new THREE.Vector3(0, 1, 0), new THREE.Vector3(-Math.sin(turn), 0, Math.cos(turn))];
}

/** Where two lines come nearest: how far along each, in its own lengths. Null when they run the same way. */
function nearest(p: THREE.Vector3, u: THREE.Vector3, q: THREE.Vector3, v: THREE.Vector3): [number, number] | null {
  const w = p.clone().sub(q);
  const [uu, uv, vv, uw, vw] = [u.dot(u), u.dot(v), v.dot(v), u.dot(w), v.dot(w)];
  const d = uu * vv - uv * uv;
  return d < 1e-6 * uu * vv ? null : [(uv * vw - vv * uw) / d, (uu * vw - uv * uw) / d];
}

/** Where a press lands. `near` is how close to a corner is close enough, in pixels; `from` and `ways` are what it is held straight to. */
export function snapUnder({ camera, canvas, solid, look }: SnapIn, clientX: number, clientY: number, near = 14, from: THREE.Vector3 | null = null, ways: THREE.Vector3[] = []): Snap | null {
  const box = canvas.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  camera.updateMatrixWorld();
  const roots = solid();
  for (const r of roots) r.updateWorldMatrix(true, true);
  const at = new THREE.Vector2(((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(at, camera);
  const across = (camera as THREE.PerspectiveCamera).isPerspectiveCamera ? ray.ray.origin.length() : 10;
  // A line is caught from as near as a corner is.
  ray.params.Line = { threshold: THREE.MathUtils.clamp(across * 0.008, 0.02, 1) };
  const seen = (h: THREE.Intersection) => {
    for (let o: THREE.Object3D | null = h.object; o; o = o.parent) if (!o.visible) return false;
    return !look || look.shown(h.point);
  };
  const hits = ray.intersectObjects(roots, true).filter(seen);
  const first = hits.find((h) => h.face) ?? hits[0];

  const [cx, cy] = [clientX - box.left, clientY - box.top];
  const view = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const spot = new THREE.Vector4();
  /** Pixels across, pixels down, and how far in front, which is nothing or less behind the eye. */
  const onScreen = (p: THREE.Vector3): [number, number, number] => {
    spot.set(p.x, p.y, p.z, 1).applyMatrix4(view);
    return [((spot.x / spot.w + 1) / 2) * box.width, ((1 - spot.y / spot.w) / 2) * box.height, spot.z < -spot.w ? -1 : spot.w];
  };
  const off = (p: THREE.Vector3) => {
    const [x, y, w] = onScreen(p);
    return w <= 0 ? Infinity : Math.hypot(x - cx, y - cy);
  };
  /** Not cut away, thinned out, or behind something solid. */
  const inSight = (p: THREE.Vector3) => {
    if (look && !look.shown(p)) return false;
    const [x, y] = onScreen(p);
    const to = new THREE.Raycaster();
    to.setFromCamera(new THREE.Vector2((x / box.width) * 2 - 1, 1 - (y / box.height) * 2), camera);
    const far = to.ray.origin.distanceTo(p);
    to.far = far - Math.max(0.03, far * 0.003);
    return to.far <= 0 || !to.intersectObjects(roots, true).some((h) => h.face && seen(h));
  };

  const corners: Array<[number, THREE.Vector3]> = [];
  const edges: Array<[number, THREE.Vector3, THREE.Vector3, THREE.Vector3]> = [];
  const [a, b] = [new THREE.Vector3(), new THREE.Vector3()];
  eachEdge(roots, (ends, matrix) => {
    for (let i = 0; i < ends.length; i += 6) {
      a.fromArray(ends, i).applyMatrix4(matrix);
      b.fromArray(ends, i + 3).applyMatrix4(matrix);
      const [ax, ay, aw] = onScreen(a);
      const [bx, by, bw] = onScreen(b);
      const [da, db] = [aw > 0 ? Math.hypot(ax - cx, ay - cy) : Infinity, bw > 0 ? Math.hypot(bx - cx, by - cy) : Infinity];
      if (da <= near) corners.push([da, a.clone()]);
      if (db <= near) corners.push([db, b.clone()]);
      if (aw <= 0 && bw <= 0) continue;
      // One end behind the eye cannot be placed on the screen, so the edge is met in the room instead.
      let t: number;
      if (aw > 0 && bw > 0) {
        const [vx, vy] = [bx - ax, by - ay];
        const s = THREE.MathUtils.clamp(((cx - ax) * vx + (cy - ay) * vy) / (vx * vx + vy * vy || 1), 0, 1);
        if (Math.hypot(ax + vx * s - cx, ay + vy * s - cy) > near) continue;
        t = (s * aw) / ((1 - s) * bw + s * aw);
      } else t = THREE.MathUtils.clamp(nearest(a, b.clone().sub(a), ray.ray.origin, ray.ray.direction)?.[0] ?? 0, 0, 1);
      const p = a.clone().lerp(b, t);
      const d = off(p);
      if (d <= near) edges.push([d, p, a.clone(), b.clone()]);
    }
  });
  const sort = (x: [number, ...unknown[]], y: [number, ...unknown[]]) => x[0] - y[0];
  // Several edges share a corner: it is asked after once.
  const asked: THREE.Vector3[] = [];
  for (const [, p] of corners.sort(sort)) {
    if (asked.some((q) => q.distanceToSquared(p) < 1e-6)) continue;
    if (asked.push(p) > TRIES) break;
    if (inSight(p)) return { at: p, on: 'corner' };
  }

  // The way out from the last point that passes nearest the press, if one is near.
  let way: THREE.Vector3 | null = null;
  let along: THREE.Vector3 | null = null;
  if (from) {
    let least = near;
    for (const w of ways) {
      const n = nearest(from, w, ray.ray.origin, ray.ray.direction);
      if (!n) continue;
      const p = from.clone().addScaledVector(w, n[0]);
      const d = off(p);
      // Beside the point itself it is near all three, and none of them is meant.
      if (d <= least && off(from) > near) [least, way, along] = [d, w, p];
    }
  }
  const held = (p: THREE.Vector3): Snap => ({ at: p, on: 'straight' });

  edges.sort(sort);
  if (from && way) {
    for (const [, , p, q] of edges.slice(0, TRIES)) {
      const v = q.clone().sub(p);
      const n = nearest(from, way, p, v);
      if (!n || n[1] < 0 || n[1] > 1) continue;
      const on = from.clone().addScaledVector(way, n[0]);
      // They have to meet, not only look as though they do from here.
      if (on.distanceTo(p.clone().addScaledVector(v, n[1])) < 0.02 && off(on) <= near && inSight(on)) return held(on);
    }
    if (first?.face) {
      const normal = first.face.normal.clone();
      const turn = first.object.matrixWorld.clone();
      if (first.instanceId !== undefined) {
        const own = new THREE.Matrix4();
        (first.object as THREE.InstancedMesh).getMatrixAt(first.instanceId, own);
        turn.multiply(own);
      }
      normal.applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(turn));
      const facing = normal.dot(way);
      if (Math.abs(facing) > 0.2) {
        const on = from.clone().addScaledVector(way, first.point.clone().sub(from).dot(normal) / facing);
        if (off(on) <= near) return held(on);
      }
    }
  }
  const edge = edges.slice(0, TRIES).find((e) => inSight(e[1]));
  if (edge) return { at: edge[1], on: 'edge' };

  const floor = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0)), new THREE.Vector3());
  const under = first?.point ?? (floor && floor.length() < 5000 ? floor : null);
  if (along && (!under || along.distanceTo(under) < OFF_M)) return held(along);
  if (!under) return null;
  // Too much of it to know every edge of: the nearest corner of what was hit, as far as that goes.
  if (first?.face && kept.get((first.object as THREE.Mesh).geometry) === null) {
    const position = (first.object as THREE.Mesh).geometry.getAttribute('position');
    let [best, least]: [THREE.Vector3 | null, number] = [null, near];
    for (const i of [first.face.a, first.face.b, first.face.c]) {
      const p = new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(first.object.matrixWorld);
      const d = off(p);
      if (d < least) [best, least] = [p, d];
    }
    if (best) return { at: best, on: 'corner' };
  }
  return { at: under.clone(), on: 'surface' };
}
