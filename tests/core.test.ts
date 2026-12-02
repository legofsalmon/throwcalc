import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { analyzeScene, illuminanceAt, imageCoords, opticsOf, rayDir } from '../src/core/analysis';
import { fitKeepingPosition, fitMovingProjector, fittedImageSize } from '../src/core/fit';
import { prepare, rayFloor, raySolid } from '../src/core/intersect';
import * as optics from '../src/core/optics';
import { aimAngles, basisFromMatrix, eulerFromMatrix, rotationMatrix } from '../src/core/pose';
import { carryAlong, cloneItems } from '../src/core/group';
import { buildMesh, rayMesh, registerMesh } from '../src/core/mesh';
import { Projector, Scene, makeBox, makeMeasure, makeModel, makePerson, makeProjector, makeScreen, measureLengths, personShape } from '../src/core/types';
import { decodeShare, encodeShare, sanitizeScene, sceneFromJson, sceneToJson } from '../src/core/serialize';
import { fmtLen, fromDisplay, toDisplay } from '../src/core/units';
import { DEG, v3 } from '../src/core/vec';

const scene = (...items: Scene['items']): Scene => ({ version: 1, name: 't', units: 'm', items });
const fine = { nu: 200, nv: 120, su: 160, sv: 90 };
/** Sampled area fractions are good to about one sample cell per edge. */
const near = (actual: number, expected: number, tol = 0.012) => expect(Math.abs(actual - expected)).toBeLessThan(tol);

describe('scalar optics', () => {
  it('throw ratio = distance / width', () => {
    expect(optics.imageWidthAt(1.5, 6)).toBeCloseTo(4, 12);
    expect(optics.throwDistanceFor(1.5, 4)).toBeCloseTo(6, 12);
    expect(optics.throwRatioFor(6, 4)).toBeCloseTo(1.5, 12);
    expect(optics.heightFromWidth(4, 16 / 10)).toBeCloseTo(2.5, 12);
    expect(optics.diagonal(4, 3)).toBeCloseTo(5, 12);
  });
  it('field of view', () => {
    // TR 0.5 → half-width equals distance → 90° full angle
    expect(optics.horizontalFov(0.5) / DEG).toBeCloseTo(90, 10);
    expect(optics.verticalFov(0.5, 1) / DEG).toBeCloseTo(90, 10);
  });
  it('brightness', () => {
    expect(optics.illuminance(10000, 10)).toBe(1000);
    expect(optics.luminance(1000, 1)).toBeCloseTo(318.3099, 3);
    // 1 fL = 3.426 cd/m²
    expect(optics.nitsToFootLamberts(3.4262591)).toBeCloseTo(1, 9);
  });
  it('pixel size and blend distance', () => {
    const pitch = optics.pixelPitch(3.84, 1920);
    expect(pitch).toBeCloseTo(0.002, 12);
    // 1 arc-minute: distance ≈ 3438 × pixel size
    expect(optics.pixelBlendDistance(pitch)).toBeCloseTo(0.002 * 3437.7467, 3);
  });
});

describe('units', () => {
  it('converts feet exactly', () => {
    expect(toDisplay(3.048, 'ft')).toBeCloseTo(10, 12);
    expect(fromDisplay(10, 'ft')).toBeCloseTo(3.048, 12);
    expect(fromDisplay(toDisplay(7.3, 'ft'), 'ft')).toBeCloseTo(7.3, 12);
    expect(fmtLen(3.048, 'ft')).toBe('10.00 ft');
    expect(fmtLen(2.5, 'm')).toBe('2.50 m');
  });
});

describe('orientation', () => {
  it('matches three.js Euler order YXZ', () => {
    for (const [yaw, pitch, roll] of [[0, 0, 0], [30, 0, 0], [0, 20, 0], [0, 0, 15], [-140, 35, 12], [77, -62, -170]]) {
      const m = rotationMatrix(yaw, pitch, roll);
      const t = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(pitch * DEG, yaw * DEG, roll * DEG, 'YXZ'));
      const e = t.elements; // column-major
      const expected = [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]];
      m.forEach((v, i) => expect(v).toBeCloseTo(expected[i], 12));
    }
  });
  it('un-rotated looks down −Z; positive pitch tilts up; positive yaw pans left', () => {
    expect(basisFromMatrix(rotationMatrix(0, 0, 0)).forward).toEqual(v3(0, 0, -1));
    expect(basisFromMatrix(rotationMatrix(0, 90, 0)).forward.y).toBeCloseTo(1, 12);
    expect(basisFromMatrix(rotationMatrix(90, 0, 0)).forward.x).toBeCloseTo(-1, 12);
  });
  it('euler round trip', () => {
    for (const [yaw, pitch, roll] of [[10, 20, 30], [-170, -45, 90], [0, 0, 0], [123, 80, -12]]) {
      const e = eulerFromMatrix(rotationMatrix(yaw, pitch, roll));
      expect(e.yaw).toBeCloseTo(yaw, 9);
      expect(e.pitch).toBeCloseTo(pitch, 9);
      expect(e.roll).toBeCloseTo(roll, 9);
    }
    // gimbal lock still reproduces the same rotation
    const m = rotationMatrix(40, 90, 25);
    const e = eulerFromMatrix(m);
    rotationMatrix(e.yaw, e.pitch, e.roll).forEach((v, i) => expect(v).toBeCloseTo(m[i], 9));
  });
});

