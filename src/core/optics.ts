/**
 * Scalar projection formulas. All lengths in metres.
 *
 *   throw ratio  TR = D / W
 *     D = throw distance, lens to screen, measured along the lens axis
 *     W = image width
 *
 * Lens shift is expressed as a fraction of the full image size:
 *   shiftV = +0.5  → the image is raised by half its height, so its bottom
 *                    edge is level with the lens axis.
 *   shiftH = +0.5  → the image's left edge is on the lens axis.
 * (Panasonic / Epson style. Some makers quote 100 % for the same half-image
 * move — halve their figure to use it here.)
 */

export const imageWidthAt = (throwRatio: number, distance: number): number => distance / throwRatio;
export const throwDistanceFor = (throwRatio: number, width: number): number => throwRatio * width;
export const throwRatioFor = (distance: number, width: number): number => distance / width;
export const heightFromWidth = (width: number, aspect: number): number => width / aspect;
export const diagonal = (width: number, height: number): number => Math.hypot(width, height);

/** Full horizontal / vertical beam angles in radians (zero lens shift). */
export const horizontalFov = (throwRatio: number): number => 2 * Math.atan(1 / (2 * throwRatio));
export const verticalFov = (throwRatio: number, aspect: number): number =>
  2 * Math.atan(1 / (2 * throwRatio * aspect));

/** Average illuminance in lux when `lumens` are spread evenly over `area` m². */
export const illuminance = (lumens: number, area: number): number => lumens / area;

/** Luminance in nits (cd/m²) of a diffuse screen with the given gain. */
export const luminance = (lux: number, gain: number): number => (lux * gain) / Math.PI;

export const NITS_PER_FOOTLAMBERT = 3.4262591;
export const nitsToFootLamberts = (nits: number): number => nits / NITS_PER_FOOTLAMBERT;

/** Size of one projected pixel. */
export const pixelPitch = (imageWidth: number, horizontalPixels: number): number =>
  imageWidth / horizontalPixels;

const ONE_ARCMINUTE = Math.PI / 180 / 60;
/** Viewing distance beyond which a 20/20 eye can no longer resolve single pixels. */
export const pixelBlendDistance = (pitch: number): number => pitch / Math.tan(ONE_ARCMINUTE);

/**
 * Contrast ratio of a projected image in ambient light: image white (projector plus ambient)
 * against image black (ambient alone). Both reflect off the same surface, so screen gain cancels.
 * The projector's own black level is ignored; it only matters in a near-dark room.
 */
export const contrastRatio = (imageLux: number, ambientLux: number): number =>
  ambientLux > 0 ? (imageLux + ambientLux) / ambientLux : Infinity;

/** Projector illuminance needed on the surface to reach a contrast ratio in the given ambient light. */
export const luxForContrast = (ratio: number, ambientLux: number): number => (ratio - 1) * ambientLux;
