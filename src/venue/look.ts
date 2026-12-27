/**
 * How a venue looks in every app that draws one: solid walls that thin out only
 * where they stand between the eye and what is looked at, a cut through the
 * building, its layers, and daylight with soft shadows on a floor.
 *
 * It dresses what `draw.ts` drew and leaves the drawing as it was: what is
 * added is marked `userData.venueGhost`, which nothing that reads the geometry
 * back should count.
 */
import * as THREE from 'three';

/** How much is left of a wall that is in the way. */
const FAINT = 0.13;
/** A wall in the way keeps its foot, so the shape of the room is still on the floor. */
const FOOT_M = 0.25;

export type CutFrom = 'top' | 'front' | 'side';
/** The building is cut away above, in front of, or to the right of `at` metres. */
export interface Cut {
  from: CutFrom;
  at: number;
}

export interface VenueLook {
  /** Call before each drawing, with where it is seen from and the middle of what is looked at. */
  see: (camera: THREE.Camera, target: THREE.Vector3) => void;
  cut: (to: Cut | null) => void;
  /** 0 to 1: what is left of a wall that is in the way. 1 leaves every wall solid. */
  faint: (n: number) => void;
  /** Whether a point of the building can be seen: not cut away, nor thinned out. */
  shown: (point: THREE.Vector3) => boolean;
  /** It was put somewhere else since it was dressed. */
  moved: () => void;
  /** Take off what was added. The drawing itself is whoever's drew it. */
  dispose: () => void;
}

const CUT_WAY: Record<CutFrom, [number, number, number]> = { top: [0, 1, 0], front: [0, 0, 1], side: [1, 0, 0] };

// How much of a point is seen, the same sum in the shader and in `shown`.
const SEEN = /* glsl */ `
uniform vec3 venueEye; uniform vec3 venueTarget; uniform vec4 venueCut; uniform float venueFaint; uniform float venueFloor;
varying vec3 vVenueAt;
float venueSeen() {
  vec3 way = venueEye - venueTarget;
  float far = max(length(way), 0.001);
  float nearer = dot(vVenueAt - venueTarget, way / far);
  float inWay = smoothstep(0.08 * far, 0.2 * far, nearer) * smoothstep(${FOOT_M.toFixed(2)}, ${(FOOT_M * 2).toFixed(2)}, vVenueAt.y - venueFloor);
  return mix(1.0, venueFaint, inWay);
}`;

/** Every part of the building. What a job stands in it is not a wall to be seen through, nor cut. */
function throughBuilding(o: THREE.Object3D, each: (o: THREE.Object3D) => void) {
  if (o.userData.venueKit) return;
  each(o);
  for (const c of [...o.children]) throughBuilding(c, each);
}

