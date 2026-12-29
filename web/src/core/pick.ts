import type { RGB } from "./config";
import type { Pixels } from "./image";
import { grow, type PaintLayers } from "./paint";
import type { Cut } from "./panels";
import { partMask } from "./parts";

/** One clicked paint: its color and the texels it covers. */
export interface Region {
  base: RGB;
  /** colored paint is found by hue; grey, white and black only by their borders */
  strong: boolean;
  mask: Uint8Array;
  /** which of the machine's paints it gets */
  paint: number;
}

/** What the user marked as paint on one machine. */
export interface PaintPlan {
  textures: { path: string; regions: Region[] }[];
  /** materials that are a plain color without a texture */
  materials: { id: string; paint: number }[];
  /** parts of plain surfaces with a paint of their own */
  cuts: Cut[];
}

const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const luma = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b;

/** How far a pixel's hue is from the paint's, 0 for the same one. */
function hueGap(r: number, g: number, b: number, base: RGB): number {
  const low = Math.min(r, g, b);
  const baseLow = Math.min(...base);
  const c = [r - low, g - low, b - low];
  const d = base.map((v) => v - baseLow);
  const share = (c[0] * d[0] + c[1] * d[1] + c[2] * d[2]) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2);
  return Math.hypot(...c.map((v, i) => v - share * d[i])) / (Math.hypot(...c) || 1);
}

/** Share of a colored paint in a pixel. Snow and dirt on top only make it paler, the hue stays. */
function strongShare(r: number, g: number, b: number, base: RGB): number {
  const low = Math.min(r, g, b);
  const high = Math.max(r, g, b);
  if (high - low < 8) return 0;
  const share = (high - low) / (Math.max(...base) - Math.min(...base));
  const a = clamp(share) * clamp((0.45 - hueGap(r, g, b, base)) / 0.2) * clamp(((high - low) / high - 0.3) / 0.15);
  return a < 0.12 ? 0 : a;
}

/** Everything connected to a texel, as long as `ok` allows the step. */
function flood(width: number, height: number, start: number, ok: (from: number, to: number) => boolean): Uint8Array {
  const mask = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let tail = 1;
  queue[0] = start;
  mask[start] = 1;
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const x = i % width;
    for (const to of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
      if (to < 0 || to >= mask.length || mask[to] || !ok(i, to)) continue;
      mask[to] = 1;
      queue[tail++] = to;
    }
  }
  return mask;
}

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  return values[values.length >> 1];
}

/** The usual color of a region, so a click on a shadow or a scratch does not matter. */
function typical({ data }: Pixels, mask: Uint8Array): RGB {
  const step = Math.max(1, Math.floor(mask.length / 400000));
  const lists: number[][] = [[], [], []];
  for (let i = 0; i < mask.length; i += step) if (mask[i]) for (let c = 0; c < 3; c++) lists[c].push(data[i * 4 + c]);
  return lists[0].length ? (lists.map(median) as RGB) : [data[0], data[1], data[2]];
}

export function findRegion(img: Pixels, x: number, y: number, paint = 0): Region {
  const { width, height, data } = img;
  const near: number[][] = [[], [], []];
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const i = (Math.min(Math.max(y + dy, 0), height - 1) * width + Math.min(Math.max(x + dx, 0), width - 1)) * 4;
      for (let c = 0; c < 3; c++) near[c].push(data[i + c]);
    }
  }
  const clicked = near.map(median) as RGB;
  const high = Math.max(...clicked);
  const spread = high - Math.min(...clicked);
  const start = y * width + x;

  if (spread > 35 && spread / high > 0.35) {
    const share = (i: number, base: RGB) => strongShare(data[i * 4], data[i * 4 + 1], data[i * 4 + 2], base);
    const sure = new Uint8Array(width * height);
    for (let i = 0; i < sure.length; i++) if (share(i, clicked) > 0.75) sure[i] = 1;
    const base = typical(img, sure);
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < mask.length; i++) if (share(i, base) > 0) mask[i] = 1;
    return { base, strong: true, mask, paint };
  }

  const light = luma(...clicked);
  const reach = Math.max(light * 0.45, 22);
  const at = (i: number) => luma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
  const mask = flood(width, height, start, (from, to) => {
    const l = at(to);
    if (Math.abs(l - light) > reach || Math.abs(l - at(from)) > 9) return false;
    const p = to * 4;
    return Math.max(data[p], data[p + 1], data[p + 2]) - Math.min(data[p], data[p + 1], data[p + 2]) < spread + 25;
  });
  const base = typical(img, mask).map((v) => Math.max(v, 1)) as RGB;
  const limit = luma(...base) * 1.4;
  // closes scratches and covers the soft edge, but stops at brighter neighbors
  for (let round = 0; round < 3; round++) {
    const before = mask.slice();
    for (let i = 0; i < mask.length; i++) {
      if (before[i]) continue;
      const px = i % width;
      if ((px && before[i - 1]) || (px < width - 1 && before[i + 1]) || before[i - width] || before[i + width]) {
        if (at(i) <= limit) mask[i] = 1;
      }
    }
  }
  return { base, strong: false, mask, paint };
}

