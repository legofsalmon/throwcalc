/**
 * Typical ambient light levels, and how much contrast an image needs to be usable.
 *
 * The light levels are round reference figures for illuminance on a horizontal surface. Light
 * falling on an upright screen is usually lower, and real sites vary a lot, so measure with a lux
 * meter at the screen (projector off, meter facing the audience) whenever you can.
 */
export interface AmbientPreset {
  name: string;
  lux: number;
  note: string;
  source: string;
}

const WIKI = 'https://en.wikipedia.org/wiki/Lux';
const EN13201 = 'https://www.performanceinlighting.com/au/en/en-13201-2-2015';

export const AMBIENT_PRESETS: AmbientPreset[] = [
  { name: 'Blackout', lux: 0, note: 'A fully dark room. Contrast is limited only by the projector itself.', source: WIKI },
  { name: 'Full moon, clear night', lux: 0.25, note: 'Reference tables give 0.05 to 0.3 lux.', source: WIKI },
  { name: 'End of dusk (civil twilight)', lux: 3.4, note: 'The dark limit of civil twilight under a clear sky.', source: WIKI },
  { name: 'Street lit, quiet residential', lux: 5, note: 'EN 13201-2 class P4 average for residential streets and footpaths. Classes run from 2 lux (P6) to 15 lux (P1).', source: EN13201 },
  { name: 'Street lit, busy pedestrian area', lux: 15, note: 'EN 13201-2 class P1 average, the brightest pedestrian class.', source: EN13201 },
  { name: 'Dim house lights', lux: 50, note: 'About the level of living-room lighting.', source: WIKI },
  { name: 'House lights up or office lighting', lux: 400, note: 'Office lighting is listed at 320 to 500 lux. A clear sunrise or sunset is about the same.', source: WIKI },
  { name: 'Overcast day', lux: 1000, note: 'A typical overcast day. A very dark overcast day is nearer 100 lux.', source: WIKI },
  { name: 'Daylight, in shade', lux: 10000, note: 'Full daylight out of direct sun is 10,000 to 25,000 lux.', source: WIKI },
  { name: 'Direct sunlight', lux: 50000, note: 'Direct sun is 32,000 to 100,000 lux.', source: WIKI },
];

/**
 * Minimum contrast ratio between image white and image black for each kind of viewing, from the
 * AVIXA image system contrast ratio standard (first published as ANSI/INFOCOMM 3M-2011).
 * 15:1 and 50:1 are confirmed against AVIXA's current summary; 7:1 and 80:1 are the 2011 figures.
 */
export const CONTRAST_SOURCE = 'https://www.avixa.org/standards/image-system-contrast-ratio';

export interface ContrastLevel {
  min: number;
  name: string;
  verdict: string;
}

export const CONTRAST_LEVELS: ContrastLevel[] = [
  { min: 80, name: 'Full motion video', verdict: 'Good for video and film' },
  { min: 50, name: 'Analytical viewing', verdict: 'Good for detailed images' },
  { min: 15, name: 'Basic viewing', verdict: 'Fine for text, slides and bold graphics' },
  { min: 7, name: 'Passive viewing', verdict: 'Readable but flat: bold content only' },
];

/** The highest viewing level a contrast ratio meets, or null if it is below all of them (washed out). */
export const contrastLevel = (ratio: number): ContrastLevel | null => CONTRAST_LEVELS.find((l) => ratio >= l.min) ?? null;
