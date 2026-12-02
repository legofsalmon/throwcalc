import { demoScene } from '../core/demo';
import { carryAlong } from '../core/group';
import { sceneFromJson, sceneToJson } from '../core/serialize';
import { Item, Scene, newId } from '../core/types';

type Listener = () => void;
export type SelectMode = 'set' | 'toggle';

const POSE_KEYS = ['position', 'yaw', 'pitch', 'roll'] as const;

/** Holds the layout, the selection and undo history. */
export class Store {
  scene: Scene;
  /** Everything selected. The last entry is the primary item: the one the inspector and handles show. */
  selectedIds: string[] = [];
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

  get selectedId(): string | null {
    return this.selectedIds[this.selectedIds.length - 1] ?? null;
  }
  get selected(): Item | null {
    return this.item(this.selectedId);
  }
  get selectedItems(): Item[] {
    const set = new Set(this.selectedIds);
    return this.scene.items.filter((i) => set.has(i.id));
  }
  isSelected(id: string): boolean {
    return this.selectedIds.includes(id);
  }
  item(id: string | null): Item | null {
    return this.scene.items.find((i) => i.id === id) ?? null;
  }

  /** The item and, if it is grouped, the rest of its group. */
  private withGroup(id: string): string[] {
    const g = this.item(id)?.groupId;
    if (!g) return [id];
    return [...this.scene.items.filter((i) => i.groupId === g && i.id !== id).map((i) => i.id), id];
  }

  /**
   * 'set' selects just this item (with its group); 'toggle' adds it to, or removes it from, the selection.
   * The item named last becomes the primary one.
   */
  select(id: string | null, mode: SelectMode = 'set') {
    const before = this.selectedIds.join(',');
    if (id === null) this.selectedIds = [];
    else {
      const ids = this.withGroup(id);
      if (mode === 'set') this.selectedIds = ids;
      else if (this.selectedIds.includes(id)) this.selectedIds = this.selectedIds.filter((s) => !ids.includes(s));
      else this.selectedIds = [...this.selectedIds.filter((s) => !ids.includes(s)), ...ids];
    }
    if (this.selectedIds.join(',') !== before) this.emit();
  }

  selectMany(ids: string[]) {
    const valid = ids.filter((id) => this.item(id));
    if (valid.join(',') === this.selectedIds.join(',')) return;
    this.selectedIds = valid;
    this.emit();
  }

  /** Apply a change. Pass commit = false for live drags, then call commit(). */
  update(fn: (scene: Scene) => Scene, commit = true) {
    this.scene = fn(this.scene);
    if (commit) this.commit();
    else this.emit();
  }

  /**
   * Change one item. If it is part of a multi-selection and the change moves or turns it, the rest
   * of the selection is carried along as one body. Pass solo = true to change only this item.
   */
  patch(id: string, patch: Partial<Item>, commit = true, solo = false) {
    const old = this.item(id);
    const carry = !solo && old && this.selectedIds.length > 1 && this.selectedIds.includes(id) && POSE_KEYS.some((k) => k in patch);
    this.update((s) => {
      let items = s.items.map((i) => (i.id === id ? ({ ...i, ...patch } as Item) : i));
      if (carry) items = carryAlong(items, id, this.selectedIds, old, { ...old, ...patch } as Item);
      return { ...s, items };
    }, commit);
  }

  add(item: Item) {
    this.addMany([item]);
  }

  addMany(items: Item[]) {
    if (!items.length) return;
    this.selectedIds = items.map((i) => i.id);
    this.update((s) => ({ ...s, items: [...s.items, ...items] }));
  }

  remove(id: string) {
    this.removeMany([id]);
  }

  removeMany(ids: string[]) {
    const gone = new Set(ids);
    if (!gone.size) return;
    this.selectedIds = this.selectedIds.filter((s) => !gone.has(s));
    this.update((s) => ({
      ...s,
      items: dropLoneGroups(s.items
        .filter((i) => !gone.has(i.id))
        .map((i) => (i.type === 'projector' && i.targetId && gone.has(i.targetId) ? { ...i, targetId: null } : i))),
    }));
  }

  /** Put the selected items in one group (replacing any groups they were in). */
  groupSelected() {
    if (this.selectedIds.length < 2) return;
    const set = new Set(this.selectedIds);
    const groupId = newId('grp');
    this.update((s) => ({ ...s, items: dropLoneGroups(s.items.map((i) => (set.has(i.id) ? { ...i, groupId } : i))) }));
  }

  ungroupSelected() {
    const groups = new Set(this.selectedItems.map((i) => i.groupId).filter(Boolean));
    if (!groups.size) return;
    this.update((s) => ({ ...s, items: s.items.map((i) => (i.groupId && groups.has(i.groupId) ? withoutGroup(i) : i)) }));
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
    this.selectedIds = this.selectedIds.filter((id) => this.item(id));
    this.onCommit?.(this.scene);
    this.emit();
  }

  /** Replace the whole layout (open file, new, share link). Undoable. */
  load(scene: Scene) {
    this.selectedIds = [];
    this.update(() => scene);
  }
}

function withoutGroup<T extends Item>(i: T): T {
  const { groupId: _g, ...rest } = i;
  return rest as T;
}

/** A group of one is not a group. */
function dropLoneGroups(items: Item[]): Item[] {
  const count = new Map<string, number>();
  for (const i of items) if (i.groupId) count.set(i.groupId, (count.get(i.groupId) ?? 0) + 1);
  return items.map((i) => (i.groupId && (count.get(i.groupId) ?? 0) < 2 ? withoutGroup(i) : i));
}