/**
 * What a click on a texel does: unmarked paint gets marked, a part with another paint moves over,
 * and a patch that already has this paint is taken out again.
 */
export function clickPaint(img: Pixels, pieces: Parameters<typeof partMask>[1], regions: Region[], x: number, y: number, paint: number): Region[] {
  const start = y * img.width + x;
  const hit = regions.find((r) => r.mask[start]);
  const without = (r: Region, taken: Uint8Array) => ({ ...r, mask: r.mask.map((m, i) => (taken[i] ? 0 : m)) });
  if (!hit) {
    const found = findRegion(img, x, y, paint);
    for (const r of regions) for (let i = 0; i < found.mask.length; i++) if (r.mask[i]) found.mask[i] = 0;
    found.mask[start] = 1;
    return tidy([...regions, found]);
  }
  const part = partMask(img, pieces, hit.mask, x, y);
  const taken = hit.paint === paint ? flood(img.width, img.height, start, (_, to) => !!part[to]) : part;
  const rest = regions.map((r) => (r === hit ? without(hit, taken) : r));
  return tidy(hit.paint === paint ? rest : [...rest, { ...hit, mask: taken, paint }]);
}

/** Joins pieces of the same paint again and drops empty ones, or every click would add another mask. */
function tidy(regions: Region[]): Region[] {
  const out: Region[] = [];
  for (const r of regions) {
    if (!r.mask.includes(1)) continue;
    const twin = out.findIndex((o) => o.paint === r.paint && o.strong === r.strong && o.base.join() === r.base.join());
    if (twin < 0) out.push(r);
    else out[twin] = { ...r, mask: r.mask.map((m, i) => m | out[twin].mask[i]) };
  }
  return out;
}

/** Separates the marked paint from everything else, ready for any new color. */
export function splitRegions(img: Pixels, regions: Region[]): PaintLayers {
  const { data } = img;
  const count = img.width * img.height;
  const amount = new Float32Array(count);
  const slot = new Uint8Array(count);
  const rest = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) for (let c = 0; c < 3; c++) rest[i * 3 + c] = data[i * 4 + c];
  for (const { base, strong, mask, paint } of regions) {
    if (mask.length !== count) continue;
    const light = luma(...base);
    if (strong) {
      // snow and scratches around the paint are tinted by it
      const near = grow(mask, img.width, img.height);
      for (let i = 0; i < count; i++) {
        if (!near[i] || mask[i] || amount[i]) continue;
        const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
        if (hueGap(r, g, b, base) < 0.5) rest[i * 3] = rest[i * 3 + 1] = rest[i * 3 + 2] = luma(r, g, b);
      }
    }
    for (let i = 0; i < count; i++) {
      if (!mask[i]) continue;
      const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
      const a = strong ? strongShare(r, g, b, base) : clamp(luma(r, g, b) / light);
      amount[i] = a;
      slot[i] = paint;
      for (let c = 0; c < 3; c++) rest[i * 3 + c] = Math.max(data[i * 4 + c] - a * base[c], 0);
      // what is left of the old paint is noise and highlights, both without color
      const grey = luma(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]);
      if (a > 0.3 || strong) rest[i * 3] = rest[i * 3 + 1] = rest[i * 3 + 2] = grey;
    }
  }
  return { img, amount, slot, rest };
}
