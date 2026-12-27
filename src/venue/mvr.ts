/**
 * A venue as an MVR scene, which lighting and previs software reads.
 *
 * Every solid thing goes in as a scene object with its own GLB, already in its
 * place, so nothing depends on how a reader treats a matrix. Lines on the floor
 * have no surface, so they cannot go.
 */
import * as THREE from 'three';
import { zip } from './zip';

export interface VenueObject {
  name: string;
  /** Stage metres. */
  positions: Float32Array;
  indices: Uint32Array;
  colour: [number, number, number];
}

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
    out.push({ name, positions: new Float32Array(positions), indices, colour: c ? [c.r, c.g, c.b] : [0.5, 0.5, 0.5] });
  };

  drawn.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || o.userData.venueGhost || !mesh.geometry.getAttribute('position')) return;
    const { geometry } = mesh;
    const total = geometry.index?.count ?? geometry.getAttribute('position').count;
    const each = mesh.userData.eachGroup as string | undefined;
    if (each) {
      geometry.groups.forEach((g, i) => add(`${each} ${i + 1}`, mesh, mesh.matrixWorld, g.start, g.count));
      return;
    }
    const copies = mesh as THREE.InstancedMesh;
    if (!copies.isInstancedMesh) return add(mesh.name || 'Venue', mesh, mesh.matrixWorld, 0, total);
    const from = out.length;
    for (let i = 0; i < copies.count; i++) {
      copies.getMatrixAt(i, place);
      add(mesh.name || 'Venue', mesh, place.premultiply(mesh.matrixWorld), 0, total);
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
  const scene = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<GeneralSceneDescription verMajor="1" verMinor="6" provider="Pixel Map Maker" providerVersion="1">
  <Scene>
    <Layers>
      <Layer name="${xml(name)}" uuid="${uuid(0)}">
        <ChildList>
${objects
  .map(
    (o, i) => `          <SceneObject name="${xml(o.name)}" uuid="${uuid(i + 1)}">
            <Matrix>${still}</Matrix>
            <Geometries><Geometry3D fileName="venue-${i + 1}.glb"><Matrix>${still}</Matrix></Geometry3D></Geometries>
          </SceneObject>`
  )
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
