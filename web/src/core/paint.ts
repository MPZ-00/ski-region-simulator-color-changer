import type { RGB } from "./config";
import type { Pixels } from "./image";

const NEAR = 6;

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
  /** share of paint per pixel, 0 to 1 */
  amount: Float32Array;
  /** which of the machine's paints a pixel has */
  slot: Uint8Array;
  /** what is left without the paint, RGB from 0 to 255 */
  rest: Float32Array;
}

/** Boxes whose lettering is part of the texture. Without marked paint around it there is nothing to tell the letters by. */
export const readable = ({ img, amount }: PaintLayers, printed: number[][]) =>
  printed.filter(([x0, y0, x1, y1]) => {
    let paint = 0;
    for (let y = y0; y < Math.min(y1, img.height); y++) for (let x = x0; x < Math.min(x1, img.width); x++) paint += amount[y * img.width + x];
    return paint > (x1 - x0) * (y1 - y0) * 0.3;
  });

export function applyPaint(layers: PaintLayers, paints: RGB[], lettering: RGB, printed: number[][]): Pixels {
  const { img, amount, slot, rest } = layers;
  const { width, height } = img;
  const out = new Uint8ClampedArray(img.data);
  for (let i = 0; i < amount.length; i++) {
    const a = amount[i];
    const color = paints[slot[i]];
    for (let c = 0; c < 3; c++) {
      const r = rest[i * 3 + c];
      out[i * 4 + c] = Math.floor(a > 0 ? Math.min(r + a * color[c], Math.max(color[c], r)) : r);
    }
  }
  for (const [x0, y0, x1, y1] of readable(layers, printed)) {
    for (let y = y0; y < Math.min(y1, height); y++) {
      for (let x = x0; x < Math.min(x1, width); x++) {
        const a = amount[y * width + x];
        const color = paints[slot[y * width + x]];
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
