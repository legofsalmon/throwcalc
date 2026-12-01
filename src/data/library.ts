/**
 * Real projector and lens data. Every entry is taken from the manufacturer's
 * published specification and carries its source. Throw ratios are quoted by
 * manufacturers with a tolerance (typically ±3–5 %), so confirm critical
 * distances with the manufacturer's own calculator before rigging.
 *
 * Lens shift limits are stored in this app's convention: a fraction of the
 * FULL image height / width (0.5 = the image moves by half its height).
 */
export interface LensSpec {
  id: string;
  name: string;
  throwMin: number;
  throwMax: number;
  /** Shift limits with this lens, if they differ from the body's. */
  shiftV?: number;
  shiftH?: number;
  /** Light output with this lens fitted, where the maker publishes it per lens. */
  lumens?: number;
}

export interface ProjectorModel {
  id: string;
  brand: string;
  model: string;
  lumens: number;
  resX: number;
  resY: number;
  /** Shift limits (fraction of full image size). */
  shiftV: number;
  shiftH: number;
  lenses: LensSpec[];
  source: string;
  /** Anything the user should know about how the figures were read. */
  note?: string;
}

// ── Epson EB-PU2200 series ──────────────────────────────────────────────
// Source: Epson "Specifications" Rev.D for EB-PU2220B/2216B/2213B, sections
// 1.1 (resolution, lens shift), 1.2.3 (light output per lens), 1.2.5 (shift
// range "V × 60%", V = image height, so Epson's percentage is already in this
// app's convention) and 2.3.1 (throw ratios, 16:10).
// Left out: ELPLX02 (zero-offset UST with its own geometry) and ELPLU03 /
// ELPLW05 / ELPLM08 / ELPLM09 (reduced shift and capped brightness).
const EPSON_SRC = 'https://files.support.epson.com/pdf/specs/specifications_ebpu2220series_en_r103.pdf';
const epsonLenses = (lm: number[]): LensSpec[] =>
  ([
    ['ELPLU04', 0.64, 0.77], ['ELPLW08', 0.86, 1.21], ['ELPLW06', 1.19, 1.62], ['ELPLM15', 1.57, 2.56],
    ['ELPLM10', 2.42, 3.71], ['ELPLM11', 3.54, 5.41], ['ELPLL08', 5.27, 7.41],
  ] as [string, number, number][]).map(([name, throwMin, throwMax], i) => ({ id: name.toLowerCase(), name, throwMin, throwMax, lumens: lm[i] }));
const epson = (model: string, lumens: number, lm: number[]): ProjectorModel => ({
  id: 'epson-' + model.toLowerCase(), brand: 'Epson', model, lumens, resX: 1920, resY: 1200,
  shiftV: 0.6, shiftH: 0.18, lenses: epsonLenses(lm), source: EPSON_SRC,
  note: 'Brightness is Epson’s figure for each lens in Normal mode. Full vertical and full horizontal shift cannot be used together.',
});

export const LIBRARY: ProjectorModel[] = [
  epson('EB-PU2220B', 20000, [19000, 19100, 19200, 20000, 19900, 19000, 19000]),
  epson('EB-PU2216B', 16000, [15200, 15300, 15300, 16000, 15900, 15200, 15200]),
  epson('EB-PU2213B', 13000, [12300, 12400, 12400, 13000, 12900, 12300, 12300]),

  // ── Panasonic PT-RZ21K ────────────────────────────────────────────────
  // Source: Panasonic Connect spec and accessories pages. Brightness
  // "21,000 lm (Center) / 20,000 lm"; the lower figure is used. Throw ratios are
  // the WUXGA values. Optical axis shift "±55 % vertical, ±20 % horizontal
  // (from center of screen)", ±44 % / ±15 % with ET-D75LE6, none with ET-D75LE50.
  // Left out: ET-D75LE95 (shift range is one-sided, +68 to +78 %).
  {
    id: 'panasonic-pt-rz21k', brand: 'Panasonic', model: 'PT-RZ21K', lumens: 20000, resX: 1920, resY: 1200,
    shiftV: 0.55, shiftH: 0.2,
    lenses: [
      { id: 'et-d75le50', name: 'ET-D75LE50', throwMin: 0.694, throwMax: 0.694, shiftV: 0, shiftH: 0 },
      { id: 'et-d75le6', name: 'ET-D75LE6', throwMin: 0.924, throwMax: 1.1, shiftV: 0.44, shiftH: 0.15 },
      { id: 'et-d75le10', name: 'ET-D75LE10', throwMin: 1.3, throwMax: 1.67 },
      { id: 'et-d75le20', name: 'ET-D75LE20', throwMin: 1.67, throwMax: 2.41 },
      { id: 'et-d75le30', name: 'ET-D75LE30', throwMin: 2.4, throwMax: 4.66 },
      { id: 'et-d75le40', name: 'ET-D75LE40', throwMin: 4.62, throwMax: 7.38 },
      { id: 'et-d75le8', name: 'ET-D75LE8', throwMin: 7.34, throwMax: 13.8 },
    ],
    source: 'https://docs.connect.panasonic.com/projector/products/rz21k/accessories/',
    note: 'Shift limits are Panasonic’s published percentages, read as a share of the full image height and width.',
  },

  // ── Barco UDX-4K32 ────────────────────────────────────────────────────
  // Source: Barco UDX-4K32 spec sheet (updated 27 Nov 2025). 29,000 ANSI lm at
  // 4K UHD (3840 × 2400). TLD+ lens ratios as listed on the sheet. Barco quotes
  // shift as "vertical −100 % to +130 %, horizontal ±40 %, depending on lens",
  // where 100 % is half the image height, so that is −50 % … +65 % and ±20 %
  // here. The symmetric ±50 % is stored. Left out: the 0.37 and 0.65–0.85
  // lenses, whose shift range is narrower and not given on the sheet.
  {
    id: 'barco-udx-4k32', brand: 'Barco', model: 'UDX-4K32', lumens: 29000, resX: 3840, resY: 2400,
    shiftV: 0.5, shiftH: 0.2,
    lenses: ([[0.8, 1.16], [1.25, 1.6], [1.5, 2.0], [2.0, 2.8], [2.8, 4.5], [4.5, 7.5], [7.5, 11.5]] as [number, number][])
      .map(([throwMin, throwMax]) => ({ id: `tld-${throwMin}-${throwMax}`, name: `TLD+ ${throwMin}–${throwMax}`, throwMin, throwMax })),
    source: 'https://assets.barco.com/m/68e96a3b1d09716e/original/UDX-4K32-en-Spec-sheet.pdf',
    note: 'Barco’s shift percentages are halved to match this app (Barco counts a half-image move as 100%). Upward shift can reach +65% with some lenses.',
  },
];

export const findModel = (id: string | null): ProjectorModel | undefined => LIBRARY.find((m) => m.id === id);
export const findLens = (modelId: string | null, lensId: string | null): LensSpec | undefined =>
  findModel(modelId)?.lenses.find((l) => l.id === lensId);
