/**
 * Imported 3D files (meshes and Gaussian splats).
 *
 * The files are kept here, outside the layout, because the layout is copied as text for every
 * undo step. Items refer to them by asset id. They are stored in IndexedDB alongside the
 * autosave and can be embedded in a saved layout file.
 */
import * as THREE from 'three';
import { registerMesh } from '../core/mesh';
import { newId } from '../core/types';
import { drawVenue, readVenueFile, venueBytes, withDef, type Venue } from './venues';
import type { VenueDef } from '../venue/types';
import { idbDelete, idbGet, idbKeys, idbPut } from '../ui/files';

export type AssetFormat = 'glb' | 'obj' | 'ply' | 'stl' | 'splat' | 'ksplat' | 'spz' | 'venue';

export interface Asset {
  id: string;
  name: string;
  kind: 'mesh' | 'splat';
  format: AssetFormat;
  bytes: ArrayBuffer;
  /** Things to tell the person about what was read. Not kept. */
  notes?: string[];
}

export const IMPORT_ACCEPT = '.glb,.obj,.ply,.stl,.splat,.ksplat,.spz,.dxf,.dwg,.json,model/gltf-binary';
const MAX_TRIANGLES = 3_000_000;
const PREFIX = 'asset:';

const assets = new Map<string, Asset>();
const persisted = new Set<string>();

export const getAsset = (id: string): Asset | null => assets.get(id) ?? null;

/** Work out what an uploaded file is. A .ply can be a mesh, a point cloud or a splat. */
export async function readAssetFile(file: File): Promise<Asset> {
  const ext = (file.name.match(/\.([a-z0-9]+)$/i)?.[1] ?? '').toLowerCase();
  if (ext === 'gltf') throw new Error('A .gltf file keeps its geometry in separate files. Export it as a single .glb instead.');
  if (ext === 'dxf' || ext === 'dwg' || ext === 'json') {
    const { bytes, notes } = await readVenueFile(file.name, await file.arrayBuffer());
    return keep({ id: newId('ast'), name: file.name.slice(0, 120), kind: 'mesh', format: 'venue', bytes, notes });
  }
  if (!['glb', 'obj', 'ply', 'stl', 'splat', 'ksplat', 'spz'].includes(ext)) throw new Error('Use a .dwg or .dxf plan, a venue file, a .glb, .obj, .ply or .stl model, or a .ply, .splat, .ksplat or .spz Gaussian splat.');
  const bytes = await file.arrayBuffer();
  let kind: Asset['kind'] = ext === 'splat' || ext === 'ksplat' || ext === 'spz' ? 'splat' : 'mesh';
  if (ext === 'ply') {
    const head = new TextDecoder('latin1').decode(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 8192)));
    if (/property\s+\w+\s+(f_dc_0|scale_0|rot_0)\b/.test(head)) kind = 'splat';
  }
  return keep({ id: newId('ast'), name: file.name.slice(0, 120), kind, format: ext as AssetFormat, bytes });
}

/** A venue that came some other way than a file, such as from the venue library. */
export const addVenue = ({ def, geometry }: Venue, notes: string[] = []): Asset =>
  keep({ id: newId('ast'), name: `${def.name.slice(0, 100)}.venue.json`, kind: 'mesh', format: 'venue', bytes: venueBytes({ def, geometry }), notes });

function keep(asset: Asset): Asset {
  assets.set(asset.id, asset);
  return asset;
}

/** The same venue with different settings, as a new asset. */
export function changeVenue(id: string, patch: Partial<VenueDef>): Asset | null {
  const a = assets.get(id);
  return a?.format === 'venue' ? keep({ ...a, id: newId('ast'), bytes: withDef(a.bytes, patch) }) : null;
}

// ── Meshes ──

export interface ParsedMesh {
  /** The model as authored. Shared: add a clone to the scene, never this object. */
  root: THREE.Object3D;
  triangles: number;
  points: number;
}

