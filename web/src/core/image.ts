import { Unzlib, zlibSync } from "fflate";
import { decode, type DecodedPng } from "fast-png";
import { ModError } from "./errors";

/** RGBA pixels. A canvas would drop the color of transparent pixels, so none is used. */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  /** false when the source had no alpha channel */
  alpha: boolean;
}

const MAX_SIDE = 8192;

const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

/** Keeps only the chunks that hold the picture and checks its real size, so a tiny file cannot ask for gigabytes. */
function vetPng(bytes: Uint8Array): Uint8Array {
  const bad = (why: string) => new ModError("bad-texture", why);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (SIGNATURE.some((b, i) => bytes[i] !== b)) throw bad("not a PNG");
  const kept: Uint8Array[] = [SIGNATURE];
  const packed: Uint8Array[] = [];
  let limit = 0;
  let ended = false;
  for (let at = 8; !ended; ) {
    if (at + 12 > bytes.length) throw bad("cut off");
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const end = at + 12 + length;
    if (end > bytes.length) throw bad("cut off");
    if ((type === "IHDR") !== (at === 8)) throw bad("header");
    if (type === "IHDR") {
      if (length !== 13) throw bad("header");
      const [width, height] = [view.getUint32(at + 8), view.getUint32(at + 12)];
      if (!width || !height) throw bad("empty");
      if (width > MAX_SIDE || height > MAX_SIDE) throw new ModError("too-large");
      const channels = [1, 0, 3, 1, 2, 0, 4][bytes[at + 17]];
      if (!channels) throw bad("header");
      // interlaced pictures carry a few more row markers, hence the doubling
      limit = (Math.ceil((width * channels * bytes[at + 16]) / 8) + 1) * height * 2 + 64;
    }
    if (type === "IDAT") packed.push(bytes.subarray(at + 8, end - 4));
    if (["IHDR", "PLTE", "tRNS", "IDAT", "IEND"].includes(type)) kept.push(bytes.subarray(at, end));
    ended = type === "IEND";
    at = end;
  }
  let unpacked = 0;
  const reader = new Unzlib((part) => {
    unpacked += part.length;
    if (unpacked > limit) throw new ModError("too-large");
  });
  for (const p of packed) for (let i = 0; i < p.length; i += 16384) reader.push(p.subarray(i, i + 16384));
  return join(kept);
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function decodePng(bytes: Uint8Array): Pixels {
  let png: DecodedPng;
  try {
    png = decode(vetPng(bytes));
  } catch (e) {
    if (e instanceof ModError) throw e;
    throw new ModError("bad-texture", String(e));
  }
  const { width, height, channels, depth, palette } = png;
  const count = width * height;
  const data = new Uint8ClampedArray(count * 4);
  if (palette) {
    const perByte = 8 / depth;
    const row = Math.ceil(width / perByte);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const byte = png.data[y * row + Math.floor(x / perByte)];
        const index = (byte >> (8 - depth * ((x % perByte) + 1))) & ((1 << depth) - 1);
        const entry = palette[index] ?? [0, 0, 0];
        data.set([entry[0], entry[1], entry[2], entry[3] ?? 255], (y * width + x) * 4);
      }
    }
    return { width, height, data, alpha: palette.some((e) => e.length > 3) };
  }
  if (depth !== 8 && depth !== 16) throw new ModError("bad-texture", `${depth} bit`);
  const shift = depth === 16 ? 8 : 0;
  const color = channels >= 3;
  const alpha = channels === 2 || channels === 4;
  for (let i = 0; i < count; i++) {
    const s = i * channels;
    data[i * 4] = png.data[s] >> shift;
    data[i * 4 + 1] = png.data[color ? s + 1 : s] >> shift;
    data[i * 4 + 2] = png.data[color ? s + 2 : s] >> shift;
    data[i * 4 + 3] = alpha ? png.data[s + channels - 1] >> shift : 255;
  }
  return { width, height, data, alpha };
}

const CRC = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

export function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 12);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < body.length + 8; i++) crc = CRC[(crc ^ out[i]) & 255] ^ (crc >>> 8);
  view.setUint32(body.length + 8, ~crc >>> 0);
  return out;
}

