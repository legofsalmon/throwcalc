/**
 * Venues: a building from a DWG or DXF plan, or from a venue file another app saved.
 *
 * A venue is an ordinary imported model whose file happens to be a venue file, so it is stored,
 * undone and blocks beams like any other. Changing a layer makes a new file under a new id, which
 * is what lets undo go back to the old one. The code that reads and draws it is shared: see
 * src/venue/SOURCE.json.
 */
import * as THREE from 'three';
import { importVenue } from '../venue/importVenue';
import { packVenue, unpackVenue } from '../venue/file';
import { planExtent, shownIn } from '../venue/plan';
import type { VenueDef, VenueGeometry } from '../venue/types';

export interface Venue { def: VenueDef; geometry: VenueGeometry }

/** Solid. What stands in the way of the view thins out as it is drawn: see src/venue/look.ts. */
const OPACITY = 1;

const read = new WeakMap<ArrayBuffer, Venue>();

/** A venue to keep in the show: with the job laid out in it, if it came with one. */
export const venueBytes = (v: Venue): ArrayBuffer => {
  const bytes = new TextEncoder().encode(JSON.stringify({ ...packVenue(v.def, v.geometry), venue: v.def })).buffer as ArrayBuffer;
  read.set(bytes, v);
  return bytes;
};

/** And as a file for another show or app, which is the building alone: the job in it belongs to the job. */
export const venueFile = (v: Venue): string => JSON.stringify(packVenue(v.def, v.geometry));

/** A dropped-in DWG, DXF or venue file as the bytes to keep, with anything the person should know. */
export async function readVenueFile(name: string, bytes: ArrayBuffer): Promise<{ bytes: ArrayBuffer; venue: Venue; notes: string[] }> {
  const { def, geometry, notes } = await importVenue(name, bytes);
  const venue = { def, geometry };
  return { bytes: venueBytes(venue), venue, notes };
}

export function venueOf(bytes: ArrayBuffer): Venue {
  let v = read.get(bytes);
  if (!v) {
    v = unpackVenue(JSON.parse(new TextDecoder().decode(bytes)));
    read.set(bytes, v);
  }
  return v;
}

export const withDef = (bytes: ArrayBuffer, patch: Partial<VenueDef>): ArrayBuffer => {
  const { def, geometry } = venueOf(bytes);
  return venueBytes({ def: { ...def, ...patch }, geometry });
};

/** Width across the layers that are shown, in metres. */
export function planWidth({ def, geometry }: Venue): number {
  const e = geometry.kind === 'plan' ? planExtent(geometry.layers, shownIn(def)) : null;
  return e ? (e.maxX - e.minX) * def.metresPerUnit : 0;
}

/** The venue as an MVR scene with everything where `place` puts it, or null when it has nothing solid. */
export async function venueMvr(bytes: ArrayBuffer, name: string, place: THREE.Matrix4): Promise<Uint8Array<ArrayBuffer> | null> {
  const { mvrOf, objectsIn } = await import('../venue/mvr');
  const placed = new THREE.Group().add(await drawVenue(bytes));
  placed.applyMatrix4(place);
  const objects = objectsIn(placed);
  return objects.length ? mvrOf(name, venueOf(bytes).def.id, objects) : null;
}

export async function drawVenue(bytes: ArrayBuffer): Promise<THREE.Object3D> {
  const { drawModel, drawPlan, readModel } = await import('../venue/draw');
  const { def, geometry } = venueOf(bytes);
  return geometry.kind === 'plan' ? drawPlan(def, geometry.layers, OPACITY) : drawModel(def, await readModel(geometry.glb), OPACITY);
}