const parsing = new Map<string, Promise<ParsedMesh>>();
const parsed = new Map<string, ParsedMesh>();

/** The parsed model if it is ready, else null. */
export const parsedMesh = (id: string): ParsedMesh | null => parsed.get(id) ?? null;

/** Parse a mesh asset (once) and hand its triangles to the light maths. */
export function loadMesh(id: string): Promise<ParsedMesh> {
  let p = parsing.get(id);
  if (!p) {
    p = (async () => {
      const asset = assets.get(id) ?? (await restoreAsset(id));
      if (!asset) throw new Error('The file for this model is not on this device.');
      const root = await parse(asset);
      const out = extract(asset.id, root);
      parsed.set(id, out);
      return out;
    })();
    parsing.set(id, p);
    p.catch(() => parsing.delete(id));
  }
  return p;
}

const grey = () => new THREE.MeshStandardMaterial({ color: 0xb9bec7, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });

async function parse(asset: Asset): Promise<THREE.Object3D> {
  const fromGeometry = (geo: THREE.BufferGeometry): THREE.Object3D => {
    const colours = !!geo.getAttribute('color');
    if (!geo.index && asset.format === 'ply') {
      // A .ply with no faces is a point cloud.
      return new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.02, vertexColors: colours, color: colours ? 0xffffff : 0xb9bec7 }));
    }
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const mat = grey();
    if (colours) { mat.vertexColors = true; mat.color.set(0xffffff); }
    return new THREE.Mesh(geo, mat);
  };
  switch (asset.format) {
    case 'venue': return drawVenue(asset.bytes);
    case 'glb': {
      const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
        import('three/examples/jsm/loaders/GLTFLoader.js'),
        import('three/examples/jsm/libs/meshopt_decoder.module.js'),
      ]);
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      try {
        return (await loader.parseAsync(asset.bytes, '')).scene;
      } catch (e) {
        if (/draco/i.test(String(e))) throw new Error('This .glb is Draco-compressed, which is not supported. Export it without Draco compression.');
        throw e;
      }
    }
    case 'obj': {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
      const group = new OBJLoader().parse(new TextDecoder().decode(asset.bytes));
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const mat = grey();
        if (m.geometry.getAttribute('color')) { mat.vertexColors = true; mat.color.set(0xffffff); }
        m.material = mat;
      });
      return group;
    }
    case 'ply': {
      const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js');
      return fromGeometry(new PLYLoader().parse(asset.bytes));
    }
    case 'stl': {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
      return fromGeometry(new STLLoader().parse(asset.bytes));
    }
  }
  throw new Error('Not a mesh file.');
}

/** Collect every triangle (or point) in authored coordinates and register them for ray tests. */
function extract(id: string, root: THREE.Object3D): ParsedMesh {
  root.updateMatrixWorld(true);
  let nVerts = 0, nIdx = 0, nPoints = 0;
  const meshes: THREE.Mesh[] = [];
  // Points and a plan's lines: nothing for light to land on, but part of how big it is.
  const clouds: THREE.Object3D[] = [];
  root.traverse((o) => {
    o.userData.keep = true;
    const m = o as THREE.Mesh;
    const pos = m.geometry?.getAttribute?.('position');
    if (!pos) return;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
      meshes.push(m);
      nVerts += pos.count;
      nIdx += m.geometry.index ? m.geometry.index.count : pos.count;
    } else if ((o as THREE.Points).isPoints || (o as THREE.LineSegments).isLineSegments) {
      clouds.push(o);
      nPoints += pos.count;
    }
  });
  if (nIdx / 3 > MAX_TRIANGLES) throw new Error(`This model has ${Math.round(nIdx / 3e5) / 10} million triangles. Simplify it to under ${MAX_TRIANGLES / 1e6} million first.`);
  if (!nVerts && !nPoints) throw new Error('No geometry was found in this file.');
  const positions = new Float32Array((nVerts + nPoints) * 3);
  const indices = new Uint32Array(Math.floor(nIdx / 3) * 3);
  const v = new THREE.Vector3();
  let vo = 0, io = 0;
  const copy = (o: THREE.Object3D, pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      positions[(vo + i) * 3] = v.x; positions[(vo + i) * 3 + 1] = v.y; positions[(vo + i) * 3 + 2] = v.z;
    }
  };
  for (const m of meshes) {
    const pos = m.geometry.getAttribute('position');
    copy(m, pos);
    const idx = m.geometry.index;
    const n = Math.floor((idx ? idx.count : pos.count) / 3) * 3;
    for (let i = 0; i < n; i++) indices[io + i] = vo + (idx ? idx.getX(i) : i);
    io += n;
    vo += pos.count;
  }
  for (const c of clouds) {
    const pos = (c as THREE.Points).geometry.getAttribute('position');
    copy(c, pos);
    vo += pos.count;
  }
  registerMesh(id, positions, indices.subarray(0, io));
  return { root, triangles: io / 3, points: nPoints };
}

