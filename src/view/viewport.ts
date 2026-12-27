import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { ProjectorAnalysis, Sample, SceneAnalysis } from '../core/analysis';
import { TriMesh, meshOf, rayMesh } from '../core/mesh';
import { Item, Measure, Model, Plot, Projector, aspectOf, measureLengths, plotHeight } from '../core/types';
import { fmtLen } from '../core/units';
import { DEG, Vec3 } from '../core/vec';
import type { Store } from '../state/store';
import { venueOf } from './venues';
import { getAsset, loadMesh, parsedMesh, restoreAsset } from './assets';
import { castShadows, dressVenue, type Cut, type CutFrom, type VenueLook } from '../venue/look';
import { boxModel, personModel, projectorModel, screenModel } from './models';
import { RotateGizmo } from './rotate-gizmo';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export type ViewName = '3d' | 'top' | 'front' | 'side';
export type GizmoMode = 'translate' | 'rotate';

interface Entry {
  group: THREE.Group;
  key: string;
  outline: THREE.LineSegments;
  label: THREE.Sprite | null;
  /** How a venue is seen into. Taken off before its group is thrown away. */
  look?: VenueLook;
  /** Where it stood when its look was last told. */
  stood?: string;
}

const SELECT_COLOR = 0xffd166;
const MEASURE_COLOR = 0xffd166;
const LABEL_SIZE = 0.024;

/** Stands in for an imported mesh when picking: tests the click against the same triangle tree the light maths uses. */
class MeshPick extends THREE.Object3D {
  constructor(private mesh: TriMesh, private shown: (p: THREE.Vector3) => boolean = () => true) { super(); }
  override raycast(raycaster: THREE.Raycaster, intersects: THREE.Intersection[]) {
    const inv = new THREE.Matrix4().copy(this.matrixWorld).invert();
    const o = raycaster.ray.origin.clone().applyMatrix4(inv);
    const far = raycaster.ray.origin.clone().add(raycaster.ray.direction).applyMatrix4(inv);
    const d = far.sub(o);
    const hit = rayMesh(this.mesh, o, d);
    if (!hit) return;
    const point = o.addScaledVector(d, hit.t).applyMatrix4(this.matrixWorld);
    const distance = raycaster.ray.origin.distanceTo(point);
    if (distance < raycaster.near || distance > raycaster.far) return;
    // A wall that has been cut away or thinned out is not what was pointed at.
    if (!this.shown(point)) return;
    intersects.push({ distance, point, object: this });
  }
}

interface SplatEntry { assetId: string; holder: THREE.Group; viewer: any | null; url: string | null; dead: boolean }

/** The 3D view: draws the layout, the beams and handles picking / dragging. */
export class Viewport {
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private persp = new THREE.PerspectiveCamera(45, 1, 0.05, 4000);
  private ortho = new THREE.OrthographicCamera(-10, 10, 10, -10, -500, 1000);
  private camera: THREE.Camera = this.persp;
  private orbit: OrbitControls;
  private gizmo: TransformControls;
  private rotator: RotateGizmo;
  private entries = new Map<string, Entry>();
  private items = new THREE.Group();
  private beams = new THREE.Group();
  private markers = new THREE.Group();
  private gridGroup = new THREE.Group();
  private gridUnits = '';
  private sun = new THREE.DirectionalLight(0xfff4e6, 2.1);
  private sky = new THREE.HemisphereLight(0xdfe8ff, 0x23262d, 0.9);
  private shadowFloor!: THREE.Mesh;
  private lightKey = '';
  private textures = new Map<string, THREE.Texture>();
  /** Videos loaded for this session, by projector id. Not saved with the layout. */
  private videos = new Map<string, { el: HTMLVideoElement; url: string; canvas: HTMLCanvasElement; tex: THREE.CanvasTexture; name: string }>();
  private plotTextures = new Map<string, THREE.Texture>();
  /** Gaussian splats, by item id. They live outside the item entries so resizing one does not reload it. */
  private splats = new Map<string, SplatEntry>();
  private splatLayer = new THREE.Group();
  private loadingAssets = new Set<string>();
  /** Called when an imported model finishes loading (the light maths needs running again) or fails. */
  onAsset: ((error?: string) => void) | null = null;
  private analysis: SceneAnalysis | null = null;
  private needsRender = true;
  private dragging = false;
  private pickRequest: { plotId?: string; excludeId?: string; snap?: boolean; mark?: boolean; resolve: (p: Vec3 | null) => void } | null = null;
  view: ViewName = '3d';
  mode: GizmoMode = 'translate';
  showBeams = true;
  showLabels = true;
  /** The venues are cut away above, in front of or to the right of a line. Only for looking: never saved. */
  private cutAt: Cut | null = null;
  /** Called for a right-click or long press: the item under the pointer (or null) and where. */
  onContext: ((id: string | null, x: number, y: number) => void) | null = null;

