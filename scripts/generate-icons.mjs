/**
 * Generates the app icons into public/ with no image dependencies: a tiny
 * PNG encoder on top of node's zlib, drawing a "screen with script lines"
 * glyph by signed-distance tests with 2x2 supersampling.
 *
 * Run: node scripts/generate-icons.mjs
 * Design space is 512x512; every output size scales from it.
 */

import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'public');

// Colours (design space).
const BG = [11, 18, 32]; // #0b1220 deep navy
const CARD = [242, 245, 250]; // #f2f5fa paper
const LINE = [11, 18, 32]; // navy lines on the card
const ACCENT = [59, 130, 246]; // #3b82f6 record dot

/** Signed distance to a rounded rectangle centred at (cx, cy). */
function sdRoundRect(x, y, cx, cy, hw, hh, r) {
  const dx = Math.abs(x - cx) - (hw - r);
  const dy = Math.abs(y - cy) - (hh - r);
  const ax = Math.max(dx, 0);
  const ay = Math.max(dy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(dx, dy), 0) - r;
}

function sdCircle(x, y, cx, cy, r) {
  return Math.hypot(x - cx, y - cy) - r;
}

/**
 * Draw one icon. `safe` shrinks the glyph to the maskable safe zone (the
 * inner 80%), because Android may crop the outer ring.
 */
function draw(size, { safe = false } = {}) {
  const s = size / 512;
  const k = safe ? 0.62 : 1; // maskable content scale
  const cx = 256;
  const cy = 256;

  // Card geometry in design space.
  const cardHw = 170 * k;
  const cardHh = 128 * k;
  const cardR = 30 * k;
  const lineH = 18 * k;
  const lineX0 = cx - 130 * k;
  const lineGap = 48 * k;
  const lineY0 = cy - 62 * k;
  const dotR = 13 * k;
  const dotX = cx + 130 * k;
  const dotY = cy + 78 * k;

  const px = Buffer.alloc(size * size * 4);
  const SS = 2; // supersampling
  for (let py = 0; py < size; py += 1) {
    for (let pxx = 0; pxx < size; pxx += 1) {
      let r = BG[0];
      let g = BG[1];
      let b = BG[2];
      // Supersample: average SS x SS samples.
      let accR = 0;
      let accG = 0;
      let accB = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const x = (pxx + (sx + 0.5) / SS) / s;
          const y = (py + (sy + 0.5) / SS) / s;
          let cr = BG[0];
          let cg = BG[1];
          let cb = BG[2];
          if (sdRoundRect(x, y, cx, cy, cardHw, cardHh, cardR) <= 0) {
            cr = CARD[0];
            cg = CARD[1];
            cb = CARD[2];
            // Three script lines, decreasing width.
            for (let i = 0; i < 3; i += 1) {
              const ly = lineY0 + i * lineGap;
              const width = (130 - i * 34) * k;
              if (x >= lineX0 && x <= lineX0 + width && y >= ly && y <= ly + lineH) {
                cr = LINE[0];
                cg = LINE[1];
                cb = LINE[2];
              }
            }
          }
          if (sdCircle(x, y, dotX, dotY, dotR) <= 0) {
            cr = ACCENT[0];
            cg = ACCENT[1];
            cb = ACCENT[2];
          }
          accR += cr;
          accG += cg;
          accB += cb;
        }
      }
      const n = SS * SS;
      const o = (py * size + pxx) * 4;
      px[o] = Math.round(accR / n);
      px[o + 1] = Math.round(accG / n);
      px[o + 2] = Math.round(accB / n);
      px[o + 3] = 255;
    }
  }
  return encodePNG(size, size, px);
}

// --- minimal PNG encoder (truecolour, 8-bit, filter 0) ---

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePNG(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: truecolour with alpha
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

mkdirSync(OUT, { recursive: true });
const outputs = [
  ['icon-192.png', draw(192)],
  ['icon-512.png', draw(512)],
  ['maskable-icon-512.png', draw(512, { safe: true })],
  ['apple-touch-icon.png', draw(180)],
];
for (const [name, buf] of outputs) {
  writeFileSync(join(OUT, name), buf);
  console.log(`wrote public/${name} (${buf.length} bytes)`);
}