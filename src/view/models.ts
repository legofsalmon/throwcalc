import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Box, Person, Projector, Screen, personShape } from '../core/types';

/**
 * Display models. They are drawn to sit inside the simple shapes the maths uses
 * (rectangle, box, cylinder + sphere), so what is drawn never sticks out past what is hit-tested.
 */
export interface Model {
  objects: THREE.Object3D[];
  labelY: number;
}

const Y = new THREE.Vector3(0, 1, 0);

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const flat = parts.map((g) => {
    const n = g.index ? g.toNonIndexed() : g;
    if (n !== g) g.dispose();
    return n;
  });
  const out = mergeGeometries(flat, false)!;
  for (const g of flat) g.dispose();
  return out;
}

function tube(a: THREE.Vector3, b: THREE.Vector3, r: number, seg = 8): THREE.BufferGeometry {
  const d = b.clone().sub(a);
  const g = new THREE.CylinderGeometry(r, r, d.length(), seg, 1, true);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, d.clone().normalize()));
  const m = a.clone().add(b).multiplyScalar(0.5);
  return g.translate(m.x, m.y, m.z);
}

const box = (w: number, h: number, d: number, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, cast = true, receive = true): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = cast;
  m.receiveShadow = receive;
  return m;
}

const std = (color: THREE.ColorRepresentation, roughness = 0.8, metalness = 0, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });

function edges(geo: THREE.BufferGeometry, opacity = 0.5): THREE.LineSegments {
  const l = new THREE.LineSegments(
    new THREE.EdgesGeometry(geo, 30),
    new THREE.LineBasicMaterial({ color: 0x07080a, transparent: true, opacity }),
  );
  l.userData.noPick = true;
  return l;
}

/** Invisible solid so thin or open models are still easy to click. */
function pickBox(w: number, h: number, d: number, y: number): THREE.Mesh {
  return new THREE.Mesh(box(w, h, d, 0, y, 0), new THREE.MeshBasicMaterial({ visible: false }));
}

// ───────────────────────── projector ─────────────────────────

/** Large-venue projector. The lens front sits at the origin, looking down −Z. */
export function projectorModel(p: Projector): Model {
  const W = 0.58, H = 0.22, D = 0.62, front = 0.1;
  const zc = front + D / 2;
  const body = mesh(new RoundedBoxGeometry(W, H, D, 3, 0.018).translate(0, 0, zc), std(0x2b2f37, 0.55, 0.15));

  const dark: THREE.BufferGeometry[] = [];
  // Lens barrel, hood and mount ring.
  dark.push(new THREE.CylinderGeometry(0.068, 0.074, front + 0.01, 32).rotateX(Math.PI / 2).translate(0, 0, front / 2 + 0.005));
  dark.push(new THREE.CylinderGeometry(0.082, 0.082, 0.028, 32, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.014));
  dark.push(new THREE.TorusGeometry(0.082, 0.006, 8, 32).translate(0, 0, 0.001));
  dark.push(new THREE.TorusGeometry(0.094, 0.012, 8, 32).translate(0, 0, front));
  // Zoom / focus ribs.
  for (const z of [0.045, 0.055, 0.065]) dark.push(new THREE.TorusGeometry(0.073, 0.003, 6, 32).translate(0, 0, z));
  // Side intake and exhaust slats.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 9; i++) dark.push(box(0.006, H * 0.6, 0.014, side * (W / 2 + 0.001), -0.005, front + 0.12 + i * 0.045));
  }
  // Rear connector panel and feet.
  dark.push(box(W * 0.78, H * 0.6, 0.006, 0, 0, front + D + 0.001));
  for (const x of [-1, 1]) for (const z of [0.1, D - 0.1]) {
    dark.push(new THREE.CylinderGeometry(0.022, 0.026, 0.024, 16).translate(x * (W / 2 - 0.07), -H / 2 - 0.012, front + z));
  }
  const trim = mesh(merge(dark), std(0x0d0e11, 0.4, 0.5));

  const glass = mesh(
    new THREE.SphereGeometry(0.11, 32, 12, 0, Math.PI * 2, 0, 0.62).rotateX(-Math.PI / 2).translate(0, 0, 0.114),
    std(0x101826, 0.05, 0.9, { emissive: new THREE.Color(p.color), emissiveIntensity: 0.35 }),
    false,
  );

  // Identity colour: a band across the top and a tally light on the front.
  const accentGeo = merge([
    box(W + 0.004, 0.012, 0.05, 0, H / 2 - 0.03, front + D - 0.1),
    box(W * 0.5, 0.004, 0.05, 0, H / 2 + 0.001, front + D - 0.1),
    new THREE.SphereGeometry(0.009, 12, 8).translate(W / 2 - 0.05, H / 2 - 0.04, front - 0.001),
  ]);
  const accent = new THREE.Mesh(accentGeo, new THREE.MeshBasicMaterial({ color: p.color }));
  return { objects: [body, trim, glass, accent], labelY: 0.3 };
}