// ── Storage ──

/** Keep the files the layout uses in IndexedDB and drop the ones it no longer uses. */
export async function persistAssets(used: Set<string>): Promise<void> {
  for (const id of used) {
    const a = assets.get(id);
    if (!a || persisted.has(id)) continue;
    if (await idbPut(PREFIX + id, { name: a.name, kind: a.kind, format: a.format, bytes: a.bytes })) persisted.add(id);
  }
  for (const key of await idbKeys()) {
    if (!key.startsWith(PREFIX)) continue;
    const id = key.slice(PREFIX.length);
    // A file that an undo brings back is still in memory and is simply stored again.
    if (!used.has(id)) { await idbDelete(key); persisted.delete(id); }
  }
}

export async function restoreAsset(id: string): Promise<Asset | null> {
  const have = assets.get(id);
  if (have) return have;
  const raw = (await idbGet(PREFIX + id)) as Partial<Asset> | null;
  if (!raw || !(raw.bytes instanceof ArrayBuffer)) return null;
  const a: Asset = { id, name: String(raw.name ?? 'model'), kind: raw.kind === 'splat' ? 'splat' : 'mesh', format: (raw.format ?? 'glb') as AssetFormat, bytes: raw.bytes };
  assets.set(id, a);
  persisted.add(id);
  return a;
}

// ── Layout files ──

export const EMBED_LIMIT = 150 * 1024 * 1024;

const toBase64 = (bytes: ArrayBuffer): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(new Blob([bytes]));
  });

/** The files for these ids, as text for a saved layout. Returns null if they are too big to embed. */
export async function exportAssets(ids: Iterable<string>): Promise<Record<string, unknown> | null> {
  const list = [...new Set(ids)].map((id) => assets.get(id)).filter((a): a is Asset => !!a);
  if (list.reduce((n, a) => n + a.bytes.byteLength, 0) > EMBED_LIMIT) return null;
  const out: Record<string, unknown> = {};
  for (const a of list) out[a.id] = { name: a.name, kind: a.kind, format: a.format, data: await toBase64(a.bytes) };
  return out;
}

/** Take the embedded files out of an opened layout. */
export async function importAssets(raw: unknown): Promise<void> {
  if (!raw || typeof raw !== 'object') return;
  for (const [id, v] of Object.entries(raw as Record<string, any>)) {
    if (!/^[\w-]{1,64}$/.test(id) || assets.has(id) || !v || typeof v.data !== 'string' || !/^[A-Za-z0-9+/=]*$/.test(v.data)) continue;
    const format = ['glb', 'obj', 'ply', 'stl', 'splat', 'ksplat', 'spz', 'venue'].includes(v.format) ? (v.format as AssetFormat) : null;
    if (!format) continue;
    const bytes = await (await fetch(`data:application/octet-stream;base64,${v.data}`)).arrayBuffer();
    assets.set(id, { id, name: String(v.name ?? 'model').slice(0, 120), kind: v.kind === 'splat' ? 'splat' : 'mesh', format, bytes });
  }
}
