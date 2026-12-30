/**
 * The tools for looking at a venue, the same in every app that draws one: a
 * tape measure, a cut through the building, and its layers on and off.
 *
 * It makes its own buttons, with class names (`venue-tools` and what is in it)
 * that each app gives its own look, and needs no framework.
 */
import * as THREE from 'three';
import { layersIn, type Cut, type CutFrom, type VenueLook } from './look';
import { mainWays, snapUnder, type Snap } from './snap';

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

/** The two ways across the building it goes, when it runs along neither: "4.00 m by 3.00 m, square to the walls". */
export function acrossInWords(a: THREE.Vector3, b: THREE.Vector3, axes: THREE.Vector3[]): string {
  const d = b.clone().sub(a);
  const [one, other] = [axes[0], axes[2]].map((w) => (w ? Math.abs(d.dot(w)) : 0));
  return one > 0.05 && other > 0.05 ? `${metres(one)} by ${metres(other)}, square to the walls` : '';
}

const HELD: Record<Snap['on'], string> = { corner: 'On a corner', edge: 'On an edge', straight: 'Straight along the building', surface: 'Not on a corner' };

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
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  if (coarse) Object.assign(said.style, { boxSizing: 'content-box', minHeight: '2lh' });
  const clear = make('button', 'venue-tools-clear', 'Clear lengths');
  const measure = make('button', '', 'Measure');
  measure.setAttribute('aria-pressed', 'false');
  bar.append(measure);

  /** An end that was put down. It is drawn over the canvas, the same size at any distance, and can be taken hold of. */
  interface End {
    at: THREE.Vector3;
    on: Snap['on'];
    el: HTMLElement;
  }
  interface Length {
    ends: [End, End];
    line: THREE.Line;
    label: HTMLElement;
  }
  let on = false;
  let from: End | null = null;
  const lengths: Length[] = [];
  /** Where a mouse would put the next end. */
  let next: { end: End; line: THREE.Line; label: HTMLElement | null } | null = null;
  let axes: THREE.Vector3[] = [];
  const near = coarse ? 30 : 16;
  const press = coarse ? 'Tap' : 'Click';
  const ink = () => getComputedStyle(said).color || '#0a84a5';

  const mark = (end: Pick<End, 'el' | 'on'>) => {
    // Filled in on a corner or an edge, and square on a corner, so it can be told from one that is on neither.
    const colour = ink();
    Object.assign(end.el.style, { background: end.on === 'surface' ? 'transparent' : colour, borderColor: colour, borderRadius: end.on === 'corner' ? '2px' : '50%' });
    end.el.dataset.on = end.on;
  };
  const makeEnd = ({ at, on }: Snap): End => {
    const dot = make('span', 'venue-end');
    Object.assign(dot.style, { position: 'absolute', left: '0', top: '0', width: '12px', height: '12px', boxSizing: 'border-box', border: '2px solid' });
    t.over.append(dot);
    const end = { at, on, el: dot };
    mark(end);
    return end;
  };
  const makeLine = (a: THREE.Vector3, b: THREE.Vector3) => {
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineBasicMaterial({ color: ink(), depthTest: false, transparent: true }));
    line.renderOrder = 10;
    line.frustumCulled = false;
    line.raycast = () => {};
    lines.add(line);
    return line;
  };
  const drop = (line: THREE.Line) => {
    line.removeFromParent();
    line.geometry.dispose();
    (line.material as THREE.Material).dispose();
  };
  const inFull = ({ ends: [a, b] }: Length) => {
    const across = acrossInWords(a.at, b.at, axes);
    return `${lengthInWords(a.at, b.at)}${across ? `, ${across}` : ''}`;
  };
  const say = (first = '') => {
    said.textContent = !on
      ? ''
      : [
          first,
          from ? `${HELD[from.on]}. ${press} the other end.` : first ? 'Drag an end to move it.' : `${press} one end of what you want to measure. It takes the corner or edge nearest to it.`,
        ]
          .filter(Boolean)
          .join('. ');
    said.hidden = !on;
    // With a finger they are under the picture. There from the start, and the words always two lines, it does not change size between one end and the other.
    clear.disabled = !(from || lengths.length);
    clear.hidden = !on || (clear.disabled && !coarse);
  };
  const noNext = () => {
    if (!next) return false;
    next.end.el.remove();
    next.label?.remove();
    drop(next.line);
    next = null;
    return true;
  };
  const wipe = () => {
    noNext();
    from?.el.remove();
    from = null;
    if (lengths.length) t.onMeasured?.(null);
    for (const l of lengths.splice(0)) {
      drop(l.line);
      l.label.remove();
      for (const e of l.ends) e.el.remove();
    }
  };
  const setMeasuring = (to: boolean) => {
    if (on === to) return;
    on = to;
    measure.setAttribute('aria-pressed', String(on));
    if (on) axes = mainWays(t.venue());
    else {
      wipe();
      held = null;
    }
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
  const snap = (x: number, y: number, start: THREE.Vector3 | null) => snapUnder({ camera: t.camera(), canvas: t.canvas, solid: t.solid, look: t.look() }, x, y, near, start, axes);
  const put = (to: Snap) => {
    noNext();
    const end = makeEnd(to);
    if (!from) {
      from = end;
      say();
    } else {
      const label = make('span', 'venue-length', lengthInWords(from.at, end.at));
      t.over.append(label);
      const made: Length = { ends: [from, end], line: makeLine(from.at, end.at), label };
      lengths.push(made);
      from = null;
      t.onMeasured?.(made.ends[0].at.distanceTo(end.at));
      say(inFull(made));
    }
    t.render();
  };

  /** Where an end is on the page, or null when it is out of the picture. */
  const spot = (p: THREE.Vector3) => {
    const box = t.canvas.getBoundingClientRect();
    const q = p.clone().project(t.camera());
    return q.z > 1 ? null : ([box.left + ((q.x + 1) / 2) * box.width, box.top + ((1 - q.y) / 2) * box.height] as const);
  };
  // A press that ends where it began puts an end down. On an end already there it moves that one. Any other drag is still a turn.
  let asked = 0;
  let began: [number, number] | null = null;
  let held: { end: End; of: Length | null; grip: [number, number]; id: number; moved: boolean } | null = null;
  const down = (e: PointerEvent) => {
    began = e.isPrimary && e.button === 0 ? [e.clientX, e.clientY] : null;
    cancelAnimationFrame(asked);
    asked = 0;
    noNext();
    if (!on || !began) return;
    let least = near;
    for (const [end, of] of [...(from ? [[from, null] as const] : []), ...lengths.flatMap((l) => l.ends.map((x) => [x, l] as const))]) {
      const p = spot(end.at);
      const d = p ? Math.hypot(p[0] - e.clientX, p[1] - e.clientY) : Infinity;
      // It keeps as far from the finger as it was, so the finger does not hide it.
      if (p && d < least) [least, held] = [d, { end, of, grip: [p[0] - e.clientX, p[1] - e.clientY], id: e.pointerId, moved: false }];
    }
    if (!held) return;
    // The view stays still while an end is moved.
    e.stopImmediatePropagation();
    t.canvas.setPointerCapture?.(e.pointerId);
  };
  let last: PointerEvent | null = null;
  const follow = () => {
    asked = 0;
    const e = last;
    if (!on || !e) return;
    if (held) {
      const { end, of, grip } = held;
      const to = snap(e.clientX + grip[0], e.clientY + grip[1], of ? of.ends[of.ends[0] === end ? 1 : 0].at : null);
      if (!to) return;
      Object.assign(end, to);
      mark(end);
      if (of) {
        of.line.geometry.setFromPoints(of.ends.map((x) => x.at));
        of.label.textContent = lengthInWords(of.ends[0].at, of.ends[1].at);
      }
      return t.render();
    }
    if (e.pointerType !== 'mouse' || e.buttons) return;
    const to = snap(e.clientX, e.clientY, from?.at ?? null);
    noNext();
    if (to) {
      const end = makeEnd(to);
      const start = from?.at ?? to.at;
      const label = from && make('span', 'venue-length', lengthInWords(start, to.at));
      if (label) t.over.append(label);
      next = { end, line: makeLine(start, to.at), label };
    }
    t.render();
  };
  const move = (e: PointerEvent) => {
    if (!on || !e.isPrimary) return;
    if (held) {
      if (e.pointerId !== held.id) return;
      e.stopImmediatePropagation();
      if (began && Math.hypot(e.clientX - began[0], e.clientY - began[1]) > 6) held.moved = true;
      if (!held.moved) return;
    }
    last = e;
    asked ||= requestAnimationFrame(follow);
  };
  const up = (e: PointerEvent) => {
    if (held) {
      if (e.pointerId !== held.id) return;
      const { of, moved } = held;
      if (moved && asked) {
        cancelAnimationFrame(asked);
        follow();
      }
      held = null;
      e.stopImmediatePropagation();
      if (moved) {
        if (of) t.onMeasured?.(of.ends[0].at.distanceTo(of.ends[1].at));
        say(of ? inFull(of) : '');
        return;
      }
    }
    if (!on || !began || !e.isPrimary || e.type !== 'pointerup' || Math.hypot(e.clientX - began[0], e.clientY - began[1]) > 6) return;
    const at = snap(e.clientX, e.clientY, from?.at ?? null);
    if (at) put(at);
  };
  const leave = () => {
    last = null;
    if (noNext()) t.render();
  };
  // Before the view's own, which would turn it.
  const early = { capture: true };
  t.canvas.addEventListener('pointerdown', down, early);
  t.canvas.addEventListener('pointermove', move, early);
  t.canvas.addEventListener('pointerup', up, early);
  t.canvas.addEventListener('pointercancel', up, early);
  t.canvas.addEventListener('pointerleave', leave);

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
  // What the three are, said once before them, so each needs only its own word.
  const waysWord = make('span', 'venue-tools-word', 'Cut from');
  waysWord.setAttribute('aria-hidden', 'true');
  const slide = make('input');
  slide.type = 'range';
  const slideSays = make('label', 'venue-tools-slide');
  const slideWords = make('span');
  slideSays.append(slideWords, slide);
  cutBox.append(waysWord, ways, slideSays);
  cutBox.hidden = true;
  let cut: Cut | null = null;
  const WAYS: Array<[CutFrom, string, string]> = [['top', 'From the top', 'Top'], ['front', 'From the front', 'Front'], ['side', 'From the side', 'Side']];
  const axis = { top: 'y', front: 'z', side: 'x' } as const;
  const size = () => {
    const v = t.venue();
    return v ? new THREE.Box3().setFromObject(v) : new THREE.Box3();
  };
  const wayButtons = WAYS.map(([key, words, short]) => {
    // Its full name is what is read out and found by.
    const b = make('button', '', short);
    b.setAttribute('aria-label', words);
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
  // One tool's panel at a time, so the picture keeps its room. What a tool did stays as its panel is put away for the
  // other's: its button says so (`data-on`), and brings the panel back.
  const panels: Array<{ box: HTMLElement; button: HTMLElement; isOn: () => boolean }> = [];
  const shown = (box: HTMLElement | null) => {
    for (const p of panels) {
      p.box.hidden = p.box !== box;
      p.button.setAttribute('aria-expanded', String(p.box === box));
      if (p.isOn() && p.box !== box) p.button.dataset.on = '';
      else delete p.button.dataset.on;
    }
    if (box) el.dataset.open = '';
    else delete el.dataset.open;
  };
  const closeCut = () => {
    cut = null;
    if (!cutBox.hidden) shown(null);
    else delete cutButton.dataset.on;
    showCut();
  };
  cutButton.addEventListener('click', () => {
    if (!cutBox.hidden) return closeCut();
    const had = cut;
    shown(cutBox);
    if (had) showCut();
    else cutFrom('top');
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
  let layersOff = false;
  layerButton.addEventListener('click', () => shown(layerBox.hidden ? layerBox : null));
  panels.push({ box: cutBox, button: cutButton, isOn: () => !!cut }, { box: layerBox, button: layerButton, isOn: () => layersOff });
  const readLayers = () => {
    const venue = t.venue();
    const layers = venue && !t.noLayers?.() ? layersIn(venue) : [];
    layerButton.hidden = !layers.length;
    layersOff = layers.some(({ objects }) => !objects.every((o) => o.visible));
    if (!layers.length && !layerBox.hidden) shown(null);
    layerBox.replaceChildren(
      ...layers.map(({ name, objects }) => {
        const label = make('label');
        const tick = make('input');
        tick.type = 'checkbox';
        tick.checked = objects.every((o) => o.visible);
        tick.addEventListener('change', () => {
          for (const o of objects) o.visible = tick.checked;
          layersOff = [...layerBox.querySelectorAll('input')].some((i) => !i.checked);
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
      for (const { at, el: dot } of [...(from ? [from] : []), ...lengths.flatMap((l) => l.ends), ...(next ? [next.end] : [])]) {
        away.copy(at).project(t.camera());
        dot.style.visibility = away.z > 1 ? 'hidden' : 'visible';
        dot.style.transform = `translate(${((away.x + 1) / 2) * w - 6}px, ${((1 - away.y) / 2) * h - 6}px)`;
      }
      const labels = lengths.map(({ label, ends: [a, b] }) => [label, a.at, b.at] as const);
      if (next?.label && from) labels.push([next.label, from.at, next.end.at]);
      for (const [label, a, b] of labels) {
        away.copy(a).add(b).multiplyScalar(0.5).project(t.camera());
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
      if (on) axes = mainWays(t.venue());
      readLayers();
    },
    dispose() {
      if (on) t.onMeasuring?.(false);
      wipe();
      lines.removeFromParent();
      cancelAnimationFrame(asked);
      t.canvas.removeEventListener('pointerdown', down, early);
      t.canvas.removeEventListener('pointermove', move, early);
      t.canvas.removeEventListener('pointerup', up, early);
      t.canvas.removeEventListener('pointercancel', up, early);
      t.canvas.removeEventListener('pointerleave', leave);
      el.remove();
    },
  };
}
