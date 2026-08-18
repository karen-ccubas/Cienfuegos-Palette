/**
 * PNG decode, trim, resample, encode — stdlib only.
 *
 * No image library is available in this environment, and adding one would put a
 * dependency (and its transitive tree) into a project whose pitch is that you
 * can read everything it ships. `node:zlib` does the compression; the rest is
 * arithmetic.
 *
 * Scope is deliberately narrow: 8-bit non-interlaced RGB or RGBA, which is what
 * design tools export. Anything else throws rather than guessing.
 */

import { deflateSync, inflateSync } from 'node:zlib';

/**
 * @typedef {object} Bitmap
 * @property {number} width
 * @property {number} height
 * @property {Uint8Array} data RGBA, 4 bytes per pixel
 */

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/* -- CRC ----------------------------------------------------------------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

/**
 * @param {Buffer} buf
 * @returns {number}
 */
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/* -- Decode -------------------------------------------------------------- */

/**
 * Paeth predictor, per the PNG spec.
 *
 * @param {number} a left
 * @param {number} b above
 * @param {number} c upper-left
 * @returns {number}
 */
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Decode a PNG into RGBA pixels.
 *
 * @param {Buffer} buf
 * @returns {Bitmap}
 */
export function decode(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('Not a PNG.');

  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const depth = buf[24];
  const colourType = buf[25];
  const interlace = buf[28];

  if (depth !== 8) throw new Error(`Unsupported bit depth ${depth}; expected 8.`);
  if (interlace !== 0) throw new Error('Interlaced PNG is not supported.');
  if (colourType !== 2 && colourType !== 6) {
    throw new Error(
      `Unsupported colour type ${colourType}; expected 2 (RGB) or 6 (RGBA). ` +
        'Re-export the source as RGB or RGBA.',
    );
  }

  const channels = colourType === 6 ? 4 : 3;

  /** @type {Buffer[]} */
  const idat = [];
  let i = 8;

  while (i < buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.subarray(i + 4, i + 8).toString('latin1');
    if (type === 'IDAT') idat.push(buf.subarray(i + 8, i + 8 + len));
    if (type === 'IEND') break;
    i += 12 + len;
  }

  const raw = inflateSync(Buffer.concat(idat));

  const stride = width * channels;
  const out = new Uint8Array(width * height * 4);

  // Previous unfiltered scanline, kept for the Up/Average/Paeth predictors.
  let prev = new Uint8Array(stride);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    const line = new Uint8Array(raw.subarray(rowStart + 1, rowStart + 1 + stride));

    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? line[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;

      switch (filter) {
        case 0:
          break;
        case 1:
          line[x] = (line[x] + a) & 0xff;
          break;
        case 2:
          line[x] = (line[x] + b) & 0xff;
          break;
        case 3:
          line[x] = (line[x] + ((a + b) >> 1)) & 0xff;
          break;
        case 4:
          line[x] = (line[x] + paeth(a, b, c)) & 0xff;
          break;
        default:
          throw new Error(`Unknown filter type ${filter} on row ${y}.`);
      }
    }

    for (let x = 0; x < width; x += 1) {
      const s = x * channels;
      const d = (y * width + x) * 4;
      out[d] = line[s];
      out[d + 1] = line[s + 1];
      out[d + 2] = line[s + 2];
      out[d + 3] = channels === 4 ? line[s + 3] : 255;
    }

    prev = line;
  }

  return { width, height, data: out };
}

/* -- Trim --------------------------------------------------------------- */

/**
 * Find the bounding box of actual content.
 *
 * Handles both conventions a logo arrives in: transparent surround, or an opaque
 * near-white plate. Without this, exported art with generous margins renders as
 * a small mark floating in an empty 16px box.
 *
 * @param {Bitmap} bmp
 * @param {number} [tolerance] 0-255; how close to white still counts as empty
 * @returns {{ x: number, y: number, width: number, height: number }}
 */