describe('rays', () => {
  it('rayDir and imageCoords are inverses, with lens shift and rotation', () => {
    const p = makeProjector({ position: v3(1, 2, 3), yaw: 25, pitch: -10, roll: 5, throwRatio: 1.3, shiftV: 0.4, shiftH: -0.15 });
    const o = opticsOf(p);
    for (const [u, v] of [[0, 0], [1, 1], [0.5, 0.5], [0.2, 0.9]]) {
      const d = rayDir(o, u, v);
      const pt = v3(p.position.x + d.x * 7, p.position.y + d.y * 7, p.position.z + d.z * 7);
      const ic = imageCoords(o, pt)!;
      expect(ic.u).toBeCloseTo(u, 10);
      expect(ic.v).toBeCloseTo(v, 10);
      expect(ic.z).toBeCloseTo(7, 10);
    }
  });
  it('box, floor and person hits', () => {
    const box = prepare(makeBox('box', { position: v3(0, 0, -5), width: 2, height: 2, depth: 2 }));
    const h = raySolid(box, v3(0, 1, 0), v3(0, 0, -1))!;
    expect(h.t).toBeCloseTo(4, 12);
    expect(h.normal.z).toBeCloseTo(1, 12);
    expect(raySolid(box, v3(0, 2.01, 0), v3(0, 0, -1))).toBeNull();
    expect(raySolid(box, v3(0, 1, 0), v3(0, 0, 1))).toBeNull();
    // rotated 45°: the near corner is √2 from the centre
    const rot = prepare(makeBox('box', { position: v3(0, 0, -5), width: 2, height: 2, depth: 2, yaw: 45 }));
    expect(raySolid(rot, v3(0, 1, 0), v3(0, 0, -1))!.t).toBeCloseTo(5 - Math.SQRT2, 10);

    expect(rayFloor(v3(0, 3, 0), v3(0, -1, -1))!.t).toBeCloseTo(3, 12);
    expect(rayFloor(v3(0, 3, 0), v3(0, 1, -1))).toBeNull();

    const person = prepare(makePerson({ position: v3(0, 0, -5), height: 2 }));
    const s = personShape(2);
    expect(raySolid(person, v3(0, 1, 0), v3(0, 0, -1))!.t).toBeCloseTo(5 - s.bodyRadius, 10);
    expect(raySolid(person, v3(0, s.headCentreY, 0), v3(0, 0, -1))!.t).toBeCloseTo(5 - s.headRadius, 10);
    expect(raySolid(person, v3(0, 2.01, 0), v3(0, 0, -1))).toBeNull();
    expect(raySolid(person, v3(s.bodyRadius + 0.01, 1, 0), v3(0, 0, -1))).toBeNull();
  });
});

