import type { Pixels } from "./image";
import type { Item, Model, Shape } from "./model";

interface Piece {
  item: Item;
  shape: Shape;
  /** vertex numbers, three per face */
  faces: number[];
}

/** Everything drawn with one texture, cut into pieces whose faces hang together. */
export function piecesOf(model: Model, texture: string): Piece[] {
  const out: Piece[] = [];
  for (const item of model.items) {
    const shape = model.shapes.get(item.shapeId)!;
    const faces: number[] = [];
    shape.subsets.forEach(([first, count], j) => {
      const m = model.materials.get(item.materialIds[Math.min(j, item.materialIds.length - 1)]);
      if (!m || m.track || m.glow || m.texture?.toLowerCase() !== texture.toLowerCase()) return;
      for (const v of shape.triangles.subarray(first, first + count - (count % 3))) faces.push(v);
    });
    if (!faces.length) continue;
    // vertices repeat along texture seams, so only their place tells which faces touch
    const ids = new Map<string, number>();
    const at = new Map<number, number>();
    for (const v of faces) {
      if (at.has(v)) continue;
      const key = [0, 1, 2].map((a) => shape.positions[v * 3 + a].toFixed(4)).join();
      if (!ids.has(key)) ids.set(key, ids.size);
      at.set(v, ids.get(key)!);
    }
    const { find, join } = groups(ids.size);
    for (let i = 0; i < faces.length; i += 3) {
      join(at.get(faces[i])!, at.get(faces[i + 1])!);
      join(at.get(faces[i])!, at.get(faces[i + 2])!);
    }
    const pieces = new Map<number, number[]>();
    for (let i = 0; i < faces.length; i += 3) {
      const root = find(at.get(faces[i])!);
      if (!pieces.has(root)) pieces.set(root, []);
      pieces.get(root)!.push(faces[i], faces[i + 1], faces[i + 2]);
    }
    for (const list of pieces.values()) out.push({ item, shape, faces: list });
  }
  return out;
}

export function groups(size: number) {
  const parent = Int32Array.from({ length: size }, (_, i) => i);
  const find = (i: number) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  return { find, join: (a: number, b: number) => void (parent[find(a)] = find(b)) };
}

const wrap = (v: number, size: number) => ((v % size) + size) % size;

/**
 * The texels of a mask that belong to the same body part as the given one.
 * Pieces that share texels, like the left and right side, can only change together and count as one part.
 */
export function partMask(img: Pixels, pieces: Piece[], mask: Uint8Array, x: number, y: number): Uint8Array {
  const { width, height } = img;
  const label = new Int32Array(width * height);
  const area = new Int32Array(pieces.length + 1);
  const shared = new Map<number, number>();
  pieces.forEach(({ shape: { uvs }, faces }, n) => {
    const self = n + 1;
    for (let f = 0; f < faces.length; f += 3) {
      const [ax, ay, bx, by, cx, cy] = [0, 1, 2].flatMap((k) => [uvs[faces[f + k] * 2] * width, (1 - uvs[faces[f + k] * 2 + 1]) * height]);
      const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (!(Math.abs(d) > 1e-9)) continue;
      const left = Math.floor(Math.min(ax, bx, cx));
      const top = Math.floor(Math.min(ay, by, cy));
      // a tiled picture repeats, and two rounds touch every texel already
      const right = Math.min(Math.ceil(Math.max(ax, bx, cx)), left + 2 * width);
      const bottom = Math.min(Math.ceil(Math.max(ay, by, cy)), top + 2 * height);
      for (let py = top; py < bottom; py++) {
        for (let px = left; px < right; px++) {
          const [u, v] = [px + 0.5, py + 0.5];
          const b = ((u - ax) * (cy - ay) - (cx - ax) * (v - ay)) / d;
          const c = ((bx - ax) * (v - ay) - (u - ax) * (by - ay)) / d;
          if (b < 0 || c < 0 || b + c > 1) continue;
          const i = wrap(py, height) * width + wrap(px, width);
          if (!mask[i] || label[i] === self) continue;
          area[self]++;
          if (!label[i]) label[i] = self;
          else {
            const pair = label[i] * (pieces.length + 1) + self;
            shared.set(pair, (shared.get(pair) ?? 0) + 1);
          }
        }
      }
    }
  });
  const { find, join } = groups(pieces.length + 1);
  for (const [pair, count] of shared) {
    const [a, b] = [Math.floor(pair / (pieces.length + 1)), pair % (pieces.length + 1)];
    if (count > 0.05 * Math.min(area[a], area[b])) join(a, b);
  }
  // paint reaches past the edge of a part, so blurry far views keep the right color
  const queue = new Int32Array(label.length);
  let tail = 0;
  for (let i = 0; i < label.length; i++) if (label[i]) queue[tail++] = i;
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const px = i % width;
    for (const to of [px > 0 ? i - 1 : -1, px < width - 1 ? i + 1 : -1, i - width, i + width]) {
      if (to < 0 || to >= label.length || label[to] || !mask[to]) continue;
      label[to] = label[i];
      queue[tail++] = to;
    }
  }
  const wanted = find(label[y * width + x]);
  return mask.map((m, i) => (m && find(label[i]) === wanted ? 1 : 0));
}