// ───────────────────────── screen ─────────────────────────

export function screenModel(s: Screen): Model {
  const { width: w, height: h } = s;
  // The surface takes no scene shadows: the only shadows shown on it are the projector's.
  const surface = mesh(
    new THREE.PlaneGeometry(w, h).translate(0, h / 2, 0),
    std(0xe9ebee, 0.96, 0, { side: THREE.DoubleSide }),
    true, false,
  );
  // Thin border trim just outside the image area.
  const t = Math.min(0.03, Math.max(0.012, Math.min(w, h) * 0.012)), d = 0.035;
  const frame = mesh(
    merge([
      box(w + 2 * t, t, d, 0, -t / 2, 0), box(w + 2 * t, t, d, 0, h + t / 2, 0),
      box(t, h, d, -w / 2 - t / 2, h / 2, 0), box(t, h, d, w / 2 + t / 2, h / 2, 0),
    ]),
    std(0x0b0c0e, 0.5, 0.4),
  );
  return { objects: [surface, frame], labelY: h + 0.25 };
}

// ───────────────────────── boxes ─────────────────────────

export function boxModel(b: Box): Model {
  const { width: w, height: h, depth: d } = b;
  const color = b.isTarget ? 0xe4e6ea : b.color;
  let objects: THREE.Object3D[];
  if (b.kind === 'truss') objects = truss(w, h, d, color);
  else if (b.kind === 'speaker') objects = speaker(w, h, d, color);
  else if (b.kind === 'monitor') objects = monitor(w, h, d, color);
  else if (b.kind === 'micstand' || b.kind === 'micflowers') objects = micStand(w, h, d, color, b.kind === 'micflowers');
  else if (b.kind === 'riser') objects = riser(w, h, d, color);
  else {
    const geo = box(w, h, d, 0, h / 2, 0);
    objects = [mesh(geo, std(color, 0.9)), edges(geo, 0.35)];
  }
  if (b.isTarget) {
    for (const o of objects) o.receiveShadow = false;
  }
  return { objects, labelY: h + 0.25 };
}

/** Four-chord box truss with zig-zag bracing, running along the longest side. */
function truss(w: number, h: number, d: number, color: THREE.ColorRepresentation): THREE.Object3D[] {
  // Local build: length L along X, section a (Y) × b (Z), centred on the origin.
  const axis = h > w && h >= d ? 'y' : d > w && d > h ? 'z' : 'x';
  const [L, a, b] = axis === 'x' ? [w, h, d] : axis === 'y' ? [h, w, d] : [d, h, w];
  const r = Math.min(Math.min(a, b) * 0.085, 0.03);
  const rb = r * 0.45;
  const ya = a / 2 - r, zb = b / 2 - r, xl = L / 2;
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const parts: THREE.BufferGeometry[] = [];
  const corners: [number, number][] = [[ya, zb], [ya, -zb], [-ya, -zb], [-ya, zb]];
  for (const [y, z] of corners) parts.push(tube(V(-xl, y, z), V(xl, y, z), r, 10));
  // End frames.
  for (const x of [-xl + r, xl - r]) {
    for (let i = 0; i < 4; i++) {
      const [y0, z0] = corners[i], [y1, z1] = corners[(i + 1) % 4];
      parts.push(tube(V(x, y0, z0), V(x, y1, z1), rb * 1.3));
    }
  }
  // Bracing on each of the four faces.
  const bays = Math.min(80, Math.max(1, Math.round(L / Math.max(a, b, 0.05))));
  const step = (L - 2 * r) / bays;
  for (let i = 0; i < bays; i++) {
    const x0 = -xl + r + i * step, x1 = x0 + step;
    const flip = i % 2 === 1;
    for (let f = 0; f < 4; f++) {
      const [ya0, za0] = corners[f], [yb0, zb0] = corners[(f + 1) % 4];
      const from = flip ? V(x0, yb0, zb0) : V(x0, ya0, za0);
      const to = flip ? V(x1, ya0, za0) : V(x1, yb0, zb0);
      parts.push(tube(from, to, rb, 6));
    }
  }
  const geo = merge(parts);
  if (axis === 'y') geo.rotateZ(Math.PI / 2);
  else if (axis === 'z') geo.rotateY(Math.PI / 2);
  geo.translate(0, h / 2, 0);
  return [mesh(geo, std(color, 0.32, 0.9)), pickBox(w, h, d, h / 2)];
}

