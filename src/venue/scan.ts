/**
 * A model made ready to keep: turned square, and made small enough.
 *
 * A phone scan faces whichever way the phone did when it started, and holds
 * millions of tiny triangles under very large photographs. Here its walls are
 * lined up with the stage, corners closer together than a few centimetres are
 * joined, and its photographs are made smaller. It keeps its real size.
 *
 * Reads the GLB itself, with no three.js, so apps that do not draw can use it,
 * and so photographs are opened one at a time: a phone cannot hold them all.
 */

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface FittedModel {
  glb: ArrayBuffer;
  /** Joined corners this close, in the model's units, or null if its shape is as it was. */
  joinedTo: number | null;
  /** Its photographs were made smaller. */
  pictures: boolean;
}

/** Extensions that change how something looks, not where it is. */
const HARMLESS = /^KHR_(materials_|texture_transform|mesh_quantization|lights_)|^EXT_texture_webp$/;
const COMPRESSED = /draco|meshopt|basisu/i;
/** Turned less than this, it is as square as it was drawn. */
const SQUARE_RAD = Math.PI / 180;
/** How far the walls must agree on a direction, 0 to 1. A round hall's do not. */
const AGREED = 0.35;
/** The share of the file its photographs may take. */
const PICTURES = 0.3;

const breathe = () => new Promise<void>((done) => setTimeout(done));

interface Part {
  material: number | undefined;
  positions: Float32Array;
  uv: Float32Array | null;
  colour: Float32Array | null;
  indices: Uint32Array;
}

function open(glb: ArrayBuffer): { json: Json; bin: Uint8Array<ArrayBuffer> } {
  const view = new DataView(glb);
  const length = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, length))) as Json;
  const at = 20 + length;
  const bin = at + 8 <= glb.byteLength ? new Uint8Array(glb, at + 8, Math.min(view.getUint32(at, true), glb.byteLength - at - 8)) : new Uint8Array(0);
  return { json, bin };
}

function close(json: Json, bin: Uint8Array): ArrayBuffer {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const padded = Math.ceil(text.length / 4) * 4;
  const body = Math.ceil(bin.length / 4) * 4;
  const out = new Uint8Array(28 + padded + body);
  const view = new DataView(out.buffer);
  [0x46546c67, 2, out.length, padded, 0x4e4f534a].forEach((n, i) => view.setUint32(i * 4, n, true));
  out.fill(32, 20, 20 + padded).set(text, 20);
  view.setUint32(20 + padded, body, true);
  view.setUint32(24 + padded, 0x004e4942, true);
  out.set(bin, 28 + padded);
  return out.buffer;
}

const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const NUMBERS: Record<number, { size: number; most: number; read: (v: DataView, at: number) => number }> = {
  5120: { size: 1, most: 127, read: (v, at) => v.getInt8(at) },
  5121: { size: 1, most: 255, read: (v, at) => v.getUint8(at) },
  5122: { size: 2, most: 32767, read: (v, at) => v.getInt16(at, true) },
  5123: { size: 2, most: 65535, read: (v, at) => v.getUint16(at, true) },
  5125: { size: 4, most: 1, read: (v, at) => v.getUint32(at, true) },
  5126: { size: 4, most: 1, read: (v, at) => v.getFloat32(at, true) },
};

/** An accessor's numbers one after another. */
function numbers<T extends Float32Array | Uint32Array>(json: Json, bin: Uint8Array, index: number, make: (n: number) => T): T {
  const a = json.accessors[index];
  if (a.sparse) throw new Error('sparse');
  const width = WIDTH[a.type];
  const kind = NUMBERS[a.componentType];
  const out = make(a.count * width);
  if (a.bufferView === undefined) return out;
  const part = json.bufferViews[a.bufferView];
  const stride = part.byteStride ?? kind.size * width;
  const view = new DataView(bin.buffer, bin.byteOffset + (part.byteOffset ?? 0) + (a.byteOffset ?? 0));
  const by = a.normalized ? 1 / kind.most : 1;
  for (let i = 0, n = 0; i < a.count; i++) for (let k = 0; k < width; k++) out[n++] = kind.read(view, i * stride + k * kind.size) * by;
  return out;
}

