import { describe, expect, it } from 'vitest';
import { decodeShare, encodeShare, sanitizeScene, sceneFromJson, sceneToJson } from '../src/core/serialize';
import { demoScene } from '../src/core/demo';
import { analyzeScene } from '../src/core/analysis';
import { LIBRARY } from '../src/data/library';

describe('projector library', () => {
  it('entries are well formed', () => {
    const ids = new Set<string>();
    for (const m of LIBRARY) {
      expect(ids.has(m.id)).toBe(false);
      ids.add(m.id);
      expect(m.source).toMatch(/^https:\/\//);
      expect(m.lumens).toBeGreaterThan(1000);
      expect(m.resX / m.resY).toBeGreaterThan(1);
      expect(m.shiftV).toBeLessThanOrEqual(1);
      expect(m.lenses.length).toBeGreaterThan(0);
      const lensIds = new Set(m.lenses.map((l) => l.id));
      expect(lensIds.size).toBe(m.lenses.length);
      for (const l of m.lenses) {
        expect(l.throwMin).toBeGreaterThan(0.2);
        expect(l.throwMax).toBeGreaterThanOrEqual(l.throwMin);
        expect(l.throwMax).toBeLessThan(20);
        if (l.lumens) expect(l.lumens).toBeLessThanOrEqual(m.lumens);
      }
    }
  });

  it('Epson throw ratios agree with Epson’s own distance formula', () => {
    // Spec sheet, 16:10, ELPLM15: distance(cm) = 3.45 × diagonal(in) − 8.18 (wide), 5.57 × … − 8.02 (tele).
    const lens = LIBRARY.find((m) => m.id === 'epson-eb-pu2220b')!.lenses.find((l) => l.id === 'elplm15')!;
    const diag = 300; // inches
    const widthCm = diag * 2.54 * (16 / Math.hypot(16, 10));
    expect((3.45 * diag - 8.18) / widthCm).toBeCloseTo(lens.throwMin, 1);
    expect((5.57 * diag - 8.02) / widthCm).toBeCloseTo(lens.throwMax, 1);
  });
});

describe('saving and sharing', () => {
  it('JSON and share links round-trip the demo', async () => {
    const s = demoScene();
    expect(sceneFromJson(sceneToJson(s))).toEqual(s);
    const code = await encodeShare(s);
    const shared = await decodeShare(code);
    // Everything comes back the same apart from the shortened ids.
    const ids = new Map(s.items.map((it, n) => [it.id, n.toString(36)]));
    const expected = s.items.map((it) => ({ ...it, id: ids.get(it.id), ...('targetId' in it && it.targetId ? { targetId: ids.get(it.targetId) } : {}) }));
    const rounded = JSON.parse(JSON.stringify(expected, (_k, v) => (typeof v === 'number' ? Math.round(v * 1e5) / 1e5 : v)));
    expect(shared.items).toEqual(rounded);
    expect(shared.units).toBe(s.units);
    const a = analyzeScene(s), b = analyzeScene(shared);
    expect(b.projectors['1'].fractions.target).toBeCloseTo(a.projectors[s.items[1].id].fractions.target, 3);
    // The compressed link is well under half the length of the old plain one.
    const plain = btoa(JSON.stringify(s)).length;
    expect(code.startsWith('z.')).toBe(true);
    expect(code.length).toBeLessThan(plain * 0.4);
  });
  it('still opens the older uncompressed links', async () => {
    const s = demoScene();
    const old = btoa(JSON.stringify(s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect((await decodeShare(old)).items).toEqual(s.items);
  });
  it('rejects junk and repairs bad values', async () => {
    expect(() => sanitizeScene({ nope: 1 })).toThrow();
    await expect(decodeShare('!!!')).rejects.toThrow();
    const s = sanitizeScene({ items: [{ type: 'projector', throwRatio: -4, zoomMin: 3, zoomMax: 1, position: { x: 'a' } }, { type: 'alien' }, { type: 'plot', image: 'javascript:alert(1)' }] });
    expect(s.items).toHaveLength(1);
    const p = s.items[0] as any;
    expect(p.throwRatio).toBeGreaterThan(0);
    expect(p.zoomMax).toBeGreaterThanOrEqual(p.zoomMin);
    expect(p.position.x).toBe(0);
  });
  it('the demo layout is fitted exactly', () => {
    const s = demoScene();
    const a = analyzeScene(s);
    const pa = a.projectors[s.items[1].id];
    const ps = pa.screens[s.items[0].id];
    expect(ps.width).toBeCloseTo(4.8, 9);
    expect(ps.throwDistance).toBeCloseTo(7.5, 9);
    expect(pa.fractions.target + pa.fractions.shadow).toBeGreaterThan(0.999);
  });
});

import { SURFACE_PRESETS } from '../src/data/surfaces';

describe('surface gain presets', () => {
  it('are plausible, named and sourced', () => {
    expect(SURFACE_PRESETS[0]).toMatchObject({ name: 'Matte white screen', gain: 1 });
    for (const p of SURFACE_PRESETS) {
      expect(p.gain).toBeGreaterThanOrEqual(0.3);
      expect(p.gain).toBeLessThanOrEqual(3);
      expect(p.source).toMatch(/^https:\/\//);
      expect(p.name.length).toBeGreaterThan(3);
    }
  });
});