/** Stack of loudspeaker cabinets, grilles facing +Z (towards the audience when un-rotated). */
function speaker(w: number, h: number, d: number, color: THREE.ColorRepresentation): THREE.Object3D[] {
  const n = Math.max(1, Math.min(12, Math.round(h / Math.max(0.45, Math.min(w, 0.9)))));
  const ch = h / n, gap = Math.min(0.012, ch * 0.03);
  const rad = Math.min(0.02, w * 0.04, d * 0.04, ch * 0.04);
  const cabs: THREE.BufferGeometry[] = [], grilles: THREE.BufferGeometry[] = [], drivers: THREE.BufferGeometry[] = [];
  const inset = Math.min(0.035, w * 0.06);
  for (let i = 0; i < n; i++) {
    const y = i * ch + ch / 2;
    const bh = ch - gap;
    cabs.push(new RoundedBoxGeometry(w, bh, d, 2, rad).translate(0, y, 0));
    const gw = w - 2 * inset, gh = bh - 2 * inset;
    grilles.push(box(gw, gh, 0.004, 0, y, d / 2 + 0.001));
    // A woofer and a horn showing through the grille.
    const wr = Math.min(gw, gh * 0.62) * 0.42;
    const wy = y - gh / 2 + wr + gh * 0.04;
    drivers.push(new THREE.TorusGeometry(wr, wr * 0.09, 8, 32).translate(0, wy, d / 2 + 0.004));
    drivers.push(new THREE.CylinderGeometry(wr * 0.3, wr * 0.3, 0.004, 24).rotateX(Math.PI / 2).translate(0, wy, d / 2 + 0.005));
    const hh = Math.min(gh * 0.2, gw * 0.3);
    if (gh - 2 * wr > hh * 1.3) drivers.push(box(gw * 0.6, hh, 0.006, 0, y + gh / 2 - hh / 2 - gh * 0.05, d / 2 + 0.004));
    // Side handles.
    for (const s of [-1, 1]) drivers.push(box(0.004, Math.min(0.1, bh * 0.2), Math.min(0.18, d * 0.3), s * (w / 2 + 0.001), y + bh * 0.15, 0));
  }
  const outline = edges(box(w, h, d, 0, h / 2, 0), 0.5);
  (outline.material as THREE.LineBasicMaterial).color.set(0x8b93a1);
  return [
    outline,
    mesh(merge(cabs), std(color, 0.75, 0.05)),
    mesh(merge(grilles), std(0x0a0b0d, 0.6, 0.6), false),
    mesh(merge(drivers), std(0x23262c, 0.45, 0.5), false),
  ];
}

/**
 * Floor monitor wedge. Un-rotated, the angled grille points up and upstage (−Z), towards a performer
 * standing behind it. It is hit-tested as its full bounding box, which is slightly generous.
 */