/** Picks the best row filter, unlike fast-png, which keeps the zips far smaller. */
export function encodePng({ width, height, data, alpha }: Pixels): Uint8Array {
  const bpp = alpha ? 4 : 3;
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  let prev = new Uint8Array(stride);
  let row = new Uint8Array(stride);
  const tries = Array.from({ length: 5 }, () => new Uint8Array(stride));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < bpp; c++) row[x * bpp + c] = data[(y * width + x) * 4 + c];
    }
    const sums = [0, 0, 0, 0, 0];
    for (let i = 0; i < stride; i++) {
      const v = row[i];
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      const pa = Math.abs(b - c);
      const pb = Math.abs(a - c);
      const pc = Math.abs(a + b - 2 * c);
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      tries[0][i] = v;
      tries[1][i] = v - a;
      tries[2][i] = v - b;
      tries[3][i] = v - ((a + b) >> 1);
      tries[4][i] = v - paeth;
      for (let f = 0; f < 5; f++) {
        const d = tries[f][i];
        sums[f] += d < 128 ? d : 256 - d;
      }
    }
    const best = sums.indexOf(Math.min(...sums));
    raw[y * (stride + 1)] = best;
    raw.set(tries[best], y * (stride + 1) + 1);
    [prev, row] = [row, prev];
  }
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head.set([8, alpha ? 6 : 2, 0, 0, 0], 8);
  return join([
    SIGNATURE,
    chunk("IHDR", head),
    chunk("IDAT", zlibSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array()),
  ]);
}

const expand = (c: number) => [((c >> 11) * 255 + 15) / 31, (((c >> 5) & 63) * 255 + 31) / 63, ((c & 31) * 255 + 15) / 31].map(Math.floor);

/** Reads DXT1, DXT3 and DXT5. The game's .tex files are the same format. */
function decodePlainDds(bytes: Uint8Array, view: DataView, width: number, height: number): Pixels {
  const size = view.getUint32(88, true) / 8;
  const shifts = [92, 96, 100, 104].map((o) => [0xff, 0xff00, 0xff0000, 0xff000000].indexOf(view.getUint32(o, true)));
  if ((size !== 3 && size !== 4) || shifts.slice(0, 3).some((s) => s < 0 || s >= size)) throw new ModError("bad-texture", "bit layout");
  if (bytes.length < 128 + width * height * size) throw new ModError("bad-texture", "cut off");
  const alpha = size === 4 && shifts[3] >= 0;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = bytes[128 + i * size + shifts[c]];
    data[i * 4 + 3] = alpha ? bytes[128 + i * size + shifts[3]] : 255;
  }
  return { width, height, data, alpha };
}

/** The game leaves out every texel below this, unless the material is blended. Mods erase old parts that way. */
export const HOLE = 128;

export function hasHoles({ data, alpha }: Pixels): boolean {
  for (let i = 3; alpha && i < data.length; i += 4) if (data[i] < HOLE) return true;
  return false;
}

/** Stickers are mostly empty, and not every mod marks them as see-through. */
export function isSticker(img: Pixels): boolean {
  if (!img.alpha) return false;
  let clear = 0;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] < 128) clear++;
  return clear > (img.data.length / 4) * 0.6;
}