describe('projection onto a screen', () => {
  // 16:10 projector, TR 1.5, 6 m from a big wall-sized screen → 4.0 × 2.5 m image
  const big = makeScreen({ position: v3(0, 0, -6), width: 20, height: 12 });
  const proj = makeProjector({ position: v3(0, 5, 0), throwRatio: 1.5, lumens: 10000 });

  it('square-on image size, position and brightness', () => {
    const a = analyzeScene(scene(proj, big), fine);
    const ps = a.projectors[proj.id].screens[big.id];
    expect(ps.width).toBeCloseTo(4, 10);
    expect(ps.height).toBeCloseTo(2.5, 10);
    expect(ps.throwDistance).toBeCloseTo(6, 10);
    expect(ps.keystoneH).toBeCloseTo(0, 10);
    expect(ps.keystoneV).toBeCloseTo(0, 10);
    expect(ps.quad![0].x).toBeCloseTo(-2, 10);
    expect(ps.quad![0].y).toBeCloseTo(5 - 1.25, 10);
    expect(ps.quad![2].x).toBeCloseTo(2, 10);
    expect(ps.quad![2].y).toBeCloseTo(5 + 1.25, 10);
    expect(ps.lux).toBeCloseTo(10000 / (4 * 2.5), 6);
    expect(ps.nits).toBeCloseTo(1000 / Math.PI, 6);
    expect(ps.pixelPitch).toBeCloseTo(4 / 1920, 12);
    expect(a.projectors[proj.id].fractions.target).toBeCloseTo(1, 10);
    expect(ps.rear).toBe(false);
  });

  it('lens shift moves the image by a fraction of its own size', () => {
    const p = { ...proj, shiftV: 0.5, shiftH: -0.25 };
    const ps = analyzeScene(scene(p, big), fine).projectors[p.id].screens[big.id];
    // +50 % V: bottom edge level with the lens. −25 % H: moved a quarter-width left.
    expect(ps.quad![0].y).toBeCloseTo(5, 10);
    expect(ps.quad![3].y).toBeCloseTo(7.5, 10);
    expect(ps.quad![0].x).toBeCloseTo(-3, 10);
    expect(ps.quad![1].x).toBeCloseTo(1, 10);
    expect(ps.keystoneH).toBeCloseTo(0, 10); // shift does not keystone
    expect(ps.lux).toBeCloseTo(1000, 6);
  });

  it('tilting the projector keystones by cos(θ−α)/cos(θ+α)', () => {
    const theta = 20;
    const p = { ...proj, pitch: theta };
    const ps = analyzeScene(scene(p, big), fine).projectors[p.id].screens[big.id];
    const alpha = Math.atan(1 / (2 * 1.5 * 1.6));
    expect(ps.widthTop / ps.widthBottom).toBeCloseTo(Math.cos(theta * DEG - alpha) / Math.cos(theta * DEG + alpha), 10);
    expect(ps.angleV).toBeCloseTo(theta, 10);
    expect(ps.angleH).toBeCloseTo(0, 10);
    expect(ps.throwDistance).toBeCloseTo(6 / Math.cos(theta * DEG), 10);
  });

  it('conserves light on an oblique surface (lux × area = lumens)', () => {
    for (const pose of [{ yaw: 0, pitch: 0 }, { yaw: 25, pitch: 12 }, { yaw: -35, pitch: -8 }]) {
      const p = { ...proj, ...pose, shiftV: 0.2 };
      const s = { ...big, position: v3(0, -20, -7), width: 60, height: 60, yaw: 10, pitch: -5 };
      const ps = analyzeScene(scene(p, s), { nu: 40, nv: 30, su: 600, sv: 600 }).projectors[p.id].screens[s.id];
      const litArea = ps.coverage * s.width * s.height;
      expect((ps.lux * litArea) / p.lumens).toBeCloseTo(1, 2);
    }
  });

  it('illuminanceAt falls off with the inverse square', () => {
    const o = opticsOf(proj);
    const n = v3(0, 0, 1);
    const e1 = illuminanceAt(o, 10000, v3(0, 5, -6), n);
    const e2 = illuminanceAt(o, 10000, v3(0, 5, -12), n);
    expect(e1 / e2).toBeCloseTo(4, 10);
  });

  it('rear projection is detected', () => {
    const p = { ...proj, position: v3(0, 5, -12), yaw: 180 };
    const ps = analyzeScene(scene(p, big), fine).projectors[p.id].screens[big.id];
    expect(ps.rear).toBe(true);
    expect(ps.width).toBeCloseTo(4, 10);
  });
});