  constructor(private container: HTMLElement, private store: Store) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x14161a);
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.touchAction = 'none';

    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Soft studio reflections so metal (truss, lens, trim) reads as metal.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.45;
    pmrem.dispose();

    this.scene.add(this.sky);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.radius = 3;
    this.scene.add(this.sun, this.sun.target);
    this.scene.add(this.gridGroup, this.items, this.splatLayer, this.beams, this.markers);

    // Floor: lighter under the work area, fading into the background so there is no hard horizon.
    const fc = document.createElement('canvas');
    fc.width = fc.height = 512;
    const fx = fc.getContext('2d')!;
    const grad = fx.createRadialGradient(256, 256, 0, 256, 256, 256);
    grad.addColorStop(0, '#272b33');
    grad.addColorStop(0.25, '#20232a');
    grad.addColorStop(1, '#14161a');
    fx.fillStyle = grad;
    fx.fillRect(0, 0, 512, 512);
    const floorTex = new THREE.CanvasTexture(fc);
    floorTex.colorSpace = THREE.SRGBColorSpace;
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(160, 96).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: floorTex }),
    );
    floor.position.y = -0.002;
    const beyond = new THREE.Mesh(
      new THREE.RingGeometry(159.5, 3000, 96).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x14161a }),
    );
    beyond.position.y = -0.002;
    this.scene.add(floor, beyond);
    // Shadows are drawn on their own layer so they also fall across plots and the grid.
    this.shadowFloor = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.ShadowMaterial({ opacity: 0.42, depthWrite: false }),
    );
    this.shadowFloor.position.y = 0.004;
    this.shadowFloor.receiveShadow = true;
    this.scene.add(this.shadowFloor);
    this.scene.add(this.floorText('AUDIENCE', 9), this.floorText('UPSTAGE', -9));

    this.orbit = new OrbitControls(this.persp, this.renderer.domElement);
    this.orbit.enableDamping = false;
    this.orbit.addEventListener('change', () => this.requestRender());

    this.gizmo = new TransformControls(this.persp, this.renderer.domElement);
    this.gizmo.setSize(0.9);
    this.gizmo.setSpace('local');
    this.gizmo.addEventListener('change', () => this.requestRender());
    this.gizmo.addEventListener('dragging-changed', (e) => {
      this.dragging = !!(e as any).value;
      this.orbit.enabled = !this.dragging;
      if (!this.dragging) this.store.commit();
    });
    this.gizmo.addEventListener('objectChange', () => this.readBackGizmo());
    this.scene.add(this.gizmo.getHelper());

    // Registered before picking so a ring takes the pointer first.
    this.rotator = new RotateGizmo(this.renderer.domElement, container, {
      onStart: () => { this.dragging = true; },
      onChange: (id, patch) => this.store.patch(id, patch, false),
      onEnd: () => {
        this.store.commit();
        // Let the click that ends the drag pass before selection clicks count again.
        setTimeout(() => { this.dragging = false; }, 0);
      },
      requestRender: () => this.requestRender(),
    });
    this.scene.add(this.rotator.group);

    this.setupPicking();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.setView('3d');
    const loop = () => {
      this.tickVideos();
      if (this.splats.size) this.needsRender = true; // splats sort and stream in on their own clock
      if (this.needsRender) {
        this.needsRender = false;
        this.scaleLabels();
        for (const e of this.entries.values()) e.look?.see(this.camera, this.orbit.target);
        this.rotator.update(this.camera, this.container.clientHeight);
        this.renderer.render(this.scene, this.camera);
      }
      requestAnimationFrame(loop);
    };
    loop();
  }

  /** Keep name labels the same size on screen in both camera types. */
  private scaleLabels() {
    // Perspective sprites ignore distance (sizeAttenuation off); orthographic ones need sizing in world units.
    const k = this.camera === this.ortho
      ? ((this.ortho.top - this.ortho.bottom) / this.ortho.zoom) / (2 * Math.tan((this.persp.fov * DEG) / 2))
      : 1;
    for (const e of this.entries.values()) {
      if (!e.label) continue;
      const aspect = e.label.userData.aspect as number;
      e.label.scale.set(aspect * LABEL_SIZE * k, LABEL_SIZE * k, 1);
    }
  }

  requestRender() {
    this.needsRender = true;
  }

  // ───────────────────────── cameras ─────────────────────────

  private resize() {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h);
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    const half = 9;
    this.ortho.left = (-half * w) / h;
    this.ortho.right = (half * w) / h;
    this.ortho.top = half;
    this.ortho.bottom = -half;
    this.ortho.updateProjectionMatrix();
    this.requestRender();
  }

  setView(view: ViewName) {
    this.view = view;
    // Cast shadows would clutter the flat plan and elevation views.
    this.shadowFloor.visible = view === '3d';
    const { centre, radius } = this.sceneBounds();
    const cam = view === '3d' ? this.persp : this.ortho;
    this.camera = cam;
    this.orbit.object = cam;
    this.gizmo.camera = cam;
    cam.up.set(0, 1, 0);
    if (view === '3d') {
      const d = radius * 1.9;
      this.persp.position.set(centre.x + d * 0.55, 1.6 + d * 0.42, centre.z + d * 0.72);
      this.orbit.target.set(centre.x, 1.6, centre.z);
      this.orbit.enableRotate = true;
      this.orbit.maxPolarAngle = Math.PI / 2 - 0.01;
      this.orbit.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
      this.orbit.touches.ONE = THREE.TOUCH.ROTATE;
    } else {
      this.ortho.zoom = 9 / (radius * 1.15);
      if (view === 'top') {
        this.ortho.up.set(0, 0, -1);
        this.ortho.position.set(centre.x, 100, centre.z);
        this.orbit.target.set(centre.x, 0, centre.z);
      } else if (view === 'front') {
        this.ortho.position.set(centre.x, 3, 100);
        this.orbit.target.set(centre.x, 3, 0);
      } else {
        this.ortho.position.set(100, 3, centre.z);
        this.orbit.target.set(0, 3, centre.z);
      }
      this.ortho.updateProjectionMatrix();
      this.orbit.enableRotate = false;
      this.orbit.maxPolarAngle = Math.PI;
      this.orbit.mouseButtons.LEFT = THREE.MOUSE.PAN;
      this.orbit.touches.ONE = THREE.TOUCH.PAN;
    }
    cam.lookAt(this.orbit.target);
    this.orbit.update();
    if (view !== '3d') {
      // OrbitControls nudges a straight-down camera off the pole; put it back exactly.
      cam.lookAt(this.orbit.target);
    }
    this.requestRender();
  }

  /** Stand at a point and look at another (audience sightline). */
  lookFrom(eye: Vec3, target: Vec3) {
    this.setView('3d');
    this.persp.position.set(eye.x, eye.y, eye.z);
    this.orbit.target.set(target.x, target.y, target.z);
    this.orbit.update();
    this.requestRender();
  }

  /** Centre and radius of everything except plots, for framing the cameras. */
  private sceneBounds(): { centre: THREE.Vector3; radius: number } {
    const box = new THREE.Box3();
    for (const i of this.store.scene.items) {
      if (i.type === 'plot' || !i.visible) continue;
      if (i.type === 'measure') {
        box.expandByPoint(new THREE.Vector3(i.position.x, i.position.y, i.position.z));
        box.expandByPoint(new THREE.Vector3(i.position.x + i.delta.x, i.position.y + i.delta.y, i.position.z + i.delta.z));
        continue;
      }
      if (i.type === 'model' && i.kind === 'splat') continue; // extent unknown
      const r = i.type === 'screen' ? Math.max(i.width / 2, i.height) : i.type === 'box' ? Math.max(i.width, i.depth) / 2
        : i.type === 'model' ? Math.min(60, (Math.max(i.size.x, i.size.y, i.size.z) * i.scale) / 2) : 0.5;
      box.expandByPoint(new THREE.Vector3(i.position.x - r, 0, i.position.z - r));
      box.expandByPoint(new THREE.Vector3(i.position.x + r, i.position.y + r, i.position.z + r));
    }
    if (box.isEmpty()) return { centre: new THREE.Vector3(), radius: 8 };
    const centre = box.getCenter(new THREE.Vector3());
    centre.y = 0;
    return { centre, radius: Math.max(4, box.getSize(new THREE.Vector3()).length() / 2) };
  }

  // ───────────────────────── items ─────────────────────────

  /** Bring the 3D objects in line with the store. */
  sync() {
    const scene = this.store.scene;
    if (this.gridUnits !== scene.units) this.buildGrid(scene.units);
    const ids = new Set(scene.items.map((i) => i.id));
    for (const [id, e] of this.entries) {
      if (!ids.has(id)) {
        this.items.remove(e.group);
        e.look?.dispose();
        disposeTree(e.group);
        this.entries.delete(id);
      }
    }
    this.syncSplats();
    // With ambient light being simulated, light the model to suggest it: dim for a dark room, bright for daylight.
    const amb = scene.ambientLux;
    const mood = amb === undefined ? 1 : Math.min(1.3, Math.max(0.22, 0.22 + 0.26 * Math.log10(amb + 1)));
    this.sun.intensity = 2.1 * mood;
    this.sky.intensity = 0.9 * mood;
    this.scene.environmentIntensity = 0.45 * mood;
    for (const it of scene.items) {
      const { position: _p, yaw: _y, pitch: _pi, roll: _r, visible: _v, ...shape } = it as any;
      if (it.type === 'plot') delete shape.image; // keyed by id below; far too long to compare
      const key = JSON.stringify(shape) + (it.type === 'plot' ? it.image.length : it.type === 'measure' ? scene.units : it.type === 'model' && parsedMesh(it.assetId) ? 'ready' : '');
      let e = this.entries.get(it.id);
      if (!e || e.key !== key) {
        if (e) {
          if (this.gizmo.object === e.group) this.gizmo.detach();
          this.items.remove(e.group);
          e.look?.dispose();
          disposeTree(e.group);
        }
        e = this.build(it, key);
        this.entries.set(it.id, e);
        this.items.add(e.group);
      }
      e.group.position.set(it.position.x, it.position.y, it.position.z);
      e.group.rotation.set(it.pitch * DEG, it.yaw * DEG, it.roll * DEG, 'YXZ');
      e.group.visible = it.visible;
      const stands = [it.position.x, it.position.y, it.position.z, it.yaw, it.pitch, it.roll].join();
      if (e.look && e.stood !== stands) { e.stood = stands; e.look.moved(); }
      e.outline.visible = this.store.isSelected(it.id);
      // A measurement's label is the measurement, so it stays on when name labels are hidden.
      if (e.label) e.label.visible = this.showLabels || it.type === 'measure';
    }
    const sel = this.store.selected;
    const selEntry = sel && sel.visible && !(sel.type === 'plot' && sel.locked) && !this.pickRequest ? this.entries.get(sel.id) : null;
    // Move uses the arrow handles; Rotate uses the pan / tilt / roll rings.
    if (selEntry && this.mode === 'translate') {
      if (this.gizmo.object !== selEntry.group) this.gizmo.attach(selEntry.group);
    } else if (this.gizmo.object) this.gizmo.detach();
    this.rotator.enabled = this.mode === 'rotate';
    this.rotator.attach(selEntry && sel && sel.type !== 'measure' && this.mode === 'rotate' ? sel : null, sel?.type === 'person' ? ['yaw'] : ['yaw', 'pitch', 'roll']);
    this.fitLight();
    this.requestRender();
  }

  /** Aim the key light and its shadow area at the layout. */
  private fitLight() {
    const { centre, radius } = this.sceneBounds();
    const r = Math.min(Math.ceil(radius * 1.25 + 2), 60);
    const key = `${centre.x.toFixed(0)}|${centre.z.toFixed(0)}|${r}`;
    if (key === this.lightKey) return;
    this.lightKey = key;
    const cx = Math.round(centre.x), cz = Math.round(centre.z);
    this.sun.target.position.set(cx, 0, cz);
    this.sun.position.set(cx + r * 0.45, r * 1.25, cz + r * 0.7);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -r;
    cam.right = cam.top = r;
    cam.near = 0.5;
    cam.far = r * 3.2;
    cam.updateProjectionMatrix();
    this.shadowFloor.scale.set(r * 2.6, 1, r * 2.6);
    this.shadowFloor.position.set(cx, 0.004, cz);
  }

  setMode(mode: GizmoMode) {
    this.mode = mode;
    this.sync();
  }

  private readBackGizmo() {
    const obj = this.gizmo.object;
    if (!obj) return;
    const id = obj.userData.id as string;
    this.store.patch(
      id,
      // The arrows only move things; turning is done with the rings.
      { position: { x: round(obj.position.x), y: round(obj.position.y), z: round(obj.position.z) } },
      false,
    );
  }

  private build(it: Item, key: string): Entry {
    const g = new THREE.Group();
    g.userData.id = it.id;
    g.rotation.order = 'YXZ';
    let labelY = 0.3;
    let look: VenueLook | undefined;
    switch (it.type) {
      case 'projector': {
        const m = projectorModel(it);
        g.add(...m.objects);
        labelY = m.labelY;
        break;
      }
      case 'model': {
        const m = this.importedModel(it);
        g.add(...m.objects);
        labelY = m.labelY;
        look = m.look;
        break;
      }
      case 'screen': {
        const m = screenModel(it);
        g.add(...m.objects);
        labelY = m.labelY;
        break;
      }
      case 'box': {
        const m = boxModel(it);
        g.add(...m.objects);
        labelY = m.labelY;
        break;
      }
      case 'person': {
        const m = personModel(it);
        g.add(...m.objects);
        labelY = m.labelY;
        break;
      }
      case 'measure': {
        g.add(...this.measureModel(it));
        break;
      }
      case 'plot': {
        const h = plotHeight(it);
        const mesh = new THREE.Mesh(
          new THREE.PlaneGeometry(it.width, h).rotateX(-Math.PI / 2),
          new THREE.MeshBasicMaterial({
            map: this.plotTexture(it), transparent: true, opacity: it.opacity, side: THREE.DoubleSide, depthWrite: false,
          }),
        );
        mesh.renderOrder = -1;
        mesh.userData.locked = it.locked;
        g.add(mesh);
        break;
      }
    }
    // Selection outline around the un-rotated bounds.
    const box = new THREE.Box3().setFromObject(g);
    const size = box.getSize(new THREE.Vector3()).addScalar(0.04);
    const centre = box.getCenter(new THREE.Vector3());
    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, Math.max(size.y, 0.02), size.z).translate(centre.x, centre.y, centre.z)),
      new THREE.LineBasicMaterial({ color: SELECT_COLOR, depthTest: false }),
    );
    outline.renderOrder = 10;
    outline.userData.noPick = true;
    g.add(outline);
    let label: THREE.Sprite | null = null;
    if (it.type === 'measure') {
      const text = fmtLen(measureLengths(it).length, this.store.scene.units);
      label = this.textSprite(/^Measurement( \d+)?$/.test(it.name) ? text : `${it.name}: ${text}`, true);
      label.position.set(it.delta.x / 2, it.delta.y / 2, it.delta.z / 2);
      g.add(label);
    } else if (it.type !== 'plot') {
      label = this.textSprite(it.name);
      label.position.set(0, labelY, 0);
      label.userData.noPick = true;
      g.add(label);
    }
    return { group: g, key, outline, label, look };
  }

  /** An imported mesh, or a stand-in box while it loads (or if its file is missing). */
  private importedModel(it: Model): { objects: THREE.Object3D[]; labelY: number; look?: VenueLook } {
    let look: VenueLook | undefined;
    const inner = new THREE.Group();
    inner.scale.setScalar(it.scale);
    const top = it.size.y * it.scale;
    if (it.kind === 'splat') {
      // The splat itself is drawn by its own viewer; this is a handle to click and drag.
      const handle = new THREE.Mesh(new THREE.OctahedronGeometry(0.12), new THREE.MeshBasicMaterial({ color: 0x9b5de5, wireframe: true }));
      handle.position.y = 0.12;
      return { objects: [handle], labelY: 0.5 };
    }
    const ready = parsedMesh(it.assetId);
    const mesh = ready ? meshOf(it.assetId, it.zUp) : null;
    if (ready && mesh) {
      const orient = new THREE.Group();
      orient.position.set(mesh.offset.x, mesh.offset.y, mesh.offset.z);
      if (it.zUp) orient.rotation.x = -Math.PI / 2;
      const copy = ready.root.clone();
      copy.traverse((o) => { o.raycast = () => {}; });
      orient.add(copy);
      inner.add(orient);
      const asset = getAsset(it.assetId);
      if (asset?.format === 'venue') {
        castShadows(copy, venueOf(asset.bytes).geometry.kind);
        look = dressVenue(copy);
        look.cut(this.cutAt);
      }
      if (ready.triangles) inner.add(new MeshPick(mesh, look?.shown));
    } else {
      const s = it.size;
      const box = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(s.x, s.y, s.z).translate(0, s.y / 2, 0)),
        new THREE.LineDashedMaterial({ color: 0x8a93a6, dashSize: 0.2 / it.scale, gapSize: 0.12 / it.scale }),
      );
      box.computeLineDistances();
      inner.add(box);
      this.loadAsset(it.assetId);
    }
    return { objects: [inner], labelY: top + 0.3, look };
  }

  get venueCut(): Cut | null { return this.cutAt; }

  /** Cut the venues away to see in. */
  cutVenue(to: Cut | null) {
    this.cutAt = to;
    for (const e of this.entries.values()) e.look?.cut(to);
    this.requestRender();
  }

  /** How far one venue reaches the way it is cut. */
  venueReach(id: string, from: CutFrom): [number, number] | null {
    const e = this.entries.get(id);
    if (!e?.look) return null;
    e.group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(e.group.children[0]);
    const axis = ({ top: 'y', front: 'z', side: 'x' } as const)[from];
    return box.isEmpty() ? null : [box.min[axis], box.max[axis]];
  }

  private loadAsset(assetId: string) {
    if (this.loadingAssets.has(assetId)) return;
    this.loadingAssets.add(assetId);
    loadMesh(assetId).then(
      () => this.onAsset?.(),
      (e) => this.onAsset?.(e instanceof Error ? e.message : 'That model could not be read.'),
    );
  }

  /** Create, move and remove splat viewers to match the layout. */
  private syncSplats() {
    const wanted = new Map<string, Model>();
    for (const it of this.store.scene.items) if (it.type === 'model' && it.kind === 'splat') wanted.set(it.id, it);
    for (const [id, s] of this.splats) {
      if (wanted.get(id)?.assetId === s.assetId) continue;
      s.dead = true;
      this.splatLayer.remove(s.holder);
      if (s.url) URL.revokeObjectURL(s.url);
      void s.viewer?.dispose?.().catch?.(() => {});
      this.splats.delete(id);
    }
    for (const [id, it] of wanted) {
      let s = this.splats.get(id);
      if (!s) {
        s = { assetId: it.assetId, holder: new THREE.Group(), viewer: null, url: null, dead: false };
        s.holder.rotation.order = 'YXZ';
        this.splats.set(id, s);
        this.splatLayer.add(s.holder);
        void this.startSplat(s);
      }
      s.holder.position.set(it.position.x, it.position.y, it.position.z);
      s.holder.rotation.set(it.pitch * DEG, it.yaw * DEG, it.roll * DEG, 'YXZ');
      s.holder.scale.setScalar(it.scale);
      s.holder.visible = it.visible;
      if (s.viewer) s.viewer.rotation.x = it.zUp ? -Math.PI / 2 : 0;
    }
  }

  private async startSplat(s: SplatEntry) {
    try {
      const asset = getAsset(s.assetId) ?? (await restoreAsset(s.assetId));
      if (!asset) throw new Error('The file for this splat is not on this device.');
      const GS = await import('@mkkellogg/gaussian-splats-3d');
      if (s.dead) return;
      const viewer = new GS.DropInViewer({
        gpuAcceleratedSort: false, sharedMemoryForWorkers: false, dynamicScene: true,
        sphericalHarmonicsDegree: 0, logLevel: GS.LogLevel?.None ?? 0,
        sceneRevealMode: GS.SceneRevealMode?.Instant ?? 2,
      });
      const format = asset.format === 'splat' ? GS.SceneFormat.Splat : asset.format === 'ksplat' ? GS.SceneFormat.KSplat
        : asset.format === 'spz' ? GS.SceneFormat.Spz : GS.SceneFormat.Ply;
      // The library sizes splats for an orthographic camera whose frustum is measured in pixels.
      // Ours is measured in metres, so give it pixels per metre instead of the bare zoom.
      const inner = viewer.viewer;
      const update = inner.updateSplatMesh;
      inner.updateSplatMesh = (...args: unknown[]) => {
        update.apply(inner, args);
        const u = inner.splatMesh?.material?.uniforms;
        if (u?.orthoZoom && this.camera === this.ortho) {
          u.orthoZoom.value = (this.ortho.zoom * this.container.clientHeight) / (this.ortho.top - this.ortho.bottom);
          inner.splatMesh.material.uniformsNeedUpdate = true;
        }
      };
      s.url = URL.createObjectURL(new Blob([asset.bytes]));
      s.viewer = viewer;
      s.holder.add(viewer);
      await viewer.addSplatScene(s.url, { format, showLoadingUI: false, progressiveLoad: false, splatAlphaRemovalThreshold: 5 });
      if (s.dead) { void viewer.dispose?.(); return; }
      this.sync();
      this.onAsset?.();
    } catch (e) {
      console.error(e);
      this.onAsset?.(e instanceof Error && /not on this device/.test(e.message) ? e.message : 'That splat could not be shown in this browser.');
    }
  }

  /** Dimension line: drawn on top of everything so it reads from any angle. */
  private measureModel(m: Measure): THREE.Object3D[] {
    const b = new THREE.Vector3(m.delta.x, m.delta.y, m.delta.z);
    const len = b.length();
    const top = { depthTest: false, transparent: true } as const;
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), b]),
      new THREE.LineBasicMaterial({ color: MEASURE_COLOR, ...top }),
    );
    line.renderOrder = 35;
    line.userData.noPick = true;
    const out: THREE.Object3D[] = [line];
    for (const p of [new THREE.Vector3(), b]) {
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 10), new THREE.MeshBasicMaterial({ color: MEASURE_COLOR, ...top }));
      cap.position.copy(p);
      cap.renderOrder = 35;
      out.push(cap);
    }
    if (len > 1e-6) {
      // Invisible sleeve so the thin line is easy to click.
      const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, len, 8), new THREE.MeshBasicMaterial({ visible: false }));
      sleeve.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().normalize());
      sleeve.position.copy(b).multiplyScalar(0.5);
      out.push(sleeve);
    }
    return out;
  }

  /** Corners and reference points of every visible item, for snapping clicks. */
  private snapPoints(skip?: string): THREE.Vector3[] {
    const out: THREE.Vector3[] = [];
    for (const it of this.store.scene.items) {
      const e = this.entries.get(it.id);
      if (!e || !it.visible || it.id === skip) continue;
      const local: [number, number, number][] = [];
      if (it.type === 'screen') {
        for (const x of [-0.5, 0, 0.5]) for (const y of [0, 0.5, 1]) local.push([x * it.width, y * it.height, 0]);
      } else if (it.type === 'box') {
        for (const x of [-0.5, 0.5]) for (const y of [0, 1]) for (const z of [-0.5, 0.5]) local.push([x * it.width, y * it.height, z * it.depth]);
        local.push([0, it.height, 0], [0, 0, 0]);
      } else if (it.type === 'projector') local.push([0, 0, 0]);
      else if (it.type === 'person') local.push([0, 0, 0], [0, it.height, 0]);
      else if (it.type === 'measure') local.push([0, 0, 0], [it.delta.x, it.delta.y, it.delta.z]);
      e.group.updateMatrixWorld(true);
      for (const p of local) out.push(e.group.localToWorld(new THREE.Vector3(...p)));
    }
    return out;
  }

  private plotTexture(p: Plot): THREE.Texture {
    const key = p.id + ':' + p.image.length;
    let t = this.plotTextures.get(key);
    if (!t) {
      for (const [k, old] of this.plotTextures) if (k.startsWith(p.id + ':')) { old.dispose(); this.plotTextures.delete(k); }
      t = new THREE.TextureLoader().load(p.image, () => this.requestRender());
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
      this.plotTextures.set(key, t);
    }
    return t;
  }

  private textSprite(text: string, measure = false): THREE.Sprite {
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d')!;
    const font = '600 28px system-ui, sans-serif';
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + 24;
    c.width = w;
    c.height = 44;
    ctx.font = font;
    ctx.fillStyle = measure ? 'rgba(255,209,102,0.95)' : 'rgba(15,17,21,0.78)';
    ctx.beginPath();
    ctx.roundRect(0, 0, w, 44, 10);
    ctx.fill();
    ctx.fillStyle = measure ? '#16181c' : '#f2f4f8';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 12, 23);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, sizeAttenuation: false, transparent: true }));
    s.userData.aspect = w / 44;
    s.renderOrder = 20;
    return s;
  }

  private floorText(text: string, z: number): THREE.Mesh {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    ctx.font = '600 40px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.letterSpacing = '12px';
    ctx.fillText(text, 256, 34);
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(8, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }),
    );
    m.position.set(0, 0.003, z);
    return m;
  }

  private buildGrid(units: string) {
    this.gridUnits = units;
    for (const c of [...this.gridGroup.children]) { this.gridGroup.remove(c); disposeTree(c); }
    // 1 m squares (5 m bold) or 1 ft squares (10 ft bold).
    const cell = units === 'ft' ? 0.3048 : 1;
    const major = units === 'ft' ? 10 : 5;
    const n = Math.round(40 / cell / (2 * major)) * 2 * major;
    const minor = new THREE.GridHelper(n * cell, n, 0x2a2f38, 0x2a2f38);
    const bold = new THREE.GridHelper(n * cell, n / major, 0x4a5262, 0x3a4150);
    bold.position.y = 0.001;
    this.gridGroup.add(minor, bold);
  }

  // ───────────────────────── beams ─────────────────────────

  setAnalysis(a: SceneAnalysis) {
    this.analysis = a;
    for (const c of [...this.beams.children]) { this.beams.remove(c); disposeTree(c, false); }
    for (const it of this.store.scene.items) {
      if (it.type !== 'projector' || !it.visible) continue;
      const pa = a.projectors[it.id];
      if (pa) this.beams.add(this.buildBeam(it, pa));
    }
    this.requestRender();
  }

  private buildBeam(p: Projector, pa: ProjectorAnalysis): THREE.Group {
    const g = new THREE.Group();
    const { nu, nv, samples } = pa;
    const o = pa.optics.origin;
    const at = (i: number, j: number) => samples[j * (nu + 1) + i];
    // Pull drawn light slightly towards the lens so it sits on top of the surface it hits.
    const lift = (pt: Vec3, d = 0.012): [number, number, number] => {
      const dx = o.x - pt.x, dy = o.y - pt.y, dz = o.z - pt.z;
      const l = Math.hypot(dx, dy, dz) || 1;
      return [pt.x + (dx / l) * d, pt.y + (dy / l) * d, pt.z + (dz / l) * d];
    };

    const pos: number[] = [], uv: number[] = [], col: number[] = [];
    const people = new Set(this.store.scene.items.filter((i) => i.type === 'person').map((i) => i.id));
    const shadowPos: number[] = [];
    const tint: Record<string, [number, number, number]> = {
      target: [1, 1, 1], shadow: [1, 0.5, 0.15], spill: [1, 0.5, 0.15], floor: [0.55, 0.62, 0.8],
    };
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const q: [Sample, number, number][] = [
          [at(i, j), i, j], [at(i + 1, j), i + 1, j], [at(i + 1, j + 1), i + 1, j + 1], [at(i, j + 1), i, j + 1],
        ];
        const a = q[0][0];
        // People are hit-tested as a simple cylinder, so light is not painted onto the mannequin itself.
        if (a.kind !== 'miss' && !(a.itemId && people.has(a.itemId)) && q.every(([s]) => s.itemId === a.itemId && (s.kind === 'floor') === (a.kind === 'floor') && s.kind !== 'miss')) {
          for (const k of [0, 1, 2, 0, 2, 3]) {
            const [s, si, sj] = q[k];
            pos.push(...lift(s.point));
            uv.push(si / nu, sj / nv);
            col.push(...tint[s.kind]);
          }
        }
        if (q.every(([s]) => s.kind === 'shadow' && s.targetId === a.targetId)) {
          for (const k of [0, 1, 2, 0, 2, 3]) shadowPos.push(...lift(q[k][0].targetPoint!, 0.008));
        }
      }
    }
    if (pos.length) {
      const media = p.showImage ? this.mediaTexture(p) : null;
      // Asked for a picture but none is loaded: fall back to the pattern.
      const pattern = p.showPattern || (!!p.showImage && !media);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      const mat = new THREE.MeshBasicMaterial({
        map: media ?? (pattern ? this.patternTexture(p) : null),
        color: media || pattern ? 0xffffff : new THREE.Color(p.color),
        vertexColors: true, transparent: true, opacity: media ? 0.96 : pattern ? 0.92 : 0.5,
        side: THREE.DoubleSide, depthWrite: false,
      });
      const m = new THREE.Mesh(geo, mat);
      m.renderOrder = 2;
      g.add(m);
      // Ambient light lifts the blacks of the image. Show that as a pale veil over it: the more
      // of the light on the surface that is ambient, the more the picture washes out.
      const sa = pa.primaryScreenId ? this.analysis?.screens[pa.primaryScreenId] : null;
      const ps = pa.primaryScreenId ? pa.screens[pa.primaryScreenId] : null;
      if (sa && ps && sa.ambientLux > 0 && ps.lux > 0) {
        const black = sa.ambientLux / (ps.lux + sa.ambientLux);
        const veil = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
          color: 0xf2f4f7, transparent: true, opacity: Math.min(0.97, Math.pow(black, 1 / 2.2)), side: THREE.DoubleSide, depthWrite: false,
        }));
        veil.renderOrder = 2.5;
        g.add(veil);
      }
    }
    if (shadowPos.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(shadowPos, 3));
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x8a0018, transparent: true, opacity: 0.82, side: THREE.DoubleSide, depthWrite: false }));
      m.renderOrder = 3;
      g.add(m);
    }

    if (this.showBeams) {
      // Outer skin of the light volume: lens → every sample on the image border.
      const border: Sample[] = [];
      for (let i = 0; i < nu; i++) border.push(at(i, 0));
      for (let j = 0; j < nv; j++) border.push(at(nu, j));
      for (let i = nu; i > 0; i--) border.push(at(i, nv));
      for (let j = nv; j > 0; j--) border.push(at(0, j));
      const skin: number[] = [];
      for (let k = 0; k < border.length; k++) {
        const a = border[k].point, b = border[(k + 1) % border.length].point;
        skin.push(o.x, o.y, o.z, a.x, a.y, a.z, b.x, b.y, b.z);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(skin, 3));
      const vol = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: p.color, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }));
      vol.renderOrder = 4;
      g.add(vol);

      const lines: number[] = [];
      for (const s of [at(0, 0), at(nu, 0), at(nu, nv), at(0, nv)]) lines.push(o.x, o.y, o.z, s.point.x, s.point.y, s.point.z);
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
      g.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: p.color, transparent: true, opacity: 0.75 })));
    }
    g.traverse((c) => (c.userData.noPick = true));
    return g;
  }

  /** Test pattern: grid, centre cross, circle and the projector's name. */
  private patternTexture(p: Projector): THREE.Texture {
    const aspect = aspectOf(p);
    const key = `${p.color}|${p.name}|${p.resX}x${p.resY}`;
    let t = this.textures.get(key);
    if (t) return t;
    if (this.textures.size > 40) { for (const old of this.textures.values()) old.dispose(); this.textures.clear(); }
    const W = 1024, H = Math.round(W / aspect);
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#f6f8fb';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = p.color;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 2;
    const cols = 16, rows = Math.max(2, Math.round(cols / aspect));
    for (let i = 1; i < cols; i++) { ctx.beginPath(); ctx.moveTo((i * W) / cols, 0); ctx.lineTo((i * W) / cols, H); ctx.stroke(); }
    for (let j = 1; j < rows; j++) { ctx.beginPath(); ctx.moveTo(0, (j * H) / rows); ctx.lineTo(W, (j * H) / rows); ctx.stroke(); }
    ctx.globalAlpha = 1;
    ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(W / 2, H / 2, H * 0.42, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, H); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();
    ctx.lineWidth = 12;
    ctx.strokeRect(6, 6, W - 12, H - 12);
    ctx.fillStyle = '#111';
    ctx.font = '700 44px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(p.name, W / 2, H / 2 - 30);
    ctx.font = '500 30px system-ui, sans-serif';
    ctx.fillText(`${p.resX} × ${p.resY}`, W / 2, H / 2 + 58);
    t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    this.textures.set(key, t);
    return t;
  }

  /** Draw a picture or video frame into a canvas the shape of the projector's raster. */
  private drawMedia(c: HTMLCanvasElement, src: CanvasImageSource, sw: number, sh: number, fill: boolean) {
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, c.width, c.height);
    if (!sw || !sh) return;
    const k = fill ? Math.max(c.width / sw, c.height / sh) : Math.min(c.width / sw, c.height / sh);
    ctx.drawImage(src, (c.width - sw * k) / 2, (c.height - sh * k) / 2, sw * k, sh * k);
  }

  private mediaCanvas(p: Projector): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = 1280;
    c.height = Math.max(2, Math.round(1280 / aspectOf(p)));
    return c;
  }

  /** The projector's custom picture or video as a texture, or null when it has none. */
  private mediaTexture(p: Projector): THREE.Texture | null {
    const v = this.videos.get(p.id);
    if (v) {
      const h = Math.max(2, Math.round(v.canvas.width / aspectOf(p)));
      if (v.canvas.height !== h) { v.canvas.height = h; v.tex.dispose(); }
      v.canvas.dataset.fill = p.imageFit === 'fill' ? '1' : '';
      this.drawMedia(v.canvas, v.el, v.el.videoWidth, v.el.videoHeight, p.imageFit === 'fill');
      v.tex.needsUpdate = true;
      return v.tex;
    }
    if (!p.image) return null;
    const key = `img|${p.image.length}|${p.image.slice(-48)}|${p.imageFit ?? 'fit'}|${p.resX}x${p.resY}`;
    let t = this.textures.get(key);
    if (t) return t;
    if (this.textures.size > 40) { for (const old of this.textures.values()) old.dispose(); this.textures.clear(); }
    const c = this.mediaCanvas(p);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const img = new Image();
    const fill = p.imageFit === 'fill';
    img.onload = () => { this.drawMedia(c, img, img.naturalWidth, img.naturalHeight, fill); tex.needsUpdate = true; this.requestRender(); };
    img.src = p.image;
    this.drawMedia(c, img, 0, 0, fill);
    this.textures.set(key, tex);
    return tex;
  }

  /** Play a video through a projector for this session, or pass null to remove it. */
  setVideo(id: string, file: File | null) {
    const old = this.videos.get(id);
    if (old) {
      old.el.pause();
      old.el.removeAttribute('src');
      URL.revokeObjectURL(old.url);
      old.tex.dispose();
      this.videos.delete(id);
    }
    const p = this.store.item(id);
    if (file && p?.type === 'projector') {
      const el = document.createElement('video');
      const url = URL.createObjectURL(file);
      el.muted = true;
      el.loop = true;
      el.playsInline = true;
      el.src = url;
      void el.play().catch(() => { /* shows the first frame once decoded */ });
      const canvas = this.mediaCanvas(p);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.videos.set(id, { el, url, canvas, tex, name: file.name });
    }
    if (this.analysis) this.setAnalysis(this.analysis);
    this.requestRender();
  }

  videoName(id: string): string | null {
    return this.videos.get(id)?.name ?? null;
  }

  /** Copy the current frame of each video into its texture. */
  private tickVideos() {
    for (const [id, v] of this.videos) {
      const p = this.store.item(id);
      if (!p || p.type !== 'projector') { this.setVideo(id, null); continue; }
      if (!p.showImage || !p.visible || v.el.readyState < 2) continue;
      this.drawMedia(v.canvas, v.el, v.el.videoWidth, v.el.videoHeight, v.canvas.dataset.fill === '1');
      v.tex.needsUpdate = true;
      this.needsRender = true;
    }
  }

  // ───────────────────────── picking ─────────────────────────

  private setupPicking() {
    const el = this.renderer.domElement;
    let down: { x: number; y: number } | null = null;
    el.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
    el.addEventListener('pointerup', (e) => {
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved > 5 || this.dragging || (this.gizmo as any).axis) return;
      const rect = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, this.camera);

      if (this.pickRequest && !this.pickRequest.plotId) {
        // Any point: the nearest surface under the pointer, else the floor.
        const skip = this.pickRequest.excludeId;
        const hit = ray.intersectObjects(this.items.children, true).find((h) => {
          if (h.object.userData.noPick || !h.object.visible || (h.object as THREE.Line).isLine) return false;
          let o: THREE.Object3D | null = h.object;
          while (o && !o.userData.id) o = o.parent;
          return !!o && o.visible && o.userData.id !== skip;
        });
        const floor = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
        let point = hit?.point ?? floor;
        if (this.pickRequest.snap) {
          // A click within a few pixels of a corner or reference point takes that exact point.
          let best = 14;
          for (const c of this.snapPoints(skip)) {
            const s = c.clone().project(this.camera);
            if (s.z < -1 || s.z > 1) continue;
            const d = Math.hypot(((s.x - ndc.x) / 2) * rect.width, ((s.y - ndc.y) / 2) * rect.height);
            if (d < best) { best = d; point = c; }
          }
        }
        if (point) {
          const { resolve, mark } = this.pickRequest;
          this.pickRequest = null;
          if (mark) this.addMarker(point);
          resolve({ x: point.x, y: point.y, z: point.z });
        }
        return;
      }
      if (this.pickRequest) {
        const entry = this.entries.get(this.pickRequest.plotId!);
        const hit = entry ? ray.intersectObject(entry.group.children[0], false)[0] : null;
        if (hit) {
          const { resolve } = this.pickRequest;
          this.pickRequest = null;
          this.addMarker(hit.point);
          resolve({ x: hit.point.x, y: hit.point.y, z: hit.point.z });
        }
        return;
      }

      const id = this.idAt(e.clientX, e.clientY);
      // Shift, Ctrl or Cmd adds to (or removes from) the selection; a plain click on empty space clears it.
      const more = e.shiftKey || e.ctrlKey || e.metaKey;
      if (more) { if (id) this.store.select(id, 'toggle'); } else this.store.select(id);
    });

    // Context menu: right-click without dragging (a right-drag pans), or a long press on touch.
    let rightDown: { x: number; y: number } | null = null;
    let press: { x: number; y: number; timer: number } | null = null;
    const cancelPress = () => { if (press) { clearTimeout(press.timer); press = null; } };
    el.addEventListener('pointerdown', (e) => {
      cancelPress();
      if (e.pointerType === 'mouse') {
        rightDown = e.button === 2 ? { x: e.clientX, y: e.clientY } : null;
        return;
      }
      if (!e.isPrimary) return;
      const at = { x: e.clientX, y: e.clientY };
      press = {
        ...at,
        timer: window.setTimeout(() => {
          press = null;
          if (this.dragging || this.pickRequest) return;
          down = null; // the release that follows must not count as a click
          this.onContext?.(this.idAt(at.x, at.y), at.x, at.y);
        }, 550),
      };
    });
    el.addEventListener('pointermove', (e) => {
      if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) cancelPress();
    });
    el.addEventListener('pointercancel', cancelPress);
    el.addEventListener('pointerup', (e) => {
      cancelPress();
      if (e.pointerType !== 'mouse' || e.button !== 2 || !rightDown) return;
      const moved = Math.hypot(e.clientX - rightDown.x, e.clientY - rightDown.y);
      rightDown = null;
      if (moved <= 5 && !this.pickRequest) this.onContext?.(this.idAt(e.clientX, e.clientY), e.clientX, e.clientY);
    });
  }

  /** The item under a point on screen, or null. */
  private idAt(clientX: number, clientY: number): string | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hits = ray.intersectObjects(this.items.children, true).filter((h) => !h.object.userData.noPick && !h.object.userData.locked && h.object.visible);
    let id: string | null = null;
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object;
      while (o && !o.userData.id) o = o.parent;
      if (!o || !o.visible) continue;
      const hitId = o.userData.id as string;
      if (id === null) id = hitId;
      // Measurements are drawn on top of everything, so they are also picked first.
      if (this.store.item(hitId)?.type === 'measure') { id = hitId; break; }
    }
    return id;
  }

  /** Ask the user to click a point on a plot. Resolves null if cancelled. */
  pickOnPlot(plotId: string): Promise<Vec3 | null> {
    this.cancelPick();
    this.gizmo.detach();
    this.renderer.domElement.style.cursor = 'crosshair';
    return new Promise((resolve) => {
      this.pickRequest = {
        plotId,
        resolve: (p) => { this.renderer.domElement.style.cursor = ''; resolve(p); },
      };
    });
  }

  /** Ask the user to click any point in the scene (a surface or the floor). Resolves null if cancelled. */
  pickPoint(excludeId?: string, opts: { snap?: boolean; mark?: boolean } = {}): Promise<Vec3 | null> {
    this.cancelPick();
    this.renderer.domElement.style.cursor = 'crosshair';
    const done = new Promise<Vec3 | null>((resolve) => {
      this.pickRequest = {
        excludeId, ...opts,
        resolve: (p) => { this.renderer.domElement.style.cursor = ''; resolve(p); },
      };
    });
    this.sync();
    return done;
  }

  cancelPick() {
    this.pickRequest?.resolve(null);
    this.pickRequest = null;
  }

  private addMarker(p: THREE.Vector3) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff3b6b, depthTest: false }));
    m.position.copy(p);
    m.renderOrder = 30;
    this.markers.add(m);
    if (this.markers.children.length === 2) {
      const a = this.markers.children[0].position, b = this.markers.children[1].position;
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineBasicMaterial({ color: 0xff3b6b, depthTest: false }));
      line.renderOrder = 30;
      this.markers.add(line);
    }
    this.requestRender();
  }

  clearMarkers() {
    for (const c of [...this.markers.children]) { this.markers.remove(c); disposeTree(c); }
    this.requestRender();
  }

  get currentAnalysis() {
    return this.analysis;
  }
}

const round = (n: number, dp = 3) => {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
};

function disposeTree(root: THREE.Object3D, disposeMaps = true) {
  root.traverse((o) => {
    if (o.userData.keep) return; // imported models share their geometry between copies
    const m = o as THREE.Mesh;
    m.geometry?.dispose?.();
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of mats) {
      const map = (mat as any).map as THREE.Texture | undefined;
      // Pattern and plot textures are cached and shared; only one-off label textures are freed here.
      if (disposeMaps && map && map instanceof THREE.CanvasTexture) map.dispose();
      mat.dispose();
    }
  });
}
