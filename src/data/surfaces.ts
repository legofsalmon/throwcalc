/**
 * Typical on-axis gain for common projection surfaces. These are starting points only:
 * gain varies by product and falls off away from the projection axis, so use the
 * manufacturer's figure for the actual material when you have it.
 */
export interface SurfacePreset {
  name: string;
  gain: number;
  note: string;
  source: string;
}

const DALITE = 'https://www.da-litescreenstore.com/Lace-and-Grommet-Screen-Surface_ProductSheet.pdf';
const WIKI = 'https://en.wikipedia.org/wiki/Projection_screen';

export const SURFACE_PRESETS: SurfacePreset[] = [
  { name: 'Matte white screen', gain: 1.0, note: 'The reference surface; e.g. Da-Lite Matte White.', source: 'https://www.avoutlet.com/html/pages/da-lite_materials.html' },
  { name: 'Matte white painted wall', gain: 1.0, note: 'A clean, flat, matte white wall behaves like the reference. Off-white or textured walls are lower.', source: WIKI },
  {
    name: 'Light grey concrete',
    gain: 0.4,
    note: 'Estimate: bare concrete scatters light much like a matte surface, so its gain is about its reflectance. Clean, smooth light grey concrete is roughly 0.3 to 0.5; dark, wet or weathered concrete is lower. Measure the real wall if it matters.',
    source: 'https://www.osti.gov/biblio/817626',
  },
  { name: 'Front / rear dual-use screen', gain: 0.9, note: 'Front side of a dual-purpose PVC, e.g. Da-Lite Dual Vision 0.9, Rosco Front White 0.90.', source: DALITE },
  { name: 'Light grey high-contrast screen', gain: 0.8, note: 'Commonly quoted figure for light grey matte screens.', source: WIKI },
  { name: 'High-gain glass bead screen', gain: 2.5, note: 'Commonly quoted figure; narrow viewing angle.', source: WIKI },
  { name: 'Rear projection, diffusion', gain: 1.3, note: 'e.g. Da-Lite Da-Tex 1.3.', source: DALITE },
  { name: 'Rear projection, high contrast', gain: 1.0, note: 'e.g. Da-Lite High Contrast Da-Tex 1.0.', source: DALITE },
];