/** Column by column, as glTF writes them. */
type Matrix = number[];
const times = (a: Matrix, b: Matrix): Matrix =>
  Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + a[(i % 4) + k * 4] * b[k + (i - (i % 4))], 0));

function placeOf(node: Json): Matrix {
  if (node.matrix) return node.matrix;
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

/** Every solid part of the model where it stands. */
function partsOf(json: Json, bin: Uint8Array): Part[] {
  const out: Part[] = [];
  const visit = (index: number, above: Matrix, depth: number) => {
    const node = json.nodes?.[index];
    if (!node || depth > 100) return;
    const m = times(above, placeOf(node));
    // Mirroring turns every face inside out.
    const mirrored =
      m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]) < 0;
    for (const p of json.meshes?.[node.mesh]?.primitives ?? []) {
      const mode = p.mode ?? 4;
      if (mode < 4 || p.attributes?.POSITION === undefined) continue;
      const positions = numbers(json, bin, p.attributes.POSITION, (n) => new Float32Array(n));
      for (let i = 0; i < positions.length; i += 3) {
        const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]];
        for (let k = 0; k < 3; k++) positions[i + k] = m[k] * x + m[k + 4] * y + m[k + 8] * z + m[k + 12];
      }
      const count = positions.length / 3;
      const listed = p.indices === undefined ? Uint32Array.from({ length: count }, (_, i) => i) : numbers(json, bin, p.indices, (n) => new Uint32Array(n));
      let indices = listed;
      if (mode > 4) {
        // A strip or a fan, as separate triangles.
        indices = new Uint32Array(Math.max(0, listed.length - 2) * 3);
        for (let i = 0; i + 2 < listed.length; i++) {
          indices.set(mode === 6 ? [listed[0], listed[i + 1], listed[i + 2]] : i % 2 ? [listed[i + 1], listed[i], listed[i + 2]] : listed.subarray(i, i + 3), i * 3);
        }
      }
      if (mirrored) for (let i = 0; i + 2 < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
      const picture = json.materials?.[p.material]?.pbrMetallicRoughness?.baseColorTexture;
      const set = picture && p.attributes[`TEXCOORD_${picture.extensions?.KHR_texture_transform?.texCoord ?? picture.texCoord ?? 0}`];
      let colour: Float32Array | null = null;
      if (p.attributes.COLOR_0 !== undefined) {
        const raw = numbers(json, bin, p.attributes.COLOR_0, (n) => new Float32Array(n));
        const width = raw.length / count;
        colour = new Float32Array(count * 4).fill(1);
        for (let i = 0; i < count; i++) for (let k = 0; k < width; k++) colour[i * 4 + k] = raw[i * width + k];
      }
      out.push({ material: p.material, positions, uv: set === undefined ? null : numbers(json, bin, set, (n) => new Float32Array(n)), colour, indices });
    }
    for (const child of node.children ?? []) visit(child, m, depth + 1);
  };
  const still: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const root of json.scenes?.[json.scene ?? 0]?.nodes ?? []) visit(root, still, 0);
  return out;
}

/** The turn, in radians about y, that lines the walls up with the stage; 0 when they are, or have no one direction. */
function turnOf(parts: Part[]): number {
  let [along, across, all] = [0, 0, 0];
  for (const { positions: p, indices } of parts) {
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
      const [ux, uy, uz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
      const [vx, vy, vz] = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
      const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const area = Math.hypot(nx, ny, nz);
      if (!(area > 0) || Math.abs(ny) > 0.3 * area) continue;
      // Four times the angle, so the four walls of a room all say the same.
      const angle = 4 * Math.atan2(nz, nx);
      along += area * Math.cos(angle);
      across += area * Math.sin(angle);
      all += area;
    }
  }
  const turn = Math.atan2(across, along) / 4;
  return all > 0 && Math.hypot(along, across) / all > AGREED && Math.abs(turn) > SQUARE_RAD ? turn : 0;
}

