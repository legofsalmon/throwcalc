import { Vec3, v3 } from './vec';

/**
 * Triangle meshes for imported 3D models, with a bounding-volume tree so the light maths can
 * test thousands of rays against a scan with hundreds of thousands of triangles.
 *
 * Mesh data is far too big to live inside the layout (which is copied for every undo step),
 * so items refer to it by asset id and it is looked up here.
 */
export interface TriMesh {
  /** xyz per vertex, in the model's own units, origin at the bottom centre of its bounds. */
  positions: Float32Array;
  /** Three vertex numbers per triangle, reordered so each tree leaf is a contiguous run. */
  indices: Uint32Array;
  min: Vec3;
  max: Vec3;
  /** What was added to the authored coordinates (after any Z-up turn) to recentre them. */
  offset: Vec3;
  /** Tree nodes: bounds (6 numbers each). */
  bounds: Float32Array;
  /** Per node: [left child or −1, first triangle, triangle count]. The right child is left + 1. */
  links: Int32Array;
}

const LEAF = 4;

/** Build the tree. `positions` and `indices` are taken over (indices are reordered in place). */
export function buildMesh(positions: Float32Array, indices: Uint32Array, offset: Vec3 = v3()): TriMesh {
  const nTri = Math.floor(indices.length / 3);
  const cx = new Float32Array(nTri), cy = new Float32Array(nTri), cz = new Float32Array(nTri);
  const tb = new Float32Array(nTri * 6);
  for (let t = 0; t < nTri; t++) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let k = 0; k < 3; k++) {
      const v = indices[t * 3 + k] * 3;
      const x = positions[v], y = positions[v + 1], z = positions[v + 2];
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    tb.set([x0, y0, z0, x1, y1, z1], t * 6);
    cx[t] = (x0 + x1) / 2; cy[t] = (y0 + y1) / 2; cz[t] = (z0 + z1) / 2;
  }
  const order = new Uint32Array(nTri);
  for (let t = 0; t < nTri; t++) order[t] = t;

  const maxNodes = Math.max(1, 2 * nTri);
  const bounds = new Float32Array(maxNodes * 6);
  const links = new Int32Array(maxNodes * 3);
  let nodes = 1;
  const cs = [cx, cy, cz];
  // Each stack entry: node, first, count.
  const stack: number[] = [0, 0, nTri];
  while (stack.length) {
    const count = stack.pop()!, first = stack.pop()!, node = stack.pop()!;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    let ax0 = Infinity, ay0 = Infinity, az0 = Infinity, ax1 = -Infinity, ay1 = -Infinity, az1 = -Infinity;
    for (let i = first; i < first + count; i++) {
      const t = order[i], b = t * 6;
      if (tb[b] < x0) x0 = tb[b]; if (tb[b + 1] < y0) y0 = tb[b + 1]; if (tb[b + 2] < z0) z0 = tb[b + 2];
      if (tb[b + 3] > x1) x1 = tb[b + 3]; if (tb[b + 4] > y1) y1 = tb[b + 4]; if (tb[b + 5] > z1) z1 = tb[b + 5];
      if (cx[t] < ax0) ax0 = cx[t]; if (cx[t] > ax1) ax1 = cx[t];
      if (cy[t] < ay0) ay0 = cy[t]; if (cy[t] > ay1) ay1 = cy[t];
      if (cz[t] < az0) az0 = cz[t]; if (cz[t] > az1) az1 = cz[t];
    }
    bounds.set([x0, y0, z0, x1, y1, z1], node * 6);
    const ex = ax1 - ax0, ey = ay1 - ay0, ez = az1 - az0;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const extent = Math.max(ex, ey, ez);
    if (count <= LEAF || !(extent > 0)) {
      links[node * 3] = -1; links[node * 3 + 1] = first; links[node * 3 + 2] = count;
      continue;
    }
    // Split at the middle of the centroid bounds; fall back to an even split if that is lopsided.
    const c = cs[axis];
    const mid = axis === 0 ? (ax0 + ax1) / 2 : axis === 1 ? (ay0 + ay1) / 2 : (az0 + az1) / 2;
    let i = first, j = first + count - 1;
    while (i <= j) {
      if (c[order[i]] < mid) i++;
      else { const tmp = order[i]; order[i] = order[j]; order[j] = tmp; j--; }
    }
    let leftCount = i - first;
    if (leftCount === 0 || leftCount === count) leftCount = count >> 1;
    const left = nodes;
    nodes += 2;
    links[node * 3] = left; links[node * 3 + 1] = 0; links[node * 3 + 2] = 0;
    stack.push(left, first, leftCount, left + 1, first + leftCount, count - leftCount);
  }

  const sorted = new Uint32Array(nTri * 3);
  for (let i = 0; i < nTri; i++) {
    const t = order[i] * 3;
    sorted[i * 3] = indices[t]; sorted[i * 3 + 1] = indices[t + 1]; sorted[i * 3 + 2] = indices[t + 2];
  }
  const root = nTri ? [bounds[0], bounds[1], bounds[2], bounds[3], bounds[4], bounds[5]] : [0, 0, 0, 0, 0, 0];
  return {
    positions, indices: sorted, offset,
    min: v3(root[0], root[1], root[2]), max: v3(root[3], root[4], root[5]),
    bounds: bounds.slice(0, nodes * 6), links: links.slice(0, nodes * 3),
  };
}

const stackBuf = new Int32Array(256);