describe('coverage, spill and shadows', () => {
  const screen = makeScreen({ position: v3(0, 1, -6), width: 4, height: 2.5 });
  const proj = makeProjector({ position: v3(0, 2.25, 0), throwRatio: 1.5 });

  it('an exactly fitted image covers the whole screen with no spill', () => {
    const a = analyzeScene(scene(proj, screen), fine);
    const pa = a.projectors[proj.id];
    expect(pa.screens[screen.id].coverage).toBeCloseTo(1, 10);
    expect(pa.fractions.target).toBeGreaterThan(0.99);
    expect(a.screens[screen.id].covered).toBeCloseTo(1, 10);
    expect(a.warnings).toEqual([]);
  });

  it('an oversized image reports the right spill and coverage', () => {
    const p = { ...proj, throwRatio: 0.75 }; // image twice as wide and high: 8 × 5 m
    const pa = analyzeScene(scene(p, screen), fine).projectors[p.id];
    near(pa.fractions.target, 0.25);
    expect(pa.screens[screen.id].coverage).toBeCloseTo(1, 10);
  });

  it('an undersized image reports partial screen coverage', () => {
    const p = { ...proj, throwRatio: 3 }; // 2 × 1.25 m
    const pa = analyzeScene(scene(p, screen), fine).projectors[p.id];
    near(pa.screens[screen.id].coverage, 0.25);
    expect(pa.fractions.target).toBeCloseTo(1, 10);
  });

  it('an obstruction casts a shadow of the size similar triangles predict', () => {
    // 1 × 1 m panel face-on, half-way to the screen, centred on the lens axis.
    // It subtends 2 × 2 m at the screen → 4 / 10 m² = 40 % of the image.
    const panel = makeBox('box', { position: v3(0, 1.75, -3 - 0.005), width: 1, height: 1, depth: 0.01 });
    const a = analyzeScene(scene(proj, screen, panel), fine);
    const pa = a.projectors[proj.id];
    near(pa.fractions.shadow, 0.4);
    near(pa.fractions.target, 0.6);
    near(pa.screens[screen.id].shadowed, 0.4);
    near(pa.screens[screen.id].coverage, 0.6);
    expect(pa.blockers[0].id).toBe(panel.id);
    expect(a.warnings.some((w) => w.level === 'error' && w.text.includes('blocks'))).toBe(true);
    // The shadow lands on the screen plane
    const s = pa.samples.find((x) => x.kind === 'shadow')!;
    expect(s.targetPoint!.z).toBeCloseTo(-6, 9);
    expect(s.point.z).toBeCloseTo(-3, 9);
  });

  it('something behind the screen does not shadow it; hidden items are ignored', () => {
    const behind = makeBox('wall', { position: v3(0, 0, -8) });
    const hiddenPanel = makeBox('box', { position: v3(0, 1.75, -3), visible: false });
    const pa = analyzeScene(scene(proj, screen, behind, hiddenPanel), fine).projectors[proj.id];
    expect(pa.fractions.shadow).toBe(0);
    expect(pa.fractions.target).toBeGreaterThan(0.99);
  });

  it('a beam aimed away from everything is flagged', () => {
    const p = { ...proj, yaw: 180 };
    const a = analyzeScene(scene(p, screen), fine);
    expect(a.projectors[p.id].fractions.target).toBe(0);
    expect(a.warnings[0].level).toBe('error');
  });

  it('two side-by-side projectors report their blend overlap', () => {
    const wide = makeScreen({ position: v3(0, 1, -6), width: 7, height: 2.5 });
    const left = makeProjector({ position: v3(-1.5, 2.25, 0), throwRatio: 1.5 }); // covers x −3.5 … 0.5
    const right = makeProjector({ position: v3(1.5, 2.25, 0), throwRatio: 1.5 }); // covers x −0.5 … 3.5
    const a = analyzeScene(scene(left, right, wide), fine);
    const sa = a.screens[wide.id];
    expect(sa.covered).toBeCloseTo(1, 10);
    near(sa.overlap, 1 / 7);
    expect(sa.pairs).toHaveLength(1);
    expect(sa.pairs[0].width).toBeCloseTo(1, 1);
    // Stacked light adds up: mean lux over the screen = 2 × 10000 lm / 17.5 m²
    near(sa.lux / (20000 / 17.5), 1);
  });
});