function monitor(w: number, h: number, d: number, color: THREE.ColorRepresentation): THREE.Object3D[] {
  // Side profile (z, y): front lip, angled baffle, short top, sloping back.
  const A: [number, number] = [-d / 2, h * 0.22], B: [number, number] = [d * 0.12, h];
  const profile = new THREE.Shape();
  profile.moveTo(-d / 2, 0);
  profile.lineTo(A[0], A[1]);
  profile.lineTo(B[0], B[1]);
  profile.lineTo(d * 0.3, h);
  profile.lineTo(d / 2, h * 0.35);
  profile.lineTo(d / 2, 0);
  profile.closePath();
  // Shape x becomes z; the extrusion runs along x.
  const cab = new THREE.ExtrudeGeometry(profile, { depth: w, bevelEnabled: false }).rotateY(-Math.PI / 2).translate(w / 2, 0, 0);

  // Everything on the baffle is built flat (x across, y up the slope, +z into the cabinet) and then laid onto it.
  const vy = B[1] - A[1], vz = B[0] - A[0];
  const len = Math.hypot(vy, vz);
  const onBaffle = new THREE.Matrix4().makeRotationX(Math.atan2(vz, vy)).setPosition(0, (A[1] + B[1]) / 2, (A[0] + B[0]) / 2);
  const inset = Math.min(0.03, w * 0.06, len * 0.08);
  const gw = w - 2 * inset, gl = len - 2 * inset;
  const grille = box(gw, gl, 0.004, 0, 0, -0.002).applyMatrix4(onBaffle);
  const r = Math.min(gl * 0.42, gw * 0.3);
  const parts: THREE.BufferGeometry[] = [
    new THREE.TorusGeometry(r, r * 0.09, 8, 32).translate(-gw / 2 + r * 1.15, 0, -0.005),
    new THREE.CylinderGeometry(r * 0.3, r * 0.3, 0.004, 24).rotateX(Math.PI / 2).translate(-gw / 2 + r * 1.15, 0, -0.006),
  ];
  const hornW = gw - r * 2.3 - inset;
  if (hornW > 0.04) parts.push(box(hornW * 0.8, Math.min(gl * 0.4, hornW), 0.006, gw / 2 - hornW / 2 - inset * 0.3, 0, -0.005));
  const drivers = merge(parts).applyMatrix4(onBaffle);

  const outline = edges(cab, 0.5);
  (outline.material as THREE.LineBasicMaterial).color.set(0x8b93a1);
  return [
    outline,
    mesh(cab, std(color, 0.75, 0.05)),
    mesh(grille, std(0x0a0b0d, 0.6, 0.6), false),
    mesh(drivers, std(0x23262c, 0.45, 0.5), false),
  ];
}

/**
 * Microphone stand with a short boom, the mic pointing upstage (−Z) at a performer standing behind it.
 * With `flowers`, a garland winds up the pole and along the boom. It is hit-tested as its bounding
 * box, which is generous for the bare stand and about right for the flowers.
 */
