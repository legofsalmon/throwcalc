import type { Vec3 } from './vec';
import type { Pose } from './pose';
import type { Units } from './units';

interface Base extends Pose {
  id: string;
  name: string;
  visible: boolean;
  /** Items sharing a group id are selected, moved and turned together. */
  groupId?: string;
}

/** `position` is the centre of the lens. */
export interface Projector extends Base {
  type: 'projector';
  color: string;
  /** Library entry ids, or null for a generic / custom projector or lens. */
  modelId: string | null;
  lensId: string | null;
  lumens: number;
  resX: number;
  resY: number;
  /** Current throw ratio (distance ÷ image width). */
  throwRatio: number;
  /** Zoom range of the fitted lens. Equal values mean a fixed lens. */
  zoomMin: number;
  zoomMax: number;
  /** Lens shift as a fraction of full image height / width (see optics.ts). */
  shiftV: number;
  shiftH: number;
  /** Shift limits of the lens, same convention. */
  shiftVMax: number;
  shiftHMax: number;
  /** Screen the fit tools and read-outs refer to; null = whichever it lights most. */
  targetId: string | null;
  showPattern: boolean;
  /** Custom picture to project instead of the test pattern (JPEG/PNG/WebP data URL). */
  image?: string;
  /** How the picture sits in the projector's raster: letterboxed, or cropped to fill. */
  imageFit?: 'fit' | 'fill';
  /** Show the custom picture (or a video loaded for this session) instead of the pattern. */
  showImage?: boolean;
}

/** Flat projection surface. `position` is the centre of the bottom edge; the
 *  front face looks along local +Z. */
export interface Screen extends Base {
  type: 'screen';
  width: number;
  height: number;
  gain: number;
  /** Extra light falling on this screen on top of the layout's ambient level, in lux (stage wash spill, a nearby lamp). */
  extraLux?: number;
}

export type BoxKind = 'wall' | 'truss' | 'riser' | 'speaker' | 'monitor' | 'micstand' | 'micflowers' | 'box';

/** Box-shaped set piece. `position` is the centre of its base. */
export interface Box extends Base {
  type: 'box';
  kind: BoxKind;
  width: number;
  height: number;
  depth: number;
  /** true = something you intend to project onto (mapping), false = obstruction. */
  isTarget: boolean;
  color: string;
}

/** Standing figure. `position` is at the feet. */
export interface Person extends Base {
  type: 'person';
  height: number;
}

/** Uploaded stage / lighting plot used as a scaled underlay. `position` is the
 *  centre of the drawing; un-rotated it lies flat with its top edge upstage (−Z). */
export interface Plot extends Base {
  type: 'plot';
  /** Image as a data: URL. */
  image: string;
  pxWidth: number;
  pxHeight: number;
  /** Real-world width of the whole image in metres (set by calibration). */
  width: number;
  opacity: number;
  locked: boolean;
}

/**
 * A dimension line between two points. `position` is the first point and `delta` is the vector
 * to the second, so moving the item moves the whole measurement. It is ignored by the light maths.
 */
export interface Measure extends Base {
  type: 'measure';
  delta: Vec3;
}

/**
 * An imported 3D file: a mesh (a scanned room, a set piece, a person) or a Gaussian splat.
 * The file itself is kept outside the layout and found by `assetId`. `position` is the centre
 * of the bottom of a mesh's bounds, or the origin of a splat.
 *
 * Meshes take part in the light maths. Splats are a picture only: they have no surfaces, so
 * beams pass straight through them.
 */
export interface Model extends Base {
  type: 'model';
  assetId: string;
  fileName: string;
  kind: 'mesh' | 'splat';
  /** Metres per unit of the file. */
  scale: number;
  /** The file was authored with Z up, so it is stood upright on import. */
  zUp: boolean;
  /** true = something you intend to project onto, false = obstruction. */
  isTarget: boolean;
  /** Size of the file's bounds in its own units (width, height, depth), for the stand-in box. */
  size: Vec3;
}

export type Item = Projector | Screen | Box | Person | Plot | Measure | Model;
export type ItemType = Item['type'];

export interface Scene {
  version: 1;
  name: string;
  units: Units;
  /** Ambient light on the projection surfaces in lux. Undefined = not being simulated. */
  ambientLux?: number;
  items: Item[];
}

export const aspectOf = (p: Pick<Projector, 'resX' | 'resY'>): number => p.resX / p.resY;
export const plotHeight = (p: Plot): number => (p.width * p.pxHeight) / p.pxWidth;

export const PROJECTOR_COLORS = ['#4cc9f0', '#f72585', '#b8f24a', '#ffb703', '#9b5de5', '#00f5d4'];

export const RESOLUTIONS: { label: string; x: number; y: number }[] = [
  { label: 'XGA 1024×768 (4:3)', x: 1024, y: 768 },
  { label: 'WXGA 1280×800 (16:10)', x: 1280, y: 800 },
  { label: 'HD 1920×1080 (16:9)', x: 1920, y: 1080 },
  { label: 'WUXGA 1920×1200 (16:10)', x: 1920, y: 1200 },
  { label: '2K 2048×1080 (17:9)', x: 2048, y: 1080 },
  { label: 'WQXGA 2560×1600 (16:10)', x: 2560, y: 1600 },
  { label: 'UHD 3840×2160 (16:9)', x: 3840, y: 2160 },
  { label: '4K 3840×2400 (16:10)', x: 3840, y: 2400 },
  { label: '4K DCI 4096×2160 (17:9)', x: 4096, y: 2160 },
];

