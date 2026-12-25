// Generates the PWA icons with no native image dependencies.
// Usage: npm run icons
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'public', 'icons');

const BG = [31, 94, 255];
const WHITE = [255, 255, 255];
const SAMPLE = 4;

function roundedRect(x, y, w, h, radius) {
  return { x, y, w, h, radius, r: radius };
}

function insideRoundRect(px, py, rect) {
  const { x, y, w, h } = rect;
  const r = Math.min(rect.radius ?? 0, w / 2, h / 2);
  if (px < x || px > x + w || py < y || py > y + h) return false;
  if (r <= 0) return true;
  const cx = Math.max(x + r, Math.min(px, x + w - r));
  const cy = Math.max(y + r, Math.min(py, y + h - r));
  return (px - cx) ** 2 + (py - cy) ** 2 <= r ** 2;
}

// Shapes are in a 1x1 icon space. Content is scaled toward the center for maskable icons.
const SHAPES = [
  { rect: roundedRect(0.35, 0.63, 0.30, 0.29, 0.025), color: WHITE }, // paper coming out
  { rect: roundedRect(0.35, 0.08, 0.30, 0.22, 0.025), color: WHITE }, // paper going in
  { rect: roundedRect(0.15, 0.29, 0.70, 0.39, 0.065), color: WHITE }, // printer body
  { rect: roundedRect(0.23, 0.405, 0.54, 0.05, 0.015), color: BG }, // front slot
  { rect: roundedRect(0.39, 0.70, 0.22, 0.018, 0.009), color: BG },
  { rect: roundedRect(0.39, 0.755, 0.22, 0.018, 0.009), color: BG },
  { rect: roundedRect(0.39, 0.81, 0.22, 0.018, 0.009), color: BG },
  { rect: roundedRect(0.715, 0.345, 0.045, 0.045, 0.0225), color: BG }, // indicator light
];

function sampleColor(nx, ny, scale) {
  const cx = 0.5 + (nx - 0.5) / scale;
  const cy = 0.5 + (ny - 0.5) / scale;
  let color = BG;
  for (const shape of SHAPES) {
    if (insideRoundRect(cx, cy, shape.rect)) color = shape.color;
  }
  return color;
}

function render(size, { maskable = false } = {}) {
  const scale = maskable ? 0.82 : 1;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  let offset = 0;
  for (let y = 0; y < size; y += 1) {
    raw[offset] = 0; // PNG filter: none
    offset += 1;
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < SAMPLE; sy += 1) {
        for (let sx = 0; sx < SAMPLE; sx += 1) {
          const nx = (x + (sx + 0.5) / SAMPLE) / size;
          const ny = (y + (sy + 0.5) / SAMPLE) / size;
          const [cr, cg, cb] = sampleColor(nx, ny, scale);
          r += cr;
          g += cg;
          b += cb;
        }
      }
      const total = SAMPLE * SAMPLE;
      raw[offset] = Math.round(r / total);
      raw[offset + 1] = Math.round(g / total);
      raw[offset + 2] = Math.round(b / total);
      raw[offset + 3] = 255;
      offset += 4;
    }
  }
  return raw;
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function pngFromRaw(raw, size) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const outputs = [
  { name: 'icon-192.png', size: 192, maskable: false },
  { name: 'icon-512.png', size: 512, maskable: false },
  { name: 'icon-maskable-512.png', size: 512, maskable: true },
  { name: 'apple-touch-icon.png', size: 180, maskable: false },
];
for (const item of outputs) {
  const raw = render(item.size, { maskable: item.maskable });
  const png = pngFromRaw(raw, item.size);
  fs.writeFileSync(path.join(OUT_DIR, item.name), png);
  console.log(`generated ${item.name} (${item.size}x${item.size})`);
}
