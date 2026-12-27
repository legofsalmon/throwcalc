import { Matrix4 } from 'three';
import { SceneAnalysis, analyzeScene } from '../core/analysis';
import { demoScene } from '../core/demo';
import { cloneItems } from '../core/group';
import { FitMode, fitKeepingPosition, fitMovingProjector } from '../core/fit';
import * as optics from '../core/optics';
import { aimAngles, poseMatrix } from '../core/pose';
import { AMBIENT_PRESETS, CONTRAST_SOURCE, contrastLevel } from '../data/ambient';
import { SURFACE_PRESETS } from '../data/surfaces';
import { decodeShare, encodeShare, sanitizeScene, sceneFromJson, sceneToJson, slimJson } from '../core/serialize';
import {
  BOX_PRESETS, BoxKind, GENERIC_LENSES, Item, Measure, Model, PROJECTOR_COLORS, Person, Plot, Projector, RESOLUTIONS, Scene, Screen,
  aspectOf, makeBox, makeMeasure, makeModel, makePerson, measureLengths, makePlot, makeProjector, makeScreen, personShape, plotHeight,
} from '../core/types';
import { Units, fmtArea, fmtDiagonalInches, fmtLen, fmtNum, fmtPct, fmtSmall, fromDisplay, toDisplay } from '../core/units';
import { DEG, Vec3, add, dist, mulMTV, mulMV, sub, scale as vscale, v3 } from '../core/vec';
import { LIBRARY, findLens, findModel } from '../data/library';
import { Store } from '../state/store';
import { GizmoMode, ViewName, Viewport } from '../view/viewport';
import { MenuEntry, ask, contextMenu, h, toast } from './dom';
import { chooseFromLibrary } from './library';
import { canSaveToFeed, saveToFeed } from '../venue/feed';
import { IMPORT_ACCEPT, type Asset, addVenue, changeVenue, exportAssets, getAsset, importAssets, loadMesh, persistAssets, readAssetFile } from '../view/assets';
import { Venue, planWidth, venueBytes, venueMvr, venueOf } from '../view/venues';
import type { CutFrom } from '../venue/look';
import type { LayerUse, VenueDef } from '../venue/types';
import { meshOf } from '../core/mesh';
import { download, loadAutosave, loadPlotFile, loadProjectorImage, pickFile, saveAutosave } from './files';

const LAYER_USES: [LayerUse, string][] = [['lines', 'Lines on the floor'], ['walls', 'Walls'], ['platform', 'Platform'], ['hidden', 'Hidden']];

type FieldKind = 'len' | 'deg' | 'pct' | 'num';

interface FieldSpec<T extends Item> {
  label: string;
  kind: FieldKind;
  get: (it: T) => number;
  set: (it: T, v: number) => Partial<T>;
  min?: number;
  max?: number;
  step?: number;
  /** Adds a slider with this range (in stored units). */
  slider?: (it: T) => [number, number];
  title?: string;
}

const ICONS: Record<Item['type'], string> = { projector: '◉', screen: '▭', box: '◼', person: '☻', plot: '▦', measure: '↔', model: '⬢' };

export class App {
  private store: Store;
  private view!: Viewport;
  private analysis!: SceneAnalysis;
  private analysedScene: Scene | null = null;
  private sidebar = h('aside', { id: 'sidebar' });
  private listEl = h('div', { class: 'item-list' });
  private inspectorEl = h('div', { class: 'inspector' });
  private resultsEl = h('div', { class: 'results' });
  private topbar = h('header', { id: 'topbar' });
  private banner = h('div', { id: 'banner', hidden: true });
  private structureKey = '';
  private syncers: (() => void)[] = [];
  private fitMode: FitMode = 'contain';
  private calc = { solve: 'width' as 'width' | 'distance' | 'ratio', ratio: 1.5, distance: 6, width: 4, aspect: 16 / 9, lumens: 10000 };

  constructor(root: HTMLElement, initial?: Scene) {
    this.store = new Store(initial);
    const viewportEl = h('div', { id: 'viewport' });
    const handle = h('button', { class: 'sheet-handle', 'aria-label': 'Show or hide the panel', onclick: () => this.sidebar.classList.toggle('collapsed') }, h('span', {}));
    this.sidebar.append(handle, h('div', { class: 'sidebar-scroll' }, this.listEl, this.inspectorEl, this.resultsEl));
    root.append(this.topbar, h('main', {}, viewportEl, this.sidebar), this.banner, h('div', { id: 'toasts' }));

    try {
      this.view = new Viewport(viewportEl, this.store);
    } catch (e) {
      viewportEl.append(h('div', { class: 'no-webgl' }, 'This browser could not start WebGL, which the 3D view needs. The calculator panel still works.'));
      console.error(e);
    }
    if (this.view) this.view.onContext = (id, x, y) => this.openContextMenu(id, x, y);
    this.store.onCommit = (s) => {
      void saveAutosave(sceneToJson(s));
      void persistAssets(new Set(s.items.flatMap((i) => (i.type === 'model' ? [i.assetId] : []))));
    };
    if (this.view) this.view.onAsset = (error) => {
      if (error) toast(error, 'error');
      // A mesh that has just loaded changes where light lands, so work it out again.
      this.analysedScene = null;
      this.refresh();
    };
    this.store.subscribe(() => this.refresh());
    this.buildTopbar();
    this.bindKeys();
    this.refresh();
  }

  // ───────────────────────── refresh cycle ─────────────────────────

  private refresh() {
    const scene = this.store.scene;
    if (scene !== this.analysedScene) {
      this.analysis = analyzeScene(scene);
      this.analysedScene = scene;
      this.view?.sync();
      this.view?.setAnalysis(this.analysis);
    } else this.view?.sync();

    const sel = this.store.selected;
    const key = [
      this.store.selectedId, scene.units, scene.items.map((i) => i.id + i.type).join(','),
      this.store.selectedIds.length, this.store.selectedItems.some((i) => i.groupId),
      sel?.type === 'projector' ? [sel.modelId, sel.lensId, sel.zoomMin, sel.zoomMax, sel.shiftVMax, sel.shiftHMax, sel.resX, sel.resY].join('|') : '',
      sel?.type === 'plot' ? sel.locked : '',
      // A venue's layers can only be listed once its file has been read back.
      sel?.type === 'model' && !!this.planOf(sel.id),
      scene.items.filter((i) => i.type === 'screen').map((i) => i.name).join(','),
    ].join('~');
    if (key !== this.structureKey) {
      const selectionChanged = !this.structureKey.startsWith(this.store.selectedId + '~');
      this.structureKey = key;
      this.buildInspector();
      // On a phone the list fills the sheet, so bring the selected item's settings into view.
      if (selectionChanged && this.store.selectedId && matchMedia('(max-width: 820px)').matches) {
        this.sidebar.classList.remove('collapsed');
        this.inspectorEl.scrollIntoView({ block: 'start' });
      }
    }
    for (const s of this.syncers) s();
    this.buildList();
    this.buildResults();
    this.updateTopbar();
  }

  private get units(): Units {
    return this.store.scene.units;
  }

  // ───────────────────────── top bar ─────────────────────────

  private topButtons: Record<string, HTMLButtonElement> = {};

  private buildTopbar() {
    const btn = (id: string, label: string, title: string, onclick: () => void, cls = '') => {
      const b = h('button', { class: cls, title, onclick }, label);
      this.topButtons[id] = b;
      return b;
    };
    const menu = (label: string, title: string, entries: [string, () => void][]) => {
      const pop = h('div', { class: 'menu-pop', hidden: true },
        entries.map(([text, fn]) => h('button', { onclick: () => { pop.hidden = true; fn(); } }, text)));
      // The pop-up lives on <body> and is placed from the button's position, clamped
      // so it always stays inside the window (the File menu sits at the right edge).
      const open = () => {
        pop.hidden = false;
        const r = b.getBoundingClientRect();
        const w = pop.offsetWidth, ph = pop.offsetHeight, m = 8;
        const left = Math.max(m, Math.min(r.left, window.innerWidth - w - m));
        const top = r.bottom + 4 + ph > window.innerHeight - m ? Math.max(m, r.top - 4 - ph) : r.bottom + 4;
        pop.style.left = `${left}px`;
        pop.style.top = `${top}px`;
      };
      const b: HTMLButtonElement = h('button', {
        title, class: 'menu-btn', 'aria-haspopup': 'menu',
        onclick: (e: Event) => { e.stopPropagation(); const was = pop.hidden; closeMenus(); if (was) open(); },
      }, label, ' ▾');
      document.body.append(pop);
      return h('div', { class: 'menu' }, b);
    };
    const closeMenus = () => document.querySelectorAll<HTMLElement>('.menu-pop').forEach((m) => (m.hidden = true));
    document.addEventListener('click', closeMenus);
    window.addEventListener('resize', closeMenus);
    this.topbar.addEventListener('scroll', closeMenus);

    const setItems: [string, () => void][] = (Object.keys(BOX_PRESETS) as BoxKind[]).map((k) => [BOX_PRESETS[k].name, () => this.addBox(k)]);
    setItems.push(['Person', () => this.store.add(makePerson({ name: this.uniqueName('Person'), position: v3(1, 0, 1) }))]);
    // A building from a DWG or DXF plan or a venue file, a scanned space, set piece or person (.glb, .obj, .ply, .stl), or a Gaussian splat as a backdrop.
    setItems.push(['Import venue, 3D model or splat…', () => void this.addModel()]);
    setItems.push(['Venue from a library…', () => void this.addFromLibrary()]);

    this.topbar.append(
      h('div', { class: 'brand' }, h('span', { class: 'logo' }, '◉'), 'Throw Calc'),
      h('div', { class: 'group' },
        btn('addProjector', '+ Projector', 'Add a projector', () => this.addProjector(), 'primary'),
        btn('addScreen', '+ Screen', 'Add a projection screen', () => this.addScreen()),
        menu('+ Set', 'Add walls, truss, risers, speakers, people, or import a venue plan, 3D model or Gaussian splat', setItems),
        btn('addPlot', '+ Plot', 'Upload a stage or lighting plot (image or PDF) as a scaled underlay', () => void this.addPlot()),
        btn('addMeasure', '+ Measure', 'Measure between two points and leave the dimension on the model (M). Clicks snap to corners.', () => void this.addMeasure()),
      ),
      h('div', { class: 'group' },
        btn('translate', 'Move', 'Move the selected item (W)', () => this.setMode('translate')),
        btn('rotate', 'Rotate', 'Rotate the selected item (E). Drag a ring: green pans, red tilts, blue rolls. Hold Shift for 15° steps.', () => this.setMode('rotate')),
      ),
      h('div', { class: 'group' },
        ...(['3d', 'top', 'front', 'side'] as ViewName[]).map((v) =>
          btn('view-' + v, v === '3d' ? '3D' : v[0].toUpperCase() + v.slice(1), `${v === '3d' ? '3D' : v} view`, () => { this.view?.setView(v); this.updateTopbar(); })),
      ),
      h('div', { class: 'group' },
        btn('beams', 'Beams', 'Show or hide the light volume', () => { if (this.view) { this.view.showBeams = !this.view.showBeams; this.view.setAnalysis(this.analysis); } this.updateTopbar(); }),
        btn('labels', 'Labels', 'Show or hide name labels', () => { if (this.view) { this.view.showLabels = !this.view.showLabels; this.view.sync(); } this.updateTopbar(); }),
        btn('units', 'm', 'Switch between metres and feet', () => this.store.update((s) => ({ ...s, units: s.units === 'm' ? 'ft' : 'm' }))),
      ),
      h('div', { class: 'group' },
        btn('undo', '↶', 'Undo (Ctrl+Z)', () => this.store.undo()),
        btn('redo', '↷', 'Redo (Ctrl+Shift+Z)', () => this.store.redo()),
      ),
      h('div', { class: 'group right' },
        btn('share', 'Share link', 'Copy a link that opens this layout', () => void this.share()),
        menu('File', 'Open, save and export', [
          ['New empty layout', () => this.store.load({ version: 1, name: 'Untitled layout', units: this.units, items: [] })],
          ['Load demo stage', () => this.store.load({ ...demoScene(), units: this.units })],
          ['Open layout file…', () => void this.openFile()],
          ['Save layout file', () => void this.saveFile()],
          ['Save picture (PNG)', () => this.savePicture()],
          ['Save report (text)', () => download(`${slug(this.store.scene.name)}-report.txt`, this.reportText(), 'text/plain')],
        ]),
      ),
    );
  }

