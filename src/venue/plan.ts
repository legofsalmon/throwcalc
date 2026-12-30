import type { LayerUse, PlanLayer, PlanLine, VenueDef } from './types';

export interface Extent {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The box round the layers that are shown, in the drawing's units, or null if nothing is. */
export function planExtent(layers: PlanLayer[], shown: (name: string) => boolean): Extent | null {
  const e: Extent = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const layer of layers) {
    if (!shown(layer.name)) continue;
    for (const { points } of layer.lines) {
      for (let i = 0; i < points.length; i += 2) {
        if (points[i] < e.minX) e.minX = points[i];
        if (points[i] > e.maxX) e.maxX = points[i];
        if (points[i + 1] < e.minY) e.minY = points[i + 1];
        if (points[i + 1] > e.maxY) e.maxY = points[i + 1];
      }
    }
  }
  return e.minX <= e.maxX ? e : null;
}

export const shownIn = (def: Pick<VenueDef, 'layers'>) => {
  const hidden = new Set(def.layers.filter((l) => l.use === 'hidden').map((l) => l.name));
  return (name: string) => !hidden.has(name);
};

export const middleOf = (e: Extent): [number, number] => [(e.minX + e.maxX) / 2, (e.minY + e.maxY) / 2];

/** A guess for a drawing that does not say its units: no building is a kilometre of metres. */
export const guessUnits = (e: Extent | null) => (e && Math.max(e.maxX - e.minX, e.maxY - e.minY) > 1000 ? 0.001 : 1);

/** A layer's name as the words in it: `A-WALL`, `Stage_Lighting` and `stageLighting2` are each read word by word. */
export const wordsIn = (name: string) =>
  name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(Boolean);

const said = (words: string) => new Set(words.split(/\s+/).filter(Boolean));
/**
 * Whole words, because letters found anywhere made a platform of STAGE
 * LIGHTING and walls of WALLPAPER. The short forms are the ones architects'
 * layer names use (A-FLOR, A-CLNG, A-WALL-PATT).
 */
const SAYS = {
  // Drawn on the building, not the building: these win over everything after them.
  flat: said(`
    dim dims dimension dimensions text txt anno annotation annotations title titleblock ttlb note notes iden tag tags label labels
    hatch hatching patt pattern defpoints viewport viewports grid grids gridline gridlines centreline centrelines centerline centerlines
    elev elevation elevations sect section sections detl detail details demo demolition demolished symb symbol symbols legend
    lighting light lights lite lx truss trusses trussing rigging rig hoist hoists motor motors fixture fixtures projector projectors projection
    drape drapes curtain curtains cable cables cabling conduit hvac duct ducts pipe pipes sprinkler sprinklers services electrical elec power powr socket sockets outlet outlets
    furniture furn planting person people loudspeaker loudspeakers speaker speakers audio sound handrail handrails balustrade balustrades railing railings
    door doors window windows glazing glaz sign signs signage finish finishes tile tiles tiling paint mounted equipment eqpm`),
  ceiling: said('ceiling ceilings clng soffit soffits roof roofs canopy decke plafond techo soffitto'),
  walls: said('wall walls partition partitions prtn proscenium cladding mauer mauern wand wande waende muro muros muri mur murs pared paredes'),
  seating: said('seat seats seating chair chairs bench benches pew pews bleacher bleachers grandstand tribune'),
  stage: said('stage stages apron thrust rostrum rostra riser risers podium platform platforms buhne buehne scene'),
  floor: said('floor floors flooring flor slab boden sol suelo pavimento'),
};
export type LayerSays = keyof typeof SAYS;

/** What a layer's name says it holds, by the whole words in it, or null when it says nothing we know. */
export function layerSays(name: string): LayerSays | null {
  const words = wordsIn(name);
  for (const kind of Object.keys(SAYS) as LayerSays[]) if (words.some((w) => SAYS[kind].has(w))) return kind;
  return null;
}

/** What a layer is drawn as from its name, so a well-kept drawing stands up by itself. */
export function guessUse(name: string): { use: LayerUse; height: number } {
  const says = layerSays(name);
  if (says === 'walls') return { use: 'walls', height: 4 };
  if (says === 'stage') return { use: 'platform', height: 1.2 };
  return { use: 'lines', height: 4 };
}

/**
 * The closed shapes on a layer, joining loose lines end to end first: a
 * stage is as often four separate lines as one closed polyline.
 */
export function closedShapes(lines: PlanLine[], tolerance: number): number[][] {
  const out: number[][] = [];
  const open: number[][] = [];
  const same = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by) <= tolerance;
  for (const { points, closed } of lines) {
    const n = points.length;
    if (n < 4) continue;
    if (closed || (n >= 8 && same(points[0], points[1], points[n - 2], points[n - 1]))) out.push(closed ? points : points.slice(0, -2));
    else open.push(points);
  }

  // Loose ends by where they are, so finding the next line is a look-up.
  const cell = (v: number) => Math.floor(v / tolerance);
  const ends = new Map<string, Array<{ line: number; atEnd: boolean }>>();
  open.forEach((p, line) => {
    for (const atEnd of [false, true]) {
      const i = atEnd ? p.length - 2 : 0;
      const key = `${cell(p[i])},${cell(p[i + 1])}`;
      const here = ends.get(key);
      if (here) here.push({ line, atEnd });
      else ends.set(key, [{ line, atEnd }]);
    }
  });
  const used = new Set<number>();
  const next = (x: number, y: number) => {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const end of ends.get(`${cell(x) + dx},${cell(y) + dy}`) ?? []) {
          const p = open[end.line];
          const i = end.atEnd ? p.length - 2 : 0;
          if (!used.has(end.line) && same(x, y, p[i], p[i + 1])) return end;
        }
      }
    }
    return null;
  };
  open.forEach((first, i) => {
    if (used.has(i)) return;
    used.add(i);
    const chain = [...first];
    for (;;) {
      const n = chain.length;
      if (n >= 8 && same(chain[0], chain[1], chain[n - 2], chain[n - 1])) {
        out.push(chain.slice(0, -2));
        return;
      }
      const end = next(chain[n - 2], chain[n - 1]);
      if (!end) return;
      used.add(end.line);
      const p = open[end.line];
      if (end.atEnd) for (let k = p.length - 4; k >= 0; k -= 2) chain.push(p[k], p[k + 1]);
      else for (let k = 2; k < p.length; k++) chain.push(p[k]);
    }
  });
  return out.filter((p) => p.length >= 6);
}