describe('fit tools', () => {
  const screen = makeScreen({ position: v3(2, 1.5, -5), width: 5, height: 2.5, yaw: 30, pitch: 8, roll: 0 });

  it('image size for contain / cover', () => {
    const p = makeProjector(); // 16:10 → 5 m wide image is 3.125 m high
    expect(fittedImageSize(p, screen, 'cover')).toEqual({ width: 5, height: 3.125 });
    const c = fittedImageSize(p, screen, 'contain');
    expect(c.width).toBeCloseTo(4, 12);
    expect(c.height).toBeCloseTo(2.5, 12);
  });

  it('fit keeping position squares up and lands the image on the screen', () => {
    const p = makeProjector({ position: v3(6, 3.5, 2), zoomMin: 0.5, zoomMax: 5, shiftVMax: 1, shiftHMax: 1 });
    const fit = fitKeepingPosition(p, screen, 'cover')!;
    const fitted = { ...p, ...fit.patch };
    const ps = analyzeScene(scene(fitted, screen), fine).projectors[p.id].screens[screen.id];
    expect(ps.keystoneH).toBeCloseTo(0, 9);
    expect(ps.keystoneV).toBeCloseTo(0, 9);
    expect(ps.angleH).toBeCloseTo(0, 9);
    expect(ps.coverage).toBeCloseTo(1, 10);
    expect(ps.width).toBeCloseTo(5, 9);
    // image centred on the screen
    expect((ps.quad![0].x + ps.quad![1].x) / 2).toBeCloseTo(0, 9);
    expect((ps.quad![0].y + ps.quad![3].y) / 2).toBeCloseTo(1.25, 9);
    expect(fit.inZoomRange).toBe(true);
  });

  it('fit keeping position reports when the lens cannot do it', () => {
    const p = makeProjector({ position: v3(6, 3.5, 2), zoomMin: 1.2, zoomMax: 1.3, shiftVMax: 0.1, shiftHMax: 0.05 });
    const fit = fitKeepingPosition(p, screen, 'contain')!;
    expect(fit.inZoomRange).toBe(false);
    expect(fit.inShiftRange).toBe(false);
    const a = analyzeScene(scene({ ...p, ...fit.patch }, screen));
    expect(a.warnings.filter((w) => w.level === 'error').length).toBeGreaterThanOrEqual(2);
  });

  it('fit by moving keeps lens settings and lands the image on the screen', () => {
    const p = makeProjector({ position: v3(6, 3.5, 2), throwRatio: 1.8, shiftV: -0.35, shiftH: 0.1 });
    const fit = fitMovingProjector(p, screen, 'contain');
    const fitted = { ...p, ...fit.patch };
    expect(fitted.throwRatio).toBe(1.8);
    const pa = analyzeScene(scene(fitted, screen), fine).projectors[p.id];
    const ps = pa.screens[screen.id];
    expect(ps.keystoneH).toBeCloseTo(0, 9);
    expect(ps.width).toBeCloseTo(4, 9);
    expect(ps.height).toBeCloseTo(2.5, 9);
    expect(ps.throwDistance).toBeCloseTo(1.8 * 4, 9);
    expect((ps.quad![0].x + ps.quad![1].x) / 2).toBeCloseTo(0, 9);
    expect(ps.quad![0].y).toBeCloseTo(0, 9);
    expect(pa.fractions.target).toBeGreaterThan(0.99);
  });

  it('works for rear projection too', () => {
    const flat = makeScreen({ position: v3(0, 1, 0), width: 4, height: 2.5 });
    const p = makeProjector({ position: v3(0.5, 1, -7), zoomMin: 0.5, zoomMax: 5, shiftVMax: 1, shiftHMax: 1 });
    const fit = fitKeepingPosition(p, flat, 'cover')!;
    const ps = analyzeScene(scene({ ...p, ...fit.patch }, flat), fine).projectors[p.id].screens[flat.id];
    expect(ps.rear).toBe(true);
    expect(ps.coverage).toBeCloseTo(1, 10);
    expect(fit.throwRatio).toBeCloseTo(7 / 4, 9);
  });
});

describe('aiming', () => {
  it('points the facing direction at the target', () => {
    const from = v3(1, 4, 3);
    for (const to of [v3(0, 2, -4), v3(6, 0.5, 5), v3(-3, 7, 3), v3(1, 4, -9), v3(2, 4, 10)]) {
      const { yaw, pitch } = aimAngles(from, to);
      const f = basisFromMatrix(rotationMatrix(yaw, pitch, 0)).forward;
      const d = v3(to.x - from.x, to.y - from.y, to.z - from.z);
      const l = Math.hypot(d.x, d.y, d.z);
      expect(f.x).toBeCloseTo(d.x / l, 9);
      expect(f.y).toBeCloseTo(d.y / l, 9);
      expect(f.z).toBeCloseTo(d.z / l, 9);
    }
  });
  it('keeps the pan when aiming straight down, and is level for a level target', () => {
    expect(aimAngles(v3(0, 5, 0), v3(0, 0, 0), 37)).toEqual({ yaw: 37, pitch: -90 });
    expect(aimAngles(v3(0, 2, 5), v3(0, 2, -5)).pitch).toBeCloseTo(0, 12);
    expect(aimAngles(v3(0, 2, 5), v3(0, 2, -5)).yaw).toBeCloseTo(0, 12);
  });
});

describe('measurements', () => {
  const m = makeMeasure({ position: v3(1, 2, 3), delta: v3(3, 4, 12) });
  it('reports length, horizontal run and rise', () => {
    const l = measureLengths(m);
    expect(l.length).toBeCloseTo(13, 12);
    expect(l.horizontal).toBeCloseTo(Math.hypot(3, 12), 12);
    expect(l.rise).toBe(4);
  });
  it('survive saving, loading and share links', async () => {
    const scene: Scene = { version: 1, name: 't', units: 'm', items: [m] };
    expect(sceneFromJson(sceneToJson(scene)).items[0]).toEqual(m);
    expect((await decodeShare(await encodeShare(scene))).items[0]).toEqual({ ...m, id: '0' });
  });
  it('never block or receive light', () => {
    const screen = makeScreen({ position: v3(0, 1, -4), width: 4, height: 2.25 });
    const proj = makeProjector({ position: v3(0, 2.125, 2), throwRatio: 1.5 });
    const across = makeMeasure({ position: v3(-3, 2, -1), delta: v3(6, 0, 0) });
    const base = analyzeScene({ version: 1, name: 't', units: 'm', items: [screen, proj] });
    const withM = analyzeScene({ version: 1, name: 't', units: 'm', items: [screen, proj, across] });
    expect(withM.projectors[proj.id].fractions).toEqual(base.projectors[proj.id].fractions);
    expect(base.projectors[proj.id].fractions.target).toBeGreaterThan(0.9);
    expect(withM.warnings.length).toBe(base.warnings.length);
  });
});

