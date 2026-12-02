import { demoScene } from '../core/demo';
import { sceneFromJson, sceneToJson } from '../core/serialize';
import { Item, Scene } from '../core/types';

type Listener = () => void;

/** Holds the layout, the selection and undo history. */
export class Store {
  scene: Scene;
  selectedId: string | null = null;
  private listeners = new Set<Listener>();
  private committed: string;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  /** Called after every committed change (used for autosave). */
  onCommit: ((scene: Scene) => void) | null = null;

  constructor(initial?: Scene) {
    this.scene = initial ?? demoScene();
    this.committed = sceneToJson(this.scene);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    for (const fn of this.listeners) fn();
  }

  get selected(): Item | null {
    return this.scene.items.find((i) => i.id === this.selectedId) ?? null;
  }
  item(id: string | null): Item | null {
    return this.scene.items.find((i) => i.id === id) ?? null;
  }

  select(id: string | null) {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.emit();
  }

  /** Apply a change. Pass commit = false for live drags, then call commit(). */
  update(fn: (scene: Scene) => Scene, commit = true) {
    this.scene = fn(this.scene);
    if (commit) this.commit();
    else this.emit();
  }

  patch(id: string, patch: Partial<Item>, commit = true) {
    this.update((s) => ({ ...s, items: s.items.map((i) => (i.id === id ? ({ ...i, ...patch } as Item) : i)) }), commit);
  }

  add(item: Item) {
    this.selectedId = item.id;
    this.update((s) => ({ ...s, items: [...s.items, item] }));
  }

  remove(id: string) {
    if (this.selectedId === id) this.selectedId = null;
    this.update((s) => ({
      ...s,
      items: s.items.filter((i) => i.id !== id).map((i) => (i.type === 'projector' && i.targetId === id ? { ...i, targetId: null } : i)),
    }));
  }

  commit() {
    const json = sceneToJson(this.scene);
    if (json !== this.committed) {
      this.undoStack.push(this.committed);
      if (this.undoStack.length > 100) this.undoStack.shift();
      this.redoStack = [];
      this.committed = json;
      this.onCommit?.(this.scene);
    }
    this.emit();
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }

  undo() { this.step(this.undoStack, this.redoStack); }
  redo() { this.step(this.redoStack, this.undoStack); }
  private step(from: string[], to: string[]) {
    const json = from.pop();
    if (json === undefined) return;
    to.push(this.committed);
    this.committed = json;
    this.scene = sceneFromJson(json);
    if (!this.item(this.selectedId)) this.selectedId = null;
    this.onCommit?.(this.scene);
    this.emit();
  }

  /** Replace the whole layout (open file, new, share link). Undoable. */
  load(scene: Scene) {
    this.selectedId = null;
    this.update(() => scene);
  }
}
