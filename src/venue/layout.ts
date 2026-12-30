/**
 * A job laid out in a venue, drawn: its screens, stage, truss, sound,
 * projectors, control position and seats, and what is marked on the venue
 * itself. The same in every app that draws a venue.
 *
 * Everything is in metres round the middle of the venue, as `types.ts` says,
 * so it goes in whatever group the venue is drawn in and moves with it.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { LaidOut, VenueLayout, VenueSign } from './types';

const STEEL = '#9aa1ac';
const DARK = '#2b2f36';
const DECK = '#4a4f58';
const EDGE = '#c3c8d0';
const SEAT = '#6b7685';
const BOX = '#7b818b';
const SIGN: Record<VenueSign['kind'], string> = { rigging: '#e8590c', power: '#f0b429', door: '#4c9be8', route: '#3aa76d' };

/** What each kind is listed under. */
const HEADINGS: Record<LaidOut['kind'], string> = {
  screen: 'Screens', deck: 'Stage', truss: 'Truss', speaker: 'Sound', projector: 'Projectors', control: 'Control', seats: 'Seats', other: 'Everything else',
};

const solid = (color: string, more: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...more });

function joined(parts: THREE.BufferGeometry[]) {
  const flat = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const all = mergeGeometries(flat);
  for (const g of new Set([...parts, ...flat])) g.dispose();
  return all;
}
const box = (w: number, h: number, d: number, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

/** A square truss, long along y from 0: four tubes and a rung every half metre, enough to be read as truss. */
export function trussGeometry(length: number, side = 0.29): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const half = side / 2;
  for (const [x, z] of [[-half, -half], [half, -half], [half, half], [-half, half]]) parts.push(new THREE.CylinderGeometry(0.024, 0.024, length, 6).translate(x, length / 2, z));
  const rungs = Math.min(400, Math.max(1, Math.round(length / 0.5)));
  for (let i = 0; i <= rungs; i++) {
    for (const s of [-half, half]) parts.push(box(side, 0.02, 0.02, 0, (i / rungs) * length, s), box(0.02, 0.02, side, s, (i / rungs) * length, 0));
  }
  return joined(parts);
}

/** A screen's face: its name, and its panels where it has them. */
export function screenFace(w: number, h: number, cols: number | null, rows: number | null, words: string): THREE.Texture {
  const c = document.createElement('canvas');
  const scale = 1024 / Math.max(w, h);
  c.width = Math.max(64, Math.round(w * scale));
  c.height = Math.max(64, Math.round(h * scale));
  const g = c.getContext('2d')!;
  const wash = g.createLinearGradient(0, 0, c.width, c.height);
  wash.addColorStop(0, '#24426b');
  wash.addColorStop(1, '#1b1f27');
  g.fillStyle = wash;
  g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = 'rgba(255,255,255,.14)';
  g.lineWidth = 1.5;
  g.beginPath();
  // One line a panel, unless there are so many they would be a grey haze.
  if (cols && rows && cols <= 60 && rows <= 60) {
    for (let i = 1; i < cols; i++) { g.moveTo((c.width * i) / cols, 0); g.lineTo((c.width * i) / cols, c.height); }
    for (let i = 1; i < rows; i++) { g.moveTo(0, (c.height * i) / rows); g.lineTo(c.width, (c.height * i) / rows); }
  }
  g.stroke();
  const font = (px: number) => `600 ${px}px 'IBM Plex Sans', system-ui, sans-serif`;
  g.font = font(100);
  g.font = font(Math.max(12, Math.min(c.height * 0.24, (100 * c.width * 0.84) / Math.max(1, g.measureText(words).width))));
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(words, c.width / 2, c.height / 2, c.width * 0.92);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}

/** Truss over something hung, with a motor every few metres. `y` is the top of what hangs. */
function rig(w: number, y: number): THREE.Mesh {
  const long = w + 0.5;
  const parts = [trussGeometry(long).rotateZ(Math.PI / 2).translate(long / 2, y + 0.35, 0)];
  const motors = Math.max(2, Math.ceil(w / 4) + 1);
  for (let i = 0; i < motors; i++) parts.push(box(0.22, 0.4, 0.22, -w / 2 + Math.min(0.3, w / 4) + ((w - 2 * Math.min(0.3, w / 4)) * i) / (motors - 1), y + 0.75, 0));
  return new THREE.Mesh(joined(parts), solid(STEEL, { roughness: 0.5, metalness: 0.4 }));
}