  private updateTopbar() {
    const b = this.topButtons;
    b.undo.disabled = !this.store.canUndo;
    b.redo.disabled = !this.store.canRedo;
    b.units.textContent = this.units === 'm' ? 'Metres' : 'Feet';
    if (!this.view) return;
    b.translate.classList.toggle('on', this.view.mode === 'translate');
    b.rotate.classList.toggle('on', this.view.mode === 'rotate');
    for (const v of ['3d', 'top', 'front', 'side']) b['view-' + v].classList.toggle('on', this.view.view === v);
    b.beams.classList.toggle('on', this.view.showBeams);
    b.labels.classList.toggle('on', this.view.showLabels);
  }

  private setMode(m: GizmoMode) {
    this.view?.setMode(m);
    this.updateTopbar();
  }

  private bindKeys() {
    window.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        if (typing) return;
        e.preventDefault();
        e.shiftKey ? this.store.redo() : this.store.undo();
      } else if (mod && e.key.toLowerCase() === 'y' && !typing) {
        e.preventDefault();
        this.store.redo();
      } else if (typing || document.querySelector('dialog[open]')) return;
      else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); this.duplicate(); }
      else if (mod && e.key.toLowerCase() === 'c') { if (!String(getSelection() ?? '')) this.copy(); }
      else if (mod && e.key.toLowerCase() === 'x') { if (this.copy()) this.deleteSelected(); }
      else if (mod && e.key.toLowerCase() === 'v') this.paste();
      else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); this.store.selectMany(this.store.scene.items.filter((i) => i.visible && !(i.type === 'plot' && i.locked)).map((i) => i.id)); }
      else if (mod && e.key.toLowerCase() === 'g') { e.preventDefault(); e.shiftKey ? this.store.ungroupSelected() : this.store.groupSelected(); }
      else if (mod) return;
      else if (e.key === 'Delete' || e.key === 'Backspace') this.deleteSelected();
      else if (e.key === 'Escape') { this.endPick(); this.store.select(null); }
      else if (e.key.toLowerCase() === 'w') this.setMode('translate');
      else if (e.key.toLowerCase() === 'e') this.setMode('rotate');
      else if (e.key.toLowerCase() === 'm') void this.addMeasure();
    });
  }

  // ───────────────────────── adding things ─────────────────────────

  private uniqueName(baseName: string): string {
    const names = new Set(this.store.scene.items.map((i) => i.name));
    if (!names.has(baseName)) return baseName;
    for (let n = 2; ; n++) if (!names.has(`${baseName} ${n}`)) return `${baseName} ${n}`;
  }

  private addProjector() {
    const n = this.store.scene.items.filter((i) => i.type === 'projector').length;
    const screen = this.store.scene.items.find((i): i is Screen => i.type === 'screen');
    let p = makeProjector({ name: this.uniqueName('Projector'), color: PROJECTOR_COLORS[n % PROJECTOR_COLORS.length], position: v3(n * 0.8, 2, 5) });
    if (screen) {
      // Start somewhere useful: squarely in front of the first screen, filling it.
      p = { ...p, position: add(screen.position, mulMV(poseMatrix(screen), v3(0, screen.height / 2, 5))) };
      p = { ...p, ...fitMovingProjector(p, screen, 'contain').patch } as Projector;
    }
    this.store.add(p);
  }

  private addScreen() {
    this.store.add(makeScreen({ name: this.uniqueName('Screen'), position: v3(0, 1, -3) }));
  }

  private addBox(kind: BoxKind) {
    const y = kind === 'truss' ? 4.5 : 0;
    this.store.add(makeBox(kind, { name: this.uniqueName(BOX_PRESETS[kind].name), position: v3(2, y, 1) }));
  }

  /** Click two points; the dimension stays on the model as an item. With an id, re-picks that measurement. */
  private async addMeasure(id?: string) {
    if (!this.view) return;
    const snapHint = 'Clicks snap to corners, screen centres, lenses and other measurements.';
    this.showBanner(`Measure: click the first point. ${snapHint}`);
    const a = await this.view.pickPoint(id, { snap: true, mark: true });
    if (!a) return this.endPick();
    this.showBanner('Now click the second point.');
    const b = await this.view.pickPoint(id, { snap: true, mark: true });
    if (!b) return this.endPick();
    this.endPick();
    const r = (n: number) => Math.round(n * 1e4) / 1e4;
    const patch = { position: { x: r(a.x), y: r(a.y), z: r(a.z) }, delta: { x: r(b.x - a.x), y: r(b.y - a.y), z: r(b.z - a.z) } };
    if (id && this.store.item(id)) this.store.patch(id, patch as Partial<Item>, true, true);
    else this.store.add(makeMeasure({ name: this.uniqueName('Measurement'), ...patch }));
  }

  private async addPlot() {
    const file = await pickFile('image/png,image/jpeg,image/webp,image/gif,image/svg+xml,application/pdf,.pdf');
    if (!file) return;
    try {
      let img = await loadPlotFile(file);
      if (img.pages > 1) {
        const ans = await ask('Which page?', `This PDF has ${img.pages} pages. Page to use:`, '1');
        const page = Math.round(Number(ans));
        if (ans !== null && page > 1 && page <= img.pages) img = await loadPlotFile(file, page);
      }
      const plot = makePlot(img.dataUrl, img.width, img.height, {
        name: this.uniqueName(file.name.replace(/(\.venue)?\.[^.]+$/, '').slice(0, 40) || 'Plot'),
        position: v3(0, 0.01, 0),
      });
      this.store.add(plot);
      toast('Plot added. Use “Calibrate scale” so it matches real-world size.');
    } catch (e) {
      console.error(e);
      toast('That file could not be read as an image or PDF.', 'error');
    }
  }

  // ───────────────────────── selection actions ─────────────────────────

  private duplicate() {
    const items = this.store.selectedItems;
    if (items.length) this.store.addMany(cloneItems(items, this.store.scene.items, v3(0.5, 0, 0)));
  }

  private deleteSelected() {
    this.store.removeMany(this.store.selectedIds);
  }

  /** Copy the selection. It is kept in this tab and in local storage, so it can be pasted into another Throw Calc tab. */
  private copy(): boolean {
    const items = this.store.selectedItems;
    if (!items.length) return false;
    this.clipboard = { items: structuredClone(items), pastes: 0 };
    try {
      // Plot images are too big for local storage; they still paste within this tab.
      const json = JSON.stringify({ at: Date.now(), items: items.filter((i) => i.type !== 'plot') });
      this.clipboardSeen = json;
      localStorage.setItem(CLIPBOARD_KEY, json);
    } catch { /* storage full or blocked: in-tab paste still works */ }
    toast(items.length === 1 ? `Copied ${items[0].name}.` : `Copied ${items.length} items.`);
    return true;
  }

  private paste() {
    let stored: string | null = null;
    try { stored = localStorage.getItem(CLIPBOARD_KEY); } catch { /* blocked */ }
    if (stored && stored !== this.clipboardSeen) {
      // Something was copied in another Throw Calc tab since our own last copy.
      this.clipboardSeen = stored;
      try {
        const items = sanitizeScene({ items: JSON.parse(stored).items }).items;
        if (items.length) this.clipboard = { items, pastes: 0 };
      } catch { /* not ours */ }
    }
    const clip = this.clipboard;
    if (!clip || !clip.items.length) { toast('Nothing to paste yet. Copy an item first.', 'error'); return; }
    clip.pastes++;
    // Each paste steps a little further so copies do not stack exactly on top of each other.
    this.store.addMany(cloneItems(clip.items, this.store.scene.items, v3(0.5 * clip.pastes, 0, 0.5 * clip.pastes)));
  }

  /** Right-click / long-press menu for an item (or for empty space when id is null). */
  private openContextMenu(id: string | null, x: number, y: number) {
    const store = this.store;
    if (id && !store.isSelected(id)) store.select(id);
    const items = id ? store.selectedItems : [];
    const n = items.length;
    const what = n > 1 ? ` ${n} items` : '';
    const entries: (MenuEntry | 'sep')[] = [];
    if (n) {
      entries.push(
        { label: `Duplicate${what}`, hint: 'Ctrl+D', run: () => this.duplicate() },
        { label: `Copy${what}`, hint: 'Ctrl+C', run: () => void this.copy() },
        { label: `Cut${what}`, hint: 'Ctrl+X', run: () => { if (this.copy()) this.deleteSelected(); } },
      );
    }
    entries.push({ label: 'Paste', hint: 'Ctrl+V', run: () => this.paste() });
    if (n) {
      const grouped = items.some((i) => i.groupId);
      const allHidden = items.every((i) => !i.visible);
      entries.push('sep');
      if (n > 1) entries.push({ label: 'Group', hint: 'Ctrl+G', run: () => store.groupSelected() });
      if (grouped) entries.push({ label: 'Ungroup', hint: 'Ctrl+Shift+G', run: () => store.ungroupSelected() });
      entries.push({
        label: allHidden ? 'Show' : 'Hide',
        run: () => store.update((s) => ({ ...s, items: s.items.map((i) => (store.isSelected(i.id) ? { ...i, visible: allHidden } : i)) })),
      });
      entries.push('sep', { label: `Delete${what}`, hint: 'Del', danger: true, run: () => this.deleteSelected() });
    } else {
      entries.push({ label: 'Select all', hint: 'Ctrl+A', run: () => store.selectMany(store.scene.items.filter((i) => i.visible).map((i) => i.id)) });
    }
    contextMenu(x, y, entries);
  }

  private clipboard: { items: Item[]; pastes: number } | null = null;
  private clipboardSeen: string | undefined;

  // ───────────────────────── files and sharing ─────────────────────────

  private async openFile() {
    const file = await pickFile('.json,application/json');
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      await importAssets(raw?.assets);
      this.store.load(sanitizeScene(raw));
      toast('Layout opened.');
    } catch {
      toast('That file is not a Throw Calc layout.', 'error');
    }
  }

  /** Save the layout, with any imported 3D files inside it so it opens on another device. */
  private async saveFile() {
    const scene = this.store.scene;
    const name = `${slug(scene.name)}.throwcalc.json`;
    const ids = scene.items.flatMap((i) => (i.type === 'model' ? [i.assetId] : []));
    if (!ids.length) return download(name, sceneToJson(scene, true));
    const assets = await exportAssets(ids);
    if (!assets) toast('The imported 3D files are too big to put in the layout file, so it was saved without them. Import them again after opening it.', 'error');
    download(name, new Blob([JSON.stringify({ ...scene, ...(assets ? { assets } : {}) })], { type: 'application/json' }));
  }

  /** A venue knows its own units, and is what the show stands in, not what it projects on. */
  private placeVenue(asset: Asset, size: { x: number; y: number; z: number }) {
    const { def } = venueOf(asset.bytes);
    this.store.add(makeModel(asset.id, asset.name, 'mesh', { name: this.uniqueName(def.name.slice(0, 40)), size, isTarget: false }));
    toast(['Venue added. Check its width in the panel, and set its layers as walls or platforms.', ...(asset.notes ?? [])].join(' '));
  }

  /** Bring in a venue from a company's own library, by the private link pasted in once. */
  private async addFromLibrary() {
    const venue = await chooseFromLibrary();
    if (!venue) return;
    try {
      const asset = addVenue(venue, venue.notes);
      await loadMesh(asset.id);
      const m = meshOf(asset.id, false)!;
      this.placeVenue(asset, { x: m.max.x - m.min.x, y: m.max.y - m.min.y, z: m.max.z - m.min.z });
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : 'That venue could not be drawn.', 'error');
    }
  }

  /** Import a venue, a 3D model or a Gaussian splat. */
  private async addModel() {
    const file = await pickFile(IMPORT_ACCEPT);
    if (!file) return;
    try {
      const asset = await readAssetFile(file);
      const name = this.uniqueName(file.name.replace(/\.[^.]+$/, '').slice(0, 40) || 'Model');
      if (asset.kind === 'splat') {
        this.store.add(makeModel(asset.id, asset.name, 'splat', { name }));
        toast('Splat added as a backdrop. Beams pass through it, so import a mesh of the space too if you need to check light on its surfaces.');
        return;
      }
      toast('Reading the model…');
      const parsed = await loadMesh(asset.id);
      const m = meshOf(asset.id, false)!;
      const size = { x: m.max.x - m.min.x, y: m.max.y - m.min.y, z: m.max.z - m.min.z };
      if (asset.format === 'venue') {
        this.placeVenue(asset, size);
        return;
      }
      const big = Math.max(size.x, size.y, size.z);
      // Nothing on a stage is hundreds of metres across, so a file that big is in millimetres (or centimetres).
      const scale = big > 200 ? (big * 0.001 < 0.5 ? 0.01 : 0.001) : 1;
      this.store.add(makeModel(asset.id, asset.name, 'mesh', { name, size, scale, isTarget: parsed.triangles > 0 }));
      const dims = `${fmtLen(size.x * scale, this.units)} × ${fmtLen(size.y * scale, this.units)} × ${fmtLen(size.z * scale, this.units)}`;
      toast(parsed.triangles
        ? `Model added: ${dims}.` + (scale !== 1 ? ` The file looks like it is in ${scale === 0.001 ? 'millimetres' : 'centimetres'}, so it was scaled to match. Change Scale in the panel if that is wrong.` : big < 0.05 ? ' That looks very small. Set the scale in the panel.' : '')
        : 'Point cloud added. It has no surfaces, so beams pass through it.');
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : 'That file could not be read.', 'error');
    }
  }

  /** The venue behind an item, if it is one drawn from a plan and its file is here. */
  private planOf(id: string): Venue | null {
    const m = this.store.item(id);
    const asset = m?.type === 'model' ? getAsset(m.assetId) : null;
    if (asset?.format !== 'venue') return null;
    try {
      const v = venueOf(asset.bytes);
      return v.def.kind === 'plan' ? v : null;
    } catch {
      return null;
    }
  }

  /**
   * Change a plan's settings. The model is centred on whatever is shown, so hiding a layer would
   * shift the building: `place` says where it goes instead, by default so nothing else moves.
   */
  private async changePlan(id: string, patch: Partial<VenueDef>, place?: (oldOffset: Vec3, newOffset: Vec3, m: Model) => Vec3) {
    const before = this.store.item(id) as Model | null;
    const old = before && meshOf(before.assetId, before.zUp);
    const asset = before && changeVenue(before.assetId, patch);
    if (!before || !old || !asset) return;
    try {
      await loadMesh(asset.id);
    } catch {
      toast('There is nothing left to show. Leave at least one layer on.', 'error');
      this.refresh();
      return;
    }
    const now = this.store.item(id) as Model | null;
    // Something newer got there first, such as an undo or a second change.
    if (!now || now.assetId !== before.assetId) return;
    const mesh = meshOf(asset.id, now.zUp)!;
    const stay = (a: Vec3, b: Vec3, m: Model) => add(m.position, mulMV(poseMatrix(m), vscale(sub(a, b), m.scale)));
    this.store.patch(id, {
      assetId: asset.id,
      size: { x: mesh.max.x - mesh.min.x, y: mesh.max.y - mesh.min.y, z: mesh.max.z - mesh.min.z },
      position: (place ?? stay)(old.offset, mesh.offset, now),
      // On its own: re-centring the building must not carry along what is grouped with it.
    } as Partial<Item>, true, true);
  }

  /** Look into a building: cut it away from above, the front or one side. Only the view changes, never the layout. */
  private cutFields(id: string): HTMLElement[] {
    const ways = [['', 'Whole building'], ['top', 'Cut from above'], ['front', 'Cut from the front'], ['side', 'Cut from the right']] as const;
    const way = h('select', { 'aria-label': 'Look inside' }, ways.map(([value, label]) => h('option', { value }, label)));
    const at = h('input', { type: 'range', min: 0, max: 1000, 'aria-label': 'How far it is cut' });
    const said = h('span', { class: 'unit' });
    const show = () => {
      const cut = this.view?.venueCut;
      way.value = cut?.from ?? '';
      at.disabled = !cut;
      const reach = cut && this.view!.venueReach(id, cut.from);
      if (!cut || !reach) { said.textContent = ''; return; }
      if (document.activeElement !== at) at.value = String(Math.round((1000 * (cut.at - reach[0])) / Math.max(reach[1] - reach[0], 0.01)));
      said.textContent = fmtLen(cut.at, this.units);
    };
    const cut = (part: number) => {
      const from = way.value as CutFrom;
      const reach = from && this.view?.venueReach(id, from);
      this.view?.cutVenue(reach ? { from, at: reach[0] + (reach[1] - reach[0]) * part } : null);
      show();
    };
    way.addEventListener('change', () => { at.value = '500'; cut(0.5); });
    at.addEventListener('input', () => cut(Number(at.value) / 1000));
    this.syncers.push(show);
    return [h('div', { class: 'grid2' },
      h('label', { class: 'field', title: 'Only changes what you see. The building still blocks beams.' }, h('span', { class: 'lbl' }, 'Look inside'), way),
      h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Cut at ', said), at),
    )];
  }

  /** The panel for a venue drawn from a plan: how wide it is and what each layer is. */
  private planFields(id: string, plan: Venue): HTMLElement[] {
    const def = () => this.planOf(id)?.def;
    const width = h('input', { type: 'number', step: 0.1, min: 0.01, inputMode: 'decimal' });
    width.addEventListener('change', () => {
      const v = this.planOf(id);
      const now = v && planWidth(v);
      const want = fromDisplay(Number(width.value), this.units);
      if (!now || !(want > 0) || want > 5000) return this.refresh();
      // Grow about the middle.
      void this.changePlan(id, { metresPerUnit: (v.def.metresPerUnit * want) / now }, (_a, _b, m) => m.position);
    });
    this.syncers.push(() => {
      const v = this.planOf(id);
      if (v && document.activeElement !== width) width.value = String(+toDisplay(planWidth(v), this.units).toFixed(3));
    });
    const setLayer = (name: string, patch: { use?: LayerUse; height?: number }) => {
      const d = def();
      if (d) void this.changePlan(id, { layers: d.layers.map((l) => (l.name === name ? { ...l, ...patch } : l)) });
    };
    const rows = plan.def.layers.map(({ name }) => {
      const use = h('select', { 'aria-label': `${name} is` }, LAYER_USES.map(([value, label]) => h('option', { value }, label)));
      use.addEventListener('change', () => setLayer(name, { use: use.value as LayerUse }));
      const height = h('input', { type: 'number', step: 0.1, min: 0.01, inputMode: 'decimal', 'aria-label': `Height of ${name}` });
      height.addEventListener('change', () => {
        const v = fromDisplay(Number(height.value), this.units);
        if (v > 0 && v <= 200) setLayer(name, { height: v });
        else this.refresh();
      });
      const tall = h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Height'), h('span', { class: 'num' }, height, h('span', { class: 'unit' }, this.units)));
      this.syncers.push(() => {
        const l = def()?.layers.find((x) => x.name === name);
        if (!l) return;
        use.value = l.use;
        tall.style.display = l.use === 'walls' || l.use === 'platform' ? '' : 'none';
        if (document.activeElement !== height) height.value = String(+toDisplay(l.height, this.units).toFixed(3));
      });
      return h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', { class: 'lbl' }, name), use), tall);
    });
    return [
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Overall width'), h('span', { class: 'num' }, width, h('span', { class: 'unit' }, this.units)))),
      h('h4', {}, 'Layers'),
      ...rows,
    ];
  }

  /** A venue's settings with what was changed on the item itself, its scale and which way up it is, put into them. */
  private venueAsSet(m: Model): Venue | null {
    const asset = getAsset(m.assetId);
    if (asset?.format !== 'venue') return null;
    const { def, geometry } = venueOf(asset.bytes);
    return { def: { ...def, metresPerUnit: def.metresPerUnit * m.scale, zUp: def.zUp || m.zUp }, geometry };
  }

  /** Save a venue on its own, for another show or another app. */
  private saveVenue(id: string) {
    const m = this.store.item(id) as Model;
    const v = this.venueAsSet(m);
    if (v) download(`${slug(m.name)}.venue.json`, new Blob([venueBytes({ def: { ...v.def, name: m.name }, geometry: v.geometry })], { type: 'application/json' }));
  }

  private savesBack(m: Model): boolean {
    const asset = getAsset(m.assetId);
    return asset?.format === 'venue' && canSaveToFeed(venueOf(asset.bytes).def.id);
  }

  /** Put a venue's size and layers right in the library it was opened from, for everyone. */
  private async saveVenueBack(id: string, button: HTMLButtonElement) {
    const v = this.venueAsSet(this.store.item(id) as Model);
    if (!v) return;
    button.disabled = true;
    try {
      await saveToFeed(v.def);
      toast('Corrections saved. Everyone who opens this venue from now on gets it like this.');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'The corrections could not be saved.', 'error');
    } finally {
      button.disabled = false;
    }
  }

  /** Save a venue as an MVR scene, standing where it stands here. */
  private async saveVenueMvr(id: string) {
    const m = this.store.item(id) as Model;
    const asset = getAsset(m.assetId);
    const offset = meshOf(m.assetId, m.zUp)?.offset;
    if (asset?.format !== 'venue' || !offset) return;
    const r = poseMatrix(m), s = m.scale;
    const at = add(m.position, mulMV(r, vscale(offset, s)));
    const place = new Matrix4().set(
      r[0] * s, r[1] * s, r[2] * s, at.x,
      r[3] * s, r[4] * s, r[5] * s, at.y,
      r[6] * s, r[7] * s, r[8] * s, at.z,
      0, 0, 0, 1,
    );
    try {
      const bytes = await venueMvr(asset.bytes, m.name, place);
      if (bytes) download(`${slug(m.name)}.mvr`, new Blob([bytes], { type: 'application/octet-stream' }));
      else toast('An MVR holds solid things only. Set a layer as walls or a platform first.', 'error');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'The MVR could not be made.', 'error');
    }
  }

  /** Scale an imported model from two clicked points a known distance apart. */
  private async calibrateModel(id: string) {
    if (!this.view) return;
    this.showBanner('Set size: click the first of two points on the model you know the distance between.');
    const a = await this.view.pickPoint(undefined, { snap: false, mark: true });
    if (!a) return this.endPick();
    this.showBanner('Now click the second point.');
    const b = await this.view.pickPoint(undefined, { snap: false, mark: true });
    if (!b) return this.endPick();
    const measured = dist(a, b);
    const ans = await ask('Real distance', `Distance between the two points (${this.units}):`, '', 'For example the width of a doorway or the height of the person.');
    const real = fromDisplay(Number(ans), this.units);
    const m = this.store.item(id) as Model | null;
    if (ans !== null && m && real > 0 && measured > 1e-6) {
      const k = real / measured;
      if (this.planOf(id)) {
        // Only the drawing grows. The heights were typed in metres and are right already.
        const d = this.planOf(id)!.def;
        await this.changePlan(id, { metresPerUnit: d.metresPerUnit * k }, (before, after, now) => {
          const p = sub(mulMTV(poseMatrix(now), sub(a, now.position)), before);
          return sub(a, mulMV(poseMatrix(now), add(v3(p.x * k, p.y, p.z * k), after)));
        });
        toast(`Venue scaled by ${fmtNum(k, 3)}.`);
        return this.endPick();
      }
      // Scale about the first point so it stays where it is.
      this.store.patch(id, { scale: m.scale * k, position: add(a, vscale(sub(m.position, a), k)) } as Partial<Item>, true, true);
      toast(`Model scaled by ${fmtNum(k, 3)}.`);
    } else if (ans !== null) toast('That distance could not be used.', 'error');
    this.endPick();
  }

  /**
   * Copy a link to this layout. Online, the layout is stored on the server and the link is a short
   * one (…/s/abc12345). Offline, or if that fails, the whole layout is packed into the link instead.
   */
  private async share() {
    const scene = this.store.scene;
    const hasFiles = scene.items.some((i) => i.type === 'plot' || i.type === 'model' || (i.type === 'projector' && i.image));
    const note = hasFiles ? ' Uploaded plots, images and 3D models are too big for a link. Use File › Save layout file to include them.' : '';
    let short = false;
    const link = (async () => {
      const long = `${location.origin}${location.pathname}#l=${await encodeShare(scene)}`;
      history.replaceState(null, '', long);
      try {
        const res = await fetch(new URL('./api/share', location.href), {
          method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: slimJson(scene), signal: AbortSignal.timeout(8000),
        });
        const id = res.ok ? (await res.json())?.id : null;
        if (typeof id === 'string' && /^[0-9A-Za-z]{8}$/.test(id)) {
          short = true;
          return new URL(`./s/${id}`, location.href).href;
        }
      } catch { /* offline or no server: the long link still works */ }
      return long;
    })();
    const done = () => toast((short ? 'Short link copied.' : 'Link copied. It is the long kind because the short-link service could not be reached.') + note);
    try {
      // Handing the clipboard a promise keeps the copy tied to this click while the link is made (Safari needs that).
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': link.then((t) => new Blob([t], { type: 'text/plain' })) })]);
      done();
    } catch {
      const url = await link;
      try {
        await navigator.clipboard.writeText(url);
        done();
      } catch {
        await ask('Share link', 'Copy this link:', url);
      }
    }
  }

  private savePicture() {
    if (!this.view) return;
    this.view.renderer.domElement.toBlob((b) => b && download(`${slug(this.store.scene.name)}.png`, b));
  }

  // ───────────────────────── item list ─────────────────────────

  private pressTimer = 0;
  private suppressClick = false;

  private buildList() {
    const scene = this.store.scene;
    const worst = new Map<string, string>();
    for (const w of this.analysis.warnings) {
      const cur = worst.get(w.itemId);
      if (w.level === 'error' || (w.level === 'warn' && cur !== 'error')) worst.set(w.itemId, w.level);
    }
    const groupNumbers = new Map<string, number>();
    for (const it of scene.items) if (it.groupId && !groupNumbers.has(it.groupId)) groupNumbers.set(it.groupId, groupNumbers.size + 1);
    const nameInput = h('input', {
      class: 'scene-name', value: scene.name, 'aria-label': 'Layout name',
      onchange: (e: Event) => this.store.update((s) => ({ ...s, name: (e.target as HTMLInputElement).value || 'Untitled layout' })),
    });
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active.classList.contains('scene-name')) return; // don't rebuild under the cursor
    this.listEl.replaceChildren(
      nameInput,
      ...scene.items.map((it): HTMLElement =>
        h('div', {
          class: `item-row${this.store.isSelected(it.id) ? ' selected' : ''}${it.id === this.store.selectedId && this.store.selectedIds.length > 1 ? ' primary' : ''}${it.visible ? '' : ' hidden-item'}`,
          onclick: (e: MouseEvent) => {
            if (this.suppressClick) { this.suppressClick = false; return; }
            this.store.select(it.id, e.shiftKey || e.ctrlKey || e.metaKey ? 'toggle' : 'set');
          },
          oncontextmenu: (e: MouseEvent) => { e.preventDefault(); this.openContextMenu(it.id, e.clientX, e.clientY); },
          // iOS does not send contextmenu for a long press, so time it ourselves.
          onpointerdown: (e: PointerEvent) => {
            if (e.pointerType === 'mouse') return;
            clearTimeout(this.pressTimer);
            const { clientX, clientY } = e;
            this.pressTimer = window.setTimeout(() => { this.suppressClick = true; this.openContextMenu(it.id, clientX, clientY); }, 550);
          },
          onpointerup: () => clearTimeout(this.pressTimer),
          onpointercancel: () => clearTimeout(this.pressTimer),
          onpointermove: (e: PointerEvent) => { if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) clearTimeout(this.pressTimer); },
        },
          h('span', { class: 'icon', style: it.type === 'projector' ? { color: it.color } : {} }, ICONS[it.type]),
          h('span', { class: 'name' }, it.name),
          it.groupId ? h('span', { class: 'group-tag', title: 'In a group: selected, moved and turned together' }, `G${groupNumbers.get(it.groupId)}`) : null,
          worst.has(it.id) ? h('span', { class: `dot ${worst.get(it.id)}`, title: worst.get(it.id) === 'error' ? 'Has problems' : 'Has warnings' }) : null,
          h('button', {
            class: 'eye', title: it.visible ? 'Hide (ignored by the calculation)' : 'Show',
            onclick: (e: Event) => { e.stopPropagation(); this.store.patch(it.id, { visible: !it.visible }); },
          }, it.visible ? 'Hide' : 'Show'),
        )),
      ...(scene.items.length ? [] : [h('p', { class: 'hint' }, 'Nothing here yet. Add a screen and a projector from the bar above.')]),
    );
  }

  // ───────────────────────── inspector ─────────────────────────

  private field<T extends Item>(id: string, spec: FieldSpec<T>): HTMLElement {
    const conv = {
      toUi: (v: number) => (spec.kind === 'len' ? toDisplay(v, this.units) : spec.kind === 'pct' ? v * 100 : v),
      fromUi: (v: number) => (spec.kind === 'len' ? fromDisplay(v, this.units) : spec.kind === 'pct' ? v / 100 : v),
    };
    const dp = spec.kind === 'len' ? 3 : spec.kind === 'pct' ? 1 : spec.kind === 'deg' ? 2 : 3;
    const show = (v: number) => String(+conv.toUi(v).toFixed(dp));
    const unit = spec.kind === 'len' ? this.units : spec.kind === 'deg' ? '°' : spec.kind === 'pct' ? '%' : '';
    const input = h('input', { type: 'number', step: spec.step ?? (spec.kind === 'deg' ? 1 : spec.kind === 'pct' ? 1 : 0.1), inputMode: 'decimal' });
    const cur = () => this.store.item(id) as T | null;
    const apply = (raw: number, commit: boolean) => {
      const it = cur();
      if (!it || !Number.isFinite(raw)) return;
      let v = conv.fromUi(raw);
      if (spec.min !== undefined) v = Math.max(spec.min, v);
      if (spec.max !== undefined) v = Math.min(spec.max, v);
      this.store.patch(id, spec.set(it, v) as Partial<Item>, commit);
    };
    input.addEventListener('input', () => apply(input.valueAsNumber, false));
    input.addEventListener('change', () => { apply(input.valueAsNumber, true); const it = cur(); if (it) input.value = show(spec.get(it)); });

    let slider: HTMLInputElement | null = null;
    if (spec.slider) {
      slider = h('input', { type: 'range', 'aria-label': spec.label });
      slider.addEventListener('input', () => apply(slider!.valueAsNumber, false));
      slider.addEventListener('change', () => apply(slider!.valueAsNumber, true));
    }
    this.syncers.push(() => {
      const it = cur();
      if (!it) return;
      if (document.activeElement !== input) input.value = show(spec.get(it));
      if (slider && spec.slider) {
        const [lo, hi] = spec.slider(it);
        slider.min = String(conv.toUi(lo));
        slider.max = String(conv.toUi(hi));
        slider.step = String(spec.kind === 'pct' ? 0.5 : spec.kind === 'deg' ? 1 : 0.01);
        slider.disabled = hi - lo < 1e-9;
        if (document.activeElement !== slider) slider.value = String(conv.toUi(spec.get(it)));
      }
    });
    return h('label', { class: `field${slider ? ' with-slider' : ''}`, title: spec.title },
      h('span', { class: 'lbl' }, spec.label),
      slider,
      h('span', { class: 'num' }, input, unit ? h('span', { class: 'unit' }, unit) : null),
    );
  }

  /** Typical gains for common surfaces; picking one fills in the Gain field. */
  private surfacePicker(id: string): HTMLElement {
    const sel = h('select', { 'aria-label': 'Typical surface' },
      h('option', { value: '' }, 'Custom gain'),
      ...SURFACE_PRESETS.map((p, i) => h('option', { value: String(i), title: p.note }, `${p.name} (typ. ${p.gain.toFixed(1)})`)),
    );
    sel.addEventListener('change', () => {
      const p = SURFACE_PRESETS[Number(sel.value)];
      if (sel.value !== '' && p) this.store.patch(id, { gain: p.gain } as Partial<Item>);
    });
    this.syncers.push(() => {
      const it = this.store.item(id) as Screen | null;
      if (!it || document.activeElement === sel) return;
      // Keep the chosen preset while its gain still matches; otherwise show the first match, or Custom.
      const chosen = SURFACE_PRESETS[Number(sel.value)];
      if (sel.value !== '' && chosen && Math.abs(chosen.gain - it.gain) < 1e-6) return;
      const i = SURFACE_PRESETS.findIndex((p) => Math.abs(p.gain - it.gain) < 1e-6);
      sel.value = i < 0 ? '' : String(i);
    });
    const note = h('p', { class: 'hint' });
    this.syncers.push(() => {
      const p = sel.value === '' ? null : SURFACE_PRESETS[Number(sel.value)];
      note.textContent = p ? p.note : '';
      note.hidden = !p;
    });
    return h('div', {},
      h('label', { class: 'field', title: 'Typical on-axis gain for common surfaces. A starting point: check the figure for your actual material.' },
        h('span', { class: 'lbl' }, 'Surface'), sel),
      note);
  }

  private textField(id: string, label: string, key: 'name'): HTMLElement {
    const input = h('input', { type: 'text', maxLength: 80 });
    input.addEventListener('change', () => this.store.patch(id, { [key]: input.value || 'Item' } as Partial<Item>));
    this.syncers.push(() => { const it = this.store.item(id); if (it && document.activeElement !== input) input.value = it[key]; });
    return h('label', { class: 'field' }, h('span', { class: 'lbl' }, label), input);
  }

  private check<T extends Item>(id: string, label: string, get: (it: T) => boolean, set: (v: boolean) => Partial<T>, title = ''): HTMLElement {
    const input = h('input', { type: 'checkbox' });
    input.addEventListener('change', () => this.store.patch(id, set(input.checked) as Partial<Item>));
    this.syncers.push(() => { const it = this.store.item(id) as T | null; if (it) input.checked = get(it); });
    return h('label', { class: 'check', title }, input, label);
  }

  private poseFields(id: string, opts: { rot?: ('yaw' | 'pitch' | 'roll')[]; yLabel?: string; posTitle?: string } = {}): HTMLElement[] {
    const pos = (axis: 'x' | 'y' | 'z', label: string, title: string) =>
      this.field<Item>(id, { label, kind: 'len', title, get: (it) => it.position[axis], set: (it, v) => ({ position: { ...it.position, [axis]: v } }) });
    const rot = (key: 'yaw' | 'pitch' | 'roll', label: string, title: string, lim: number, range: number) =>
      this.field<Item>(id, { label, kind: 'deg', title, min: -lim, max: lim, slider: () => [-range, range], get: (it) => it[key], set: (_it, v) => ({ [key]: v }) });
    const out: HTMLElement[] = [
      h('h4', {}, 'Position'),
      h('div', { class: 'grid3' },
        pos('x', 'X', 'Across the stage. Positive is to the right as the audience sees it.'),
        pos('y', opts.yLabel ?? 'Height', 'Height above the floor.'),
        pos('z', 'Z', 'Depth. Positive is towards the audience, negative is upstage.'),
      ),
    ];
    const rots = opts.rot ?? ['yaw', 'pitch', 'roll'];
    if (opts.posTitle) out[0].textContent = opts.posTitle;
    if (!rots.length) return out;
    const kind = this.store.item(id)?.type;
    const turn = (by: number) => () => {
      const it = this.store.item(id);
      if (it) this.store.patch(id, { yaw: ((((it.yaw + by + 180) % 360) + 360) % 360) - 180 });
    };
    const add = (...els: (HTMLElement | null)[]) => out.push(...els.filter((e): e is HTMLElement => !!e));
    add(
      h('h4', {}, 'Rotation'),
      rots.includes('yaw') ? rot('yaw', 'Pan', 'Turn left (+) or right (−), seen from above.', 360, 180) : null,
      rots.includes('pitch') ? rot('pitch', 'Tilt', 'Tilt up (+) or down (−).', 90, 90) : null,
      rots.includes('roll') ? rot('roll', 'Roll', 'Roll about the viewing axis.', 180, 180) : null,
      h('div', { class: 'buttons' },
        h('button', {
          class: 'primary',
          title: kind === 'projector' ? 'Click a point in the 3D view; the projector pans and tilts to point its lens axis at it.' : 'Click a point in the 3D view; the item turns to face it.',
          onclick: () => void this.aimAt(id),
        }, kind === 'projector' ? 'Aim at a point…' : 'Face a point…'),
        h('button', { title: 'Turn a quarter turn to the left', onclick: turn(90) }, '⟲ 90°'),
        h('button', { title: 'Turn a quarter turn to the right', onclick: turn(-90) }, '⟳ 90°'),
        rots.includes('pitch') ? h('button', { title: 'Set tilt and roll back to zero', onclick: () => this.store.patch(id, { pitch: 0, roll: 0 }) }, 'Level') : null,
      ),
      h('p', { class: 'hint' }, 'Or press Rotate (E) and drag a ring in the 3D view. Hold Shift for 15° steps.'),
    );
    return out;
  }

  private buildInspector() {
    this.syncers = [];
    const it = this.store.selected;
    if (!it) {
      this.inspectorEl.replaceChildren(this.calculatorCard(), this.ambientCard());
      return;
    }
    const id = it.id;
    const body: (HTMLElement | null)[] = [this.textField(id, 'Name', 'name')];

    if (it.type === 'projector') body.push(...this.projectorFields(it));
    else if (it.type === 'screen') {
      const dim = (key: 'width' | 'height', label: string) =>
        this.field<Screen>(id, { label, kind: 'len', min: 0.05, get: (s) => s[key], set: (_s, v) => ({ [key]: v }) });
      body.push(
        h('div', { class: 'grid2' }, dim('width', 'Width'), dim('height', 'Height')),
        h('div', { class: 'chips' }, h('span', { class: 'lbl' }, 'Set height for'),
          ...([['16:9', 16 / 9], ['16:10', 1.6], ['4:3', 4 / 3], ['2.39:1', 2.39]] as [string, number][]).map(([label, a]) =>
            h('button', { onclick: () => { const s = this.store.item(id) as Screen; this.store.patch(id, { height: s.width / a }); } }, label))),
        this.surfacePicker(id),
        this.field<Screen>(id, { label: 'Gain', kind: 'num', min: 0.05, max: 10, step: 0.1, title: 'Screen gain on the projection axis. 1.0 is a matte white surface. Use the maker\'s figure if you have it.', get: (s) => s.gain, set: (_s, v) => ({ gain: v }) }),
        this.field<Screen>(id, { label: 'Extra light on this screen (lux)', kind: 'num', min: 0, max: 200000, step: 10, title: 'Light landing on this screen on top of the ambient level: spill from the stage wash, a street lamp, signage. Measure it with a lux meter at the screen, facing the audience, with the projector off.', get: (s) => s.extraLux ?? 0, set: (_s, v) => ({ extraLux: v > 0 ? v : undefined }) }),
        ...this.poseFields(id, { yLabel: 'Bottom edge' }),
      );
    } else if (it.type === 'box') {
      const dim = (key: 'width' | 'height' | 'depth', label: string) =>
        this.field<Extract<Item, { type: 'box' }>>(id, { label, kind: 'len', min: 0.01, get: (s) => s[key], set: (_s, v) => ({ [key]: v }) });
      body.push(
        h('div', { class: 'grid3' }, dim('width', 'Width'), dim('height', 'Height'), dim('depth', 'Depth')),
        this.check<Extract<Item, { type: 'box' }>>(id, 'Projection target (something you mean to project onto)', (b) => b.isTarget, (v) => ({ isTarget: v })),
        ...this.poseFields(id, { yLabel: 'Base height' }),
      );
    } else if (it.type === 'person') {
      body.push(
        this.field<Person>(id, { label: 'Height', kind: 'len', min: 0.5, max: 2.5, get: (p) => p.height, set: (_p, v) => ({ height: v }) }),
        ...this.poseFields(id, { rot: ['yaw'], yLabel: 'Feet at' }),
        h('div', { class: 'buttons' }, h('button', { onclick: () => this.viewFrom(id) }, 'See what they see')),
      );
    } else if (it.type === 'measure') {
      const readout = h('div', { class: 'measure-readout' });
      this.syncers.push(() => {
        const m = this.store.item(id) as Measure | null;
        if (!m) return;
        const l = measureLengths(m);
        const row = (k: string, v: string) => h('div', { class: 'kv' }, h('span', {}, k), h('b', {}, v));
        readout.replaceChildren(
          row('Distance', fmtLen(l.length, this.units)),
          row('Horizontal', fmtLen(l.horizontal, this.units)),
          row('Height difference', fmtLen(l.rise, this.units)),
        );
      });
      const end = (axis: 'x' | 'y' | 'z', label: string) =>
        this.field<Measure>(id, { label, kind: 'len', get: (m) => m.position[axis] + m.delta[axis], set: (m, v) => ({ delta: { ...m.delta, [axis]: v - m.position[axis] } }) });
      body.push(
        readout,
        ...this.poseFields(id, { rot: [], posTitle: 'First point (moving it moves the whole measurement)' }),
        h('h4', {}, 'Second point'),
        h('div', { class: 'grid3' }, end('x', 'X'), end('y', 'Height'), end('z', 'Z')),
        h('div', { class: 'buttons' }, h('button', { class: 'primary', title: 'Click two new points for this measurement', onclick: () => void this.addMeasure(id) }, 'Pick points again')),
      );
    } else if (it.type === 'model') {
      const info = h('p', { class: 'hint' });
      this.syncers.push(() => {
        const m = this.store.item(id) as Model | null;
        if (!m) return;
        const mesh = m.kind === 'mesh' ? meshOf(m.assetId, m.zUp) : null;
        const tris = mesh ? mesh.indices.length / 3 : 0;
        info.textContent = m.kind === 'splat'
          ? `${m.fileName}. A splat is a backdrop only: it has no surfaces, so beams pass through it and it is left out of the checks. Import a mesh of the same space to check light on it.`
          : this.planOf(id) ? `${m.fileName}. Its walls and platforms block beams. Lines on the floor do not.`
          : !mesh ? `${m.fileName}. The file is not loaded on this device. Import it again to see it.`
          : tris ? `${m.fileName}, ${fmtNum(tris)} triangles. Beams land on it and are blocked by it.`
          : `${m.fileName}. A point cloud has no surfaces, so beams pass through it.`;
      });
      const isMesh = it.kind === 'mesh';
      const plan = this.planOf(id);
      if (getAsset(it.assetId)?.format === 'venue') body.push(...this.cutFields(id));
      if (plan) body.push(...this.planFields(id, plan));
      body.push(
        info,
        plan ? null : h('div', { class: 'grid2' },
          this.field<Model>(id, { label: 'Scale', kind: 'num', min: 0.0001, max: 10000, step: 0.1, title: 'Metres per unit of the file. Use 0.001 for a file in millimetres, 0.0254 for inches.', get: (m) => m.scale, set: (_m, v) => ({ scale: v }) }),
          isMesh ? this.field<Model>(id, { label: 'Height', kind: 'len', min: 0.001, title: 'Overall height. Changing it rescales the whole model.', get: (m) => m.size.y * m.scale, set: (m, v) => (m.size.y > 0 ? { scale: v / m.size.y } : {}) }) : null,
        ),
        h('div', { class: 'buttons' },
          isMesh ? h('button', { class: 'primary', title: 'Click two points a known distance apart and type the real distance', onclick: () => void this.calibrateModel(id) }, 'Set size from two points') : null,
          getAsset(it.assetId)?.format === 'venue' ? h('button', { title: 'Save this venue as a file for another show, or for Pixel Map Maker', onclick: () => this.saveVenue(id) }, 'Save as a venue file') : null,
          this.savesBack(it) ? h('button', { title: 'Its size and layers go to the venue library for everyone. Its name here and where it stands do not.', onclick: (e: Event) => void this.saveVenueBack(id, e.currentTarget as HTMLButtonElement) }, 'Save corrections to the library') : null,
          getAsset(it.assetId)?.format === 'venue' ? h('button', { title: 'For Light and other software that reads MVR. Lines on the floor are left out.', onclick: () => void this.saveVenueMvr(id) }, 'Save as MVR') : null,
          plan ? null : h('button', { title: 'Turn it the other way up', onclick: () => { const m = this.store.item(id) as Model; this.store.patch(id, { roll: Math.abs(m.roll) > 90 ? 0 : 180 }); } }, 'Flip upside down'),
        ),
        plan ? null : this.check<Model>(id, 'Z is up in this file (stand it upright)', (m) => m.zUp, (v) => {
          const m = this.store.item(id) as Model;
          const mesh = m.kind === 'mesh' ? meshOf(m.assetId, v) : null;
          return { zUp: v, ...(mesh ? { size: { x: mesh.max.x - mesh.min.x, y: mesh.max.y - mesh.min.y, z: mesh.max.z - mesh.min.z } } : {}) };
        }),
        isMesh ? this.check<Model>(id, 'Projection target (something you mean to project onto)', (m) => m.isTarget, (v) => ({ isTarget: v })) : null,
        ...this.poseFields(id, { yLabel: isMesh ? 'Base height' : 'Height' }),
      );
    } else if (it.type === 'plot') {
      body.push(
        this.field<Plot>(id, { label: 'Width', kind: 'len', min: 0.01, title: 'Real-world width of the whole drawing.', get: (p) => p.width, set: (_p, v) => ({ width: v }) }),
        this.field<Plot>(id, { label: 'Opacity', kind: 'pct', min: 0.05, max: 1, slider: () => [0.05, 1], get: (p) => p.opacity, set: (_p, v) => ({ opacity: v }) }),
        h('div', { class: 'buttons' },
          h('button', { class: 'primary', title: 'Click two points a known distance apart', onclick: () => void this.calibratePlot(id) }, 'Calibrate scale'),
          h('button', { title: 'Click the point that should sit at the centre of the grid', onclick: () => void this.setPlotOrigin(id) }, 'Set origin'),
          h('button', { title: 'Stand the drawing up, for sections and elevations', onclick: () => { const p = this.store.item(id) as Plot; this.store.patch(id, { pitch: p.pitch ? 0 : 90 }); } }, 'Flat / upright'),
        ),
        this.check<Plot>(id, 'Lock in place (clicks pass through to the floor)', (p) => p.locked, (v) => ({ locked: v })),
        ...this.poseFields(id, { yLabel: 'Height' }),
      );
    }
    const many = this.store.selectedIds.length;
    body.push(h('div', { class: 'buttons end' },
      h('button', { onclick: () => this.duplicate(), title: 'Duplicate (Ctrl+D)' }, many > 1 ? `Duplicate ${many}` : 'Duplicate'),
      h('button', { class: 'danger', onclick: () => this.deleteSelected(), title: 'Delete (Del)' }, many > 1 ? `Delete ${many}` : 'Delete'),
    ));
    const grouped = this.store.selectedItems.some((i) => i.groupId);
    const selectionCard = many > 1 || grouped
      ? h('section', { class: 'card selection-card' },
        h('h3', {}, many > 1 ? `${many} items selected` : 'Group'),
        h('p', { class: 'hint' }, 'Moving or turning one of them carries the rest along. The settings below are for ', h('b', {}, it.name), '. Shift-click to add or remove items.'),
        h('div', { class: 'buttons' },
          many > 1 ? h('button', { class: grouped ? '' : 'primary', title: 'Keep these together (Ctrl+G)', onclick: () => this.store.groupSelected() }, 'Group') : null,
          grouped ? h('button', { title: 'Split the group back into separate items (Ctrl+Shift+G)', onclick: () => this.store.ungroupSelected() }, 'Ungroup') : null,
          h('button', { onclick: () => void this.copy(), title: 'Copy (Ctrl+C)' }, 'Copy'),
        ))
      : null;
    this.inspectorEl.replaceChildren(...[selectionCard, h('section', { class: 'card' }, h('h3', {}, ICONS[it.type], ' ', typeLabel(it)), ...body)].filter((e): e is HTMLElement => !!e));
  }

  private projectorFields(p: Projector): (HTMLElement | null)[] {
    const id = p.id;
    const get = () => this.store.item(id) as Projector;

    // Model and lens pickers
    const brands = [...new Set(LIBRARY.map((m) => m.brand))];
    const modelSel = h('select', {
      onchange: () => {
        const m = findModel(modelSel.value);
        if (!m) { this.store.patch(id, { modelId: null }); return; }
        const lens = m.lenses[0];
        const cur = get();
        this.store.patch(id, {
          modelId: m.id, lumens: lens?.lumens ?? m.lumens, resX: m.resX, resY: m.resY,
          ...(lens ? lensPatch(cur, lens.id, lens.throwMin, lens.throwMax, lens.shiftV ?? m.shiftV, lens.shiftH ?? m.shiftH)
            : { shiftVMax: m.shiftV, shiftHMax: m.shiftH }),
        } as Partial<Projector>);
      },
    },
      h('option', { value: '' }, 'Generic / custom'),
      brands.map((b) => h('optgroup', { label: b }, LIBRARY.filter((m) => m.brand === b).map((m) => h('option', { value: m.id }, m.model)))),
    );
    modelSel.value = p.modelId && findModel(p.modelId) ? p.modelId : '';

    const model = findModel(p.modelId);
    const lensOptions = model
      ? model.lenses.map((l) => ({ id: l.id, label: `${l.name} (${ratioText(l.throwMin, l.throwMax)})`, min: l.throwMin, max: l.throwMax, sv: l.shiftV ?? model.shiftV, sh: l.shiftH ?? model.shiftH, lm: l.lumens ?? model.lumens }))
      : GENERIC_LENSES.map((l) => ({ id: l.id, label: l.label, min: l.min, max: l.max, sv: undefined, sh: undefined, lm: undefined }));
    const lensSel = h('select', {
      onchange: () => {
        const l = lensOptions.find((o) => o.id === lensSel.value);
        if (!l) { this.store.patch(id, { lensId: null }); return; }
        this.store.patch(id, { ...lensPatch(get(), l.id, l.min, l.max, l.sv, l.sh), ...(l.lm ? { lumens: l.lm } : {}) });
      },
    }, h('option', { value: '' }, 'Custom lens'), lensOptions.map((l) => h('option', { value: l.id }, l.label)));
    lensSel.value = lensOptions.some((l) => l.id === p.lensId) ? p.lensId! : '';

    const resSel = h('select', {
      onchange: () => { const r = RESOLUTIONS[Number(resSel.value)]; if (r) this.store.patch(id, { resX: r.x, resY: r.y, modelId: null }); },
    }, RESOLUTIONS.map((r, i) => h('option', { value: String(i) }, r.label)));
    const ri = RESOLUTIONS.findIndex((r) => r.x === p.resX && r.y === p.resY);
    if (ri >= 0) resSel.value = String(ri);
    else { resSel.prepend(h('option', { value: '-1' }, `${p.resX}×${p.resY}`)); resSel.value = '-1'; }

    const screens = this.store.scene.items.filter((i): i is Screen => i.type === 'screen');
    const targetSel = h('select', { onchange: () => this.store.patch(id, { targetId: targetSel.value || null }) },
      h('option', { value: '' }, 'Auto (whichever it lights most)'), screens.map((s) => h('option', { value: s.id }, s.name)));
    targetSel.value = p.targetId && screens.some((s) => s.id === p.targetId) ? p.targetId : '';

    const fitSel = h('select', { onchange: () => { this.fitMode = fitSel.value as FitMode; } },
      h('option', { value: 'contain' }, 'Fit inside the screen'), h('option', { value: 'cover' }, 'Fill the whole screen'));
    fitSel.value = this.fitMode;

    const colors = h('div', { class: 'swatches' }, PROJECTOR_COLORS.map((c) =>
      h('button', { class: 'swatch', style: { background: c }, title: 'Beam colour', onclick: () => this.store.patch(id, { color: c }) })));

    const showSel = h('select', {
      'aria-label': 'What the projector shows',
      onchange: () => this.store.patch(id, { showPattern: showSel.value === 'pattern', showImage: showSel.value === 'image' }),
    }, h('option', { value: 'pattern' }, 'Test pattern'), h('option', { value: 'image' }, 'Your image or video'), h('option', { value: 'plain' }, 'Plain light'));
    const mediaFit = h('select', {
      'aria-label': 'How the picture fits', title: 'Fit shows the whole picture with black bars. Fill crops it to cover the whole raster.',
      onchange: () => this.store.patch(id, { imageFit: mediaFit.value === 'fill' ? 'fill' : 'fit' }),
    }, h('option', { value: 'fit' }, 'Fit'), h('option', { value: 'fill' }, 'Fill'));
    const clearBtn = h('button', {
      title: 'Remove the picture or video from this projector.',
      onclick: () => { this.view.setVideo(id, null); this.store.patch(id, { image: undefined, showImage: false, showPattern: true }); },
    }, 'Remove');
    const mediaNote = h('p', { class: 'hint' });
    this.syncers.push(() => {
      const x = this.store.item(id) as Projector | null;
      if (!x) return;
      const video = this.view.videoName(id);
      showSel.value = x.showImage ? 'image' : x.showPattern ? 'pattern' : 'plain';
      mediaFit.value = x.imageFit === 'fill' ? 'fill' : 'fit';
      const has = !!video || !!x.image;
      mediaFit.hidden = clearBtn.hidden = !has;
      mediaNote.textContent = video
        ? `Playing ${video}. Video stays on this device for this session and is not saved with the layout.`
        : x.image ? 'Image saved with the layout. It is left out of share links to keep them short.'
        : x.showImage ? 'No image chosen yet, so the test pattern is shown.' : '';
      mediaNote.hidden = !mediaNote.textContent;
    });

    return [
      h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Model'), modelSel),
      model ? h('p', { class: 'hint' }, 'Figures from the manufacturer’s spec sheet (', h('a', { href: model.source, target: '_blank', rel: 'noopener' }, 'source'), '). ', model.note ?? '') : null,
      h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Lens'), lensSel),
      h('div', { class: 'grid2' },
        this.field<Projector>(id, { label: 'Brightness (lm)', kind: 'num', min: 1, step: 500, get: (x) => x.lumens, set: (_x, v) => ({ lumens: v }) }),
        h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Resolution'), resSel),
      ),
      h('h4', {}, 'Lens'),
      this.field<Projector>(id, {
        label: 'Throw ratio', kind: 'num', min: 0.05, max: 50, step: 0.01, title: 'Throw distance ÷ image width',
        slider: (x) => [x.zoomMin, x.zoomMax], get: (x) => x.throwRatio, set: (_x, v) => ({ throwRatio: v }),
      }),
      h('div', { class: 'grid2' },
        this.field<Projector>(id, { label: 'Zoom from', kind: 'num', min: 0.05, max: 50, step: 0.01, get: (x) => x.zoomMin, set: (x, v) => ({ zoomMin: v, zoomMax: Math.max(v, x.zoomMax), lensId: null }) }),
        this.field<Projector>(id, { label: 'to', kind: 'num', min: 0.05, max: 50, step: 0.01, get: (x) => x.zoomMax, set: (x, v) => ({ zoomMax: v, zoomMin: Math.min(v, x.zoomMin), lensId: null }) }),
      ),
      this.field<Projector>(id, {
        label: 'Shift up/down', kind: 'pct', step: 1, title: 'Vertical lens shift as a percentage of the full image height. +50% puts the bottom edge of the image level with the lens.',
        slider: (x) => [-x.shiftVMax, x.shiftVMax], get: (x) => x.shiftV, set: (_x, v) => ({ shiftV: v }),
      }),
      this.field<Projector>(id, {
        label: 'Shift left/right', kind: 'pct', step: 1, title: 'Horizontal lens shift as a percentage of the full image width.',
        slider: (x) => [-x.shiftHMax, x.shiftHMax], get: (x) => x.shiftH, set: (_x, v) => ({ shiftH: v }),
      }),
      h('div', { class: 'grid2' },
        this.field<Projector>(id, { label: 'Shift limit V ±', kind: 'pct', min: 0, max: 5, get: (x) => x.shiftVMax, set: (_x, v) => ({ shiftVMax: v, lensId: null }) }),
        this.field<Projector>(id, { label: 'Shift limit H ±', kind: 'pct', min: 0, max: 5, get: (x) => x.shiftHMax, set: (_x, v) => ({ shiftHMax: v, lensId: null }) }),
      ),
      ...this.poseFields(id, { yLabel: 'Lens height' }),
      h('h4', {}, 'Aim at a screen'),
      h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Screen'), targetSel),
      h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Image'), fitSel),
      h('div', { class: 'buttons' },
        h('button', { class: 'primary', title: 'Leave the projector where it is. Turn it square to the screen, then zoom and shift the lens to fit.', onclick: () => this.fit(id, 'lens') }, 'Fit with zoom + shift'),
        h('button', { title: 'Keep the lens settings. Move the projector to the spot where the image fits.', onclick: () => this.fit(id, 'move') }, 'Move projector to fit'),
      ),
      h('h4', {}, 'Picture'),
      h('div', { class: 'row-between' },
        h('label', { class: 'field grow' }, h('span', { class: 'lbl' }, 'Show'), showSel),
        colors,
      ),
      h('div', { class: 'buttons' },
        h('button', { title: 'Project your own picture or video instead of the test pattern.', onclick: () => void this.chooseMedia(id) }, 'Choose image or video…'),
        mediaFit,
        clearBtn,
      ),
      mediaNote,
    ];
  }

  /** Pick a picture or video for a projector to show. */
  private async chooseMedia(id: string) {
    const file = await pickFile('image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime,.mov,.m4v');
    if (!file || !this.store.item(id)) return;
    try {
      if (file.type.startsWith('video/') || /\.(mp4|m4v|mov|webm)$/i.test(file.name)) {
        this.view.setVideo(id, file);
        this.store.patch(id, { showImage: true, showPattern: false } as Partial<Item>);
        toast('Video playing on the projector. It is not saved with the layout.');
      } else {
        const image = await loadProjectorImage(file);
        this.view.setVideo(id, null);
        this.store.patch(id, { image, showImage: true, showPattern: false } as Partial<Item>);
      }
    } catch {
      toast('That file could not be opened as an image or video.', 'error');
    }
  }

  private fit(id: string, how: 'lens' | 'move') {
    const p = this.store.item(id) as Projector;
    const screens = this.store.scene.items.filter((i): i is Screen => i.type === 'screen' && i.visible);
    const primary = this.analysis.projectors[id]?.primaryScreenId;
    const screen = screens.find((s) => s.id === p.targetId) ?? screens.find((s) => s.id === primary)
      ?? [...screens].sort((a, b) => dist(a.position, p.position) - dist(b.position, p.position))[0];
    if (!screen) { toast('Add a screen first.', 'error'); return; }
    const r = how === 'lens' ? fitKeepingPosition(p, screen, this.fitMode) : fitMovingProjector(p, screen, this.fitMode);
    if (!r) { toast('The projector is in the plane of the screen — move it away first.', 'error'); return; }
    this.store.patch(id, { ...r.patch, targetId: screen.id } as Partial<Projector>);
    if (!r.inZoomRange || !r.inShiftRange) {
      const bits = [];
      if (!r.inZoomRange) bits.push(`a throw ratio of ${r.throwRatio.toFixed(2)}:1`);
      if (!r.inShiftRange) bits.push(`lens shift of ${Math.round(r.shiftV * 100)}% vertical, ${Math.round(r.shiftH * 100)}% horizontal`);
      toast(`From here this needs ${bits.join(' and ')}, which is beyond this lens. Move the projector or change lens.`, 'error');
    }
  }

  private viewFrom(id: string) {
    const p = this.store.item(id) as Person;
    const eye = v3(p.position.x, p.position.y + personShape(p.height).headCentreY, p.position.z);
    const screens = this.store.scene.items.filter((i): i is Screen => i.type === 'screen' && i.visible);
    const s = screens.sort((a, b) => dist(a.position, eye) - dist(b.position, eye))[0];
    const target = s ? add(s.position, mulMV(poseMatrix(s), v3(0, s.height / 2, 0))) : v3(eye.x, eye.y, eye.z - 5);
    // Step back a touch so the figure itself is not in the way.
    const back = vscale(sub(eye, target), 0.35 / Math.max(0.001, dist(eye, target)));
    this.view?.lookFrom(add(eye, back), target);
    this.updateTopbar();
  }

  // ───────────────────────── plot calibration ─────────────────────────

  private showBanner(text: string) {
    this.banner.hidden = false;
    this.banner.replaceChildren(h('span', {}, text), h('button', { onclick: () => this.endPick() }, 'Cancel'));
  }

  private endPick() {
    this.view?.cancelPick();
    this.view?.clearMarkers();
    this.banner.hidden = true;
    this.view?.sync();
  }

  /** Click a point; the item turns (and a projector also tilts) to point at it. */
  private async aimAt(id: string) {
    if (!this.view) return;
    const start = this.store.item(id);
    if (!start) return;
    this.showBanner(start.type === 'projector'
      ? 'Click where the projector should point: any surface, or the floor.'
      : 'Click the point this should face: any surface, or the floor.');
    const target = await this.view.pickPoint(id);
    const it = this.store.item(id);
    if (target && it) {
      const a = aimAngles(it.position, target, it.yaw);
      const r1 = (n: number) => Math.round(n * 10) / 10;
      if (it.type === 'projector') this.store.patch(id, { yaw: r1(a.yaw), pitch: r1(a.pitch) });
      else {
        // Speaker grilles are on the +Z side; everything else faces −Z.
        const flip = it.type === 'box' && it.kind === 'speaker' ? 180 : 0;
        this.store.patch(id, { yaw: r1(((((a.yaw + flip + 180) % 360) + 360) % 360) - 180) });
      }
    }
    this.endPick();
  }

  private async calibratePlot(id: string) {
    if (!this.view) return;
    this.showBanner('Calibrate: click the first of two points you know the distance between.');
    const a = await this.view.pickOnPlot(id);
    if (!a) return this.endPick();
    this.showBanner('Now click the second point.');
    const b = await this.view.pickOnPlot(id);
    if (!b) return this.endPick();
    const measured = dist(a, b);
    const ans = await ask('Real distance', `Distance between the two points (${this.units}):`, '', 'For example the width of the stage, or a dimension written on the drawing.');
    const real = fromDisplay(Number(ans), this.units);
    const p = this.store.item(id) as Plot | null;
    if (ans !== null && p && real > 0 && measured > 1e-6) {
      const k = real / measured;
      // Scale about the first point so it stays where it is.
      this.store.patch(id, { width: p.width * k, position: add(a, vscale(sub(p.position, a), k)) });
      toast(`Plot scaled: it is now ${fmtLen(p.width * k, this.units)} wide.`);
    } else if (ans !== null) toast('That distance could not be used.', 'error');
    this.endPick();
  }

  private async setPlotOrigin(id: string) {
    if (!this.view) return;
    this.showBanner('Click the point on the plot that should sit at the centre of the grid (for example centre stage at the downstage edge).');
    const a = await this.view.pickOnPlot(id);
    const p = this.store.item(id) as Plot | null;
    if (a && p) this.store.patch(id, { position: { x: p.position.x - a.x, y: p.position.y, z: p.position.z - a.z } });
    this.endPick();
  }

  // ───────────────────────── results ─────────────────────────

  private buildResults() {
    const it = this.store.selected;
    const a = this.analysis;
    const u = this.units;
    const out: HTMLElement[] = [];
    const name = (id: string) => this.store.item(id)?.name ?? '?';
    const row = (label: string, value: string, title = '') => h('div', { class: 'row', title }, h('span', {}, label), h('b', {}, value));
    const warn = (ws: SceneAnalysis['warnings'], withName = false) =>
      ws.map((w) => h('div', { class: `warning ${w.level}` }, withName ? h('b', {}, name(w.itemId) + ': ') : null, w.text));

    if (it?.type === 'projector' && a.projectors[it.id]) {
      const pa = a.projectors[it.id];
      const ps = pa.primaryScreenId ? pa.screens[pa.primaryScreenId] : null;
      const f = pa.fractions;
      const card = h('section', { class: 'card' }, h('h3', {}, 'Result'));
      card.append(...warn(a.warnings.filter((w) => w.itemId === it.id)));
      if (!a.warnings.some((w) => w.itemId === it.id && w.level !== 'info')) card.append(h('div', { class: 'warning ok' }, 'Clear: the image lands on the target with nothing in the way.'));
      card.append(
        h('div', { class: 'bar', title: 'Where the light ends up' },
          h('i', { class: 'b-target', style: { width: `${f.target * 100}%` } }),
          h('i', { class: 'b-shadow', style: { width: `${f.shadow * 100}%` } }),
          h('i', { class: 'b-spill', style: { width: `${(f.spill + f.floor) * 100}%` } }),
          h('i', { class: 'b-miss', style: { width: `${f.miss * 100}%` } }),
        ),
        h('div', { class: 'legend' },
          h('span', { class: 'k-target' }, `On target ${fmtPct(f.target)}`),
          h('span', { class: 'k-shadow' }, `Blocked ${fmtPct(f.shadow)}`),
          h('span', { class: 'k-spill' }, `Spill ${fmtPct(f.spill + f.floor + f.miss)}`),
        ),
      );
      if (ps && ps.quad) {
        card.append(
          h('h4', {}, `Image on ${name(ps.screenId)}${ps.rear ? ' (rear projection)' : ''}`),
          row('Image size', `${fmtLen(ps.width, u)} × ${fmtLen(ps.height, u)}`, 'Average width × height of the image on the screen plane'),
          row('Diagonal', `${fmtLen(Math.hypot(ps.width, ps.height), u)}  (${fmtDiagonalInches(Math.hypot(ps.width, ps.height))})`),
          row('Throw distance', fmtLen(ps.throwDistance, u), 'Lens to screen, along the lens axis'),
          row('Screen filled', fmtPct(ps.coverage), 'Share of the screen surface this projector lights'),
          row('Brightness', `${fmtNum(ps.lux)} lux`, 'Average illuminance on the lit part of the screen'),
          row('Luminance', `${fmtNum(ps.nits)} nits  (${fmtNum(ps.footLamberts, 1)} fL)`, `With a screen gain of ${(this.store.item(ps.screenId) as Screen).gain}. Excludes ambient light.`),
          ...(a.screens[ps.screenId] ? this.contrastRows(a.screens[ps.screenId], row).slice(1) : []),
          row('Pixel size', fmtSmall(ps.pixelPitch, u), 'Size of one projected pixel on the screen'),
          row('Pixels blend beyond', fmtLen(optics.pixelBlendDistance(ps.pixelPitch), u), 'Closest viewing distance at which normal eyesight no longer picks out single pixels'),
          row('Off square', `${fmtNum(ps.angleH, 1)}° H, ${fmtNum(ps.angleV, 1)}° V`, 'Angle between the lens axis and square-on to the screen'),
          row('Keystone', `${fmtPct(ps.keystoneH, 1)} H, ${fmtPct(ps.keystoneV, 1)} V`, 'How much longer one edge of the image is than the opposite edge'),
        );
      }
      card.append(
        h('h4', {}, 'Lens'),
        row('Beam angle', `${fmtNum(optics.horizontalFov(it.throwRatio) / DEG, 1)}° × ${fmtNum(optics.verticalFov(it.throwRatio, aspectOf(it)) / DEG, 1)}°`),
        row('Image width per metre of throw', `${fmtNum(1 / it.throwRatio, 3)} m`),
      );
      out.push(card);
    } else if (it?.type === 'screen' && a.screens[it.id]) {
      const sa = a.screens[it.id];
      const card = h('section', { class: 'card' }, h('h3', {}, 'Result'),
        row('Size', `${fmtLen(it.width, u)} × ${fmtLen(it.height, u)}  (${fmtDiagonalInches(Math.hypot(it.width, it.height))})`),
        row('Area', fmtArea(it.width * it.height, u)),
        row('Aspect ratio', `${fmtNum(it.width / it.height, 2)}:1`),
        row('Lit by projectors', fmtPct(sa.covered)),
        row('Overlap (two or more)', fmtPct(sa.overlap), 'Share of the screen lit by more than one projector: an edge blend or a stack'),
        row('Combined brightness', sa.covered ? `${fmtNum(sa.lux)} lux` : '–'),
        row('Combined luminance', sa.covered ? `${fmtNum(sa.nits)} nits  (${fmtNum(sa.footLamberts, 1)} fL)` : '–'),
      );
      card.append(...this.contrastRows(sa, row), ...warn(a.warnings.filter((w) => w.itemId === it.id)));
      for (const pr of sa.pairs) {
        const wa = a.projectors[pr.a].screens[it.id].width;
        card.append(row(`${name(pr.a)} + ${name(pr.b)}`, `${fmtLen(pr.width, u)} overlap (${fmtPct(pr.width / wa)} of image width)`, 'Typical width of the zone both projectors light. Edge blends usually want 10–25%.'));
      }
      out.push(card);
    } else if (it?.type === 'plot') {
      out.push(h('section', { class: 'card' }, h('h3', {}, 'Plot'),
        row('Real size', `${fmtLen(it.width, u)} × ${fmtLen(plotHeight(it), u)}`),
        row('Scale', `${fmtNum((it.pxWidth / it.width), 1)} px per m`),
        h('p', { class: 'hint' }, 'Calibrate scale: click two points on the drawing and type the real distance between them. Then lock the plot and build on top of it.')));
    }

    if (!it) {
      const card = h('section', { class: 'card' }, h('h3', {}, 'Layout check'));
      const serious = a.warnings.filter((w) => w.level !== 'info');
      if (!this.store.scene.items.some((i) => i.type === 'projector')) card.append(h('p', { class: 'hint' }, 'Add a projector to see where its image lands.'));
      else if (!serious.length) card.append(h('div', { class: 'warning ok' }, 'No problems found.'));
      card.append(...warn(a.warnings, true));
      card.append(h('p', { class: 'hint' }, 'Select an item in the list or in the 3D view to edit it. Drag to orbit, scroll or pinch to zoom, right-drag or two fingers to pan.'));
      out.push(card);
    }
    this.resultsEl.replaceChildren(...out);
  }

  /** Rows describing how an image holds up against the ambient light on its screen. */
  private contrastRows(sa: SceneAnalysis['screens'][string], row: (label: string, value: string, title?: string) => HTMLElement): HTMLElement[] {
    const lux = (v: number) => (v < 10 ? fmtNum(v, 2) : fmtNum(v));
    if (this.store.scene.ambientLux === undefined && !(sa.ambientLux > 0))
      return [h('h4', {}, 'Against ambient light'), h('p', { class: 'hint' }, 'Set an ambient light level (deselect everything to find it) to see whether the image will hold up.')];
    const out = [
      h('h4', {}, 'Against ambient light'),
      row('Ambient light on screen', `${lux(sa.ambientLux)} lux`, 'The layout\'s ambient level plus any extra light set on this screen'),
    ];
    if (Number.isNaN(sa.contrast)) return out;
    if (!Number.isFinite(sa.contrast)) return [...out, row('Contrast', 'Dark room', 'With no ambient light, contrast is limited only by the projector itself')];
    const level = contrastLevel(sa.contrast);
    out.push(
      row('Image black level', `${fmtNum(sa.ambientNits, sa.ambientNits < 10 ? 1 : 0)} nits`, 'How bright the screen is where the picture is black, from ambient light alone'),
      row('Contrast', `${sa.contrast < 10 ? fmtNum(sa.contrast, 1) : fmtNum(sa.contrast)}:1`, 'Image white (projector plus ambient) against image black (ambient alone). Ignores the projector\'s own black level.'),
      row('Verdict', level ? level.verdict : 'Washed out', 'Minimum contrast by use, from the AVIXA image system contrast ratio standard: 7:1 passive viewing, 15:1 basic, 50:1 analytical, 80:1 full motion video'),
      row('Brightness needed for 15:1', `${lux(optics.luxForContrast(15, sa.ambientLux))} lux`, 'Projector light needed on the screen for text and slides to read well in this ambient light'),
    );
    return out;
  }

  /** Ambient light for the whole layout, shown when nothing is selected. */
  private ambientCard(): HTMLElement {
    const input = h('input', { type: 'number', min: '0', max: '200000', step: 'any', inputMode: 'decimal', placeholder: 'off', 'aria-label': 'Ambient light in lux' });
    const sel = h('select', { 'aria-label': 'Typical ambient light' },
      h('option', { value: 'off' }, 'Not simulated'), h('option', { value: '' }, 'Custom level'),
      ...AMBIENT_PRESETS.map((p, i) => h('option', { value: String(i) }, `${p.name} (${p.lux} lux)`)));
    const note = h('p', { class: 'hint' });
    const set = (v: number | undefined) => this.store.update((s) => {
      const { ambientLux: _old, ...rest } = s;
      return v === undefined ? rest : { ...rest, ambientLux: v };
    });
    sel.addEventListener('change', () => {
      if (sel.value === 'off') set(undefined);
      else if (sel.value === '') set(this.store.scene.ambientLux ?? 50);
      else set(AMBIENT_PRESETS[Number(sel.value)].lux);
    });
    input.addEventListener('change', () => {
      const v = Number(input.value);
      set(input.value.trim() === '' || !Number.isFinite(v) || v < 0 ? undefined : Math.min(v, 200000));
    });
    this.syncers.push(() => {
      const amb = this.store.scene.ambientLux;
      if (document.activeElement !== input) input.value = amb === undefined ? '' : String(amb);
      if (document.activeElement !== sel) {
        const chosen = AMBIENT_PRESETS[Number(sel.value)];
        if (amb === undefined) sel.value = 'off';
        else if (!(sel.value !== '' && sel.value !== 'off' && chosen && chosen.lux === amb)) {
          const i = AMBIENT_PRESETS.findIndex((p) => p.lux === amb);
          sel.value = i < 0 ? '' : String(i);
        }
      }
      const p = sel.value === '' || sel.value === 'off' ? null : AMBIENT_PRESETS[Number(sel.value)];
      note.replaceChildren(...(amb === undefined
        ? ['Pick a level to see how each image holds up against the light around it. The 3D view dims or brightens to match and the picture washes out as contrast drops.']
        : [p ? p.note + ' ' : '', 'Typical figures only: measure at the screen with a lux meter if you can. Contrast guidance is from the ',
          h('a', { href: CONTRAST_SOURCE, target: '_blank', rel: 'noopener' }, 'AVIXA standard'), '. Add stage wash or lamp spill on each screen under “Extra light on this screen”.']));
    });
    return h('section', { class: 'card' },
      h('h3', {}, 'Ambient light'),
      h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Conditions'), sel),
      h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Light level'), h('span', { class: 'num' }, input, h('span', { class: 'unit' }, 'lux'))),
      note,
    );
  }

  /** Stand-alone throw calculator shown when nothing is selected. */
  private calculatorCard(): HTMLElement {
    const c = this.calc;
    const u = this.units;
    const outEl = h('div', {});
    const inputs: Record<string, HTMLInputElement> = {};
    const compute = () => {
      if (c.solve === 'width') c.width = optics.imageWidthAt(c.ratio, c.distance);
      else if (c.solve === 'distance') c.distance = optics.throwDistanceFor(c.ratio, c.width);
      else c.ratio = optics.throwRatioFor(c.distance, c.width);
      for (const k of ['ratio', 'distance', 'width'] as const) {
        const el = inputs[k];
        el.disabled = c.solve === k;
        if (document.activeElement !== el || el.disabled) el.value = String(+(k === 'ratio' ? c.ratio : toDisplay(c[k], u)).toFixed(3));
      }
      const hgt = c.width / c.aspect;
      const lux = optics.illuminance(c.lumens, c.width * hgt);
      const row = (l: string, v: string) => h('div', { class: 'row' }, h('span', {}, l), h('b', {}, v));
      outEl.replaceChildren(
        row('Image', `${fmtLen(c.width, u)} × ${fmtLen(hgt, u)}  (${fmtDiagonalInches(Math.hypot(c.width, hgt))})`),
        row('Throw distance', fmtLen(c.distance, u)),
        row('Throw ratio', `${fmtNum(c.ratio, 2)}:1`),
        row('Brightness', `${fmtNum(lux)} lux, ${fmtNum(optics.luminance(lux, 1))} nits`),
      );
    };
    const num = (key: 'ratio' | 'distance' | 'width' | 'lumens', label: string, len: boolean) => {
      const el = h('input', { type: 'number', step: key === 'lumens' ? 500 : 0.1, inputMode: 'decimal', value: String(key === 'lumens' ? c.lumens : 0) });
      el.addEventListener('input', () => {
        const v = el.valueAsNumber;
        if (!(v > 0)) return;
        c[key] = len ? fromDisplay(v, u) : v;
        compute();
      });
      inputs[key] = el;
      return h('label', { class: 'field' }, h('span', { class: 'lbl' }, label), h('span', { class: 'num' }, el, len ? h('span', { class: 'unit' }, u) : null));
    };
    const solve = h('select', { onchange: () => { c.solve = solve.value as typeof c.solve; compute(); } },
      h('option', { value: 'width' }, 'Image width'), h('option', { value: 'distance' }, 'Throw distance'), h('option', { value: 'ratio' }, 'Throw ratio (which lens?)'));
    solve.value = c.solve;
    const aspect = h('select', { onchange: () => { c.aspect = Number(aspect.value); compute(); } },
      ([['16:9', 16 / 9], ['16:10', 1.6], ['4:3', 4 / 3], ['17:9', 4096 / 2160]] as [string, number][]).map(([l, v]) => h('option', { value: String(v) }, l)));
    aspect.value = String(c.aspect);
    const card = h('section', { class: 'card' },
      h('h3', {}, 'Quick calculator'),
      h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Work out'), solve),
      num('ratio', 'Throw ratio', false), num('distance', 'Throw distance', true), num('width', 'Image width', true),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Aspect'), aspect), num('lumens', 'Lumens', false)),
      outEl,
    );
    compute();
    return card;
  }

  /** Plain-text summary for sending to a crew or client. */
  private reportText(): string {
    const s = this.store.scene, a = this.analysis, u = this.units;
    const name = (id: string) => this.store.item(id)?.name ?? '?';
    const L: string[] = [`THROW CALC REPORT — ${s.name}`, ''];
    for (const it of s.items) {
      if (it.type !== 'projector' || !it.visible) continue;
      const pa = a.projectors[it.id];
      const ps = pa.primaryScreenId ? pa.screens[pa.primaryScreenId] : null;
      const model = findModel(it.modelId), lens = findLens(it.modelId, it.lensId);
      L.push(`${it.name}${model ? ` — ${model.brand} ${model.model}` : ''}${lens ? `, ${lens.name}` : ''}`);
      L.push(`  ${fmtNum(it.lumens)} lm, ${it.resX}×${it.resY}, throw ratio ${it.throwRatio.toFixed(2)}:1 (lens ${ratioText(it.zoomMin, it.zoomMax)})`);
      L.push(`  Lens at X ${fmtLen(it.position.x, u)}, height ${fmtLen(it.position.y, u)}, Z ${fmtLen(it.position.z, u)}; pan ${fmtNum(it.yaw, 1)}°, tilt ${fmtNum(it.pitch, 1)}°, roll ${fmtNum(it.roll, 1)}°`);
      L.push(`  Lens shift ${fmtPct(it.shiftV)} vertical, ${fmtPct(it.shiftH)} horizontal`);
      if (ps && ps.quad) {
        L.push(`  On ${name(ps.screenId)}: image ${fmtLen(ps.width, u)} × ${fmtLen(ps.height, u)}, throw ${fmtLen(ps.throwDistance, u)}, fills ${fmtPct(ps.coverage)} of the screen`);
        L.push(`  ${fmtNum(ps.lux)} lux, ${fmtNum(ps.nits)} nits (${fmtNum(ps.footLamberts, 1)} fL), pixel ${fmtSmall(ps.pixelPitch, u)}`);
      }
      L.push(`  Light: ${fmtPct(pa.fractions.target)} on target, ${fmtPct(pa.fractions.shadow)} blocked, ${fmtPct(pa.fractions.spill + pa.fractions.floor + pa.fractions.miss)} spill`);
      for (const w of a.warnings.filter((x) => x.itemId === it.id)) L.push(`  ${w.level === 'error' ? 'PROBLEM' : w.level === 'warn' ? 'WARNING' : 'NOTE'}: ${w.text}`);
      L.push('');
    }
    for (const it of s.items) {
      if (it.type !== 'screen' || !it.visible) continue;
      const sa = a.screens[it.id];
      L.push(`${it.name}: ${fmtLen(it.width, u)} × ${fmtLen(it.height, u)}, bottom edge at ${fmtLen(it.position.y, u)}, gain ${it.gain}`);
      if (sa) L.push(`  Lit ${fmtPct(sa.covered)}, overlap ${fmtPct(sa.overlap)}${sa.covered ? `, ${fmtNum(sa.lux)} lux combined` : ''}`);
      if (sa && sa.ambientLux > 0 && Number.isFinite(sa.contrast))
        L.push(`  Ambient ${fmtNum(sa.ambientLux, sa.ambientLux < 10 ? 2 : 0)} lux: contrast ${fmtNum(sa.contrast, sa.contrast < 10 ? 1 : 0)}:1 (${contrastLevel(sa.contrast)?.verdict ?? 'washed out'})`);
      for (const w of a.warnings.filter((x) => x.itemId === it.id)) L.push(`  ${w.level === 'error' ? 'PROBLEM' : 'WARNING'}: ${w.text}`);
    }
    const measures = s.items.filter((i): i is Measure => i.type === 'measure' && i.visible);
    if (measures.length) {
      L.push('', 'Measurements');
      for (const m of measures) {
        const l = measureLengths(m);
        L.push(`  ${m.name}: ${fmtLen(l.length, u)} (horizontal ${fmtLen(l.horizontal, u)}, height difference ${fmtLen(l.rise, u)})`);
      }
    }
    L.push('', 'Throw ratios carry a manufacturing tolerance (typically ±3–5%). Confirm critical distances with the manufacturer before rigging.');
    return L.join('\n');
  }
}