/** Generic lens classes — typical figures, not any particular product. */
export const GENERIC_LENSES: { id: string; label: string; min: number; max: number }[] = [
  { id: 'g-ust', label: 'Ultra-short throw 0.38:1 (fixed)', min: 0.38, max: 0.38 },
  { id: 'g-short', label: 'Short fixed 0.8:1', min: 0.8, max: 0.8 },
  { id: 'g-wide', label: 'Wide zoom 0.8–1.2:1', min: 0.8, max: 1.2 },
  { id: 'g-std', label: 'Standard zoom 1.2–2.0:1', min: 1.2, max: 2.0 },
  { id: 'g-mid', label: 'Medium zoom 2.0–4.0:1', min: 2.0, max: 4.0 },
  { id: 'g-long', label: 'Long zoom 4.0–7.0:1', min: 4.0, max: 7.0 },
];

let counter = 0;
export const newId = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}${(counter++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

const base = (prefix: string, name: string) => ({
  id: newId(prefix),
  name,
  visible: true,
  position: { x: 0, y: 0, z: 0 },
  yaw: 0,
  pitch: 0,
  roll: 0,
});

export function makeProjector(over: Partial<Projector> = {}): Projector {
  return {
    ...base('prj', 'Projector'),
    type: 'projector',
    color: PROJECTOR_COLORS[0],
    modelId: null,
    lensId: 'g-std',
    lumens: 10000,
    resX: 1920,
    resY: 1200,
    throwRatio: 1.5,
    zoomMin: 1.2,
    zoomMax: 2.0,
    shiftV: 0,
    shiftH: 0,
    shiftVMax: 0.5,
    shiftHMax: 0.2,
    targetId: null,
    showPattern: true,
    ...over,
  };
}

export function makeScreen(over: Partial<Screen> = {}): Screen {
  return { ...base('scr', 'Screen'), type: 'screen', width: 4.8, height: 2.7, gain: 1, ...over };
}

export const BOX_PRESETS: Record<BoxKind, { name: string; width: number; height: number; depth: number; color: string }> = {
  wall: { name: 'Wall', width: 6, height: 3, depth: 0.15, color: '#6b7280' },
  truss: { name: 'Truss', width: 8, height: 0.29, depth: 0.29, color: '#c0c6d0' },
  riser: { name: 'Riser', width: 2, height: 0.4, depth: 1, color: '#3f3f46' },
  speaker: { name: 'Speaker stack', width: 0.7, height: 1.8, depth: 0.7, color: '#1f2937' },
  monitor: { name: 'Stage monitor', width: 0.6, height: 0.36, depth: 0.5, color: '#1f2937' },
  micstand: { name: 'Mic stand', width: 0.3, height: 1.5, depth: 0.3, color: '#1b1d21' },
  micflowers: { name: 'Mic stand with flowers', width: 0.45, height: 1.55, depth: 0.45, color: '#1b1d21' },
  box: { name: 'Set piece', width: 1, height: 1, depth: 1, color: '#8d6e63' },
};

export function makeBox(kind: BoxKind, over: Partial<Box> = {}): Box {
  const p = BOX_PRESETS[kind];
  return {
    ...base('box', p.name),
    type: 'box',
    kind,
    width: p.width,
    height: p.height,
    depth: p.depth,
    isTarget: false,
    color: p.color,
    ...over,
  };
}

export function makeMeasure(over: Partial<Measure> = {}): Measure {
  return { ...base('mea', 'Measurement'), type: 'measure', delta: { x: 1, y: 0, z: 0 }, ...over };
}

/** Length of a measurement, with its horizontal run and its rise. */
export function measureLengths(m: Measure) {
  const { x, y, z } = m.delta;
  return { length: Math.hypot(x, y, z), horizontal: Math.hypot(x, z), rise: y };
}

export function makeModel(assetId: string, fileName: string, kind: Model['kind'], over: Partial<Model> = {}): Model {
  return {
    ...base('mdl', 'Model'), type: 'model', assetId, fileName, kind,
    scale: 1, zUp: false, isTarget: kind === 'mesh', size: { x: 1, y: 1, z: 1 }, ...over,
  };
}

export function makePerson(over: Partial<Person> = {}): Person {
  return { ...base('per', 'Person'), type: 'person', height: 1.75, ...over };
}

export function makePlot(image: string, pxWidth: number, pxHeight: number, over: Partial<Plot> = {}): Plot {
  return {
    ...base('plot', 'Plot'),
    type: 'plot',
    image,
    pxWidth,
    pxHeight,
    width: 20,
    opacity: 0.85,
    locked: false,
    ...over,
  };
}

/** Body proportions of the person figure, shared by the hit-test and the 3D model. */
export function personShape(height: number) {
  const headRadius = 0.07 * height;
  return {
    bodyRadius: 0.13 * height,
    bodyHeight: 0.86 * height,
    headRadius,
    headCentreY: height - headRadius,
  };
}