function screen(i: LaidOut): THREE.Object3D[] {
  const back = solid('#3a3f48');
  // Lit as a screen is, not by the room. Its front is the box's fifth side.
  const front = new THREE.MeshBasicMaterial({ map: screenFace(i.w, i.h, i.cols, i.rows, i.name) });
  const panel = new THREE.Mesh(box(i.w, i.h, i.d, 0, i.h / 2), [back, back, back, back, front, back]);
  if (i.hung) return [panel, rig(i.w, i.h)];
  const legs = Math.max(2, Math.ceil(i.w / 2.5));
  const parts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < legs; k++) {
    const x = -i.w / 2 + Math.min(0.2, i.w / 4) + ((i.w - 2 * Math.min(0.2, i.w / 4)) * k) / (legs - 1);
    parts.push(trussGeometry(i.h).translate(x, 0, -i.d / 2 - 0.18), box(0.8, 0.02, 1, x, 0.01, -i.d / 2 - 0.45).toNonIndexed());
  }
  return [panel, new THREE.Mesh(joined(parts), solid(STEEL, { roughness: 0.5, metalness: 0.4 }))];
}

function edged(geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Object3D[] {
  return [new THREE.Mesh(geometry, material), new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), new THREE.LineBasicMaterial({ color: EDGE, transparent: true, opacity: 0.5 }))];
}

/** Chairs facing the stage, in rows. */
function seats(i: LaidOut): THREE.Object3D[] {
  const across = Math.max(1, Math.floor(i.w / 0.55));
  const back = Math.max(1, Math.floor(i.d / 0.9));
  // So many that each is a speck: a block says as much and draws at once.
  if (across * back > 4000) return edged(box(i.w, 0.45, i.d, 0, 0.225), solid(SEAT));
  const chair = joined([box(0.46, 0.05, 0.44, 0, 0.45), box(0.46, 0.42, 0.04, 0, 0.68, 0.2), box(0.4, 0.43, 0.36, 0, 0.215)]);
  const mesh = new THREE.InstancedMesh(chair, solid(SEAT), across * back);
  const at = new THREE.Matrix4();
  for (let r = 0; r < back; r++) {
    for (let c = 0; c < across; c++) mesh.setMatrixAt(r * across + c, at.makeTranslation((c + 0.5) * (i.w / across) - i.w / 2, 0, (r + 0.5) * (i.d / back) - i.d / 2));
  }
  mesh.userData.asOne = true;
  return [mesh];
}

const DRAW: Record<LaidOut['kind'], (i: LaidOut) => THREE.Object3D[]> = {
  screen,
  seats,
  deck: (i) => edged(box(i.w, i.h, i.d, 0, i.h / 2), solid(DECK)),
  truss: (i) => {
    const side = Math.min(i.h, i.d);
    const parts = [trussGeometry(i.w, side).rotateZ(Math.PI / 2).translate(i.w / 2, side / 2, 0)];
    if (i.hung) for (const s of [-1, 1]) parts.push(box(0.22, 0.4, 0.22, s * i.w * 0.4, side + 0.4, 0).toNonIndexed());
    return [new THREE.Mesh(joined(parts), solid(STEEL, { roughness: 0.5, metalness: 0.4 }))];
  },
  speaker: (i) => {
    // A stack or a hang reads as the cabinets it is made of.
    const n = Math.min(24, Math.max(1, Math.round(i.h / 0.4)));
    const parts = Array.from({ length: n }, (_, k) => box(i.w, i.h / n - 0.02, i.d, 0, ((k + 0.5) * i.h) / n));
    return [...edged(joined(parts), solid(DARK)), ...(i.hung ? [rig(Math.max(0.6, i.w), i.h)] : [])];
  },
  projector: (i) => {
    const lens = Math.min(i.w, i.h) * 0.3;
    return edged(joined([box(i.w, i.h, i.d, 0, i.h / 2), new THREE.CylinderGeometry(lens, lens, 0.12, 20).rotateX(Math.PI / 2).translate(0, i.h / 2, i.d / 2 + 0.05)]), solid('#d7dbe1'));
  },
  control: (i) => {
    const top = Math.max(0.2, i.h * 0.68);
    const [x, z] = [i.w / 2 - 0.05, i.d / 2 - 0.05];
    return edged(
      joined([box(i.w, 0.05, i.d, 0, top), ...[[-x, -z], [x, -z], [x, z], [-x, z]].map(([a, b]) => box(0.05, top, 0.05, a, top / 2, b)), box(i.w * 0.7, (i.h - top) * 0.8, i.d * 0.35, 0, top + (i.h - top) * 0.4, -i.d * 0.15)]),
      solid(DARK)
    );
  },
  other: (i) => edged(box(i.w, i.h, i.d, 0, i.h / 2), solid(BOX)),
};

