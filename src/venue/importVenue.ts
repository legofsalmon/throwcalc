import { decodeDxf, isDwg, parseDxf } from './dxf';
import { isGlb, readVenue } from './file';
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

/** The units a drawing can say it is in, by metres in one of them. */
const UNITS: Array<[number, string]> = [[0.001, 'millimetres'], [0.01, 'centimetres'], [0.1, 'decimetres'], [1, 'metres'], [1000, 'kilometres'], [0.0254, 'inches'], [0.3048, 'feet'], [0.9144, 'yards'], [1609.344, 'miles']];
/** The ones drawings are really made in, to offer when the one it says cannot be right. */
const DRAWN_IN = [0.001, 1, 0.0254, 0.3048, 0.01];
const acrossInWords = (metres: number) => (metres < 10 ? sizeInWords(metres) : `${String(Math.round(metres)).replace(/\B(?=(\d{3})+$)/g, ',')} m`);

/**
 * A drawing that states its units can still be wrong about them: AutoCAD
 * writes inches into a drawing made in millimetres unless someone changes it,
 * which makes a 20 m hall 508 m. So a venue under 5 m or over 300 m across is
 * asked about, with the units that would make it an ordinary size. A site that
 * really is that big is only asked a question: the size is never changed here,
 * because a wrong fix is worse than one.
 */
export function doubtUnits(longest: number, metresPerUnit: number): string | null {
  const across = longest * metresPerUnit;
  if (!(longest > 0) || (across >= 5 && across <= 300)) return null;
  const said = UNITS.find(([m]) => Math.abs(m - metresPerUnit) < m * 1e-6)?.[1];
  // The likeliest is the one that makes it nearest an ordinary room, 30 m.
  const off = (m: number) => Math.abs(Math.log((longest * m) / 30));
  const likely = DRAWN_IN.filter((m) => m !== metresPerUnit && longest * m >= 5 && longest * m <= 300).sort((a, b) => off(a) - off(b))[0];
  return [
    said ? `This drawing says it is in ${said}, which makes it ${acrossInWords(across)} across.` : `This drawing's own units make it ${acrossInWords(across)} across.`,
    ...(likely ? [`Drawn in ${UNITS.find(([m]) => m === likely)![1]} it would be ${acrossInWords(longest * likely)}.`] : []),
    'Check the size below.',
  ].join(' ');
}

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

  if (ext === 'glb' && !isGlb(bytes)) throw new Error('That file does not read as a GLB model.');
  // A venue kept before, as either kind of file: its settings come with it.
  const kept = ext === 'json' || ext === 'glb' ? readVenue(bytes) : null;
  if (ext === 'json' && !kept) throw new Error('That file is a model, not a venue. Import it as a .glb.');
  if (kept) {
    const { def, geometry } = kept;
    if (geometry.kind === 'plan' || geometry.glb.byteLength <= mostModelBytes) return { def, geometry, notes: [] };
    const { glb, notes } = await fitted(def, geometry.glb, mostModelBytes, false);
    return { def, geometry: { kind: 'model', glb }, notes };
  }

  if (ext === 'glb') {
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
  else {
    // Measured on the walls where there are any: a title block or a site plan round the building is not the building.
    const walls = new Set(layers.filter((l) => l.use === 'walls').map((l) => l.name));
    const e = planExtent(drawing.layers, (n) => walls.has(n)) ?? extent;
    const doubt = doubtUnits(Math.max(e.maxX - e.minX, e.maxY - e.minY), drawing.metresPerUnit);
    if (doubt) notes.push(doubt);
  }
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
