import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { drawLayout } from './layout';
import { closedShapes, layerSays, planExtent } from './plan';
import type { PlanLayer, VenueDef } from './types';

const LINE = '#8d939d';
const WALL = '#8b919b';
const PLATFORM = '#5b616b';
/** Ends closer than this are the same corner. */
const JOIN_M = 0.01;
/** A closed shape smaller than this is a cupboard, or a wall drawn as its two faces. */
const ROOM_M2 = 4;

/** A floor as corners and triangles, in the metres the plan is drawn in. */
export interface VenueFloor {
  name: string;
  positions: number[];
  indices: number[];
}

const areaOf = (p: number[]) => {
  let twice = 0;
  for (let i = 0; i < p.length; i += 2) twice += p[i] * p[(i + 3) % p.length] - p[(i + 2) % p.length] * p[i + 1];
  return Math.abs(twice) / 2;
};
const within = (x: number, y: number, p: number[]) => {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    if (p[i + 1] > y !== p[j + 1] > y && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) inside = !inside;
  }
  return inside;
};

/**
 * The floor of a plan, which nobody draws and every program that reads a room
 * wants. From the best the drawing has: the outlines on a layer named for the
 * floor, else the rooms its walls close, else a rectangle to the walls' outer
 * size, which is a guess and is named as one. With no walls there is no room
 * to floor.
 */
export function floorsOf(def: VenueDef, layers: PlanLayer[]): VenueFloor[] {
  const m = def.metresPerUnit;
  const [ox, oy] = def.origin;
  const uses = new Map(def.layers.map((l) => [l.name, l.use]));
  const rooms = (from: PlanLayer[]) => {
    const all = closedShapes(from.flatMap((l) => l.lines), JOIN_M / m)
      .map((shape) => ({ shape, area: areaOf(shape) * m * m }))
      .filter((r) => r.area >= ROOM_M2)
      .sort((a, b) => b.area - a.area)
      .slice(0, 12);
    // One inside another is the same room drawn twice, as the two faces of its walls are.
    return all.filter((r, i) => !all.slice(0, i).some((big) => r.shape.every((v, k) => k % 2 === 1 || within(v, r.shape[k + 1], big.shape))));
  };
  let found = rooms(layers.filter((l) => uses.get(l.name) === 'lines' && layerSays(l.name) === 'floor'));
  let guessed = false;
  if (!found.length) {
    const walls = layers.filter((l) => uses.get(l.name) === 'walls');
    const e = planExtent(walls, () => true);
    if (!e) return [];
    const box = (e.maxX - e.minX) * (e.maxY - e.minY) * m * m;
    const closed = rooms(walls);
    if (closed.length && closed.reduce((n, r) => n + r.area, 0) >= box / 2) found = closed;
    else if (box >= ROOM_M2) {
      found = [{ shape: [e.minX, e.minY, e.maxX, e.minY, e.maxX, e.maxY, e.minX, e.maxY], area: box }];
      guessed = true;
    }
  }
  const out: VenueFloor[] = [];
  for (const { shape } of found) {
    const corners: THREE.Vector2[] = [];
    // As drawPlan stands it: up the page is upstage.
    for (let i = 0; i < shape.length; i += 2) corners.push(new THREE.Vector2((shape[i] - ox) * m, -(shape[i + 1] - oy) * m));
    const indices: number[] = [];
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(corners, [])) {
      // Facing up, whichever way round it was drawn.
      const up = (corners[b].y - corners[a].y) * (corners[c].x - corners[a].x) - (corners[b].x - corners[a].x) * (corners[c].y - corners[a].y);
      if (up > 0) indices.push(a, b, c);
      else if (up < 0) indices.push(a, c, b);
    }
    if (indices.length) out.push({ name: '', positions: corners.flatMap((c) => [c.x, 0, c.y]), indices });
  }
  out.forEach((f, i) => (f.name = guessed ? "Floor (to the walls' outer size)" : out.length > 1 ? `Floor ${i + 1}` : 'Floor'));
  return out;
}

const seeThrough = (opacity: number) => ({ opacity, transparent: opacity < 1, depthWrite: opacity >= 1 });

