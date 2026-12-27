import { describe, expect, it } from 'vitest';
import { meshOf, rayMesh } from '../src/core/mesh';
import { v3 } from '../src/core/vec';
import source from '../src/venue/SOURCE.json';
import { addVenue, changeVenue, exportAssets, getAsset, importAssets, loadMesh, readAssetFile } from '../src/view/assets';
import { planWidth, venueBytes, venueFile, venueOf } from '../src/view/venues';

const line = (layer: string, x1: number, y1: number, x2: number, y2: number) => [0, 'LINE', 8, layer, 10, x1, 20, y1, 11, x2, 21, y2];
/** A 20 × 12 m hall in millimetres, with a stray line far off to one side. */
const hall = [
  0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES',
  ...line('WALL', 0, 0, 20000, 0), ...line('WALL', 20000, 0, 20000, 12000), ...line('WALL', 20000, 12000, 0, 12000), ...line('WALL', 0, 12000, 0, 0),
  ...line('Notes', 0, 0, 60000, 0), 0, 'ENDSEC', 0, 'EOF',
].join('\n');
const fileOf = (name: string, text: string) => ({ name, arrayBuffer: async () => new TextEncoder().encode(text).buffer }) as unknown as File;

describe('venues', () => {
  it('the shared code is the copy it says it is', async () => {
    const files = import.meta.glob('../src/venue/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const all = source.files.map((f) => f + files[`../src/venue/${f}`]).join('');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(all)));
    const hex = [...digest].map((x) => x.toString(16).padStart(2, '0')).join('');
    expect(hex, 'Change it in Pixel Map Maker and run its venue:sync').toBe(source.sha256);
  });

  it('a plan stands up as walls that stop a beam', async () => {
    const a = await readAssetFile(fileOf('Hall.dxf', hall));
    expect(a.format).toBe('venue');
    const parsed = await loadMesh(a.id);
    expect(parsed.triangles).toBe(8);
    const m = meshOf(a.id, false)!;
    // Lines have no surface but do count towards where the middle is.
    const inside = v3(10 - 30, 2, 0);
    expect(rayMesh(m, inside, v3(0, 0, -1))!.t).toBeCloseTo(6, 3);
    expect(rayMesh(m, v3(inside.x, 5, 0), v3(0, 0, -1))).toBeNull();
  });

  it('a job laid out in a venue stays with the show and out of the file saved from it', () => {
    const layout = { job: 'Gala', items: [{ kind: 'deck' as const, name: 'Stage', x: 0, z: -4, up: 0, turn: 0, w: 8, h: 1, d: 4, hung: false, cols: null, rows: null }], marks: [] };
    const def = { id: 'a', name: 'Hall', kind: 'plan' as const, fileName: '', metresPerUnit: 1, origin: [0, 0] as [number, number], zUp: false, layers: [], layout };
    const v = { def, geometry: { kind: 'plan' as const, layers: [] } };
    // A copy, as one read back from the show's own store is.
    expect(venueOf(venueBytes(v).slice(0)).def.layout).toEqual(layout);
    expect(venueFile(v)).not.toContain('Gala');
  });

  it('a venue from a library is kept as if its file had been imported', async () => {
    const from = venueOf((await readAssetFile(fileOf('Hall.dxf', hall))).bytes);
    const a = addVenue(from, ['Check the size.']);
    expect([a.format, a.notes]).toEqual(['venue', ['Check the size.']]);
    expect((await loadMesh(a.id)).triangles).toBe(8);
    expect(venueOf(getAsset(a.id)!.bytes).def.name).toBe('Hall');
  });

  it('changing a layer makes a new file and leaves the old one for undo', async () => {
    const a = await readAssetFile(fileOf('Hall.dxf', hall));
    await loadMesh(a.id);
    const { def } = venueOf(a.bytes);
    expect(planWidth(venueOf(a.bytes))).toBeCloseTo(60, 6);
    const b = changeVenue(a.id, { layers: def.layers.map((l) => (l.name === 'Notes' ? { ...l, use: 'hidden' as const } : { ...l, height: 7 })) })!;
    await loadMesh(b.id);
    expect(planWidth(venueOf(b.bytes))).toBeCloseTo(20, 6);
    expect(meshOf(b.id, false)!.max.y).toBeCloseTo(7, 5);
    expect(meshOf(a.id, false)!.max.y).toBeCloseTo(4, 5);
    // The same corner, once each file's own recentring is taken off, is in the same place.
    expect(meshOf(a.id, false)!.min.x - meshOf(a.id, false)!.offset.x).toBeCloseTo(meshOf(b.id, false)!.min.x - meshOf(b.id, false)!.offset.x, 4);
    expect(getAsset(a.id)).not.toBeNull();
  });

  it('opens from bytes alone, and says what is wrong with a file it cannot use', async () => {
    const a = await readAssetFile(fileOf('Hall.dxf', hall));
    const again = await readAssetFile(fileOf('hall.venue.json', new TextDecoder().decode(a.bytes)));
    expect(venueOf(again.bytes).def.id).toBe(venueOf(a.bytes).def.id);
    await expect(readAssetFile(fileOf('layout.json', '{"items":[]}'))).rejects.toThrow('not a venue');
    await expect(readAssetFile(fileOf('Hall.dwg', 'AC1032'))).rejects.toThrow('DXF');
  });

  it('opens a DWG saved by AutoCAD', async () => {
    // This app has no Node types, so the name is hidden from the checker.
    const { readFileSync } = await import('node:fs' as string);
    const bytes = readFileSync(new URL('./fixtures/saved-by-autocad.dwg', import.meta.url));
    const file = { name: 'Hall.dwg', arrayBuffer: async () => new Uint8Array(bytes).buffer } as unknown as File;
    const { def, geometry } = venueOf((await readAssetFile(file)).bytes);
    expect(def.metresPerUnit).toBe(0.0254);
    expect(geometry.kind === 'plan' && geometry.layers[0].lines.length).toBe(21);
  });

  it('is kept inside a layout file', async () => {
    const a = await readAssetFile(fileOf('Hall.dxf', hall));
    const g = globalThis as any;
    g.FileReader ??= class { result = ''; onload = () => {}; readAsDataURL(b: Blob) { void b.arrayBuffer().then((x) => { this.result = 'data:;base64,' + btoa(String.fromCharCode(...new Uint8Array(x))); this.onload(); }); } };
    const saved = (await exportAssets([a.id]))!;
    await importAssets({ other: saved[a.id] });
    expect(getAsset('other')!.format).toBe('venue');
    expect((await loadMesh('other')).triangles).toBe(8);
  });
});