/** Numbers each different set of whole numbers it is given, from 0 up. */
class Numbered {
  private slots: Int32Array;
  private keys: Int32Array;
  private width: number;
  count = 0;
  constructor(width: number, expected: number) {
    this.width = width;
    let size = 1024;
    while (size < expected * 2) size *= 2;
    this.slots = new Int32Array(size).fill(-1);
    this.keys = new Int32Array(expected * width);
  }
  of(...key: number[]): number {
    const { slots, keys, width } = this;
    let h = 0;
    for (let k = 0; k < width; k++) h = Math.imul(h ^ key[k], 0x9e3779b1) ^ (h >>> 15);
    for (let at = (h ^ (h >>> 13)) & (slots.length - 1); ; at = (at + 1) & (slots.length - 1)) {
      const n = slots[at];
      if (n < 0) {
        for (let k = 0; k < width; k++) keys[this.count * width + k] = key[k];
        return (slots[at] = this.count++);
      }
      let same = true;
      for (let k = 0; same && k < width; k++) same = keys[n * width + k] === (key[k] | 0);
      if (same) return n;
    }
  }
}

/**
 * Which piece of its photograph each corner is on. A photograph is cut into
 * pieces laid flat, so two corners in one place may look at opposite ends of
 * it, and must not be averaged.
 */
function piecesOf(part: Part): Uint32Array {
  const count = part.positions.length / 3;
  const top = Uint32Array.from({ length: count }, (_, i) => i);
  const find = (i: number) => {
    while (top[i] !== i) i = top[i] = top[top[i]];
    return i;
  };
  if (!part.uv) return top.fill(0);
  // Corners listed once for each triangle are the same corner when all of them agrees.
  const bits = (a: Float32Array) => new Int32Array(a.buffer, a.byteOffset, a.length);
  const [p, t] = [bits(part.positions), bits(part.uv)];
  const corners = new Numbered(5, count);
  const first = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const had = corners.count;
    const n = corners.of(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], t[i * 2], t[i * 2 + 1]);
    if (n === had) first[n] = i;
    else top[find(i)] = find(first[n]);
  }
  const { indices } = part;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    top[find(indices[i + 1])] = find(indices[i]);
    top[find(indices[i + 2])] = find(indices[i]);
  }
  for (let i = 0; i < count; i++) top[i] = find(i);
  return top;
}

interface Slim {
  material: number | undefined;
  positions: Float32Array;
  uv: Float32Array | null;
  colour: Uint8Array | null;
  indices: Uint32Array;
}

const bytesIn = (s: Slim) => s.positions.byteLength + (s.uv?.byteLength ?? 0) + (s.colour?.byteLength ?? 0) + s.indices.byteLength;

/** Every corner in one small cube becomes one, and triangles left with no area go. */
function join(parts: Part[], pieces: Uint32Array[], cell: number): Slim[] {
  const total = parts.reduce((n, p) => n + p.positions.length / 3, 0);
  const cubes = new Numbered(3, total);
  const middle = new Float64Array(total * 3);
  const seen = new Uint32Array(total);
  const cubeOf = parts.map(({ positions }) => {
    const out = new Uint32Array(positions.length / 3);
    for (let i = 0; i < out.length; i++) {
      const [x, y, z] = [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
      const n = (out[i] = cubes.of(Math.floor(x / cell), Math.floor(y / cell), Math.floor(z / cell)));
      middle[n * 3] += x;
      middle[n * 3 + 1] += y;
      middle[n * 3 + 2] += z;
      seen[n]++;
    }
    return out;
  });

  return parts.map(({ material, uv, colour, indices }, at) => {
    const cube = cubeOf[at];
    const corners = new Numbered(2, cube.length);
    const to = new Int32Array(cube.length).fill(-1);
    const kept: number[] = [];
    const from: number[] = [];
    const uvs = uv && new Float64Array(uv.length);
    const colours = colour && new Float64Array(colour.length);
    const each = new Uint32Array(cube.length);
    const corner = (i: number) => {
      if (to[i] >= 0) return to[i];
      const had = corners.count;
      const n = (to[i] = corners.of(cube[i], pieces[at][i]));
      if (n === had) from.push(cube[i]);
      each[n]++;
      if (uvs) for (let k = 0; k < 2; k++) uvs[n * 2 + k] += uv![i * 2 + k];
      if (colours) for (let k = 0; k < 4; k++) colours[n * 4 + k] += colour![i * 4 + k];
      return n;
    };
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
      if (cube[a] === cube[b] || cube[b] === cube[c] || cube[a] === cube[c]) continue;
      kept.push(corner(a), corner(b), corner(c));
    }
    const count = corners.count;
    const positions = new Float32Array(count * 3);
    for (let n = 0; n < count; n++) for (let k = 0; k < 3; k++) positions[n * 3 + k] = middle[from[n] * 3 + k] / seen[from[n]];
    return {
      material,
      positions,
      uv: uvs && Float32Array.from({ length: count * 2 }, (_, i) => uvs[i] / each[i >> 1]),
      colour: colours && Uint8Array.from({ length: count * 4 }, (_, i) => Math.round((colours[i] / each[i >> 2]) * 255)),
      indices: Uint32Array.from(kept),
    };
  });
}

