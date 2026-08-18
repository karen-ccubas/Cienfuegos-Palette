/**
 * Icon generation.
 *
 * The four shipped icons are derived from `cienfuegos_logo.png` at build time
 * rather than being hand-exported and checked in at each size. One source of
 * truth: replace the logo, run the build, and every size follows.
 *
 * The source art is 4000x4000 with a transparent surround and roughly a third
 * of its width in empty margin. Two things therefore happen before resampling:
 * the content is measured and cropped, and the crop is fitted to the square.
 * Skipping that step ships a mark floating in an almost-empty 16px box.
 *
 * The source file itself is NOT shipped. Only `src/` is packaged, and 870 kB of
 * 4000px art has no business in an extension that fits in 27 kB.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { contentBox, decode, encode, resampleSquare } from './png.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
/**
 * Prepared source art, written by `build/prepare-logo.py` from the supplied
 * JPEG. The JPEG has no alpha; that script keys out the background so the icon
 * is a floating mark rather than a white tile. Re-run it when the artwork
 * changes — it is not part of `npm run build`, which stays dependency-free.
 */
const SOURCE = join(ROOT, 'assets', 'logo.png');
const OUT_DIR = join(ROOT, 'src', 'icons');

/** Sizes required by the manifest and both store listings. */
const SIZES = [16, 32, 48, 128];

/**
 * Empty margin left on each edge, as a fraction of the icon.
 *
 * Kept small deliberately. Browsers already inset toolbar icons, so padding
 * here is only insurance against edge clipping — and at 16px every pixel spent
 * on margin is a pixel not spent on the mark.
 */
const PADDING = 0.02;

/**
 * Write every icon size from the source logo.
 *
 * @returns {string[]} manifest-relative paths
 */
export function makeIcons() {
  let source;

  try {
    source = readFileSync(SOURCE);
  } catch {
    throw new Error(
      `Logo not found at ${SOURCE}. The icons are derived from it at build ` +
        'time, so the build cannot proceed without it.',
    );
  }

  const bitmap = decode(source);
  const box = contentBox(bitmap);

  mkdirSync(OUT_DIR, { recursive: true });

  for (const size of SIZES) {
    const icon = resampleSquare(bitmap, box, size, PADDING);
    writeFileSync(join(OUT_DIR, `icon-${size}.png`), encode(icon));
  }

  return SIZES.map((s) => `icons/icon-${s}.png`);
}

if (process.argv[1] && process.argv[1].endsWith('make-icons.mjs')) {
  const written = makeIcons();
  console.log(`wrote ${written.length} icons to src/icons/ from cienfuegos_logo.png`);
}
