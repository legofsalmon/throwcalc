import { basisFromMatrix, eulerFromMatrix, poseMatrix } from './pose';
import { Projector, Screen, aspectOf } from './types';
import { Mat3, Vec3, add, addScaled, dot, mulMM, mulMTV, mulMV, scale, sub, v3 } from './vec';

export type FitMode = 'contain' | 'cover';

/** Size of the image needed to fit inside ('contain') or fill ('cover') a screen. */
export function fittedImageSize(p: Projector, s: Screen, mode: FitMode): { width: number; height: number } {
  const aspect = aspectOf(p);
  const byWidth = { width: s.width, height: s.width / aspect };
  const byHeight = { width: s.height * aspect, height: s.height };
  const widthFits = byWidth.height <= s.height + 1e-12;
  if (mode === 'contain') return widthFits ? byWidth : byHeight;
  return widthFits ? byHeight : byWidth;
}

const screenCentre = (s: Screen, m: Mat3): Vec3 => add(s.position, mulMV(m, v3(0, s.height / 2, 0)));

/** Rotation that makes a projector face a screen squarely from the side it is on. */
function squareOnMatrix(p: Projector, s: Screen): Mat3 {
  const m = poseMatrix(s);
  const front = mulMTV(m, sub(p.position, s.position)).z >= 0;
  // Front projection: projector axes equal the screen's. Rear: turned 180° about the screen's vertical.
  return front ? m : mulMM(m, [-1, 0, 0, 0, 1, 0, 0, 0, -1]);
}

export interface FitResult {
  patch: Partial<Projector>;
  /** Requested values before any range checks, for reporting. */
  throwRatio: number;
  shiftH: number;
  shiftV: number;
  inZoomRange: boolean;
  inShiftRange: boolean;
}

/**
 * Keep the projector where it is: turn it square to the screen, then zoom and
 * lens-shift so the image lands on the screen. The result may be outside what
 * the lens can do — check inZoomRange / inShiftRange.
 */
export function fitKeepingPosition(p: Projector, s: Screen, mode: FitMode): FitResult | null {
  const m = squareOnMatrix(p, s);
  const b = basisFromMatrix(m);
  const q = sub(screenCentre(s, poseMatrix(s)), p.position);
  const z = dot(q, b.forward);
  if (z <= 1e-6) return null;
  const img = fittedImageSize(p, s, mode);
  const throwRatio = z / img.width;
  const shiftH = dot(q, b.right) / img.width;
  const shiftV = dot(q, b.up) / img.height;
  const e = 1e-9;
  return {
    patch: { ...eulerFromMatrix(m), throwRatio, shiftH, shiftV },
    throwRatio, shiftH, shiftV,
    inZoomRange: throwRatio >= p.zoomMin - e && throwRatio <= p.zoomMax + e,
    inShiftRange: Math.abs(shiftH) <= p.shiftHMax + e && Math.abs(shiftV) <= p.shiftVMax + e,
  };
}

/**
 * Keep the lens settings (throw ratio and shift): turn the projector square to
 * the screen and move it to the one position where the image fits.
 */
export function fitMovingProjector(p: Projector, s: Screen, mode: FitMode): FitResult {
  const m = squareOnMatrix(p, s);
  const b = basisFromMatrix(m);
  const img = fittedImageSize(p, s, mode);
  let pos = screenCentre(s, poseMatrix(s));
  pos = addScaled(pos, b.forward, -p.throwRatio * img.width);
  pos = sub(pos, scale(b.right, p.shiftH * img.width));
  pos = sub(pos, scale(b.up, p.shiftV * img.height));
  return {
    patch: { ...eulerFromMatrix(m), position: pos },
    throwRatio: p.throwRatio, shiftH: p.shiftH, shiftV: p.shiftV,
    inZoomRange: true, inShiftRange: true,
  };
}