const cornersOf = (parts: Array<{ positions: Float32Array; indices: Uint32Array }>) => {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const { positions: p, indices } of parts) {
    for (const i of indices) {
      for (let k = 0; k < 3; k++) {
        const v = p[i * 3 + k];
        if (v < low[k]) low[k] = v;
        if (v > high[k]) high[k] = v;
      }
    }
  }
  return { low, high };
};

/**
 * Joined corners sit in the middle of those they were, which draws every
 * outside wall in by up to half a cube. This puts them back where they stood,
 * so the building measures what it did. More than two cubes out is a speck
 * that went with the joining, and is let go.
 */
function backToSize(parts: Part[], slimmed: Slim[], cell: number) {
  const [was, now] = [cornersOf(parts), cornersOf(slimmed)];
  for (let k = 0; k < 3; k++) {
    const span = now.high[k] - now.low[k];
    if (!(span > 0)) continue;
    const low = Math.abs(was.low[k] - now.low[k]) > cell * 2 ? now.low[k] : was.low[k];
    const high = Math.abs(was.high[k] - now.high[k]) > cell * 2 ? now.high[k] : was.high[k];
    for (const { positions } of slimmed) for (let i = k; i < positions.length; i += 3) positions[i] = low + ((positions[i] - now.low[k]) / span) * (high - low);
  }
}

/** Joined only as far as it takes to fit in `most` bytes. */
async function slim(parts: Part[], most: number): Promise<{ parts: Slim[]; cell: number }> {
  const pieces: Uint32Array[] = [];
  let area = 0;
  for (const part of parts) {
    pieces.push(piecesOf(part));
    const { positions: p, indices } = part;
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
      const [ux, uy, uz, vx, vy, vz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2], p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
      const one = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
      if (one > 0) area += one;
    }
    await breathe();
  }
  // About 44 bytes for each corner and the two triangles that go with it. Starts finer than it should need.
  let cell = Math.max(Math.sqrt((area * 44) / most) * 0.7, 1e-6);
  let tooFine = 0;
  let best: { parts: Slim[]; cell: number } | null = null;
  for (let go = 0; go < 24; go++) {
    const made = join(parts, pieces, cell);
    const size = made.reduce((n, s) => n + bytesIn(s), 0);
    if (size <= most) {
      best = { parts: made, cell };
      // Room to spare is detail thrown away, so it is worth a few more goes.
      if (size > most * 0.8 || !tooFine || go > 5) return best;
      cell = (cell + tooFine) / 2;
    } else {
      tooFine = cell;
      if (best && go > 5) return best;
      cell = best ? (cell + best.cell) / 2 : cell * Math.max(1.05, Math.sqrt(size / most));
    }
    await breathe();
  }
  throw new Error('That model is too detailed to make small enough. Scan less of the building, or export it with fewer triangles.');
}

