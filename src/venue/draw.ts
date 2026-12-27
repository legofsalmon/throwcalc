import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { drawLayout } from './layout';
import { closedShapes } from './plan';
import type { PlanLayer, VenueDef } from './types';

const LINE = '#8d939d';
const WALL = '#8b919b';
const PLATFORM = '#5b616b';
/** Ends closer than this are the same corner. */
const JOIN_M = 0.01;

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
      part.add(new THREE.Mesh(geometry, paint.walls));
    }
    if (platforms.length) {
      const merged = mergeGeometries(platforms, true);
      for (const g of platforms) g.dispose();
      const mesh = new THREE.Mesh(merged, paint.platform);
      // One drawn thing, but each group of it is a platform of its own.
      mesh.userData.eachGroup = 'Platform';
      part.add(mesh);
    }
    if (part.children.length) group.add(part);
  }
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
