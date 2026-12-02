import { eulerFromMatrix, rotationMatrix } from './pose';
import { Item, newId } from './types';
import { Mat3, Vec3, mulMM, mulMV } from './vec';

const transpose = (m: Mat3): Mat3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
const r4 = (n: number) => Math.round(n * 1e4) / 1e4 || 0;
const wrap180 = (d: number) => {
  const w = ((((d + 180) % 360) + 360) % 360) - 180;
  return w === -180 ? 180 : w;
};

interface PoseLike { position: Vec3; yaw: number; pitch: number; roll: number }

/**
 * When one item of a selection is moved or turned from `before` to `after`, carry the other
 * selected items along as one rigid body: they keep their places relative to the item that moved.
 */
export function carryAlong(items: Item[], movedId: string, ids: string[], before: PoseLike, after: PoseLike): Item[] {
  const turned = before.yaw !== after.yaw || before.pitch !== after.pitch || before.roll !== after.roll;
  const R = turned
    ? mulMM(rotationMatrix(after.yaw, after.pitch, after.roll), transpose(rotationMatrix(before.yaw, before.pitch, before.roll)))
    : null;
  const set = new Set(ids);
  return items.map((it) => {
    if (it.id === movedId || !set.has(it.id)) return it;
    const rel = { x: it.position.x - before.position.x, y: it.position.y - before.position.y, z: it.position.z - before.position.z };
    const r = R ? mulMV(R, rel) : rel;
    const position = { x: r4(after.position.x + r.x), y: r4(after.position.y + r.y), z: r4(after.position.z + r.z) };
    if (!R) return { ...it, position };
    if (it.type === 'measure') {
      const d = mulMV(R, it.delta);
      return { ...it, position, delta: { x: r4(d.x), y: r4(d.y), z: r4(d.z) } };
    }
    const e = eulerFromMatrix(mulMM(R, rotationMatrix(it.yaw, it.pitch, it.roll)));
    // People always stand upright: they turn with the group but do not tilt.
    if (it.type === 'person') return { ...it, position, yaw: r4(wrap180(e.yaw)) };
    return { ...it, position, yaw: r4(wrap180(e.yaw)), pitch: r4(e.pitch), roll: r4(wrap180(e.roll)) };
  });
}

/**
 * Copies of items for paste / duplicate: new ids, unique names, shifted by `offset`. Groups among
 * the copies become new groups, and a copied projector keeps aiming at a copied screen's copy.
 */
export function cloneItems(source: Item[], existing: Item[], offset: Vec3): Item[] {
  const names = new Set(existing.map((i) => i.name));
  const idMap = new Map(source.map((i) => [i.id, newId(i.type.slice(0, 3))]));
  const groupMap = new Map<string, string>();
  const unique = (name: string) => {
    if (!names.has(name)) { names.add(name); return name; }
    const stem = name.replace(/ \d+$/, '');
    for (let n = 2; ; n++) {
      const candidate = `${stem} ${n}`;
      if (!names.has(candidate)) { names.add(candidate); return candidate; }
    }
  };
  return source.map((it) => {
    const copy = {
      ...it,
      id: idMap.get(it.id)!,
      name: unique(it.name),
      position: { x: it.position.x + offset.x, y: it.position.y + offset.y, z: it.position.z + offset.z },
    } as Item;
    if (it.groupId) {
      // Only keep a group if more than one of its members was copied.
      const members = source.filter((s) => s.groupId === it.groupId).length;
      if (members > 1) {
        if (!groupMap.has(it.groupId)) groupMap.set(it.groupId, newId('grp'));
        copy.groupId = groupMap.get(it.groupId);
      } else delete copy.groupId;
    }
    if (copy.type === 'projector' && copy.targetId && idMap.has(copy.targetId)) copy.targetId = idMap.get(copy.targetId)!;
    if (copy.type === 'measure') copy.delta = { ...copy.delta };
    return copy;
  });
}
