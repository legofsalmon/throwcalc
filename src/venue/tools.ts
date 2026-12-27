/**
 * The tools for looking at a venue, the same in every app that draws one: a
 * tape measure, a cut through the building, and its layers on and off.
 *
 * It makes its own buttons, with class names (`venue-tools` and what is in it)
 * that each app gives its own look, and needs no framework.
 */
import * as THREE from 'three';
import { layersIn, type Cut, type CutFrom, type VenueLook } from './look';

export interface ToolsIn {
  scene: THREE.Scene;
  camera: () => THREE.Camera;
  /** What is pressed. */
  canvas: HTMLElement;
  /** Laid over the canvas, the same size, and never in the way of a press. */
  over: HTMLElement;
  /** What can be measured, the building among it. */
  solid: () => THREE.Object3D[];
  /** The building, for its layers and how big the cut goes. Null while there is none. */
  venue: () => THREE.Object3D | null;
  look: () => VenueLook | null;
  render: () => void;
  /** The tape measure was picked up or put down, so a press means something else. */
  onMeasuring?: (on: boolean) => void;
  /** Something was measured, in metres as it is drawn, or its length was cleared away. */
  onMeasured?: (length: number | null) => void;
  /** The app has a list of the layers of its own, so it needs no second one. */
  noLayers?: () => boolean;
}

export interface VenueTools {
  el: HTMLElement;
  measuring: () => boolean;
  stopMeasuring: () => void;
  /** Call after each drawing: the lengths follow what they are of. */
  place: () => void;
  /** The building changed: its layers are read again, and a cut that was on goes. */
  changed: () => void;
  dispose: () => void;
}

const metres = (n: number) => `${n.toFixed(2)} m`;

/** "12.40 m", and when it is at a slant, how far along and how far up. */
export function lengthInWords(a: THREE.Vector3, b: THREE.Vector3): string {
  const along = Math.hypot(b.x - a.x, b.z - a.z);
  const up = Math.abs(b.y - a.y);
  const long = metres(a.distanceTo(b));
  return along > 0.05 && up > 0.05 ? `${long} (${metres(along)} along, ${metres(up)} up)` : long;
}

/** The corner of what is under a press that is nearest it on the screen, or the very point. */
export function pointUnder(
  { camera, canvas, solid, look }: Pick<ToolsIn, 'canvas' | 'solid'> & { camera: THREE.Camera; look: VenueLook | null },
  clientX: number,
  clientY: number,
  near = 14
): THREE.Vector3 | null {
  const box = canvas.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const at = new THREE.Vector2(((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(at, camera);
  const onScreen = (p: THREE.Vector3) => {
    const q = p.clone().project(camera);
    return q.z > 1 ? Infinity : Math.hypot(((q.x - at.x) / 2) * box.width, ((q.y - at.y) / 2) * box.height);
  };
  // A line is caught from as near as a corner is.
  const away = (camera as THREE.PerspectiveCamera).isPerspectiveCamera ? ray.ray.origin.length() : 10;
  ray.params.Line = { threshold: THREE.MathUtils.clamp(away * 0.008, 0.02, 1) };
  const hits = ray.intersectObjects(solid(), true).filter((h) => {
    for (let o: THREE.Object3D | null = h.object; o; o = o.parent) if (!o.visible) return false;
    return !look || look.shown(h.point);
  });
  const corner = new THREE.Vector3();
  let best: THREE.Vector3 | null = null;
  let least = near;
  const first = hits.find((h) => h.face) ?? hits[0];
  for (const h of hits) {
    // Nothing behind the first solid thing.
    if (first && h.distance > first.distance + 0.05) break;
    const position = (h.object as THREE.Mesh).geometry?.getAttribute('position');
    if (!position) continue;
    const corners = h.face ? [h.face.a, h.face.b, h.face.c] : h.index !== undefined ? [h.index, h.index + 1] : [];
    const matrix = h.object.matrixWorld.clone();
    if (h.instanceId !== undefined) {
      const own = new THREE.Matrix4();
      (h.object as THREE.InstancedMesh).getMatrixAt(h.instanceId, own);
      matrix.multiply(own);
    }
    const index = (h.object as THREE.Mesh).geometry.index;
    for (const i of corners) {
      const n = h.face || !index ? i : index.getX(i);
      if (n >= position.count) continue;
      corner.fromBufferAttribute(position, n).applyMatrix4(matrix);
      const d = onScreen(corner);
      if (d < least) [best, least] = [corner.clone(), d];
    }
  }
  if (best) return best;
  if (first) return first.point.clone();
  const floor = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0)), new THREE.Vector3());
  return floor && floor.length() < 5000 ? floor : null;
}

let made = 0;