export function contentBox(bmp, tolerance = 6) {
  const { width, height, data } = bmp;
  const limit = 255 - tolerance;

  let top = height;
  let left = width;
  let right = -1;
  let bottom = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const alpha = data[i + 3];

      // Transparent, or effectively white, is background.
      const empty =
        alpha < tolerance ||
        (data[i] > limit && data[i + 1] > limit && data[i + 2] > limit);

      if (empty) continue;

      if (y < top) top = y;
      if (y > bottom) bottom = y;
      if (x < left) left = x;
      if (x > right) right = x;
    }
  }

  if (right < 0) return { x: 0, y: 0, width, height };

  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/* -- Resample ------------------------------------------------------------ */

/**
 * Area-average a region of a bitmap down to a square of `size`.
 *
 * Box filtering is the right choice for a large reduction — 4000px to 16px is a
 * 250:1 ratio, where every output pixel should be the mean of its whole source
 * footprint. Bilinear sampling would read a handful of source pixels per output
 * and alias badly.
 *
 * Colour is averaged premultiplied by alpha, then unpremultiplied. Averaging
 * straight RGB across the edge of a transparent region pulls in the colour of
 * fully transparent pixels and leaves a dark halo.
 *
 * @param {Bitmap} bmp
 * @param {{ x: number, y: number, width: number, height: number }} box
 * @param {number} size
 * @param {number} [padding] fraction of `size` to leave empty on each edge
 * @returns {Bitmap}
 */
export function resampleSquare(bmp, box, size, padding = 0) {
  const out = new Uint8Array(size * size * 4);

  // Fit the box into the padded square, preserving aspect ratio.
  const inner = Math.max(1, Math.round(size * (1 - padding * 2)));
  const scale = Math.min(inner / box.width, inner / box.height);
  const drawW = Math.max(1, Math.round(box.width * scale));
  const drawH = Math.max(1, Math.round(box.height * scale));
  const offX = Math.floor((size - drawW) / 2);
  const offY = Math.floor((size - drawH) / 2);

  for (let y = 0; y < drawH; y += 1) {
    // Source rows covered by this output row.
    const sy0 = box.y + (y * box.height) / drawH;
    const sy1 = box.y + ((y + 1) * box.height) / drawH;

    for (let x = 0; x < drawW; x += 1) {
      const sx0 = box.x + (x * box.width) / drawW;
      const sx1 = box.x + ((x + 1) * box.width) / drawW;

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;

      for (let sy = Math.floor(sy0); sy < Math.ceil(sy1); sy += 1) {
        if (sy < 0 || sy >= bmp.height) continue;
        for (let sx = Math.floor(sx0); sx < Math.ceil(sx1); sx += 1) {
          if (sx < 0 || sx >= bmp.width) continue;

          const i = (sy * bmp.width + sx) * 4;
          const alpha = bmp.data[i + 3] / 255;

          r += bmp.data[i] * alpha;
          g += bmp.data[i + 1] * alpha;
          b += bmp.data[i + 2] * alpha;
          a += bmp.data[i + 3];
          n += 1;
        }
      }

      if (!n) continue;

      const meanAlpha = a / n;
      const d = ((y + offY) * size + (x + offX)) * 4;

      if (meanAlpha < 0.5) {
        out[d + 3] = 0;
        continue;
      }

      // Unpremultiply: the colour sums were weighted by alpha, so divide by the
      // total weight rather than the sample count.
      const weight = a / 255;
      out[d] = Math.min(255, Math.round(r / weight));
      out[d + 1] = Math.min(255, Math.round(g / weight));
      out[d + 2] = Math.min(255, Math.round(b / weight));
      out[d + 3] = Math.round(meanAlpha);
    }
  }

  return { width: size, height: size, data: out };
}

/* -- Encode -------------------------------------------------------------- */

/**
 * @param {string} type
 * @param {Buffer} data
 * @returns {Buffer}
 */
function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/**
 * Encode RGBA pixels as a PNG.
 *
 * Emits IHDR, IDAT, IEND and nothing else — no text chunks, no timestamps, no
 * colour profile. The output carries no metadata to strip.
 *
 * @param {Bitmap} bmp
 * @returns {Buffer}
 */
export function encode(bmp) {
  const { width, height, data } = bmp;

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);

  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: None
    Buffer.from(data.buffer, data.byteOffset + y * stride, stride).copy(
      raw,
      y * (stride + 1) + 1,
    );
  }

  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