function micStand(w: number, h: number, d: number, color: THREE.ColorRepresentation, flowers: boolean): THREE.Object3D[] {
  const foot = Math.min(w, d);
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const solid = (a: THREE.Vector3, b: THREE.Vector3, r: number, seg = 10) => {
    const dir = b.clone().sub(a);
    const g = new THREE.CylinderGeometry(r, r, dir.length(), seg);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, dir.clone().normalize()));
    const m = a.clone().add(b).multiplyScalar(0.5);
    return g.translate(m.x, m.y, m.z);
  };
  const pivot = V(0, h * 0.86, 0);
  const boomBack = V(0, h * 0.8, Math.min(0.12, d * 0.3));
  const boomTip = V(0, h * 0.95, -Math.min(0.2, d * 0.36));
  const along = boomTip.clone().sub(boomBack).normalize();
  const rPole = Math.min(0.011, foot * 0.05);
  const metal: THREE.BufferGeometry[] = [
    new THREE.CylinderGeometry(foot * 0.42, foot * 0.44, 0.018, 32).translate(0, 0.009, 0), // weighted round base
    solid(V(0, 0.018, 0), pivot, rPole),
    solid(V(0, h * 0.5, 0), V(0, h * 0.56, 0), rPole * 1.9), // height clutch
    new THREE.SphereGeometry(rPole * 2.2, 12, 8).translate(pivot.x, pivot.y, pivot.z), // boom clamp
    solid(boomBack, boomTip, rPole * 0.75),
    new THREE.SphereGeometry(rPole * 1.6, 10, 8).translate(boomBack.x, boomBack.y, boomBack.z), // counterweight
  ];
  // Microphone on the boom tip: body then grille, pointing along the boom.
  const micStart = boomTip.clone().addScaledVector(along, -0.03);
  const micEnd = boomTip.clone().addScaledVector(along, Math.min(0.11, d * 0.2));
  const mic = [
    solid(micStart, micEnd, 0.016, 14),
    new THREE.SphereGeometry(0.026, 16, 12).translate(micEnd.x, micEnd.y, micEnd.z),
  ];
  const out: THREE.Object3D[] = [
    mesh(merge(metal), std(color, 0.35, 0.85)),
    mesh(merge(mic), std(0x3a3d44, 0.4, 0.8)),
    pickBox(w, h, d, h / 2),
  ];
  if (!flowers) return out;

  // A fixed pseudo-random sequence, so the garland looks the same every time it is drawn.
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const petals = [0xf472b6, 0xfde68a, 0xffffff, 0xfb7185, 0xc084fc, 0xfdba74];
  const parts: THREE.BufferGeometry[] = [];
  const paint = (g: THREE.BufferGeometry, hex: number) => {
    const c = new THREE.Color(hex);
    const n = g.getAttribute('position').count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  };
  const maxR = foot / 2;
  const bloom = (p: THREE.Vector3, size: number) => {
    // Keep every bloom inside the item's bounds.
    const s = Math.min(size, maxR * 0.45);
    const flat = Math.hypot(p.x, p.z);
    const lim = maxR - s;
    if (flat > lim && flat > 0) { p.x *= lim / flat; p.z *= lim / flat; }
    p.y = Math.min(h - s, Math.max(s, p.y));
    const head = new THREE.IcosahedronGeometry(s, 1).scale(1, 0.75, 1).translate(p.x, p.y, p.z);
    parts.push(paint(head, petals[Math.floor(rnd() * petals.length)]));
    parts.push(paint(new THREE.SphereGeometry(s * 0.35, 8, 6).translate(p.x, p.y + s * 0.55, p.z), 0xfacc15));
    const leaf = new THREE.SphereGeometry(s * 0.9, 8, 6).scale(1.3, 0.25, 0.7).rotateY(rnd() * Math.PI).translate(p.x, p.y - s * 0.6, p.z);
    parts.push(paint(leaf, rnd() > 0.5 ? 0x4d7c0f : 0x3f6212));
  };
  // Spiral up the pole.
  const turns = 4.5, count = 46;
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const a = t * turns * Math.PI * 2 + rnd() * 0.6;
    const r = maxR * (0.28 + 0.3 * rnd());
    bloom(V(Math.cos(a) * r, h * (0.22 + 0.62 * t) + (rnd() - 0.5) * 0.03, Math.sin(a) * r), 0.035 + rnd() * 0.022);
  }
  // Along the boom, stopping short of the microphone.
  for (let i = 0; i < 12; i++) {
    const p = boomBack.clone().lerp(boomTip, 0.05 + 0.8 * (i / 11));
    const a = rnd() * Math.PI * 2, r = 0.03 + rnd() * 0.035;
    bloom(p.add(V(Math.cos(a) * r, Math.sin(a) * r * 0.8, 0)), 0.03 + rnd() * 0.018);
  }
  // A fuller posy where the boom meets the pole.
  for (let i = 0; i < 10; i++) {
    const a = rnd() * Math.PI * 2, r = maxR * (0.15 + 0.4 * rnd());
    bloom(V(Math.cos(a) * r, pivot.y + (rnd() - 0.6) * 0.14, Math.sin(a) * r), 0.045 + rnd() * 0.02);
  }
  out.push(mesh(merge(parts), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 })));
  return out;
}