/** A plan in stage space, standing on y = 0 round its origin, with its walls and platforms up. */
export function drawPlan(def: VenueDef, layers: PlanLayer[], opacity: number): THREE.Group {
  const group = new THREE.Group();
  const m = def.metresPerUnit;
  const [ox, oy] = def.origin;
  // Up the page of a plan is upstage, away from the audience.
  const X = (x: number) => (x - ox) * m;
  const Z = (y: number) => -(y - oy) * m;
  const settings = new Map(def.layers.map((l) => [l.name, l]));

  const positions = (p: number[]) => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  const paint = {
    flat: new THREE.LineBasicMaterial({ color: LINE, transparent: true, opacity: 0.8 }),
    tops: new THREE.LineBasicMaterial({ color: LINE, transparent: true, opacity: Math.min(1, opacity + 0.3) }),
    walls: new THREE.MeshStandardMaterial({ color: WALL, roughness: 0.9, side: THREE.DoubleSide, ...seeThrough(opacity) }),
    platform: new THREE.MeshStandardMaterial({ color: PLATFORM, roughness: 0.9, ...seeThrough(Math.max(opacity, 0.7)) }),
  };

  // Each layer is a group of its own, so any of them can be taken off and put back.
  for (const layer of layers) {
    const { use, height } = settings.get(layer.name) ?? { use: 'lines' as const, height: 0 };
    if (use === 'hidden') continue;
    const part = new THREE.Group();
    part.userData.venueLayer = layer.name;
    const flat: number[] = [];
    const walls: number[] = [];
    const tops: number[] = [];
    const platforms: THREE.BufferGeometry[] = [];
    for (const { points, closed } of layer.lines) {
      const count = points.length / 2;
      for (let i = 0; i < (closed ? count : count - 1); i++) {
        const j = (i + 1) % count;
        const [ax, az, bx, bz] = [X(points[i * 2]), Z(points[i * 2 + 1]), X(points[j * 2]), Z(points[j * 2 + 1])];
        flat.push(ax, 0, az, bx, 0, bz);
        if (use !== 'walls') continue;
        walls.push(ax, 0, az, bx, 0, bz, bx, height, bz, ax, 0, az, bx, height, bz, ax, height, az);
        tops.push(ax, height, az, bx, height, bz);
      }
    }
    if (use === 'platform') {
      for (const shape of closedShapes(layer.lines, JOIN_M / m)) {
        const corners: THREE.Vector2[] = [];
        for (let i = 0; i < shape.length; i += 2) corners.push(new THREE.Vector2(X(shape[i]), -Z(shape[i + 1])));
        platforms.push(
          new THREE.ExtrudeGeometry(new THREE.Shape(corners), { depth: height, bevelEnabled: false }).rotateX(-Math.PI / 2)
        );
      }
    }
    if (flat.length) part.add(new THREE.LineSegments(positions(flat), paint.flat));
    if (tops.length) part.add(new THREE.LineSegments(positions(tops), paint.tops));
    if (walls.length) {
      const geometry = positions(walls);
      geometry.computeVertexNormals();
      const mesh = new THREE.Mesh(geometry, paint.walls);
      mesh.userData.venueSet = 'Walls';
      part.add(mesh);
    }
    if (platforms.length) {
      const merged = mergeGeometries(platforms, true);
      for (const g of platforms) g.dispose();
      const mesh = new THREE.Mesh(merged, paint.platform);
      // One drawn thing, but each group of it is a platform of its own.
      mesh.userData.eachGroup = 'Platform';
      mesh.userData.venueSet = 'Stage';
      part.add(mesh);
    }
    if (part.children.length) group.add(part);
  }
  // Worked out only when someone asks, which is when the plan is saved for another program: it is never drawn here.
  let floors: VenueFloor[] | undefined;
  group.userData.venueFloor = () => (floors ??= floorsOf(def, layers));
  if (def.layout) group.add(drawLayout(def.layout));
  return group;
}

/** What the file says about itself, which comes first in a GLB. */
function headOf(glb: ArrayBuffer): string {
  if (glb.byteLength < 20) return '';
  return new TextDecoder().decode(new Uint8Array(glb, 20, Math.min(new DataView(glb).getUint32(12, true), glb.byteLength - 20)));
}

/** Read a GLB. It may only use what is inside it: a venue file must not reach out to the network. */
export async function readModel(glb: ArrayBuffer): Promise<THREE.Object3D> {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => (/^(blob|data):/i.test(url) ? url : 'data:,'));
  const loader = new GLTFLoader(manager);
  try {
    // Only when it is needed: it starts WebAssembly as it loads, which some pages do not allow.
    if (headOf(glb).includes('EXT_meshopt_compression')) {
      loader.setMeshoptDecoder((await import('three/examples/jsm/libs/meshopt_decoder.module.js')).MeshoptDecoder);
    }
    // The loader keeps views onto the bytes, and these are also the stored copy.
    const { scene } = await loader.parseAsync(glb.slice(0), '');
    return scene;
  } catch (err) {
    const why = err instanceof Error ? err.message : '';
    throw new Error(
      /draco|ktx|meshopt|wasm|webassembly/i.test(why)
        ? 'That model is compressed in a way this cannot open. Export the GLB again with compression switched off.'
        : 'That model could not be read. Export it again as a GLB and try that.'
    );
  }
}

/** Stand a model upright at its real size, with its middle over the origin and its lowest point on the floor. */
export function drawModel(def: VenueDef, model: THREE.Object3D, opacity: number): THREE.Group {
  const upright = new THREE.Group();
  upright.add(model);
  upright.rotation.x = def.zUp ? -Math.PI / 2 : 0;
  upright.scale.setScalar(def.metresPerUnit);
  upright.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(upright);
  if (!bounds.isEmpty()) {
    const middle = bounds.getCenter(new THREE.Vector3());
    upright.position.set(-middle.x, -bounds.min.y, -middle.z);
  }
  model.traverse((o) => {
    const material = (o as THREE.Mesh).material;
    for (const one of Array.isArray(material) ? material : material ? [material] : []) {
      // Glass in the model stays clearer than its walls.
      const own = (one.userData.venueOpacity ??= one.opacity) as number;
      Object.assign(one, seeThrough(own * opacity), { side: THREE.DoubleSide, needsUpdate: true });
      // Metal is black with nothing round it to reflect, and a scan that says nothing about it counts as metal.
      if ('metalness' in one) one.metalness = 0;
    }
  });
  const group = new THREE.Group();
  group.add(upright);
  if (def.layout) group.add(drawLayout(def.layout));
  return group;
}

/** Width, height and depth of what was drawn, in metres. */
export function sizeOf(group: THREE.Object3D): [number, number, number] {
  const bounds = new THREE.Box3().setFromObject(group);
  if (bounds.isEmpty()) return [0, 0, 0];
  const s = bounds.getSize(new THREE.Vector3());
  return [s.x, s.y, s.z];
}