/** Nearest hit of origin + t·dir (t > tMin) with the mesh, in the mesh's own coordinates. */
export function rayMesh(m: TriMesh, o: Vec3, d: Vec3, tMin = 1e-6): { t: number; n: Vec3 } | null {
  if (!m.indices.length) return null;
  const ix = 1 / d.x, iy = 1 / d.y, iz = 1 / d.z;
  const { bounds, links, positions: P, indices: I } = m;
  let best = Infinity, bn: Vec3 | null = null;
  let sp = 0;
  stackBuf[sp++] = 0;
  while (sp) {
    const node = stackBuf[--sp];
    const b = node * 6;
    // Slab test. Infinities from zero direction components sort themselves out; NaN (origin
    // exactly on a slab with zero direction) fails the comparisons and is treated as a miss.
    let t0 = (bounds[b] - o.x) * ix, t1 = (bounds[b + 3] - o.x) * ix;
    let lo = Math.min(t0, t1), hi = Math.max(t0, t1);
    t0 = (bounds[b + 1] - o.y) * iy; t1 = (bounds[b + 4] - o.y) * iy;
    lo = Math.max(lo, Math.min(t0, t1)); hi = Math.min(hi, Math.max(t0, t1));
    t0 = (bounds[b + 2] - o.z) * iz; t1 = (bounds[b + 5] - o.z) * iz;
    lo = Math.max(lo, Math.min(t0, t1)); hi = Math.min(hi, Math.max(t0, t1));
    if (!(hi >= lo) || hi < tMin || lo > best) continue;
    const left = links[node * 3];
    if (left >= 0) {
      if (sp + 2 > stackBuf.length) continue;
      stackBuf[sp++] = left;
      stackBuf[sp++] = left + 1;
      continue;
    }
    const first = links[node * 3 + 1], end = first + links[node * 3 + 2];
    for (let t = first; t < end; t++) {
      const a = I[t * 3] * 3, bb = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
      const ax = P[a], ay = P[a + 1], az = P[a + 2];
      const e1x = P[bb] - ax, e1y = P[bb + 1] - ay, e1z = P[bb + 2] - az;
      const e2x = P[c] - ax, e2y = P[c + 1] - ay, e2z = P[c + 2] - az;
      // Möller–Trumbore, both faces.
      const px = d.y * e2z - d.z * e2y, py = d.z * e2x - d.x * e2z, pz = d.x * e2y - d.y * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (det > -1e-14 && det < 1e-14) continue;
      const inv = 1 / det;
      const sx = o.x - ax, sy = o.y - ay, sz = o.z - az;
      const u = (sx * px + sy * py + sz * pz) * inv;
      if (u < -1e-6 || u > 1 + 1e-6) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (d.x * qx + d.y * qy + d.z * qz) * inv;
      if (v < -1e-6 || u + v > 1 + 1e-6) continue;
      const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (tt > tMin && tt < best) {
        best = tt;
        const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
        const l = Math.hypot(nx, ny, nz) || 1;
        bn = v3(nx / l, ny / l, nz / l);
      }
    }
  }
  return bn ? { t: best, n: bn } : null;
}

/**
 * Turn authored coordinates into the ones the app uses: optionally stand a Z-up model upright,
 * then move it so the origin is the centre of the bottom of its bounds.
 */
export function orientMesh(rawPositions: Float32Array, rawIndices: Uint32Array, zUp: boolean): TriMesh {
  const n = rawPositions.length / 3;
  const P = new Float32Array(rawPositions.length);
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = rawPositions[i * 3];
    const y = zUp ? rawPositions[i * 3 + 2] : rawPositions[i * 3 + 1];
    const z = zUp ? -rawPositions[i * 3 + 1] : rawPositions[i * 3 + 2];
    P[i * 3] = x; P[i * 3 + 1] = y; P[i * 3 + 2] = z;
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  const offset = n ? v3(-(x0 + x1) / 2, -y0, -(z0 + z1) / 2) : v3();
  for (let i = 0; i < n; i++) { P[i * 3] += offset.x; P[i * 3 + 1] += offset.y; P[i * 3 + 2] += offset.z; }
  const mesh = buildMesh(P, rawIndices.slice(), offset);
  if (!rawIndices.length && n) {
    // Point clouds have no triangles, so take the bounds from the points themselves.
    mesh.min = v3(x0 + offset.x, 0, z0 + offset.z);
    mesh.max = v3(x1 + offset.x, y1 - y0, z1 + offset.z);
  }
  return mesh;
}

// ── Registry ──

interface Raw { positions: Float32Array; indices: Uint32Array }
const raws = new Map<string, Raw>();
const oriented = new Map<string, TriMesh>();

/** Hand over the triangles of an imported model so the light maths can use them. */
export function registerMesh(assetId: string, positions: Float32Array, indices: Uint32Array) {
  raws.set(assetId, { positions, indices });
  oriented.delete(`${assetId}|y`);
  oriented.delete(`${assetId}|z`);
}

export function unregisterMesh(assetId: string) {
  raws.delete(assetId);
  oriented.delete(`${assetId}|y`);
  oriented.delete(`${assetId}|z`);
}

/** The mesh for an asset, or null while it has not been loaded (or for splats, which have none). */
export function meshOf(assetId: string, zUp: boolean): TriMesh | null {
  const key = `${assetId}|${zUp ? 'z' : 'y'}`;
  let m = oriented.get(key);
  if (m) return m;
  const raw = raws.get(assetId);
  if (!raw) return null;
  m = orientMesh(raw.positions, raw.indices, zUp);
  oriented.set(key, m);
  return m;
}