describe('moving a selection together', () => {
  const a = makeBox('box', { position: v3(0, 0, 0) });
  const b = makeProjector({ position: v3(2, 1, 0), yaw: 10 });
  const p = makePerson({ position: v3(0, 0, -3) });
  const m = makeMeasure({ position: v3(1, 0, 0), delta: v3(1, 0, 0) });
  const other = makeBox('box', { position: v3(9, 9, 9) });
  const all = [a, b, p, m, other];
  const ids = [a.id, b.id, p.id, m.id];
  const get = <T,>(items: unknown[], it: { id: string }) => (items as { id: string }[]).find((i) => i.id === it.id) as T;

  it('translates the others by the same amount and leaves the rest alone', () => {
    const out = carryAlong(all, a.id, ids, a, { ...a, position: v3(1, 2, 3) });
    expect(get<typeof b>(out, b).position).toEqual(v3(3, 3, 3));
    expect(get<typeof b>(out, b).yaw).toBe(10);
    expect(get<typeof m>(out, m).delta).toEqual(v3(1, 0, 0));
    expect(get<typeof other>(out, other)).toBe(other);
  });

  it('pans the others about the moved item as one rigid body', () => {
    const out = carryAlong(all, a.id, ids, a, { ...a, yaw: 90 });
    // +90° pan is counter-clockwise from above: +X goes to −Z, −Z goes to −X.
    const b2 = get<typeof b>(out, b);
    expect(b2.position.x).toBeCloseTo(0, 4); expect(b2.position.y).toBeCloseTo(1, 4); expect(b2.position.z).toBeCloseTo(-2, 4);
    expect(b2.yaw).toBeCloseTo(100, 3); expect(b2.pitch).toBeCloseTo(0, 3); expect(b2.roll).toBeCloseTo(0, 3);
    const p2 = get<typeof p>(out, p);
    expect(p2.position.x).toBeCloseTo(-3, 4); expect(p2.position.z).toBeCloseTo(0, 4); expect(p2.yaw).toBeCloseTo(90, 3);
    const m2 = get<typeof m>(out, m);
    expect(m2.delta.x).toBeCloseTo(0, 4); expect(m2.delta.z).toBeCloseTo(-1, 4);
  });

  it('keeps relative orientation when tilting, and keeps people upright', () => {
    const out = carryAlong(all, a.id, ids, a, { ...a, pitch: 30 });
    const b2 = get<typeof b>(out, b);
    const want = (() => { const R = rotationMatrix(0, 30, 0); const r = rotationMatrix(10, 0, 0); const o: number[] = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o.push(R[i * 3] * r[j] + R[i * 3 + 1] * r[3 + j] + R[i * 3 + 2] * r[6 + j]); return o; })();
    const got = rotationMatrix(b2.yaw, b2.pitch, b2.roll);
    got.forEach((v, i) => expect(v).toBeCloseTo(want[i], 4));
    const p2 = get<typeof p>(out, p);
    expect(p2.pitch).toBe(0); expect(p2.roll).toBe(0);
  });
});

describe('copies', () => {
  it('get new ids and names, keep groups together and re-point projectors at copied screens', () => {
    const screen = { ...makeScreen({ name: 'Screen' }), groupId: 'g1' };
    const proj = { ...makeProjector({ name: 'Projector', targetId: screen.id }), groupId: 'g1' };
    const lone = { ...makeBox('box', { name: 'Set piece 2' }), groupId: 'g2' };
    const copies = cloneItems([screen, proj, lone], [screen, proj, lone], v3(0.5, 0, 0));
    expect(new Set([...copies, screen, proj, lone].map((i) => i.id)).size).toBe(6);
    expect(copies.map((c) => c.name)).toEqual(['Screen 2', 'Projector 2', 'Set piece 3']);
    expect(copies[0].groupId).toBeTruthy();
    expect(copies[0].groupId).not.toBe('g1');
    expect(copies[1].groupId).toBe(copies[0].groupId);
    expect(copies[2].groupId).toBeUndefined();
    expect((copies[1] as typeof proj).targetId).toBe(copies[0].id);
    expect(copies[0].position.x).toBeCloseTo(screen.position.x + 0.5, 12);
  });
  it('groups survive saving and share links', async () => {
    const a = { ...makeBox('box'), groupId: 'g1' }, b = { ...makeBox('box'), groupId: 'g1' };
    const scene: Scene = { version: 1, name: 't', units: 'm', items: [a, b] };
    const shared = (await decodeShare(await encodeShare(scene))).items.map((i) => i.groupId);
    expect(shared[0]).toBeTruthy();
    expect(shared[1]).toBe(shared[0]);
    expect(sceneFromJson(sceneToJson(scene)).items.map((i) => i.groupId)).toEqual(['g1', 'g1']);
    expect(sceneFromJson(sceneToJson({ ...scene, items: [makeBox('box')] })).items[0]).not.toHaveProperty('groupId');
  });
});