/** A photograph no bigger than `side` pixels, as a JPEG. */
async function shrunk(bytes: Uint8Array<ArrayBuffer>, type: string, side: number): Promise<Uint8Array<ArrayBuffer>> {
  const picture = await createImageBitmap(new Blob([bytes], { type }));
  const by = Math.min(1, side / Math.max(picture.width, picture.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(picture.width * by));
  canvas.height = Math.max(1, Math.round(picture.height * by));
  canvas.getContext('2d')!.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.8));
  canvas.width = canvas.height = 0; // Safari keeps a canvas's memory until it is told.
  if (!blob) throw new Error('picture');
  return new Uint8Array(await blob.arrayBuffer());
}

/** The photographs the materials use, by their place in the file, in no more than `most` bytes together. */
async function picturesOf(json: Json, bin: Uint8Array<ArrayBuffer>, used: number[], most: number) {
  const kept = new Map<number, { bytes: Uint8Array<ArrayBuffer>; type: string }>();
  let all = 0;
  for (const i of used) {
    const { bufferView, mimeType } = json.images[i];
    const part = json.bufferViews[bufferView];
    if (!part) continue; // Kept in a file of its own, which a GLB may name but a venue may not fetch.
    const bytes = bin.subarray(part.byteOffset ?? 0, (part.byteOffset ?? 0) + part.byteLength);
    kept.set(i, { bytes, type: mimeType ?? 'image/jpeg' });
    all += bytes.length;
  }
  if (all <= most) return { kept, smaller: false };
  for (let side = 4096; side >= 64; side /= 2) {
    const made = new Map<number, { bytes: Uint8Array<ArrayBuffer>; type: string }>();
    let size = 0;
    for (const [i, { bytes, type }] of kept) {
      const one = await shrunk(bytes, type, side).catch(() => null);
      if (!one) continue; // One that cannot be read leaves the shape under it.
      made.set(i, { bytes: one, type: 'image/jpeg' });
      size += one.length;
      if (size > most) break;
    }
    if (size <= most) return { kept: made, smaller: true };
  }
  return { kept: new Map(), smaller: true };
}

/** The slimmed parts and their photographs as a plain GLB, with nothing in it but what is drawn. */
function write(json: Json, parts: Slim[], pictures: Map<number, { bytes: Uint8Array; type: string }>, sourceOf: (texture: number) => number): ArrayBuffer {
  const chunks: Uint8Array[] = [];
  const bufferViews: Json[] = [];
  const accessors: Json[] = [];
  let length = 0;
  const put = (a: Uint8Array | Float32Array | Uint32Array, target?: number) => {
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: a.byteLength, ...(target ? { target } : {}) });
    chunks.push(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
    length += Math.ceil(a.byteLength / 4) * 4;
    return bufferViews.length - 1;
  };
  const list = (a: Uint8Array | Float32Array | Uint32Array, target: number, more: Json) =>
    accessors.push({ bufferView: put(a, target), ...more }) - 1;

  const primitives = parts.map((s) => {
    const count = s.positions.length / 3;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    s.positions.forEach((v, i) => {
      min[i % 3] = Math.min(min[i % 3], v);
      max[i % 3] = Math.max(max[i % 3], v);
    });
    const attributes: Json = { POSITION: list(s.positions, 34962, { componentType: 5126, count, type: 'VEC3', min, max }) };
    if (s.uv) attributes.TEXCOORD_0 = list(s.uv, 34962, { componentType: 5126, count, type: 'VEC2' });
    if (s.colour) attributes.COLOR_0 = list(s.colour, 34962, { componentType: 5121, normalized: true, count, type: 'VEC4' });
    return { attributes, indices: list(s.indices, 34963, { componentType: 5125, count: s.indices.length, type: 'SCALAR' }), material: s.material };
  });

  const places = new Map<number, number>();
  const images = [...pictures].map(([i, { bytes, type }], n) => {
    places.set(i, n);
    return { bufferView: put(bytes), mimeType: type };
  });
  const samplers = json.samplers;
  const textures: Json[] = [];
  const materials = (json.materials ?? []).map((m: Json) => {
    const look = m.pbrMetallicRoughness ?? {};
    const picture = look.baseColorTexture;
    const place = picture && places.get(sourceOf(picture.index));
    const move = picture?.extensions?.KHR_texture_transform;
    return {
      name: m.name,
      alphaMode: m.alphaMode,
      alphaCutoff: m.alphaCutoff,
      doubleSided: m.doubleSided,
      extensions: m.extensions?.KHR_materials_unlit && { KHR_materials_unlit: {} },
      pbrMetallicRoughness: {
        baseColorFactor: look.baseColorFactor,
        // Shiny metal is black with nothing to reflect.
        metallicFactor: 0,
        roughnessFactor: 1,
        ...(place === undefined
          ? {}
          : {
              baseColorTexture: {
                index: textures.push({ source: place, sampler: json.textures[picture.index].sampler }) - 1,
                ...(move ? { extensions: { KHR_texture_transform: { ...move, texCoord: undefined } } } : {}),
              },
            }),
      },
    };
  });
  const text = JSON.stringify(materials);
  const extensionsUsed = ['KHR_materials_unlit', 'KHR_texture_transform'].filter((e) => text.includes(e));
  const bin = new Uint8Array(length);
  chunks.forEach((c, i) => bin.set(c, bufferViews[i].byteOffset));
  return close(
    {
      asset: { version: '2.0', generator: 'letissier/venue' },
      ...(extensionsUsed.length ? { extensionsUsed } : {}),
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives }],
      accessors,
      bufferViews,
      buffers: [{ byteLength: length }],
      ...(materials.length ? { materials } : {}),
      ...(images.length ? { images, textures, ...(samplers ? { samplers } : {}) } : {}),
    },
    bin
  );
}

