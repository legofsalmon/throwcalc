import { decodeDxf, isDwg, parseDxf } from './dxf';
import { unpackVenue } from './file';
import { guessUnits, guessUse, middleOf, planExtent } from './plan';
import type { VenueDef, VenueGeometry } from './types';

export const VENUE_ACCEPT = '.dxf,.dwg,.glb,.gltf,.json,model/gltf-binary,application/json';
const MAX_BYTES = 80 * 1024 * 1024;
/** A phone scan is large before it is made smaller; past this a phone runs out of memory. */
const MAX_MODEL_BYTES = 250 * 1024 * 1024;
/** What scanning apps save besides a GLB. */
const OTHER_MODELS = /^(obj|fbx|usdz|usd|usda|usdc|stl|ply|las|laz|dae|splat|spz|xyz|pts|e57|3ds|skp|blend|zip)$/;

export interface ImportedVenue {
  def: VenueDef;
  geometry: VenueGeometry;
  /** Things the person should know about what came in. */
  notes: string[];
}

async function hash(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const hex = (b: Uint8Array) => [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
  if (globalThis.crypto?.subtle) return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).slice(0, 16));
  // A page served over plain http on a show network has no SHA-256. This only has to tell drawings apart.
  const lanes = new Uint32Array([0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]);
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < data.length; i++) {
    for (let k = 0; k < 4; k++) lanes[k] = Math.imul(lanes[k] ^ (data[i] + k * 257), 0x01000193 + k * 2);
  }
  return hex(new Uint8Array(lanes.buffer));
}

const sizeInWords = (metres: number) => (metres < 0.01 ? `${Math.max(1, Math.round(metres * 1000))} mm` : metres < 1 ? `${Math.round(metres * 100)} cm` : `${metres.toFixed(1)} m`);

/** The part that reads a DWG is large, so it is only fetched for one. */
async function readDwg(bytes: ArrayBuffer) {
  let part: typeof import('./dwg');
  try {
    part = await import('./dwg');
  } catch {
    throw new Error('The part that reads DWGs could not be loaded. Check the connection and try again, or save the drawing as a DXF and import that.');
  }
  return part.parseDwg(bytes);
}

/** A model made small enough to keep, with what that took. */
async function fitted(def: VenueDef, glb: ArrayBuffer, most: number, square: boolean): Promise<{ glb: ArrayBuffer; notes: string[] }> {
  let part: typeof import('./scan');
  try {
    part = await import('./scan');
  } catch {
    // A model that fits is kept as it came.
    if (glb.byteLength <= most) return { glb, notes: [] };
    throw new Error('The part that makes models smaller could not be loaded. Check the connection and try again.');
  }
  const made = await part.fitModel(glb, most, square);
  if (made.joinedTo === null) return { glb: made.glb, notes: [] };
  const mb = (n: number) => `${Math.max(1, Math.round(n / 1048576))} MB`;
  return {
    glb: made.glb,
    notes: [
      `The model was made smaller, from ${mb(glb.byteLength)} to ${mb(made.glb.byteLength)}. Its size is the same, but details smaller than about ${sizeInWords(made.joinedTo * def.metresPerUnit)} are gone${made.pictures ? ' and its pictures are less sharp' : ''}.`,
    ],
  };
}

/**
 * Read a drawing, a model or a saved venue. Throws with what to do about it.
 * A model over `mostModelBytes` is made smaller, for an app that can only keep so much.
 */
export async function importVenue(fileName: string, bytes: ArrayBuffer, mostModelBytes = MAX_BYTES): Promise<ImportedVenue> {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1].toLowerCase() ?? '';
  if (ext === 'gltf') throw new Error('A .gltf keeps its shapes in separate files. Export it as a single .glb instead.');
  if (ext === 'glb' && bytes.byteLength > MAX_MODEL_BYTES) {
    throw new Error(`That model is ${Math.round(bytes.byteLength / 1048576)} MB and the most this can take is 250 MB. Scan it in parts, or export it with fewer triangles.`);
  }
  if (ext !== 'glb' && bytes.byteLength > MAX_BYTES) {
    throw new Error(`That file is ${Math.round(bytes.byteLength / 1048576)} MB and the most this can take is 80 MB. Purge the drawing, or export only the parts you need.`);
  }
  const name = fileName.replace(/(\.venue)?\.[a-z0-9]+$/i, '').replace(/[_]+/g, ' ').trim() || 'Venue';

  if (ext === 'json') {
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new Error('That file is not a venue.');
    }
    const { def, geometry } = unpackVenue(raw);
    if (geometry.kind === 'plan' || geometry.glb.byteLength <= mostModelBytes) return { def, geometry, notes: [] };
    const { glb, notes } = await fitted(def, geometry.glb, mostModelBytes, false);
    return { def, geometry: { kind: 'model', glb }, notes };
  }

  if (ext === 'glb') {
    if (new TextDecoder('latin1').decode(new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength))) !== 'glTF') {
      throw new Error('That file does not read as a GLB model.');
    }
    // Named by the file it came from, so the same scan is the same venue whichever app made it smaller.
    const def: VenueDef = { id: await hash(bytes), name, kind: 'model', fileName, metresPerUnit: 1, origin: [0, 0], zUp: false, layers: [] };
    const { glb, notes } = await fitted(def, bytes, mostModelBytes, true);
    return { def, geometry: { kind: 'model', glb }, notes };
  }

  if (OTHER_MODELS.test(ext)) throw new Error(`This cannot open a .${ext}. Export the scan or model again as a GLB (some apps call it glTF) and choose that.`);
  if (ext !== 'dxf' && ext !== 'dwg') throw new Error('Choose a .dwg or .dxf drawing, a .glb model or a .venue.json file.');

  const drawing = isDwg(bytes) ? await readDwg(bytes) : parseDxf(decodeDxf(bytes));
  if (!drawing.layers.length) {
    throw new Error(
      drawing.solids
        ? 'Everything in that drawing is a 3D solid or a special object, which only CAD software can open. Export it as a GLB and import that.'
        : 'There are no lines in that drawing to show.'
    );
  }
  const layers = drawing.layers.map((l) => ({ name: l.name, ...guessUse(l.name), ...(l.off ? { use: 'hidden' as const } : {}) }));
  const hidden = new Set(layers.filter((l) => l.use === 'hidden').map((l) => l.name));
  const extent = planExtent(drawing.layers, (n) => !hidden.has(n)) ?? planExtent(drawing.layers, () => true)!;
  const plan = drawing.layers.map(({ name: n, lines }) => ({ name: n, lines }));

  const notes: string[] = [];
  if (drawing.metresPerUnit === null) notes.push('The drawing does not say what units it is in, so check the size below.');
  if (drawing.solids) notes.push(`${drawing.solids} 3D object${drawing.solids === 1 ? '' : 's'} could not be read. Export a GLB from your CAD software to bring those in.`);
  const metresPerUnit = drawing.metresPerUnit ?? guessUnits(extent);
  if (drawing.thinnedTo) notes.push(`The drawing is too detailed to show whole, so lines smaller than ${sizeInWords(drawing.thinnedTo * metresPerUnit)} were left out.`);
  if (drawing.truncated) notes.push('The drawing is too detailed to show whole, so part of it was left out. Purge it or export fewer layers.');

  return {
    def: {
      id: await hash(new TextEncoder().encode(JSON.stringify(plan))),
      name,
      kind: 'plan',
      fileName,
      metresPerUnit,
      origin: middleOf(extent),
      zUp: false,
      layers,
    },
    geometry: { kind: 'plan', layers: plan },
    notes,
  };
}
