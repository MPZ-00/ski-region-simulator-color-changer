import type { Camera } from "./config";
import { HOLE, type Pixels } from "./image";
import { isMirrored, type Item, type Material, type Matrix, type Model } from "./model";

type Vec = [number, number, number];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec): Vec => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const wrap = (v: number) => v - Math.floor(v);

const BLANK: Pixels = { width: 1, height: 1, data: new Uint8ClampedArray([255, 255, 255, 255]), alpha: false };
const SKY = [0.72, 0.78, 0.86];

function percentile(sorted: Float64Array, q: number): number {
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low);
}

function center(model: Model): Vec {
  // shape 1 is the collision body
  const items = model.items.filter((i) => i.shapeId !== "1");
  const total = items.reduce((n, i) => n + model.shapes.get(i.shapeId)!.positions.length / 3, 0);
  if (!total) return [0, 0, 0];
  return [0, 1, 2].map((axis) => {
    const all = new Float64Array(total);
    let at = 0;
    for (const { matrix: m, shapeId } of items) {
      const p = model.shapes.get(shapeId)!.positions;
      const r = axis * 4;
      for (let i = 0; i < p.length; i += 3) all[at++] = m[r] * p[i] + m[r + 1] * p[i + 1] + m[r + 2] * p[i + 2] + m[r + 3];
    }
    all.sort();
    return (percentile(all, 0.01) + percentile(all, 0.99)) / 2;
  }) as Vec;
}

/** Inverse transpose, up to scale and sign. Normals are normalized and used both ways. */
function normalMatrix(m: Matrix): number[] {
  return [
    ...cross([m[4], m[5], m[6]], [m[8], m[9], m[10]]),
    ...cross([m[8], m[9], m[10]], [m[0], m[1], m[2]]),
    ...cross([m[0], m[1], m[2]], [m[4], m[5], m[6]]),
  ];
}

/**
 * Draws a model without WebGL, so shop icons can be made in a worker. Mirrors render.py.
 * With frontOnly, faces seen from behind are skipped: some mods put two colors back to back in the same place.
 */
