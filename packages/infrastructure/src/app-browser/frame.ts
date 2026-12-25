import { inflateSync } from 'node:zlib';

/** Pixels that may differ before a frame counts as showing something. */
const STRAY_PIXELS = 16;
const TOLERANCE = 3;

/**
 * Whether a browser's screenshot is one single colour. Reads the 8-bit RGB and RGBA images
 * Chromium writes; anything else is not judged.
 */
export const isSingleColour = (png: Buffer): boolean => {
  if (png.length < 33 || png.toString('latin1', 12, 16) !== 'IHDR') return false;
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const [depth, colour, , , interlace] = png.subarray(24, 29);
  if (depth !== 8 || interlace !== 0 || (colour !== 2 && colour !== 6)) return false;
  const pixel = colour === 6 ? 4 : 3;
  const stride = width * pixel;
  const parts: Buffer[] = [];
  for (let offset = 8; offset + 8 <= png.length; ) {
    const length = png.readUInt32BE(offset);
    if (png.toString('latin1', offset + 4, offset + 8) === 'IDAT')
      parts.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts), { maxOutputLength: (stride + 1) * height });
  if (raw.length !== (stride + 1) * height) return false;
  let previous = Buffer.alloc(stride);
  let first: Buffer | null = null;
  let stray = 0;
  for (let row = 0; row < height; row += 1) {
    const start = row * (stride + 1);
    const filter = raw[start];
    const line = raw.subarray(start + 1, start + 1 + stride);
    for (let index = 0; index < stride; index += 1) {
      const left = index >= pixel ? line[index - pixel]! : 0;
      const up = previous[index]!;
      const corner = index >= pixel ? previous[index - pixel]! : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const guess = left + up - corner;
        const toLeft = Math.abs(guess - left);
        const toUp = Math.abs(guess - up);
        const toCorner = Math.abs(guess - corner);
        predicted = toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
      }
      line[index] = (line[index]! + predicted) & 0xff;
    }
    first ??= Buffer.from(line.subarray(0, 3));
    for (let index = 0; index < stride; index += pixel)
      if (
        Math.abs(line[index]! - first[0]!) > TOLERANCE ||
        Math.abs(line[index + 1]! - first[1]!) > TOLERANCE ||
        Math.abs(line[index + 2]! - first[2]!) > TOLERANCE
      ) {
        stray += 1;
        if (stray > STRAY_PIXELS) return false;
      }
    previous = Buffer.from(line);
  }
  return first !== null;
};