/** Dress what was drawn. It must already be where it stands. */
export function dressVenue(drawn: THREE.Object3D): VenueLook {
  drawn.updateMatrixWorld(true);
  const uniforms = {
    venueEye: { value: new THREE.Vector3(0, 0, 1e6) },
    venueTarget: { value: new THREE.Vector3() },
    /** Which way it is cut, then how far along: nothing is cut at the far end of nowhere. */
    venueCut: { value: new THREE.Vector4(0, 1, 0, 1e9) },
    venueFaint: { value: FAINT },
    venueFloor: { value: 0 },
  };
  const settle = () => {
    const bounds = new THREE.Box3().setFromObject(drawn);
    if (!bounds.isEmpty()) uniforms.venueFloor.value = bounds.min.y;
  };
  settle();

  /** `part` is which points this material draws: the ones seen whole, the thinned ones, or all of them. */
  const patch = (material: THREE.Material, part: 'whole' | 'thinned' | 'all') => {
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vVenueAt;')
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          vec4 venueAt = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            venueAt = instanceMatrix * venueAt;
          #endif
          vVenueAt = (modelMatrix * venueAt).xyz;`
        );
      const keep = { whole: 'if (seen < 0.999) discard;', thinned: 'if (seen >= 0.999) discard;', all: '' }[part];
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${SEEN}`)
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
          if (dot(vVenueAt, venueCut.xyz) > venueCut.w) discard;
          float seen = venueSeen();
          ${keep}`
        )
        .replace('#include <opaque_fragment>', `#include <opaque_fragment>${part === 'whole' ? '' : '\n gl_FragColor.a *= seen;'}`);
    };
    material.customProgramCacheKey = () => `venue-${part}`;
    material.needsUpdate = true;
  };

  const ghosts: THREE.Object3D[] = [];
  const mine: THREE.Material[] = [];
  const before: Array<[THREE.Mesh | THREE.LineSegments, THREE.Material | THREE.Material[]]> = [];
  const copies = new Map<string, THREE.Material>();
  /** A copy each, so the drawing's own materials stay as they were and a shared one is copied once. */
  const copyOf = (from: THREE.Material, part: 'whole' | 'thinned' | 'all') => {
    const key = `${from.uuid} ${part}`;
    let to = copies.get(key);
    if (!to) {
      to = from.clone();
      patch(to, part);
      if (part === 'thinned') Object.assign(to, { transparent: true, depthWrite: false });
      copies.set(key, to);
      mine.push(to);
    }
    return to;
  };
  const each = (m: THREE.Material | THREE.Material[], f: (one: THREE.Material) => THREE.Material) => (Array.isArray(m) ? m.map(f) : f(m));

  const parts: Array<THREE.Mesh | THREE.LineSegments> = [];
  throughBuilding(drawn, (o) => {
    if ((o as THREE.Mesh).isMesh || (o as THREE.LineSegments).isLineSegments) parts.push(o as THREE.Mesh);
  });
  for (const o of parts) {
    before.push([o, o.material]);
    const clear = [o.material].flat().some((m) => m.transparent);
    if (clear) {
      o.material = each(o.material, (m) => copyOf(m, 'all'));
      continue;
    }
    // Two drawings of a solid thing: what is not in the way, which hides what is behind it, and the rest, which does not.
    const ghost = o.clone(false) as THREE.Mesh;
    ghost.material = each(o.material, (m) => copyOf(m, 'thinned'));
    ghost.position.set(0, 0, 0);
    ghost.quaternion.identity();
    ghost.scale.set(1, 1, 1);
    ghost.updateMatrix();
    ghost.userData = { venueGhost: true };
    ghost.castShadow = ghost.receiveShadow = false;
    ghost.raycast = () => {};
    ghost.renderOrder = 1;
    o.material = each(o.material, (m) => copyOf(m, 'whole'));
    o.add(ghost);
    ghosts.push(ghost);
  }

  const { venueEye: eye, venueTarget: target, venueCut: plane, venueFaint: faint, venueFloor: floor } = uniforms;
  return {
    see(camera, at) {
      // With no perspective the eye is only a direction, so it is put as far off as the view is tall.
      if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
        const { top, bottom, zoom } = camera as THREE.OrthographicCamera;
        eye.value.set(0, 0, (top - bottom) / zoom).applyQuaternion(camera.quaternion).add(at);
      } else eye.value.setFromMatrixPosition(camera.matrixWorld);
      target.value.copy(at);
    },
    cut(to) {
      if (to) plane.value.set(...CUT_WAY[to.from], to.at);
      else plane.value.set(0, 1, 0, 1e9);
    },
    faint(n) {
      faint.value = THREE.MathUtils.clamp(n, 0, 1);
    },
    shown(p) {
      if (p.x * plane.value.x + p.y * plane.value.y + p.z * plane.value.z > plane.value.w) return false;
      const way = eye.value.clone().sub(target.value);
      const far = Math.max(way.length(), 0.001);
      const nearer = p.clone().sub(target.value).dot(way) / far;
      return faint.value > 0.5 || nearer < 0.14 * far || p.y - floor.value < FOOT_M * 1.5;
    },
    moved: settle,
    dispose() {
      for (const g of ghosts) {
        g.removeFromParent();
        (g as Partial<THREE.InstancedMesh>).dispose?.();
      }
      for (const [o, material] of before) o.material = material;
      for (const m of mine) m.dispose();
    },
  };
}

export interface LayerIn {
  name: string;
  objects: THREE.Object3D[];
}

function holdsKit(o: THREE.Object3D): boolean {
  let found = !!o.userData.venueKit;
  o.traverse((c) => (found ||= !!c.userData.venueKit));
  return found;
}

