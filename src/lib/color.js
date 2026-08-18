/**
 * Colour conversion.
 *
 * Every function here is pure: numbers in, numbers or strings out. No DOM, no
 * extension APIs, no I/O. That keeps the module testable in plain Node without
 * a browser harness, which matters because this is the only part of the
 * extension where a silent arithmetic error produces a plausible-looking wrong
 * answer rather than a visible failure.
 *
 * Channel conventions used throughout:
 *   r, g, b   0-255 integers, as read from canvas image data
 *   h         0-360 degrees
 *   s, l      0-100 percent
 *   L         0-1   (OKLab lightness)
 *   C         0-0.4 (OKLCh chroma, unbounded in principle)
 */

/**
 * @typedef {{ r: number, g: number, b: number }} RGB
 */

/** Clamp to an inclusive range. */
const clamp = (n, min, max) => (n < min ? min : n > max ? max : n);

/** Round to a fixed number of decimals without trailing-zero noise. */
const round = (n, places) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};

/**
 * @param {number} n
 * @returns {string} two-digit lowercase hex
 */
const hexPair = (n) =>
  // A non-finite channel would render as the literal string "NaN" and produce
  // "#NaNNaNNaN" — a value that looks like a reading and is not one. Treat it
  // as black rather than emitting nonsense.
  clamp(Number.isFinite(n) ? Math.round(n) : 0, 0, 255)
    .toString(16)
    .padStart(2, '0');

/**
 * @param {RGB} rgb
 * @returns {string} e.g. "#3a5f7d"
 */
export function toHex({ r, g, b }) {
  return `#${hexPair(r)}${hexPair(g)}${hexPair(b)}`;
}

/**
 * @param {RGB} rgb
 * @returns {string} e.g. "rgb(58 95 125)"
 */
export function toRgbString({ r, g, b }) {
  return `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`;
}

/**
 * sRGB to HSL.
 *
 * @param {RGB} rgb
 * @returns {{ h: number, s: number, l: number }}
 */
export function toHsl({ r, g, b }) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;

  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  const l = (max + min) / 2;

  let h = 0;
  let s = 0;

  if (delta !== 0) {
    s = delta / (1 - Math.abs(2 * l - 1));

    if (max === rn) {
      h = ((gn - bn) / delta) % 6;
    } else if (max === gn) {
      h = (bn - rn) / delta + 2;
    } else {
      h = (rn - gn) / delta + 4;
    }

    h *= 60;
    if (h < 0) h += 360;
  }

  return { h: round(h, 1), s: round(s * 100, 1), l: round(l * 100, 1) };
}

/**
 * @param {RGB} rgb
 * @returns {string} e.g. "hsl(206 36.5% 35.9%)"
 */
export function toHslString(rgb) {
  const { h, s, l } = toHsl(rgb);
  return `hsl(${h} ${s}% ${l}%)`;
}

/**
 * Undo the sRGB transfer function for one channel.
 *
 * The 0.04045 / 12.92 split is the piecewise linear segment near black defined
 * by IEC 61966-2-1; using the pure 2.4 power curve instead produces visibly
 * wrong results for dark colours, which is exactly the range where a developer
 * sampling a UI shadow will notice.
 *
 * @param {number} c channel in 0-1
 * @returns {number} linear-light channel in 0-1
 */
function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/**
 * sRGB to OKLab, via Björn Ottosson's published matrices.
 *
 * @param {RGB} rgb
 * @returns {{ L: number, a: number, b: number }}
 */
export function toOklab({ r, g, b }) {
  const lr = srgbToLinear(r / 255);
  const lg = srgbToLinear(g / 255);
  const lb = srgbToLinear(b / 255);

  // Linear sRGB to LMS cone response.
  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  // Cube root compresses the cone response before the final rotation.
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  return {
    L: 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  };
}

/**
 * sRGB to OKLCh.
 *
 * @param {RGB} rgb
 * @returns {{ L: number, C: number, h: number }}
 */
export function toOklch(rgb) {
  const { L, a, b } = toOklab(rgb);

  const C = Math.sqrt(a * a + b * b);

  // Hue is meaningless at zero chroma; report 0 rather than an artefact of
  // floating-point noise in atan2, so greys render as a stable "oklch(L 0 0)".
  let h = 0;
  if (C > 1e-6) {
    h = (Math.atan2(b, a) * 180) / Math.PI;
    if (h < 0) h += 360;
  }

  return { L, C, h };
}

/**
 * @param {RGB} rgb
 * @returns {string} e.g. "oklch(43.2% 0.062 236.1)"
 */
export function toOklchString(rgb) {
  const { L, C, h } = toOklch(rgb);
  return `oklch(${round(L * 100, 1)}% ${round(C, 3)} ${round(h, 1)})`;
}

/**
 * Relative luminance per WCAG 2.x.
 *
 * @param {RGB} rgb
 * @returns {number} 0-1
 */
export function luminance({ r, g, b }) {
  return (
    0.2126 * srgbToLinear(r / 255) +
    0.7152 * srgbToLinear(g / 255) +
    0.0722 * srgbToLinear(b / 255)
  );
}

/**
 * Pick the legible ink for a given background.
 *
 * Used to label the measurement field, which is the one surface in the product
 * whose colour is not ours to choose.
 *
 * @param {RGB} rgb
 * @returns {'light' | 'dark'} which ink to place on this colour
 */
export function inkFor(rgb) {
  // 0.179 is the luminance at which contrast against black and against white
  // is equal under the WCAG formula; above it, dark ink wins.
  return luminance(rgb) > 0.179 ? 'dark' : 'light';
}

/** The notations the readout can display, in switch order. */
export const FORMATS = /** @type {const} */ (['hex', 'rgb', 'hsl', 'oklch']);

/**
 * @typedef {'hex' | 'rgb' | 'hsl' | 'oklch'} Format
 */

/**
 * Render a colour in one notation.
 *
 * @param {RGB} rgb
 * @param {Format} notation
 * @returns {string}
 */
export function format(rgb, notation) {
  switch (notation) {
    case 'rgb':
      return toRgbString(rgb);
    case 'hsl':
      return toHslString(rgb);
    case 'oklch':
      return toOklchString(rgb);
    case 'hex':
    default:
      return toHex(rgb);
  }
}

/**
 * Render a colour in every notation at once.
 *
 * The readout shows all four simultaneously — the inactive ones dimmed — so
 * this returns the whole set rather than making the caller loop.
 *
 * @param {RGB} rgb
 * @returns {Record<Format, string>}
 */
export function formatAll(rgb) {
  return {
    hex: toHex(rgb),
    rgb: toRgbString(rgb),
    hsl: toHslString(rgb),
    oklch: toOklchString(rgb),
  };
}

/**
 * Parse a hex string back into channels.
 *
 * Accepts #rgb and #rrggbb, with or without the leading hash. Returns null on
 * anything else rather than guessing, because a wrong guess here silently
 * corrupts a saved swatch.
 *
 * @param {string} input
 * @returns {RGB | null}
 */
export function parseHex(input) {
  const s = String(input).trim().replace(/^#/, '');

  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    return {
      r: parseInt(s[0] + s[0], 16),
      g: parseInt(s[1] + s[1], 16),
      b: parseInt(s[2] + s[2], 16),
    };
  }

  if (/^[0-9a-fA-F]{6}$/.test(s)) {
    return {
      r: parseInt(s.slice(0, 2), 16),
      g: parseInt(s.slice(2, 4), 16),
      b: parseInt(s.slice(4, 6), 16),
    };
  }

  return null;
}