export function render(
  model: Model,
  texture: (path: string) => Pixels | null,
  camera: Camera,
  size: number,
  frontOnly = false,
): Pixels {
  const az = (camera.az * Math.PI) / 180;
  const el = (camera.el * Math.PI) / 180;
  const fwd: Vec = [-Math.sin(az) * Math.cos(el), -Math.sin(el), -Math.cos(az) * Math.cos(el)];
  const right = unit(cross(fwd, [0, 1, 0]));
  const up = cross(right, fwd);
  const light = unit([0, 1, 2].map((i) => -fwd[i] * 0.6 + up[i] * 0.7 + right[i] * 0.3) as Vec);
  const mid = (camera.cx as Vec | undefined) ?? center(model);
  const scale = (size / 9) * camera.zoom;

  const image = new Float32Array(size * size * 3);
  for (let i = 0; i < image.length; i++) image[i] = SKY[i % 3];
  const depth = new Float64Array(size * size).fill(1e9);
  const seeThrough = new Map<Pixels, boolean>();
  const hasAlpha = (t: Pixels) => {
    let known = seeThrough.get(t);
    if (known === undefined) {
      known = false;
      for (let i = 3; t.alpha && i < t.data.length && !known; i += 4) known = t.data[i] < 230;
      seeThrough.set(t, known);
    }
    return known;
  };
  // window glass and stickers are drawn last so they blend over the rest
  const isLate = (m: Material) => m.blended || /ad1x1|acmat|decal/.test(m.name);

  const draw = (item: Item, late: boolean) => {
    const shape = model.shapes.get(item.shapeId)!;
    const wanted = shape.subsets.map((s, j) => {
      const m = model.materials.get(item.materialIds[Math.min(j, item.materialIds.length - 1)]);
      return m && !m.glow && isLate(m) === late ? { s, m } : null;
    });
    if (!wanted.some(Boolean)) return;
    const { positions: src, normals, uvs, triangles } = shape;
    const m = item.matrix;
    const nm = normalMatrix(m);
    const mirrored = isMirrored(m);
    const P = new Float64Array(src.length);
    const N = new Float64Array(src.length);
    for (let i = 0; i < src.length; i += 3) {
      const [x, y, z] = [0, 4, 8].map((r, a) => m[r] * src[i] + m[r + 1] * src[i + 1] + m[r + 2] * src[i + 2] + m[r + 3] - mid[a]);
      P[i] = size / 2 + (x * right[0] + y * right[1] + z * right[2]) * scale;
      P[i + 1] = size / 2 - (x * up[0] + y * up[1] + z * up[2]) * scale;
      P[i + 2] = x * fwd[0] + y * fwd[1] + z * fwd[2];
      for (let a = 0; a < 3; a++) {
        N[i + a] = nm[a * 3] * normals[i] + nm[a * 3 + 1] * normals[i + 1] + nm[a * 3 + 2] * normals[i + 2];
      }
    }
    for (const w of wanted) {
      if (!w) continue;
      const tex = (w.m.texture && texture(w.m.texture)) || BLANK;
      const blend = late && hasAlpha(tex);
      const end = Math.min(w.s[0] + w.s[1], triangles.length);
      for (let k = w.s[0]; k + 2 < end; k += 3) {
        const [a, b, c] = [triangles[k], triangles[k + 1], triangles[k + 2]];
        const [x0, y0, z0] = [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]];
        const [x1, y1, z1] = [P[b * 3], P[b * 3 + 1], P[b * 3 + 2]];
        const [x2, y2, z2] = [P[c * 3], P[c * 3 + 1], P[c * 3 + 2]];
        const d = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
        if (!(Math.abs(d) >= 1e-9)) continue;
        if (frontOnly && d > 0 !== mirrored) continue;
        const yEnd = Math.min(size - 1, Math.trunc(Math.max(y0, y1, y2)) + 1);
        const xEnd = Math.min(size - 1, Math.trunc(Math.max(x0, x1, x2)) + 1);
        const xStart = Math.max(0, Math.trunc(Math.min(x0, x1, x2)));
        for (let y = Math.max(0, Math.trunc(Math.min(y0, y1, y2))); y <= yEnd; y++) {
          for (let x = xStart; x <= xEnd; x++) {
            const w1 = ((x - x0) * (y2 - y0) - (x2 - x0) * (y - y0)) / d;
            const w2 = ((x1 - x0) * (y - y0) - (x - x0) * (y1 - y0)) / d;
            const w0 = 1 - w1 - w2;
            if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
            const z = w0 * z0 + w1 * z1 + w2 * z2;
            const at = y * size + x;
            // blended surfaces may sit right on the paint
            if (z >= depth[at] + (blend ? 0.002 : 0)) continue;
            const u = w0 * uvs[a * 2] + w1 * uvs[b * 2] + w2 * uvs[c * 2];
            const v = w0 * uvs[a * 2 + 1] + w1 * uvs[b * 2 + 1] + w2 * uvs[c * 2 + 1];
            const ty = Math.min(Math.floor(wrap(1 - v) * tex.height), tex.height - 1);
            const tx = Math.min(Math.floor(wrap(u) * tex.width), tex.width - 1);
            const t = (ty * tex.width + tx) * 4;
            const alpha = blend ? tex.data[t + 3] / 255 : 1;
            if (alpha < 0.02 || (!w.m.blended && tex.data[t + 3] < HOLE)) continue;
            const nx = w0 * N[a * 3] + w1 * N[b * 3] + w2 * N[c * 3];
            const ny = w0 * N[a * 3 + 1] + w1 * N[b * 3 + 1] + w2 * N[c * 3 + 1];
            const nz = w0 * N[a * 3 + 2] + w1 * N[b * 3 + 2] + w2 * N[c * 3 + 2];
            const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
            const shade = 0.45 + 0.6 * Math.abs((nx * light[0] + ny * light[1] + nz * light[2]) / length);
            for (let i = 0; i < 3; i++) {
              const value = Math.min(1, (tex.data[t + i] / 255) * w.m.color[i] * shade);
              image[at * 3 + i] = image[at * 3 + i] * (1 - alpha) + value * alpha;
            }
            if (alpha > 0.5) depth[at] = z;
          }
        }
      }
    }
  };
  for (const late of [false, true]) for (const item of model.items) draw(item, late);

  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.floor(image[i * 3 + c] * 255);
    data[i * 4 + 3] = 255;
  }
  return { width: size, height: size, data, alpha: false };
}
