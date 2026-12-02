import * as THREE from 'three';
import { DEG } from '../core/vec';

export type RotAxis = 'yaw' | 'pitch' | 'roll';

export interface RotateTarget {
  id: string;
  position: { x: number; y: number; z: number };
  yaw: number;
  pitch: number;
  roll: number;
}

interface Ring {
  axis: RotAxis;
  node: THREE.Object3D;
  visible: THREE.Mesh;
  pick: THREE.Mesh;
  color: number;
  /** Rotation axis in the ring's own node space. */
  normal: THREE.Vector3;
}

const LABEL: Record<RotAxis, string> = { yaw: 'Pan', pitch: 'Tilt', roll: 'Roll' };
const HOT = 0xffd166;

/**
 * Pan, tilt and roll rings. Each ring turns exactly one of the three angles shown in the
 * inspector, so what you drag is what the numbers do (unlike free 3-axis rotation handles).
 */
export class RotateGizmo {
  readonly group = new THREE.Group();
  private rings: Ring[] = [];
  private yawNode = new THREE.Group();
  private fullNode = new THREE.Group();
  private target: RotateTarget | null = null;
  private axes: RotAxis[] = [];
  private camera: THREE.Camera | null = null;
  private hover: Ring | null = null;
  private drag: {
    ring: Ring; start: number; total: number; planar: boolean;
    lastAngle: number; lastX: number; lastY: number; dir: THREE.Vector2; radiusPx: number;
    centre: THREE.Vector3; n: THREE.Vector3; u: THREE.Vector3; v: THREE.Vector3;
  } | null = null;
  private readout: HTMLElement;
  private ray = new THREE.Raycaster();
  enabled = false;