export function venueTools(t: ToolsIn): VenueTools {
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
    const made = document.createElement(tag);
    if (className) made.className = className;
    if (text) made.textContent = text;
    if (made instanceof HTMLButtonElement) made.type = 'button';
    return made;
  };
  const id = `venue-tools-${++made}`;
  const el = make('div', 'venue-tools');
  const bar = make('div', 'venue-tools-bar');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Look closer');
  el.append(bar);

  // ---- The tape measure -----------------------------------------------------
  const lines = new THREE.Group();
  lines.userData.venueGhost = true;
  t.scene.add(lines);
  const said = make('p', 'venue-tools-said');
  said.setAttribute('role', 'status');
  const clear = make('button', 'venue-tools-clear', 'Clear lengths');
  const measure = make('button', '', 'Measure');
  measure.setAttribute('aria-pressed', 'false');
  bar.append(measure);

  let on = false;
  let from: THREE.Vector3 | null = null;
  const labels: Array<{ el: HTMLElement; at: THREE.Vector3 }> = [];
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const ink = () => getComputedStyle(said).color || '#0a84a5';
  const dot = (at: THREE.Vector3) => {
    const p = new THREE.Points(
      new THREE.BufferGeometry().setFromPoints([at]),
      new THREE.PointsMaterial({ color: ink(), size: 9, sizeAttenuation: false, depthTest: false, transparent: true })
    );
    p.renderOrder = 10;
    p.raycast = () => {};
    lines.add(p);
  };
  const say = () => {
    said.textContent = !on
      ? ''
      : from
        ? `${coarse ? 'Tap' : 'Click'} the other end.`
        : `${coarse ? 'Tap' : 'Click'} one end of what you want to measure. It takes the nearest corner.`;
    said.hidden = !on;
    clear.hidden = !on || !lines.children.length;
  };
  const wipe = () => {
    from = null;
    for (const o of [...lines.children] as Array<THREE.Points | THREE.Line>) {
      o.removeFromParent();
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
    if (labels.length) t.onMeasured?.(null);
    for (const l of labels.splice(0)) l.el.remove();
  };
  const setMeasuring = (to: boolean) => {
    if (on === to) return;
    on = to;
    measure.setAttribute('aria-pressed', String(on));
    if (!on) wipe();
    say();
    t.onMeasuring?.(on);
    t.render();
  };
  measure.addEventListener('click', () => setMeasuring(!on));
  clear.addEventListener('click', () => {
    wipe();
    say();
    t.render();
  });
  const put = (at: THREE.Vector3) => {
    dot(at);
    if (!from) from = at;
    else {
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([from, at]), new THREE.LineBasicMaterial({ color: ink(), depthTest: false, transparent: true }));
      line.renderOrder = 10;
      line.raycast = () => {};
      lines.add(line);
      const label = make('span', 'venue-length', lengthInWords(from, at));
      t.over.append(label);
      labels.push({ el: label, at: from.clone().add(at).multiplyScalar(0.5) });
      t.onMeasured?.(from.distanceTo(at));
      from = null;
      say();
      said.textContent = `${label.textContent}. ${said.textContent}`;
      t.render();
      return;
    }
    say();
    t.render();
  };
  // A press that ends where it began. A drag is still a turn.
  let press: [number, number] | null = null;
  const down = (e: PointerEvent) => {
    press = e.isPrimary && e.button === 0 ? [e.clientX, e.clientY] : null;
  };
  const up = (e: PointerEvent) => {
    if (!on || !press || !e.isPrimary || Math.hypot(e.clientX - press[0], e.clientY - press[1]) > 6) return;
    const at = pointUnder({ camera: t.camera(), canvas: t.canvas, solid: t.solid, look: t.look() }, e.clientX, e.clientY, coarse ? 26 : 14);
    if (at) put(at);
  };
  t.canvas.addEventListener('pointerdown', down);
  t.canvas.addEventListener('pointerup', up);

  // ---- The cut --------------------------------------------------------------
  const cutBox = make('div', 'venue-tools-cut');
  cutBox.id = `${id}-cut`;
  const cutButton = make('button', '', 'Cut through');
  cutButton.setAttribute('aria-expanded', 'false');
  cutButton.setAttribute('aria-controls', cutBox.id);
  bar.append(cutButton);
  const ways = make('div', 'venue-tools-ways');
  ways.setAttribute('role', 'group');
  ways.setAttribute('aria-label', 'Cut it from');
  const slide = make('input');
  slide.type = 'range';
  const slideSays = make('label', 'venue-tools-slide');
  const slideWords = make('span');
  slideSays.append(slideWords, slide);
  cutBox.append(ways, slideSays);
  cutBox.hidden = true;
  let cut: Cut | null = null;
  const WAYS: Array<[CutFrom, string]> = [['top', 'From the top'], ['front', 'From the front'], ['side', 'From the side']];
  const axis = { top: 'y', front: 'z', side: 'x' } as const;
  const size = () => {
    const v = t.venue();
    return v ? new THREE.Box3().setFromObject(v) : new THREE.Box3();
  };
  const wayButtons = WAYS.map(([key, words]) => {
    const b = make('button', '', words);
    b.addEventListener('click', () => cutFrom(key));
    ways.append(b);
    return [key, b] as const;
  });
  const showCut = () => {
    for (const [key, b] of wayButtons) b.setAttribute('aria-pressed', String(cut?.from === key));
    if (cut) {
      const box = size();
      const a = axis[cut.from];
      const words = cut.from === 'top' ? `${metres(cut.at - box.min.y)} up` : cut.from === 'front' ? `${metres(cut.at - box.min.z)} from the back` : `${metres(cut.at - box.min.x)} from the left`;
      slideWords.textContent = `Cut ${words}`;
      slide.setAttribute('aria-valuetext', words);
      slide.min = String(box.min[a]);
      slide.max = String(box.max[a]);
    }
    t.look()?.cut(cut);
    t.render();
  };
  const cutFrom = (key: CutFrom) => {
    const box = size();
    if (box.isEmpty()) return;
    const a = axis[key];
    // Begins where it already shows something: over head height, or halfway through.
    const at = key === 'top' ? Math.min(box.min.y + 2.5, box.max.y) : (box.min[a] + box.max[a]) / 2;
    cut = { from: key, at };
    slide.min = String(box.min[a]);
    slide.max = String(box.max[a]);
    slide.step = '0.05';
    slide.value = String(at);
    showCut();
  };
  slide.addEventListener('input', () => {
    if (!cut) return;
    cut = { ...cut, at: Number(slide.value) };
    showCut();
  });
  const closeCut = () => {
    cut = null;
    cutBox.hidden = true;
    cutButton.setAttribute('aria-expanded', 'false');
    showCut();
  };
  cutButton.addEventListener('click', () => {
    if (!cutBox.hidden) return closeCut();
    cutBox.hidden = false;
    cutButton.setAttribute('aria-expanded', 'true');
    cutFrom('top');
  });

  // ---- The layers -----------------------------------------------------------
  const layerBox = make('div', 'venue-tools-layers');
  layerBox.id = `${id}-layers`;
  layerBox.setAttribute('role', 'group');
  layerBox.setAttribute('aria-label', 'Layers shown');
  layerBox.hidden = true;
  const layerButton = make('button', '', 'Layers');
  layerButton.setAttribute('aria-expanded', 'false');
  layerButton.setAttribute('aria-controls', layerBox.id);
  layerButton.addEventListener('click', () => {
    layerBox.hidden = !layerBox.hidden;
    layerButton.setAttribute('aria-expanded', String(!layerBox.hidden));
  });
  const readLayers = () => {
    const venue = t.venue();
    const layers = venue && !t.noLayers?.() ? layersIn(venue) : [];
    layerButton.hidden = !layers.length;
    if (!layers.length) {
      layerBox.hidden = true;
      layerButton.setAttribute('aria-expanded', 'false');
    }
    layerBox.replaceChildren(
      ...layers.map(({ name, objects }) => {
        const label = make('label');
        const tick = make('input');
        tick.type = 'checkbox';
        tick.checked = objects.every((o) => o.visible);
        tick.addEventListener('change', () => {
          for (const o of objects) o.visible = tick.checked;
          t.render();
        });
        label.append(tick, make('span', '', name));
        return label;
      })
    );
  };
  bar.append(layerButton);
  bar.append(clear);
  el.append(said, cutBox, layerBox);
  say();
  readLayers();

  const away = new THREE.Vector3();
  return {
    el,
    measuring: () => on,
    stopMeasuring: () => setMeasuring(false),
    place() {
      const [w, h] = [t.over.clientWidth, t.over.clientHeight];
      for (const { el: label, at } of labels) {
        away.copy(at).project(t.camera());
        const [x, y] = [((away.x + 1) / 2) * w, ((1 - away.y) / 2) * h];
        const out = away.z > 1 || x < 0 || y < 0 || x > w || y > h;
        label.style.visibility = out ? 'hidden' : 'visible';
        // Kept inside the picture, so a length by its edge can still be read.
        const half = label.offsetWidth / 2;
        if (!out) label.style.transform = `translate(${Math.round(Math.min(Math.max(x - half, 4), Math.max(4, w - half * 2 - 4)))}px, ${Math.round(Math.max(4, y - label.offsetHeight - 8))}px)`;
      }
    },
    changed() {
      if (cut) closeCut();
      readLayers();
    },
    dispose() {
      if (on) t.onMeasuring?.(false);
      wipe();
      lines.removeFromParent();
      t.canvas.removeEventListener('pointerdown', down);
      t.canvas.removeEventListener('pointerup', up);
      el.remove();
    },
  };
}