/**
 * The model in no more than `most` bytes, its walls square to the stage if
 * `square`. Left just as it is when nothing needs doing, or when it is packed
 * in a way only the drawing code can say about.
 */
export async function fitModel(glb: ArrayBuffer, most: number, square: boolean): Promise<FittedModel> {
  const asItWas = { glb, joinedTo: null, pictures: false };
  const big = glb.byteLength > most;
  let json: Json, bin: Uint8Array<ArrayBuffer>, parts: Part[];
  try {
    ({ json, bin } = open(glb));
    const names: string[] = [...(json.extensionsUsed ?? []), ...(json.extensionsRequired ?? [])];
    if (names.some((e) => COMPRESSED.test(e)) || (json.extensionsRequired ?? []).some((e: string) => !HARMLESS.test(e))) return asItWas;
    await breathe();
    parts = partsOf(json, bin).filter((p) => p.indices.length > 2);
  } catch {
    return asItWas;
  }
  if (!parts.length) return asItWas;
  const turn = square ? turnOf(parts) : 0;

  if (!big && !turn) return asItWas;

  if (turn) {
    // Its corners are moved, not turned by a node above them: a box taken round a turned node is too big, and every size here is one.
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    for (const { positions: p } of parts) for (let i = 0; i < p.length; i += 3) [p[i], p[i + 2]] = [p[i] * c + p[i + 2] * s, p[i + 2] * c - p[i] * s];
  }
  const sourceOf = (t: number): number => json.textures?.[t]?.extensions?.EXT_texture_webp?.source ?? json.textures?.[t]?.source;
  const used = new Set<number>();
  for (const p of parts) {
    const t = json.materials?.[p.material ?? -1]?.pbrMetallicRoughness?.baseColorTexture;
    const source = t && sourceOf(t.index);
    if (source !== undefined) used.add(source);
  }
  if (!big) {
    const { kept } = await picturesOf(json, bin, [...used], Infinity);
    const whole = parts.map((p) => ({ ...p, colour: p.colour && Uint8Array.from(p.colour, (v) => Math.round(v * 255)) }));
    const turned = write(json, whole, kept, sourceOf);
    if (turned.byteLength <= most) return { ...asItWas, glb: turned };
  }
  const { kept, smaller } = await picturesOf(json, bin, [...used], most * PICTURES);
  let left = most - 4096 - JSON.stringify(json.materials ?? []).length - parts.length * 900;
  for (const { bytes } of kept.values()) left -= bytes.length + 128;
  const { parts: slimmed, cell } = await slim(parts, Math.max(left, most * 0.2));
  backToSize(parts, slimmed, cell);
  return { glb: write(json, slimmed.filter((s) => s.indices.length), kept, sourceOf), joinedTo: cell, pictures: smaller };
}