  constructor(
    private el: HTMLCanvasElement,
    host: HTMLElement,
    private cb: {
      onStart: () => void;
      onChange: (id: string, patch: Partial<Record<RotAxis, number>>) => void;
      onEnd: () => void;
      requestRender: () => void;
    },
  ) {
    this.group.visible = false;
    this.group.add(this.yawNode);
    this.yawNode.add(this.fullNode);
    this.fullNode.rotation.order = 'YXZ';
    const ring = (axis: RotAxis, parent: THREE.Object3D, radius: number, color: number, orient: (g: THREE.BufferGeometry) => void, normal: THREE.Vector3) => {
      const vg = new THREE.TorusGeometry(radius, 0.014, 8, 96);
      const pg = new THREE.TorusGeometry(radius, 0.1, 6, 48);
      orient(vg);
      orient(pg);
      const visible = new THREE.Mesh(vg, new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }));
      visible.renderOrder = 40;
      const pick = new THREE.Mesh(pg, new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide }));
      const node = new THREE.Group();
      node.add(visible, pick);
      parent.add(node);
      this.rings.push({ axis, node, visible, pick, color, normal });
    };
    ring('yaw', this.group, 1, 0x4ade80, (g) => g.rotateX(Math.PI / 2), new THREE.Vector3(0, 1, 0));
    ring('pitch', this.yawNode, 0.86, 0xfb7185, (g) => g.rotateY(Math.PI / 2), new THREE.Vector3(1, 0, 0));
    ring('roll', this.fullNode, 0.72, 0x60a5fa, () => {}, new THREE.Vector3(0, 0, 1));
    // A pointer showing which way the item faces.
    const arrow = new THREE.Mesh(
      new THREE.ConeGeometry(0.05, 0.16, 16).rotateX(-Math.PI / 2).translate(0, 0, -1.1),
      new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9 }),
    );
    arrow.renderOrder = 40;
    const stem = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, -0.3), new THREE.Vector3(0, 0, -1.05)]),
      new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.7 }),
    );
    stem.renderOrder = 40;
    this.fullNode.add(arrow, stem);

    this.readout = document.createElement('div');
    this.readout.className = 'angle-readout';
    this.readout.hidden = true;
    host.appendChild(this.readout);

    // Capture phase, so a ring wins over orbiting and click-to-select.
    el.addEventListener('pointerdown', (e) => this.onDown(e), { capture: true });
    el.addEventListener('pointermove', (e) => this.onMove(e));
    el.addEventListener('pointerup', (e) => this.onUp(e));
    el.addEventListener('pointercancel', (e) => this.onUp(e));
  }

  get dragging() {
    return !!this.drag;
  }

  /** Show the rings on an item, or hide them with null. */
  attach(target: RotateTarget | null, axes: RotAxis[] = ['yaw', 'pitch', 'roll']) {
    if (this.drag && target?.id !== this.target?.id) this.endDrag();
    this.target = target;
    this.axes = axes;
    this.group.visible = !!target && this.enabled;
    if (!target) this.setHover(null);
  }

  /** Call before each render: follows the item and keeps a constant size on screen. */
  update(camera: THREE.Camera, viewportHeightPx: number) {
    this.camera = camera;
    const t = this.target;
    this.group.visible = !!t && this.enabled;
    if (!t) return;
    this.group.position.set(t.position.x, t.position.y, t.position.z);
    this.yawNode.rotation.set(0, t.yaw * DEG, 0);
    this.fullNode.rotation.set(t.pitch * DEG, 0, t.roll * DEG, 'YXZ');
    for (const r of this.rings) r.node.visible = this.axes.includes(r.axis);
    // Bigger on small (touch) screens so the rings are easy to grab.
    const frac = viewportHeightPx < 520 ? 0.25 : 0.2;
    let half: number;
    if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
      const p = camera as THREE.PerspectiveCamera;
      half = p.position.distanceTo(this.group.position) * Math.tan((p.fov * DEG) / 2);
    } else {
      const o = camera as THREE.OrthographicCamera;
      half = (o.top - o.bottom) / o.zoom / 2;
    }
    this.group.scale.setScalar(Math.max(1e-4, half * 2 * frac));
    this.group.updateMatrixWorld(true);
  }

  private ndc(e: PointerEvent): THREE.Vector2 {
    const r = this.el.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  private hit(e: PointerEvent): Ring | null {
    if (!this.camera || !this.target || !this.enabled) return null;
    this.ray.setFromCamera(this.ndc(e), this.camera);
    const live = this.rings.filter((r) => this.axes.includes(r.axis));
    const hits = this.ray.intersectObjects(live.map((r) => r.pick), false);
    if (!hits.length) return null;
    // Prefer the ring whose centre line passes closest to the pointer, not simply the nearest fat tube.
    // The middle of the ray's path through a tube is its closest approach to that tube's centre line.
    let best: Ring | null = null, bestD = Infinity;
    for (const ring of live) {
      const own = hits.filter((h) => h.object === ring.pick).slice(0, 2);
      if (!own.length) continue;
      const mid = own[0].point.clone();
      if (own[1]) mid.add(own[1].point).multiplyScalar(0.5);
      const local = ring.node.worldToLocal(mid);
      const radius = (ring.pick.geometry as THREE.TorusGeometry).parameters.radius;
      const off = local.dot(ring.normal);
      const inPlane = local.clone().addScaledVector(ring.normal, -off);
      const d = Math.hypot(inPlane.length() - radius, off);
      if (d < bestD) { bestD = d; best = ring; }
    }
    return best;
  }

  private setHover(r: Ring | null) {
    if (this.hover === r) return;
    if (this.hover) (this.hover.visible.material as THREE.MeshBasicMaterial).color.set(this.hover.color);
    this.hover = r;
    if (r) (r.visible.material as THREE.MeshBasicMaterial).color.set(HOT);
    this.el.style.cursor = r ? 'grab' : '';
    this.cb.requestRender();
  }

  private toPx(world: THREE.Vector3): THREE.Vector2 {
    const r = this.el.getBoundingClientRect();
    const p = world.clone().project(this.camera!);
    return new THREE.Vector2(((p.x + 1) / 2) * r.width, ((1 - p.y) / 2) * r.height);
  }

  private planeAngle(e: PointerEvent): number | null {
    const d = this.drag!;
    this.ray.setFromCamera(this.ndc(e), this.camera!);
    const denom = this.ray.ray.direction.dot(d.n);
    if (Math.abs(denom) < 1e-6) return null;
    const t = d.centre.clone().sub(this.ray.ray.origin).dot(d.n) / denom;
    const p = this.ray.ray.origin.clone().addScaledVector(this.ray.ray.direction, t).sub(d.centre);
    return Math.atan2(p.dot(d.v), p.dot(d.u));
  }

  private onDown(e: PointerEvent) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const ring = this.hit(e);
    if (!ring || !this.target || !this.camera) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    this.el.setPointerCapture(e.pointerId);
    const centre = this.group.getWorldPosition(new THREE.Vector3());
    const n = ring.normal.clone().transformDirection(ring.node.matrixWorld).normalize();
    const eye = (this.camera as THREE.PerspectiveCamera).isPerspectiveCamera
      ? centre.clone().sub(this.camera.position).normalize()
      : this.camera.getWorldDirection(new THREE.Vector3());
    // Two in-plane axes with u × v = n, so angles increase as a right-handed turn about n.
    const u = new THREE.Vector3().crossVectors(Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0), n).normalize();
    const v = new THREE.Vector3().crossVectors(n, u);
    const radius = (ring.pick.geometry as THREE.TorusGeometry).parameters.radius * this.group.scale.x;
    // Edge-on rings cannot be dragged round, so they are dragged along instead.
    const tangent = new THREE.Vector3().crossVectors(n, eye);
    const planar = Math.abs(n.dot(eye)) >= 0.3 || tangent.lengthSq() < 1e-8;
    const c2 = this.toPx(centre);
    const dir = this.toPx(centre.clone().addScaledVector(tangent.normalize(), radius)).sub(c2);
    const radiusPx = Math.max(20, dir.length());
    this.drag = {
      ring, start: this.target[ring.axis], total: 0, planar, lastAngle: 0, lastX: e.clientX, lastY: e.clientY,
      dir: dir.normalize(), radiusPx, centre, n, u, v,
    };
    this.drag.lastAngle = this.planeAngle(e) ?? 0;
    this.setHover(ring);
    this.el.style.cursor = 'grabbing';
    this.cb.onStart();
    this.showReadout(e, this.target[ring.axis]);
  }

  private onMove(e: PointerEvent) {
    const d = this.drag;
    if (!d) {
      if (e.pointerType === 'mouse' && e.buttons === 0) this.setHover(this.hit(e));
      return;
    }
    if (!this.target) return;
    if (d.planar) {
      const a = this.planeAngle(e);
      if (a === null) return;
      let step = a - d.lastAngle;
      if (step > Math.PI) step -= 2 * Math.PI;
      if (step < -Math.PI) step += 2 * Math.PI;
      d.total += step;
      d.lastAngle = a;
    } else {
      d.total -= ((e.clientX - d.lastX) * d.dir.x + (e.clientY - d.lastY) * d.dir.y) / d.radiusPx;
      d.lastX = e.clientX;
      d.lastY = e.clientY;
    }
    const snap = e.shiftKey ? 15 : 1;
    let value = Math.round((d.start + d.total / DEG) / snap) * snap;
    if (d.ring.axis === 'pitch') value = Math.max(-90, Math.min(90, value));
    else value = ((((value + 180) % 360) + 360) % 360) - 180;
    if (Object.is(value, -0)) value = 0;
    if (value !== this.target[d.ring.axis]) this.cb.onChange(this.target.id, { [d.ring.axis]: value });
    this.showReadout(e, value);
  }

  private onUp(e: PointerEvent) {
    if (!this.drag) return;
    if (this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
    this.endDrag();
  }

  private endDrag() {
    if (!this.drag) return;
    this.drag = null;
    this.readout.hidden = true;
    this.el.style.cursor = '';
    this.setHover(null);
    this.cb.onEnd();
  }

  private showReadout(e: PointerEvent, value: number) {
    const r = this.el.getBoundingClientRect();
    this.readout.hidden = false;
    this.readout.textContent = `${LABEL[this.drag!.ring.axis]} ${value}°`;
    this.readout.style.left = `${Math.min(r.width - 90, Math.max(8, e.clientX - r.left + 16))}px`;
    this.readout.style.top = `${Math.max(8, e.clientY - r.top - 44)}px`;
  }
}