const CLIPBOARD_KEY = 'throwcalc-clipboard';
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'layout';
const ratioText = (min: number, max: number) => (Math.abs(max - min) < 1e-9 ? `${min}:1 fixed` : `${min}–${max}:1`);
const typeLabel = (it: Item) =>
  it.type === 'box' ? BOX_PRESETS[it.kind].name : it.type === 'plot' ? 'Stage / lighting plot' : it.type === 'measure' ? 'Measurement' : it.type === 'model' ? (it.kind === 'splat' ? 'Gaussian splat' : '3D model') : it.type[0].toUpperCase() + it.type.slice(1);

/** Changes needed when a different lens is fitted: range, limits, and a throw ratio pulled into range. */
function lensPatch(p: Projector, lensId: string, min: number, max: number, shiftV?: number, shiftH?: number): Partial<Projector> {
  return {
    lensId, zoomMin: min, zoomMax: max,
    throwRatio: Math.min(max, Math.max(min, p.throwRatio)),
    ...(shiftV !== undefined ? { shiftVMax: shiftV, shiftV: Math.min(shiftV, Math.max(-shiftV, p.shiftV)) } : {}),
    ...(shiftH !== undefined ? { shiftHMax: shiftH, shiftH: Math.min(shiftH, Math.max(-shiftH, p.shiftH)) } : {}),
  };
}

/** Decide what to open first: a share link, then the autosave, then the demo. */
export async function initialScene(): Promise<Scene | undefined> {
  // A short link arrives as ?s=<id> (the server redirects /s/<id> there).
  const short = new URLSearchParams(location.search).get('s');
  if (short && /^[0-9A-Za-z]{8}$/.test(short)) {
    history.replaceState(null, '', location.pathname);
    try {
      const res = await fetch(new URL(`./api/share?id=${short}`, location.href), { signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error(String(res.status));
      return sanitizeScene(await res.json());
    } catch {
      toastLater(navigator.onLine ? 'That share link could not be found, so your last layout was opened instead.' : 'Short links need a connection, so your last layout was opened instead.');
    }
  }
  const m = location.hash.match(/[#&]l=([A-Za-z0-9_.-]+)/);
  if (m) {
    try {
      return await decodeShare(m[1]);
    } catch {
      toastLater('That share link could not be read, so your last layout was opened instead.');
    }
  }
  const saved = await loadAutosave();
  if (saved) {
    try {
      return sceneFromJson(saved);
    } catch {
      /* fall through to the demo */
    }
  }
  return undefined;
}

const toastLater = (text: string) => setTimeout(() => toast(text, 'error'), 500);