export function decodeDds(bytes: Uint8Array): Pixels {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 128 || view.getUint32(0) !== 0x44445320) throw new ModError("bad-texture");
  const height = view.getUint32(12, true);
  const width = view.getUint32(16, true);
  const kind = String.fromCharCode(...bytes.subarray(84, 88));
  if (width > MAX_SIDE || height > MAX_SIDE) throw new ModError("too-large");
  if (view.getUint32(80, true) & 0x40) return decodePlainDds(bytes, view, width, height);
  if (!["DXT1", "DXT3", "DXT5"].includes(kind)) throw new ModError("bad-texture", kind);
  const size = kind === "DXT1" ? 8 : 16;
  const across = Math.ceil(width / 4);
  if (bytes.length < 128 + across * Math.ceil(height / 4) * size) throw new ModError("bad-texture", "cut off");
  const data = new Uint8ClampedArray(width * height * 4);
  const alphas = new Uint8Array(16);
  let at = 128;
  for (let by = 0; by < height; by += 4) {
    for (let bx = 0; bx < width; bx += 4, at += size) {
      alphas.fill(255);
      if (kind === "DXT3") {
        for (let i = 0; i < 16; i++) alphas[i] = ((bytes[at + (i >> 1)] >> ((i & 1) * 4)) & 15) * 17;
      } else if (kind === "DXT5") {
        const [a0, a1] = [bytes[at], bytes[at + 1]];
        const ramp = [a0, a1];
        const steps = a0 > a1 ? 7 : 5;
        for (let i = 1; i < steps; i++) ramp.push(Math.floor(((steps - i) * a0 + i * a1) / steps));
        if (steps === 5) ramp.push(0, 255);
        for (let i = 0; i < 16; i++) {
          const bit = i * 3;
          const o = at + 2 + (bit >> 3);
          const pair = bytes[o] | ((bit >> 3) < 5 ? bytes[o + 1] << 8 : 0);
          alphas[i] = ramp[(pair >> (bit & 7)) & 7];
        }
      }
      const o = at + size - 8;
      const [c0, c1] = [view.getUint16(o, true), view.getUint16(o + 2, true)];
      const [p, q] = [expand(c0), expand(c1)];
      const four = kind !== "DXT1" || c0 > c1;
      const mix = (m: number, n: number, d: number) => p.map((v, i) => Math.floor((v * m + q[i] * n) / d));
      const ramp = four ? [p, q, mix(2, 1, 3), mix(1, 2, 3)] : [p, q, mix(1, 1, 2), [0, 0, 0]];
      const bits = view.getUint32(o + 4, true);
      for (let i = 0; i < 16; i++) {
        const x = bx + (i & 3);
        const y = by + (i >> 2);
        if (x >= width || y >= height) continue;
        const index = (bits >>> (i * 2)) & 3;
        const d = (y * width + x) * 4;
        data[d] = ramp[index][0];
        data[d + 1] = ramp[index][1];
        data[d + 2] = ramp[index][2];
        data[d + 3] = !four && index === 3 ? 0 : alphas[i];
      }
    }
  }
  return { width, height, data, alpha: true };
}

/** Writes an opaque DXT1 picture, the format the shop icons use. */
export function encodeDxt1({ width, height, data }: Pixels): Uint8Array {
  const out = new Uint8Array(128 + (width * height) / 2);
  const view = new DataView(out.buffer);
  const header: [number, number][] = [
    [4, 124], [8, 0x81007], [12, height], [16, width], [20, (width * height) / 2],
    [76, 32], [80, 4], [108, 0x1000],
  ];
  view.setUint32(0, 0x44445320);
  view.setUint32(84, 0x44585431);
  for (const [at, v] of header) view.setUint32(at, v, true);
  const pack = (c: number[]) =>
    (Math.round((c[0] * 31) / 255) << 11) | (Math.round((c[1] * 63) / 255) << 5) | Math.round((c[2] * 31) / 255);
  let at = 128;
  for (let by = 0; by < height; by += 4) {
    for (let bx = 0; bx < width; bx += 4, at += 8) {
      const px: number[][] = [];
      for (let i = 0; i < 16; i++) {
        const o = ((by + (i >> 2)) * width + bx + (i & 3)) * 4;
        px.push([data[o], data[o + 1], data[o + 2]]);
      }
      // the two most different pixels span the block's color ramp
      let far = -1;
      let ends = [px[0], px[0]];
      const dist = (a: number[], b: number[]) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
      for (let i = 0; i < 16; i++) {
        for (let j = i + 1; j < 16; j++) {
          const d = dist(px[i], px[j]);
          if (d > far) [far, ends] = [d, [px[i], px[j]]];
        }
      }
      let [c0, c1] = [pack(ends[0]), pack(ends[1])];
      if (c0 < c1) [c0, c1] = [c1, c0];
      view.setUint16(at, c0, true);
      view.setUint16(at + 2, c1, true);
      if (c0 === c1) continue;
      const [p, q] = [expand(c0), expand(c1)];
      const ramp = [p, q, p.map((v, i) => (2 * v + q[i]) / 3), p.map((v, i) => (v + 2 * q[i]) / 3)];
      let bits = 0;
      px.forEach((c, i) => {
        const d = ramp.map((r) => dist(r, c));
        bits |= d.indexOf(Math.min(...d)) << (i * 2);
      });
      view.setUint32(at + 4, bits >>> 0, true);
    }
  }
  return out;
}

/** Averages square blocks down to a smaller picture. */
export function shrink(img: Pixels, factor: number): Pixels {
  const width = img.width / factor;
  const height = img.height / factor;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let j = 0; j < factor; j++) {
          for (let i = 0; i < factor; i++) sum += img.data[((y * factor + j) * img.width + x * factor + i) * 4 + c];
        }
        data[(y * width + x) * 4 + c] = sum / factor ** 2;
      }
    }
  }
  return { ...img, width, height, data };
}
