/**
 * A venue as an MVR scene, which lighting, previs and sound prediction
 * software reads.
 *
 * Every solid thing goes in with its own GLB, already in its place, so nothing
 * depends on how a reader treats a matrix. Lines on the floor have no surface,
 * so they cannot go. What a reader cannot work out from a shape is said in
 * words it already knows: each thing's own name, a class to hide its kind by,
 * and MVR's own kinds for a screen, a truss and a projector, which programs
 * sort a rig by. A plan gets the floor nobody draws.
 */
import * as THREE from 'three';
import type { VenueFloor } from './draw';
import type { LaidOut } from './types';
import { zip } from './zip';

/** The kinds MVR has its own word for; anything else is a plain scene object. */
const KINDS: Partial<Record<LaidOut['kind'], 'VideoScreen' | 'Truss' | 'Projector'>> = { screen: 'VideoScreen', truss: 'Truss', projector: 'Projector' };
const FLOOR: [number, number, number] = [0.44, 0.45, 0.49];

export interface VenueObject {
  name: string;
  /** Stage metres. */
  positions: Float32Array;
  indices: Uint32Array;
  colour: [number, number, number];
  /** What it is listed with (Walls, Stage, Screens), which becomes its class. */
  set?: string;
  /** What MVR itself calls it. */
  kind?: 'VideoScreen' | 'Truss' | 'Projector';
  /** The thing it is a part of, when one thing was drawn as several: they go in as one. */
  of?: number;
}

/** Things are numbered across calls, since an app may gather what it drew in more than one. */
let thingsSoFar = 0;

/** Several objects of one colour as one. */
function together(all: VenueObject[]): VenueObject {
  const positions = new Float32Array(all.reduce((n, o) => n + o.positions.length, 0));
  const indices = new Uint32Array(all.reduce((n, o) => n + o.indices.length, 0));
  let [p, i] = [0, 0];
  for (const o of all) {
    positions.set(o.positions, p);
    indices.set(o.indices.map((v) => v + p / 3), i);
    p += o.positions.length;
    i += o.indices.length;
  }
  return { ...all[0], positions, indices };
}

/** Everything solid in what was drawn, where it stands. */
export function objectsIn(drawn: THREE.Object3D): VenueObject[] {
  drawn.updateMatrixWorld(true);
  const out: VenueObject[] = [];
  const at = new THREE.Vector3();
  const place = new THREE.Matrix4();
  const things = new Map<THREE.Object3D, number>();
  /** The nearest thing round it that says so. */
  const holder = (o: THREE.Object3D, key: string) => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p.userData[key] !== undefined) return p;
    return null;
  };

  const add = (name: string, mesh: THREE.Mesh, world: THREE.Matrix4, start: number, count: number) => {
    const position = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.index;
    // Only the corners this part uses, each once.
    const seen = new Map<number, number>();
    const positions: number[] = [];
    const indices = new Uint32Array(count - (count % 3));
    for (let i = 0; i < indices.length; i++) {
      const v = index ? index.getX(start + i) : start + i;
      let n = seen.get(v);
      if (n === undefined) {
        n = seen.size;
        seen.set(v, n);
        at.fromBufferAttribute(position, v).applyMatrix4(world);
        positions.push(at.x, at.y, at.z);
      }
      indices[i] = n;
    }
    // Mirroring turns every face inside out.
    if (world.determinant() < 0) {
      for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
    }
    if (!indices.length || !positions.every(Number.isFinite)) return;
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const c = (material as THREE.MeshStandardMaterial | undefined)?.color;
    // Something laid out for a job, or marked on the venue: one thing, however many shapes it was drawn as.
    const thing = holder(mesh, 'venueKit');
    if (thing && !things.has(thing)) things.set(thing, thingsSoFar++);
    const set = (mesh.userData.venueSet ?? thing?.userData.venueKit) as string | undefined;
    const kind = KINDS[thing?.userData.venueKind as LaidOut['kind']];
    out.push({
      name: thing?.name || name,
      positions: new Float32Array(positions),
      indices,
      colour: c ? [c.r, c.g, c.b] : [0.5, 0.5, 0.5],
      ...(set ? { set } : {}),
      ...(kind ? { kind } : {}),
      ...(thing ? { of: things.get(thing) } : {}),
    });
  };

  drawn.traverse((o) => {
    const floors = o.userData.venueFloor as (() => VenueFloor[]) | undefined;
    if (typeof floors === 'function') {
      const flip = o.matrixWorld.determinant() < 0;
      for (const f of floors()) {
        const positions = new Float32Array(f.positions);
        for (let i = 0; i < positions.length; i += 3) at.fromArray(positions, i).applyMatrix4(o.matrixWorld).toArray(positions, i);
        const indices = new Uint32Array(f.indices);
        if (flip) for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
        if (positions.every(Number.isFinite)) out.push({ name: f.name, positions, indices, colour: FLOOR, set: 'Floor' });
      }
    }
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || o.userData.venueGhost || !mesh.geometry.getAttribute('position')) return;
    const { geometry } = mesh;
    const total = geometry.index?.count ?? geometry.getAttribute('position').count;
    // A wall or a platform goes by its layer's name in the drawing, which is what whoever drew it called it.
    const layer = holder(mesh, 'venueLayer')?.userData.venueLayer as string | undefined;
    const each = mesh.userData.eachGroup as string | undefined;
    if (each) {
      const many = geometry.groups.length > 1;
      geometry.groups.forEach((g, i) => add(many ? `${layer || each} ${i + 1}` : layer || each, mesh, mesh.matrixWorld, g.start, g.count));
      return;
    }
    const copies = mesh as THREE.InstancedMesh;
    if (!copies.isInstancedMesh) return add(mesh.name || layer || 'Venue', mesh, mesh.matrixWorld, 0, total);
    const from = out.length;
    for (let i = 0; i < copies.count; i++) {
      copies.getMatrixAt(i, place);
      add(mesh.name || layer || 'Venue', mesh, place.premultiply(mesh.matrixWorld), 0, total);
    }
    // A block of seats is one thing to whoever opens the scene, not five hundred.
    if (mesh.userData.asOne && out.length > from) out.push(together(out.splice(from)));
  });
  return out;
}