describe('projector images', () => {
  const img = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
  it('keeps a valid image in a saved layout and drops it from share links', async () => {
    const p = makeProjector({ image: img, imageFit: 'fill', showImage: true });
    const scene: Scene = { version: 1, name: 't', units: 'm', items: [p] };
    const back = sceneFromJson(sceneToJson(scene)).items[0] as Projector;
    expect(back.image).toBe(img);
    expect(back.imageFit).toBe('fill');
    expect(back.showImage).toBe(true);
    const shared = (await decodeShare(await encodeShare(scene))).items[0] as Projector;
    expect(shared.image).toBeUndefined();
  });
  it('rejects anything that is not an image data URL', () => {
    const raw = { version: 1, items: [{ ...makeProjector(), image: 'javascript:alert(1)' }, { ...makeProjector(), image: 'data:text/html;base64,AAAA' }] };
    for (const it of sanitizeScene(raw).items) expect((it as Projector).image).toBeUndefined();
  });
});

describe('imported meshes', () => {
  /** A unit cube from 12 triangles, corner at the origin. */
  const cube = () => {
    const P = new Float32Array([0,0,0, 1,0,0, 1,1,0, 0,1,0, 0,0,1, 1,0,1, 1,1,1, 0,1,1]);
    const I = new Uint32Array([0,1,2, 0,2,3, 4,6,5, 4,7,6, 0,4,5, 0,5,1, 3,2,6, 3,6,7, 0,3,7, 0,7,4, 1,5,6, 1,6,2]);
    return { P, I };
  };
  it('finds the nearest triangle, matching a brute-force search on a big random mesh', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const n = 3000;
    const P = new Float32Array(n * 9), I = new Uint32Array(n * 3);
    for (let t = 0; t < n; t++) {
      const c = [rnd() * 10 - 5, rnd() * 10 - 5, rnd() * 10 - 5];
      for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) P[t * 9 + k * 3 + a] = c[a] + rnd() - 0.5;
      I.set([t * 3, t * 3 + 1, t * 3 + 2], t * 3);
    }
    const mesh = buildMesh(P.slice(), I.slice());
    // One leaf per triangle is the brute-force reference.
    for (let r = 0; r < 200; r++) {
      const o = v3(rnd() * 20 - 10, rnd() * 20 - 10, 12);
      const d = v3(rnd() - 0.5, rnd() - 0.5, -1);
      let best = Infinity;
      for (let t = 0; t < n; t++) {
        const one = buildMesh(P.slice(t * 9, t * 9 + 9), new Uint32Array([0, 1, 2]));
        const h = rayMesh(one, o, d);
        if (h && h.t < best) best = h.t;
      }
      const h = rayMesh(mesh, o, d);
      if (best === Infinity) expect(h).toBeNull();
      else expect(h!.t).toBeCloseTo(best, 9);
    }
  });
  it('lets a beam land on a scaled, turned model and be blocked by it', () => {
    const { P, I } = cube();
    registerMesh('cube', P, I);
    const model = makeModel('cube', 'cube.glb', 'mesh', { scale: 2, yaw: 90, position: v3(3, 0, -4), size: v3(1, 1, 1) });
    // Recentred to bottom-centre and doubled: spans x 2..4, y 0..2, z −5..−3.
    const s = prepare(model);
    const top = raySolid(s, v3(3, 10, -4), v3(0, -1, 0))!;
    expect(top.t).toBeCloseTo(8, 6);
    expect(Math.abs(top.normal.y)).toBeCloseTo(1, 6);
    const side = raySolid(s, v3(3, 1, 5), v3(0, 0, -1))!;
    expect(side.t).toBeCloseTo(8, 6);
    expect(raySolid(s, v3(4.2, 1, 5), v3(0, 0, -1))).toBeNull();

    const screen = makeScreen({ width: 4, height: 2.25, position: v3(0, 0.5, -6) });
    const prj = makeProjector({ position: v3(0, 1.6, 2), throwRatio: 2, resX: 1920, resY: 1080 });
    const blocker = makeModel('cube', 'cube.glb', 'mesh', { isTarget: false, position: v3(0, 0.8, -2), size: v3(1, 1, 1) });
    const clear = analyzeScene(scene(prj, screen), fine).projectors[prj.id];
    const blocked = analyzeScene(scene(prj, screen, blocker), fine).projectors[prj.id];
    expect(clear.fractions.shadow).toBe(0);
    expect(blocked.fractions.shadow).toBeGreaterThan(0.05);
    expect(blocked.blockers[0].id).toBe(blocker.id);
    // As a projection target the same model takes the light instead of shadowing.
    const target = analyzeScene(scene(prj, screen, { ...blocker, isTarget: true }), fine).projectors[prj.id];
    expect(target.fractions.shadow).toBe(0);
    expect(target.landing[blocker.id]).toBeGreaterThan(0.05);
  });
  it('is ignored until its file has loaded, and splats never block', () => {
    const s = prepare(makeModel('missing', 'x.glb', 'mesh'));
    expect(raySolid(s, v3(0, 10, 0), v3(0, -1, 0))).toBeNull();
    const splat = prepare(makeModel('cube', 'x.ply', 'splat'));
    expect(raySolid(splat, v3(0, 10, 0), v3(0, -1, 0))).toBeNull();
  });
  it('keeps models in a saved layout and leaves them out of share links', async () => {
    const m = makeModel('ast-1', 'room.glb', 'mesh', { scale: 0.5, zUp: true });
    const sc = scene(m);
    const back = sceneFromJson(sceneToJson(sc)).items[0];
    expect(back).toMatchObject({ type: 'model', assetId: 'ast-1', scale: 0.5, zUp: true, kind: 'mesh' });
    expect((await decodeShare(await encodeShare(sc))).items).toHaveLength(0);
  });
});

