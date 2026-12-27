import zlib from 'zlib';
import { nativeImage, NativeImage } from 'electron';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

/**
 * Programmatically generates a 32x32 RGBA PNG with a glowing cyan-to-violet
 * 4-point Gemini/Kemi star on a dark cosmic badge.
 */
export function generateKemiPngBuffer(size = 32): Buffer {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const half = (size - 1) / 2;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // PNG filter type 0
    for (let x = 0; x < size; x++) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const dist = Math.sqrt(dx * dx + dy * dy);

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      if (dist <= 0.96) {
        // Dark circular badge background
        const bgEdge = Math.max(0, Math.min(1, (0.96 - dist) * 14));
        r = 12;
        g = 14;
        b = 28;
        a = Math.round(bgEdge * 255);

        // Subtle outer neon ring
        if (dist > 0.78 && dist <= 0.94) {
          const ring = 1 - Math.abs(dist - 0.86) / 0.08;
          const t = (dx + 1) * 0.5;
          r = Math.round(r + ring * (70 + t * 120));
          g = Math.round(g + ring * (190 - t * 80));
          b = Math.round(b + ring * 245);
        }

        // 4-point Gemini/Kemi star: |x|^0.65 + |y|^0.65 <= 0.72
        const starMetric =
          Math.pow(Math.abs(dx), 0.62) + Math.pow(Math.abs(dy), 0.62);
        if (starMetric < 0.82) {
          const glow = Math.max(0, 1 - starMetric / 0.82);
          const t = Math.max(0, Math.min(1, (dx - dy + 1.4) / 2.8));
          // Gradient from ice-cyan (#4de8ff) to violet-pink (#c07cff)
          const sr = 85 + t * 135;
          const sg = 225 - t * 105;
          const sb = 255;
          const core = starMetric < 0.56 ? 1 : glow * 0.7;
          r = Math.min(255, Math.round(r * (1 - core) + sr * core));
          g = Math.min(255, Math.round(g * (1 - core) + sg * core));
          b = Math.min(255, Math.round(b * (1 - core) + sb * core));
          // Bright white center spark
          if (dist < 0.22) {
            const w = 1 - dist / 0.22;
            r = Math.min(255, Math.round(r + w * 140));
            g = Math.min(255, Math.round(g + w * 140));
            b = Math.min(255, Math.round(b + w * 140));
          }
        }
      }

      const px = rowStart + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function createTrayIcon(): NativeImage {
  const png = generateKemiPngBuffer(32);
  return nativeImage.createFromBuffer(png);
}
