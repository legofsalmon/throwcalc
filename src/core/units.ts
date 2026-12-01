export type Units = 'm' | 'ft';

export const M_PER_FT = 0.3048; // exact, by definition

export const toDisplay = (metres: number, units: Units): number =>
  units === 'ft' ? metres / M_PER_FT : metres;
export const fromDisplay = (value: number, units: Units): number =>
  units === 'ft' ? value * M_PER_FT : value;

const trim = (n: number, dp: number): string => {
  const s = n.toFixed(dp);
  return Object.is(Number(s), -0) ? (0).toFixed(dp) : s;
};

export function fmtLen(metres: number, units: Units, dp = 2): string {
  if (!Number.isFinite(metres)) return '–';
  return `${trim(toDisplay(metres, units), dp)} ${units}`;
}

/** Small lengths (pixel sizes): millimetres or inches. */
export function fmtSmall(metres: number, units: Units): string {
  if (!Number.isFinite(metres)) return '–';
  return units === 'ft' ? `${trim(metres / 0.0254, 3)} in` : `${trim(metres * 1000, 1)} mm`;
}

export function fmtArea(m2: number, units: Units): string {
  if (!Number.isFinite(m2)) return '–';
  return units === 'ft' ? `${trim(m2 / (M_PER_FT * M_PER_FT), 1)} ft²` : `${trim(m2, 2)} m²`;
}

/** Diagonals are conventionally quoted in inches whatever the unit system. */
export const fmtDiagonalInches = (metres: number): string =>
  Number.isFinite(metres) ? `${trim(metres / 0.0254, 0)}″` : '–';

export const fmtNum = (n: number, dp = 0): string => (Number.isFinite(n) ? trim(n, dp) : '–');
export const fmtPct = (fraction: number, dp = 0): string =>
  Number.isFinite(fraction) ? `${trim(fraction * 100, dp)}%` : '–';