describe('ambient light', () => {
  const screen = makeScreen({ width: 4, height: 2.25, position: v3(0, 0.5, -6), gain: 1 });
  const prj = makeProjector({ position: v3(0, 1.625, 0), throwRatio: 1.5, resX: 1920, resY: 1080, lumens: 9000 });
  it('contrast is image white over image black, and gain cancels', () => {
    expect(optics.contrastRatio(900, 100)).toBeCloseTo(10, 12);
    expect(optics.contrastRatio(900, 0)).toBe(Infinity);
    expect(optics.luxForContrast(15, 50)).toBeCloseTo(700, 12);
    // 9000 lm on 4 × 2.25 m is 1000 lux; in 50 lux of ambient that is 21:1 on any surface.
    for (const gain of [1, 0.4]) {
      const sa = analyzeScene({ ...scene(prj, { ...screen, gain }), ambientLux: 50 }, fine).screens[screen.id];
      expect(sa.lux).toBeGreaterThan(960);
      expect(sa.lux).toBeLessThan(1040);
      expect(sa.contrast).toBeCloseTo((sa.lux + 50) / 50, 9);
      expect(sa.ambientNits).toBeCloseTo((50 * gain) / Math.PI, 9);
    }
  });
  it('adds a screen\'s own extra light and warns when the image washes out', () => {
    const dark = analyzeScene(scene(prj, screen), fine);
    expect(dark.screens[screen.id].contrast).toBe(Infinity);
    expect(dark.warnings.filter((w) => w.itemId === screen.id)).toHaveLength(0);
    const lit = analyzeScene({ ...scene(prj, { ...screen, extraLux: 150 }), ambientLux: 50 }, fine);
    expect(lit.screens[screen.id].ambientLux).toBe(200);
    expect(lit.warnings.find((w) => w.itemId === screen.id)?.level).toBe('error');
    const dim = analyzeScene({ ...scene(prj, screen), ambientLux: 100 }, fine);
    expect(dim.warnings.find((w) => w.itemId === screen.id)?.level).toBe('warn');
  });
  it('is saved with the layout and share links', async () => {
    const sc = { ...scene(prj, { ...screen, extraLux: 30 }), ambientLux: 15 };
    const back = sceneFromJson(sceneToJson(sc));
    expect(back.ambientLux).toBe(15);
    expect((back.items[1] as typeof screen).extraLux).toBe(30);
    const shared = await decodeShare(await encodeShare(sc));
    expect(shared.ambientLux).toBe(15);
    expect((shared.items[1] as typeof screen).extraLux).toBe(30);
    expect(sceneFromJson(sceneToJson(scene(prj, screen)))).not.toHaveProperty('ambientLux');
  });
});
