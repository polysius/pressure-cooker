// Draws the app icon in code, so it can be regenerated and reviewed as a diff of numbers instead of a binary.
// Usage: node scripts/make-icon.mjs   (writes build/icon.png and build/icon.ico)
//
// The shapes are signed distance functions in a 0..1 square. A pixel's coverage comes from its distance to
// the edge, which gives smooth edges at every size without supersampling.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'build');
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const PNG_SIZE = 256;

// The tile uses the UI's light-theme accent, so the icon matches the app.
const theme = fs.readFileSync(path.join(root, 'src/ui/styles/theme.css'), 'utf8');
const accentHex = /--accent:\s*#([0-9a-f]{6})/i.exec(theme)?.[1];
if (!accentHex) throw new Error('No --accent color found in src/ui/styles/theme.css');
const accent = [0, 2, 4].map((i) => parseInt(accentHex.slice(i, i + 2), 16));

/** Distance to a rounded box. Negative inside. */
function roundedBox(x, y, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(x - cx) - (halfW - radius);
  const qy = Math.abs(y - cy) - (halfH - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

function circle(x, y, cx, cy, radius) {
  return Math.hypot(x - cx, y - cy) - radius;
}

const tile = (x, y) => roundedBox(x, y, 0.5, 0.5, 0.5, 0.5, 0.22);

// The pressure cooker: a pot body, a wider lid above a small gap, a handle on each side and a valve on top.
const cooker = (x, y) =>
  Math.min(
    roundedBox(x, y, 0.5, 0.66, 0.26, 0.14, 0.06), // body
    roundedBox(x, y, 0.5, 0.43, 0.3, 0.055, 0.045), // lid
    roundedBox(x, y, 0.2, 0.585, 0.09, 0.03, 0.025), // left handle
    roundedBox(x, y, 0.8, 0.585, 0.09, 0.03, 0.025), // right handle
    roundedBox(x, y, 0.5, 0.33, 0.02, 0.04, 0.015), // valve stem
    circle(x, y, 0.5, 0.27, 0.05), // valve
  );

/** One pixel's share covered by a shape with signed distance `d`, in unit-square distance. */
const coverage = (d, size) => Math.min(1, Math.max(0, 0.5 - d * size));

function render(size) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / size;
      const y = (py + 0.5) / size;
      const tileCover = coverage(tile(x, y), size);
      const white = coverage(cooker(x, y), size);
      const offset = (py * size + px) * 4;
      for (let channel = 0; channel < 3; channel++) {
        pixels[offset + channel] = Math.round(accent[channel] * (1 - white) + 255 * white);
      }
      pixels[offset + 3] = Math.round(tileCover * 255);
    }
  }
  return pixels;
}

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(zlib.crc32(body), body.length + 4);
  return chunk;
}

function encodePng(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.writeUInt8(8, 8); // bit depth
  header.writeUInt8(6, 9); // color type: RGBA
  // Each row starts with filter type 0, meaning none.
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let row = 0; row < size; row++) {
    rgba.copy(rows, row * (size * 4 + 1) + 1, row * size * 4, (row + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** An .ico that holds one PNG per size, which Windows has read since Vista. */
function encodeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  const directory = Buffer.alloc(images.length * 16);
  let offset = header.length + directory.length;
  images.forEach(({ size, png }, i) => {
    const entry = i * 16;
    directory.writeUInt8(size === 256 ? 0 : size, entry); // 0 means 256
    directory.writeUInt8(size === 256 ? 0 : size, entry + 1);
    directory.writeUInt16LE(1, entry + 4); // color planes
    directory.writeUInt16LE(32, entry + 6); // bits per pixel
    directory.writeUInt32LE(png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, directory, ...images.map((image) => image.png)]);
}

const images = ICO_SIZES.map((size) => ({ size, png: encodePng(size, render(size)) }));
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), encodePng(PNG_SIZE, render(PNG_SIZE)));
fs.writeFileSync(path.join(outDir, 'icon.ico'), encodeIco(images));
console.log(`Wrote build/icon.png (${PNG_SIZE}px) and build/icon.ico (${ICO_SIZES.join(', ')}px)`);
