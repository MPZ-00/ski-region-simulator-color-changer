import type { RGB } from "./config";
import type { Pixels } from "./image";

const NEAR = 6;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Marks every pixel within NEAR pixels (square) of a set one. */
export function grow(mask: Uint8Array, width: number, height: number): Uint8Array {
  const pass = (src: Uint8Array, lines: number, length: number, step: number, lineStep: number) => {
    const out = new Uint8Array(src.length);
    for (let l = 0; l < lines; l++) {
      let last = -Infinity;
      let next = 0;
      for (let i = 0; i < length; i++) {
        while (next < length && next <= i + NEAR) {
          if (src[l * lineStep + next * step]) last = next;
          next++;
        }
        if (last >= i - NEAR) out[l * lineStep + i * step] = 1;
      }
    }
    return out;
  };
  return pass(pass(mask, height, width, 1, width), width, height, width, 1);
}

export interface PaintLayers {
  img: Pixels;
  /** share of blue paint per pixel, 0 to 1 */
  amount: Float32Array;
  /** what is left without the paint, RGB from 0 to 255 */
  rest: Float32Array;
}

/** Separates the blue paint from snow, dirt and shading. Mirrors repaint() in recolor.py. */
export function splitPaint(img: Pixels, blue: RGB): PaintLayers {
  const { width, height, data } = img;
  const count = width * height;
  const amount = new Float32Array(count);
  const painted = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const b = data[i * 4 + 2];
    const gap = b - data[i * 4];
    let a = clamp(gap / (blue[2] - blue[0]), 0, 1);
    // bluish steel and lamp glass are pale, paint is saturated
    a *= clamp((gap / Math.max(b, 1) - 0.3) / 0.15, 0, 1);
    if (a < 0.12) continue;
    amount[i] = a;
    painted[i] = 1;
  }

  const near = grow(painted, width, height);
  const rest = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const p = i * 4;
    const a = amount[i];
    let r = Math.max(data[p] - a * blue[0], 0);
    let g = Math.max(data[p + 1] - a * blue[1], 0);
    let b = Math.max(data[p + 2] - a * blue[2], 0);
    // compression left color noise around the paint; warm parts (lamps, stickers) stay
    if (near[i] && data[p] - data[p + 2] < 60) r = g = b = 0.3 * r + 0.59 * g + 0.11 * b;
    rest[i * 3] = r;
    rest[i * 3 + 1] = g;
    rest[i * 3 + 2] = b;
  }
  return { img, amount, rest };
}

export function applyPaint({ img, amount, rest }: PaintLayers, color: RGB, lettering: RGB, printed: number[][]): Pixels {
  const { width, height } = img;
  const out = new Uint8ClampedArray(img.data);
  for (let i = 0; i < amount.length; i++) {
    const a = amount[i];
    for (let c = 0; c < 3; c++) {
      const r = rest[i * 3 + c];
      out[i * 4 + c] = Math.floor(a > 0 ? Math.min(r + a * color[c], Math.max(color[c], r)) : r);
    }
  }
  for (const [x0, y0, x1, y1] of printed) {
    for (let y = y0; y < Math.min(y1, height); y++) {
      for (let x = x0; x < Math.min(x1, width); x++) {
        const a = amount[y * width + x];
        for (let c = 0; c < 3; c++) {
          out[(y * width + x) * 4 + c] = Math.floor(a * color[c] + (1 - a) * lettering[c]);
        }
      }
    }
  }
  return { ...img, data: out };
}

/** Keeps a logo's shape and replaces its color. */
export function refill(img: Pixels, color: RGB): Pixels {
  const out = new Uint8ClampedArray(img.data.length);
  for (let p = 0; p < out.length; p += 4) {
    out[p] = color[0];
    out[p + 1] = color[1];
    out[p + 2] = color[2];
    out[p + 3] = img.data[p + 3];
  }
  return { ...img, data: out, alpha: true };
}
