import {
  BoxKind, BOX_PRESETS, Item, Scene, makeBox, makeMeasure, makeModel, makePerson, makePlot, makeProjector, makeScreen,
} from './types';
import { clamp } from './vec';

const num = (v: unknown, fallback: number, lo = -1e6, hi = 1e6): number =>
  typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
const str = (v: unknown, fallback: string, max = 200): string =>
  typeof v === 'string' ? v.slice(0, max) : fallback;
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

/** Rebuild an item from untrusted data (a file, a share link), field by field. */
function sanitizeItem(raw: any): Item | null {
  if (!raw || typeof raw !== 'object') return null;
  const pose = {
    id: str(raw.id, '', 64) || undefined,
    name: str(raw.name, 'Item', 80),
    visible: bool(raw.visible, true),
    position: { x: num(raw.position?.x, 0), y: num(raw.position?.y, 0), z: num(raw.position?.z, 0) },
    yaw: num(raw.yaw, 0, -360, 360),
    pitch: num(raw.pitch, 0, -90, 90),
    roll: num(raw.roll, 0, -180, 180),
  };
  const groupId = typeof raw.groupId === 'string' && raw.groupId ? str(raw.groupId, '', 64) : undefined;
  const withId = <T extends Item>(d: T): T => ({ ...d, ...pose, id: pose.id ?? d.id, ...(groupId ? { groupId } : {}) });
  switch (raw.type) {
    case 'projector': {
      const d = makeProjector();
      const zoomMin = num(raw.zoomMin, d.zoomMin, 0.05, 50);
      const zoomMax = Math.max(zoomMin, num(raw.zoomMax, d.zoomMax, 0.05, 50));
      return withId({
        ...d,
        color: /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color : d.color,
        modelId: typeof raw.modelId === 'string' ? str(raw.modelId, '', 64) : null,
        lensId: typeof raw.lensId === 'string' ? str(raw.lensId, '', 64) : null,
        lumens: num(raw.lumens, d.lumens, 1, 1e6),
        resX: Math.round(num(raw.resX, d.resX, 16, 16384)),
        resY: Math.round(num(raw.resY, d.resY, 16, 16384)),
        throwRatio: num(raw.throwRatio, d.throwRatio, 0.05, 50),
        zoomMin, zoomMax,
        shiftV: num(raw.shiftV, 0, -5, 5),
        shiftH: num(raw.shiftH, 0, -5, 5),
        shiftVMax: num(raw.shiftVMax, d.shiftVMax, 0, 5),
        shiftHMax: num(raw.shiftHMax, d.shiftHMax, 0, 5),
        targetId: typeof raw.targetId === 'string' ? str(raw.targetId, '', 64) : null,
        showPattern: bool(raw.showPattern, true),
        ...(typeof raw.image === 'string' && raw.image.length < 8e6 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(raw.image) ? { image: raw.image } : {}),
        ...(raw.imageFit === 'fill' ? { imageFit: 'fill' as const } : {}),
        ...(raw.showImage === true ? { showImage: true } : {}),
      });
    }
    case 'screen': {
      const d = makeScreen();
      return withId({ ...d, width: num(raw.width, d.width, 0.05, 500), height: num(raw.height, d.height, 0.05, 500), gain: num(raw.gain, 1, 0.05, 10) });
    }
    case 'box': {
      const kind: BoxKind = raw.kind in BOX_PRESETS ? raw.kind : 'box';
      const d = makeBox(kind);
      return withId({
        ...d,
        width: num(raw.width, d.width, 0.01, 500), height: num(raw.height, d.height, 0.01, 500), depth: num(raw.depth, d.depth, 0.01, 500),
        isTarget: bool(raw.isTarget, false),
        color: /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color : d.color,
      });
    }
    case 'person':
      return withId({ ...makePerson(), height: num(raw.height, 1.75, 0.5, 2.5) });
    case 'measure':
      return withId({ ...makeMeasure(), delta: { x: num(raw.delta?.x, 1), y: num(raw.delta?.y, 0), z: num(raw.delta?.z, 0) } });
    case 'model': {
      if (typeof raw.assetId !== 'string' || !/^[\w-]{1,64}$/.test(raw.assetId)) return null;
      const kind = raw.kind === 'splat' ? 'splat' : 'mesh';
      return withId({
        ...makeModel(raw.assetId, str(raw.fileName, 'model', 120), kind),
        scale: num(raw.scale, 1, 1e-4, 1e4),
        zUp: bool(raw.zUp, false),
        isTarget: kind === 'mesh' && bool(raw.isTarget, true),
        size: { x: num(raw.size?.x, 1, 0, 1e5), y: num(raw.size?.y, 1, 0, 1e5), z: num(raw.size?.z, 1, 0, 1e5) },
      });
    }
    case 'plot': {
      if (typeof raw.image !== 'string' || !/^data:image\/(png|jpeg|webp);base64,/.test(raw.image)) return null;
      const d = makePlot(raw.image, Math.round(num(raw.pxWidth, 1, 1, 20000)), Math.round(num(raw.pxHeight, 1, 1, 20000)));
      return withId({ ...d, width: num(raw.width, d.width, 0.01, 5000), opacity: num(raw.opacity, d.opacity, 0.05, 1), locked: bool(raw.locked, false) });
    }
  }
  return null;
}

export function sanitizeScene(raw: any): Scene {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) throw new Error('Not a Throw Calc layout');
  const seen = new Set<string>();
  const items: Item[] = [];
  for (const r of raw.items.slice(0, 500)) {
    const it = sanitizeItem(r);
    if (!it || seen.has(it.id)) continue;
    seen.add(it.id);
    items.push(it);
  }
  return { version: 1, name: str(raw.name, 'Untitled layout', 80), units: raw.units === 'ft' ? 'ft' : 'm', items };
}

export const sceneToJson = (scene: Scene, pretty = false): string => JSON.stringify(scene, null, pretty ? 2 : undefined);
export const sceneFromJson = (json: string): Scene => sanitizeScene(JSON.parse(json));

const round = (n: number) => Math.round(n * 1e5) / 1e5;

/** Compact, URL-safe encoding for share links. Plots, imported models and
 *  projector images are left out — they are far too large for a URL. */
export function encodeShare(scene: Scene): string {
  const slim = {
    ...scene,
    items: scene.items.filter((i) => i.type !== 'plot' && i.type !== 'model').map((i) => (i.type === 'projector' && i.image ? { ...i, image: undefined } : i)),
  };
  const json = JSON.stringify(slim, (_k, v) => (typeof v === 'number' ? round(v) : v));
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeShare(code: string): Scene {
  const b64 = code.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return sceneFromJson(new TextDecoder().decode(bytes));
}