/** One object as a GLB: glTF's axes are the stage's own. */
function glb({ positions, indices, colour }: VenueObject): Uint8Array {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  positions.forEach((v, i) => {
    min[i % 3] = Math.min(min[i % 3], v);
    max[i % 3] = Math.max(max[i % 3], v);
  });
  let json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [...colour, 1], metallicFactor: 0, roughnessFactor: 0.9 } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5125, count: indices.length, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength, target: 34962 },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength, target: 34963 },
    ],
    buffers: [{ byteLength: positions.byteLength + indices.byteLength }],
  });
  json += ' '.repeat((4 - (json.length % 4)) % 4);
  const text = new TextEncoder().encode(json);
  const binary = positions.byteLength + indices.byteLength;
  const out = new Uint8Array(12 + 8 + text.length + 8 + binary);
  const view = new DataView(out.buffer);
  const words = [0x46546c67, 2, out.length, text.length, 0x4e4f534a];
  words.forEach((w, i) => view.setUint32(i * 4, w, true));
  out.set(text, 20);
  view.setUint32(20 + text.length, binary, true);
  view.setUint32(24 + text.length, 0x004e4942, true);
  out.set(new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength), 28 + text.length);
  out.set(new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength), 28 + text.length + positions.byteLength);
  return out;
}

const xml = (s: string) =>
  // Control characters are not allowed in XML even when escaped.
  s.replace(/[\u0000-\u001f]/g, ' ').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** `id` is the venue's own, so saving it again names the same objects. */
export function mvrOf(name: string, id: string, objects: VenueObject[]): Uint8Array<ArrayBuffer> {
  const stem = id.replace(/[^0-9a-f]/gi, '').toLowerCase().padEnd(24, '0');
  const uuid = (n: number) =>
    `${stem.slice(0, 8)}-${stem.slice(8, 12)}-4${stem.slice(12, 15)}-8${stem.slice(15, 18)}-${stem.slice(18, 22)}${n.toString(16).padStart(8, '0')}`;
  const still = '{1,0,0}{0,1,0}{0,0,1}{0,0,0}';
  // The parts of one thing are one node with a shape each, so a screen is one screen to whoever opens it.
  const nodes: Array<{ first: VenueObject; files: number[] }> = [];
  const byThing = new Map<number, number>();
  objects.forEach((o, i) => {
    const at = o.of === undefined ? undefined : byThing.get(o.of);
    if (at !== undefined) return void nodes[at].files.push(i + 1);
    if (o.of !== undefined) byThing.set(o.of, nodes.length);
    nodes.push({ first: o, files: [i + 1] });
  });
  const sets = [...new Set(objects.flatMap((o) => (o.set ? [o.set] : [])))];
  const classOf = (set: string) => uuid(0xc0000000 + sets.indexOf(set));
  const classes = sets.length ? `    <AUXData>\n${sets.map((set) => `      <Class name="${xml(set)}" uuid="${classOf(set)}"/>`).join('\n')}\n    </AUXData>\n` : '';
  const scene = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<GeneralSceneDescription verMajor="1" verMinor="6" provider="Pixel Map Maker" providerVersion="2">
  <Scene>
${classes}    <Layers>
      <Layer name="${xml(name)}" uuid="${uuid(0)}">
        <ChildList>
${nodes
  .map(({ first, files }, i) => {
    // The order is the schema's: only a plain scene object may have them in any.
    const tag = first.kind ?? 'SceneObject';
    return `          <${tag} name="${xml(first.name)}" uuid="${uuid(i + 1)}">
            <Matrix>${still}</Matrix>${first.set ? `\n            <Classing>${classOf(first.set)}</Classing>` : ''}
            <Geometries>${files.map((n) => `<Geometry3D fileName="venue-${n}.glb"><Matrix>${still}</Matrix></Geometry3D>`).join('')}</Geometries>${
              tag === 'Projector' ? '\n            <Projections/>' : ''
            }${tag === 'SceneObject' ? '' : '\n            <FixtureID></FixtureID>'}
          </${tag}>`;
  })
  .join('\n')}
        </ChildList>
      </Layer>
    </Layers>
  </Scene>
</GeneralSceneDescription>
`;
  return zip([
    { name: 'GeneralSceneDescription.xml', text: scene },
    ...objects.map((o, i) => ({ name: `venue-${i + 1}.glb`, bytes: glb(o) })),
  ]);
}