/** What can be taken off what was drawn: a plan's layers, or a model's named parts. */
export function layersIn(drawn: THREE.Object3D): LayerIn[] {
  const found = new Map<string, THREE.Object3D[]>();
  const add = (name: string, o: THREE.Object3D) => {
    const has = found.get(name);
    if (has) has.push(o);
    else found.set(name, [o]);
  };
  const kit: THREE.Object3D[] = [];
  drawn.traverse((o) => {
    if (typeof o.userData.venueLayer === 'string') add(o.userData.venueLayer, o);
    if (typeof o.userData.venueKit === 'string') kit.push(o);
  });
  if (!found.size) {
    // A model's parts are the first place its tree divides.
    const real = (o: THREE.Object3D) => o.children.filter((c) => !c.userData.venueGhost && !holdsKit(c));
    let at = drawn;
    while (real(at).length === 1) at = real(at)[0];
    for (const o of real(at)) if (o.name) add(o.name.replace(/[_ .-]*\d+$/, '').replace(/_/g, ' ') || o.name, o);
  }
  for (const o of kit) add(o.userData.venueKit as string, o);
  return found.size > 1 && found.size <= 60 ? [...found].map(([name, objects]) => ({ name, objects })) : [];
}

export interface Daylight {
  group: THREE.Group;
  /** Light and floor for all that is in this box. */
  fit: (box: THREE.Box3) => void;
  dispose: () => void;
}

/** Light from the sky and a sun over the audience's shoulder that casts soft shadows, and a floor for them to fall on. */
export function daylight({ floor, shadow = 0.28 }: { floor?: string; shadow?: number } = {}): Daylight {
  const group = new THREE.Group();
  group.userData.venueGhost = true;
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 4;
  group.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 2), sun, sun.target);

  const disc = new THREE.CircleGeometry(1, 64).rotateX(-Math.PI / 2);
  const under = new THREE.Mesh(disc, new THREE.ShadowMaterial({ opacity: shadow, depthWrite: false }));
  under.receiveShadow = true;
  under.raycast = () => {};
  group.add(under);
  let ground: THREE.Mesh | undefined;
  if (floor) {
    // Strong in the middle and gone at the edge, so the floor has no end to be seen.
    const material = new THREE.MeshBasicMaterial({ color: floor, transparent: true, depthWrite: false });
    material.onBeforeCompile = (s) => {
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vOut;').replace('#include <project_vertex>', '#include <project_vertex>\nvOut = position.xz;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vOut;')
        .replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a *= 1.0 - smoothstep(0.35, 1.0, length(vOut));');
    };
    material.customProgramCacheKey = () => 'venue-ground';
    ground = new THREE.Mesh(disc, material);
    ground.renderOrder = -2;
    under.renderOrder = -1;
    ground.raycast = () => {};
    group.add(ground);
  }
  return {
    group,
    fit(box) {
      if (box.isEmpty()) return;
      const middle = box.getCenter(new THREE.Vector3());
      const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1);
      sun.target.position.copy(middle);
      sun.position.set(-0.35, 1, 0.6).normalize().multiplyScalar(r * 2).add(middle);
      Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: r * 0.5, far: r * 3.5 });
      sun.shadow.camera.updateProjectionMatrix();
      sun.shadow.normalBias = r * 0.002;
      sun.shadow.bias = -0.0008;
      for (const [m, below] of [[under, 0.004], [ground, 0.008]] as const) {
        if (!m) continue;
        m.scale.setScalar(r * 2.6);
        m.position.set(middle.x, box.min.y - below, middle.z);
      }
    },
    dispose() {
      group.removeFromParent();
      sun.dispose();
      disc.dispose();
      (under.material as THREE.Material).dispose();
      (ground?.material as THREE.Material | undefined)?.dispose();
    },
  };
}

/** Which of what was drawn throws a shadow. A model's roof would put its whole inside in the dark, so only a plan's walls do. */
export function castShadows(drawn: THREE.Object3D, kind: 'plan' | 'model') {
  throughBuilding(drawn, (o) => {
    if (!(o as THREE.Mesh).isMesh || o.userData.venueGhost) return;
    o.castShadow = kind === 'plan';
    // A plan's walls have no thickness, so each would shade itself in stripes.
    o.receiveShadow = kind === 'model' || o.userData.eachGroup === 'Platform';
  });
}