/** Stage deck: a dark deck surface with edge trim over a set-back skirt. */
function riser(w: number, h: number, d: number, color: THREE.ColorRepresentation): THREE.Object3D[] {
  const deckT = Math.min(0.045, h);
  const out: THREE.Object3D[] = [];
  const deckGeo = box(w, deckT, d, 0, h - deckT / 2, 0);
  out.push(mesh(deckGeo, std(0x17181b, 0.82)));
  const tr = 0.006;
  out.push(mesh(
    merge([
      box(w + 2 * tr, deckT, tr, 0, h - deckT / 2, d / 2), box(w + 2 * tr, deckT, tr, 0, h - deckT / 2, -d / 2),
      box(tr, deckT, d, w / 2, h - deckT / 2, 0), box(tr, deckT, d, -w / 2, h - deckT / 2, 0),
    ]),
    std(0x9aa1ab, 0.35, 0.85),
  ));
  if (h - deckT > 0.02) {
    const set = Math.min(0.03, w * 0.05, d * 0.05);
    out.push(mesh(box(w - 2 * set, h - deckT, d - 2 * set, 0, (h - deckT) / 2, 0), std(color, 0.92)));
  }
  // Seams between 2 m × 1 m deck panels.
  const pts: number[] = [];
  const y = h + 0.0015;
  const [pw, pd] = w >= d ? [2, 1] : [1, 2];
  for (let x = -w / 2 + pw; x < w / 2 - 0.05; x += pw) pts.push(x, y, -d / 2, x, y, d / 2);
  for (let z = -d / 2 + pd; z < d / 2 - 0.05; z += pd) pts.push(-w / 2, y, z, w / 2, y, z);
  if (pts.length && pts.length < 6 * 400) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const seams = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.55 }));
    seams.userData.noPick = true;
    out.push(seams);
  }
  return out;
}

// ───────────────────────── person ─────────────────────────

/** Mannequin, facing −Z. It stays inside the cylinder + head sphere used for hit-testing. */
export function personModel(p: Person): Model {
  const H = p.height;
  const s = personShape(H);
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x * H, y * H, z * H);
  const limb = (a: THREE.Vector3, b: THREE.Vector3, ra: number, rb: number) => {
    const dir = b.clone().sub(a);
    const g = new THREE.CylinderGeometry(rb * H, ra * H, dir.length(), 14);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, dir.clone().normalize()));
    const m = a.clone().add(b).multiplyScalar(0.5);
    return g.translate(m.x, m.y, m.z);
  };
  const ball = (c: THREE.Vector3, r: number, sx = 1, sy = 1, sz = 1) =>
    new THREE.SphereGeometry(r * H, 18, 12).scale(sx, sy, sz).translate(c.x, c.y, c.z);

  const body: THREE.BufferGeometry[] = [];
  // Torso: wider than deep, tapering from shoulders to waist.
  body.push(new THREE.CylinderGeometry(0.088 * H, 0.068 * H, 0.27 * H, 20).scale(1, 1, 0.58).translate(0, 0.665 * H, 0));
  body.push(ball(V(0, 0.8, 0), 0.088, 1, 0.35, 0.58)); // shoulders
  body.push(limb(V(0, 0.8, 0), V(0, 0.87, 0), 0.026, 0.024)); // neck
  for (const side of [-1, 1]) {
    body.push(ball(V(side * 0.092, 0.795, 0), 0.03));
    body.push(limb(V(side * 0.095, 0.79, 0), V(side * 0.102, 0.62, 0), 0.025, 0.021));
    body.push(limb(V(side * 0.102, 0.62, 0), V(side * 0.104, 0.47, -0.012), 0.021, 0.017));
    body.push(ball(V(side * 0.104, 0.445, -0.014), 0.021, 0.7, 1.3, 1));
  }
  const legs: THREE.BufferGeometry[] = [];
  legs.push(new THREE.CylinderGeometry(0.069 * H, 0.076 * H, 0.09 * H, 20).scale(1, 1, 0.6).translate(0, 0.485 * H, 0)); // hips
  for (const side of [-1, 1]) {
    legs.push(limb(V(side * 0.042, 0.47, 0), V(side * 0.046, 0.27, 0), 0.04, 0.03));
    legs.push(limb(V(side * 0.046, 0.27, 0), V(side * 0.048, 0.035, 0.008), 0.03, 0.022));
    legs.push(ball(V(side * 0.048, 0.02, -0.03), 0.03, 0.85, 0.66, 2.1)); // foot
  }
  const head = new THREE.SphereGeometry(s.headRadius, 24, 16).scale(0.86, 1, 0.94).translate(0, s.headCentreY, 0);

  const skin = std(0xf4a261, 0.75);
  return {
    objects: [
      mesh(merge([...body, head]), skin),
      mesh(merge(legs), std(0xc97f45, 0.8)),
      pickBox(s.bodyRadius * 1.6, H, s.bodyRadius * 1.2, H / 2),
    ],
    labelY: H + 0.25,
  };
}
