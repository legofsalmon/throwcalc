import type { LaidOut, LayerUse, PlanLayer, ShowVenue, VenueDef, VenueGeometry, VenueLayout, VenueSign } from './types';

/**
 * The venue file: one venue, geometry and all, that any app can open.
 *
 * JSON, so it can be read without this code; a model's GLB rides inside it as
 * base64. The version goes up only when an older reader would get it wrong.
 *
 * A model can also be kept as the GLB it is, a third smaller, with the venue's
 * settings among what the file says about itself. Anything that opens a GLB
 * opens it, and `readVenue` reads either.
 */
export const VENUE_FORMAT = 'letissier/venue';
export const VENUE_VERSION = 1;

export interface VenueFile {
  format: typeof VENUE_FORMAT;
  version: number;
  venue: VenueDef;
  plan?: PlanLayer[];
  glb?: string;
}

const USES: LayerUse[] = ['lines', 'walls', 'platform', 'hidden'];
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.slice(0, 200) : fallback);
const within = (v: unknown, fallback: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

const KINDS: LaidOut['kind'][] = ['screen', 'deck', 'truss', 'speaker', 'projector', 'control', 'seats', 'other'];
const SIGNS: VenueSign['kind'][] = ['rigging', 'power', 'door', 'route'];

/** A layout made safe to draw, or null when there is nothing in it. */
export function normaliseLayout(raw: unknown): VenueLayout | null {
  if (!isObject(raw)) return null;
  const list = (v: unknown, most: number) => (Array.isArray(v) ? v : []).filter(isObject).slice(0, most);
  const count = (v: unknown) => (typeof v === 'number' && v >= 1 && v <= 500 ? Math.round(v) : null);
  const items = list(raw.items, 1000).map((i): LaidOut => ({
    // A kind made since this was is drawn as the box it is.
    kind: KINDS.includes(i.kind as LaidOut['kind']) ? (i.kind as LaidOut['kind']) : 'other',
    name: text(i.name, ''),
    x: within(i.x, 0, -5000, 5000),
    z: within(i.z, 0, -5000, 5000),
    up: within(i.up, 0, -200, 200),
    turn: within(i.turn, 0, -360, 360),
    w: within(i.w, 1, 0.01, 300),
    h: within(i.h, 1, 0.01, 100),
    d: within(i.d, 1, 0.01, 300),
    hung: i.hung === true,
    cols: count(i.cols),
    rows: count(i.rows),
  }));
  const marks = list(raw.marks, 1000)
    .filter((m) => SIGNS.includes(m.kind as VenueSign['kind']))
    .map((m): VenueSign => ({
      kind: m.kind as VenueSign['kind'],
      name: text(m.name, ''),
      at: (Array.isArray(m.at) ? m.at : []).filter((p): p is [number, number] => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)).slice(0, 100),
      height: typeof m.height === 'number' ? within(m.height, 0, 0, 200) : null,
      loadKg: typeof m.loadKg === 'number' && m.loadKg > 0 ? m.loadKg : null,
      supply: typeof m.supply === 'string' ? m.supply.slice(0, 80) : '',
    }));
  return items.length || marks.length ? { job: text(raw.job, ''), items, marks } : null;
}

/** A venue's settings made safe to draw from, or null when there is no saying which venue it is. */
export function normaliseVenueDef(raw: unknown): VenueDef | null {
  if (!isObject(raw) || typeof raw.id !== 'string' || !raw.id) return null;
  const origin = Array.isArray(raw.origin) ? raw.origin : [];
  const layout = normaliseLayout(raw.layout);
  return {
    ...(layout ? { layout } : {}),
    id: raw.id,
    name: text(raw.name, 'Venue'),
    kind: raw.kind === 'model' ? 'model' : 'plan',
    fileName: text(raw.fileName, ''),
    metresPerUnit: within(raw.metresPerUnit, 1, 1e-6, 1e4),
    origin: [within(origin[0], 0, -1e12, 1e12), within(origin[1], 0, -1e12, 1e12)],
    zUp: raw.zUp === true,
    layers: (Array.isArray(raw.layers) ? raw.layers : []).filter(isObject).map((l) => ({
      name: typeof l.name === 'string' ? l.name : '0',
      use: USES.includes(l.use as LayerUse) ? (l.use as LayerUse) : 'lines',
      height: within(l.height, 4, 0.01, 200),
    })),
  };
}