/** One thing where it stands. `ring` is the colour it is outlined in while it is the one in hand. */
export function drawLaidOut(i: LaidOut, ring?: string): THREE.Group {
  const group = new THREE.Group();
  group.name = i.name;
  group.userData.venueKit = HEADINGS[i.kind];
  group.userData.venueKind = i.kind;
  group.add(...DRAW[i.kind](i));
  group.traverse((o) => {
    if (!(o as THREE.Mesh).isMesh) return;
    o.name ||= i.name;
    o.castShadow = o.receiveShadow = true;
  });
  if (ring) {
    const outline = new THREE.BoxGeometry(i.w + 0.08, i.h + 0.08, i.d + 0.08);
    const round = new THREE.LineSegments(new THREE.EdgesGeometry(outline), new THREE.LineBasicMaterial({ color: ring }));
    outline.dispose();
    round.position.y = i.h / 2;
    group.add(round);
  }
  group.position.set(i.x, i.up, i.z);
  group.rotation.y = THREE.MathUtils.degToRad(i.turn);
  return group;
}

/** Words that face whoever is looking, half a metre tall. */
function label(words: string): THREE.Sprite {
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  const font = "600 44px 'IBM Plex Sans', system-ui, sans-serif";
  g.font = font;
  c.width = Math.ceil(g.measureText(words).width) + 28;
  c.height = 64;
  g.font = font;
  g.fillStyle = 'rgba(27,31,39,.88)';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  g.fillText(words, 14, 34);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false }));
  sprite.scale.set((0.5 * c.width) / c.height, 0.5, 1);
  sprite.renderOrder = 5;
  sprite.raycast = () => {};
  return sprite;
}

/** What is marked on the venue itself: rigging points at their height, power, doors and the way in, each named. */
export function drawSigns(signs: readonly VenueSign[]): THREE.Group {
  const all = new THREE.Group();
  for (const s of signs) {
    const [first] = s.at;
    if (!first) continue;
    const [x, z] = first;
    const group = new THREE.Group();
    group.userData.venueKit = 'Marked on it';
    const parts: THREE.BufferGeometry[] = [];
    let top = 0.3;
    if (s.kind === 'rigging') {
      top = s.height ?? 0;
      if (top > 0) parts.push(new THREE.CylinderGeometry(0.015, 0.015, top, 6).translate(x, top / 2, z));
      parts.push(new THREE.CylinderGeometry(0.14, 0.02, 0.24, 10).translate(x, top + 0.12, z), new THREE.CylinderGeometry(0.15, 0.15, 0.02, 20).translate(x, 0.01, z));
    } else if (s.kind === 'power') parts.push(box(0.3, 0.4, 0.2, x, 0.2, z));
    else if (s.kind === 'door') parts.push(new THREE.CylinderGeometry(0.25, 0.25, 0.03, 24).translate(x, 0.015, z));
    s.at.slice(1).forEach(([bx, bz], i) => {
      const [ax, az] = s.at[i];
      const long = Math.hypot(bx - ax, bz - az);
      if (long < 1e-6) return;
      const way = Math.atan2(bx - ax, bz - az);
      parts.push(new THREE.BoxGeometry(0.12, 0.03, long).rotateY(way).translate((ax + bx) / 2, 0.015, (az + bz) / 2));
      if (i === s.at.length - 2) parts.push(new THREE.ConeGeometry(0.25, 0.6, 12).rotateX(Math.PI / 2).rotateY(way).translate(bx, 0.05, bz));
    });
    const mesh = new THREE.Mesh(joined(parts), new THREE.MeshBasicMaterial({ color: SIGN[s.kind] }));
    mesh.name = s.name;
    const load = s.kind === 'rigging' ? (s.loadKg === null ? ' (limit not known)' : ` ${s.loadKg} kg`) : s.kind === 'power' && s.supply ? ` ${s.supply}` : '';
    const words = label(`${s.name}${load}`);
    words.position.set(x, top + 0.65, z);
    group.add(mesh, words);
    all.add(group);
  }
  return all;
}

/** All of a layout, to go in the group its venue is drawn in. */
export function drawLayout(l: VenueLayout): THREE.Group {
  const group = new THREE.Group();
  for (const i of l.items) group.add(drawLaidOut(i));
  group.add(drawSigns(l.marks));
  return group;
}