export function normaliseShowVenue(raw: unknown): ShowVenue | null {
  if (!isObject(raw)) return null;
  const def = normaliseVenueDef(raw.def);
  if (!def) return null;
  const p = isObject(raw.placement) ? raw.placement : {};
  return {
    def,
    placement: {
      x: within(p.x, 0, -5000, 5000),
      z: within(p.z, 0, -5000, 5000),
      elevation: within(p.elevation, 0, -200, 200),
      rotation: within(p.rotation, 0, -360, 360),
    },
    opacity: within(raw.opacity, 0.4, 0.05, 1),
  };
}

function toBase64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  return btoa(parts.join(''));
}

function fromBase64(encoded: string): ArrayBuffer {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/** A GLB's own description, or the settings we keep in it. */
export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const isGlb = (bytes: ArrayBuffer | Uint8Array): boolean => {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
  return b[0] === 0x67 && b[1] === 0x6c && b[2] === 0x54 && b[3] === 0x46;
};

export function openGlb(glb: ArrayBuffer): { json: Json; bin: Uint8Array<ArrayBuffer> } {
  const view = new DataView(glb);
  const length = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, length))) as Json;
  const at = 20 + length;
  const bin = at + 8 <= glb.byteLength ? new Uint8Array(glb, at + 8, Math.min(view.getUint32(at, true), glb.byteLength - at - 8)) : new Uint8Array(0);
  return { json, bin };
}

export function closeGlb(json: Json, bin: Uint8Array): ArrayBuffer {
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

/** The venue itself: what a job has in it is the job's. */
function bare(def: VenueDef): VenueDef {
  const venue = { ...def };
  delete venue.layout;
  return venue;
}

/** A model with its venue's settings in it: a venue file that is also a plain GLB. */
export function packModel(def: VenueDef, glb: ArrayBuffer): ArrayBuffer {
  const venue = bare(def);
  const { json, bin } = openGlb(glb);
  json.asset = { ...json.asset, extras: { ...json.asset?.extras, [VENUE_FORMAT]: { version: VENUE_VERSION, venue } } };
  return closeGlb(json, bin);
}

/** What a GLB says about the venue it is, as a venue file would, or null for a model that is not one. */
function settingsIn(glb: ArrayBuffer): Json | null {
  const said = openGlb(glb).json.asset?.extras?.[VENUE_FORMAT];
  return isObject(said) ? (said as Json) : null;
}

/** A kept venue, whichever of the two ways it was kept; null for a GLB that is only a model. */
export function readVenue(bytes: ArrayBuffer): { def: VenueDef; geometry: VenueGeometry } | null {
  if (!isGlb(bytes)) {
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new Error('That file is not a venue.');
    }
    return unpackVenue(raw);
  }
  let said: Json | null;
  try {
    said = settingsIn(bytes);
  } catch {
    throw new Error('That file does not read as a GLB model.');
  }
  if (!said) return null;
  const def = checked(said);
  return { def: { ...def, kind: 'model' }, geometry: { kind: 'model', glb: bytes } };
}

export function packVenue(venue: VenueDef, geometry: VenueGeometry): VenueFile {
  return {
    format: VENUE_FORMAT,
    version: VENUE_VERSION,
    venue: bare(venue),
    ...(geometry.kind === 'plan' ? { plan: geometry.layers } : { glb: toBase64(geometry.glb) }),
  };
}

function checked(raw: Record<string, unknown>): VenueDef {
  if (typeof raw.version !== 'number' || raw.version > VENUE_VERSION) {
    throw new Error('That venue was saved by a newer version of the app. Reload this page to update, then try again.');
  }
  const def = normaliseVenueDef(raw.venue);
  if (!def) throw new Error('That venue file is damaged: it has no venue in it.');
  return def;
}

export function unpackVenue(raw: unknown): { def: VenueDef; geometry: VenueGeometry } {
  if (!isObject(raw) || raw.format !== VENUE_FORMAT) throw new Error('That file is not a venue.');
  const def = checked(raw);
  if (def.kind === 'model') {
    if (typeof raw.glb !== 'string') throw new Error('That venue file is damaged: its model is missing.');
    return { def, geometry: { kind: 'model', glb: fromBase64(raw.glb) } };
  }
  if (!Array.isArray(raw.plan)) throw new Error('That venue file is damaged: its drawing is missing.');
  const layers: PlanLayer[] = raw.plan.filter(isObject).map((l) => ({
    name: typeof l.name === 'string' ? l.name : '0',
    lines: (Array.isArray(l.lines) ? l.lines : [])
      .filter((x): x is { points: number[]; closed?: unknown } =>
        isObject(x) && Array.isArray(x.points) && x.points.length % 2 === 0 && x.points.every(Number.isFinite))
      .map((x) => ({ points: x.points, closed: x.closed === true })),
  }));
  return { def, geometry: { kind: 'plan', layers } };
}
