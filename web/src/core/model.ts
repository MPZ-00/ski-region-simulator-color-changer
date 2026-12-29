import type { Camera } from "./config";
import { ModError } from "./errors";
import { type Files, resolvePath } from "./files";
import { decodeDds, decodePng, type Pixels } from "./image";
import { child, descend, parseXml, type XmlNode } from "./xml";

/** Row-major 3x4 matrix. */
export type Matrix = number[];

export interface Material {
  name: string;
  color: number[];
  /** path inside the mod, null for plain colors */
  texture: string | null;
  /** has no texture at all, not even a missing one */
  flat: boolean;
  blended: boolean;
  glow: boolean;
  glowTexture: string | null;
  /** straight length and radius of a track, which the game bends into a loop */
  track: [number, number] | null;
}

export interface Shape {
  positions: Float64Array;
  normals: Float64Array;
  uvs: Float64Array;
  triangles: Uint32Array;
  /** first index and index count, one per material */
  subsets: [number, number][];
}

export interface Item {
  name: string;
  shapeId: string;
  materialIds: string[];
  matrix: Matrix;
}

export interface Model {
  materials: Map<string, Material>;
  shapes: Map<string, Shape>;
  items: Item[];
}

const numbers = (text: string) => text.trim().split(/\s+/).map(Number);

function readShape(node: XmlNode): Shape {
  const id = node.attrs.shapeId;
  const vertices = child(node, "Vertices")?.children ?? [];
  const faces = child(node, "Triangles")?.children ?? [];
  const fill = (key: string, size: number) => {
    const out = new Float64Array(vertices.length * size);
    vertices.forEach((v, i) => {
      if (v.attrs[key] === undefined) return;
      const values = numbers(v.attrs[key]);
      if (values.length < size || values.some(Number.isNaN)) throw new ModError("bad-model", `vertices in shape ${id}`);
      for (let c = 0; c < size; c++) out[i * size + c] = values[c];
    });
    return out;
  };
  const triangles = new Uint32Array(faces.length * 3);
  faces.forEach((f, i) => {
    const values = numbers(f.attrs.vi ?? "");
    if (values.length !== 3 || values.some((v) => !Number.isInteger(v) || v < 0 || v >= vertices.length)) {
      throw new ModError("bad-model", `triangles in shape ${id}`);
    }
    triangles.set(values, i * 3);
  });
  const subsets = child(node, "Subsets")?.children.map((s): [number, number] => [
    Number(s.attrs.firstIndex),
    Number(s.attrs.numIndices),
  ]);
  return {
    positions: fill("p", 3),
    normals: fill("n", 3),
    uvs: fill("t0", 2),
    triangles,
    subsets: subsets ?? [[0, triangles.length]],
  };
}

function local(node: XmlNode): Matrix {
  const get = (key: string, fallback: string) => numbers(node.attrs[key] ?? fallback);
  const [x, y, z] = get("rotation", "0 0 0").map((d) => (d * Math.PI) / 180);
  const s = get("scale", "1 1 1");
  const t = get("translation", "0 0 0");
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(x), Math.sin(x), Math.cos(y), Math.sin(y), Math.cos(z), Math.sin(z)];
  return [
    cz * cy * s[0], (cz * sy * sx - sz * cx) * s[1], (cz * sy * cx + sz * sx) * s[2], t[0],
    sz * cy * s[0], (sz * sy * sx + cz * cx) * s[1], (sz * sy * cx - cz * sx) * s[2], t[1],
    -sy * s[0], cy * sx * s[1], cy * cx * s[2], t[2],
  ];
}

/** Mirrored parts have their faces wound the other way round. */
export const isMirrored = (m: Matrix) =>
  m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]) < 0;

function multiply(a: Matrix, b: Matrix): Matrix {
  const out: Matrix = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      out.push(a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0));
    }
  }
  return out;
}

export const decodeText = (bytes: Uint8Array) => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 32768) out += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return out;
};

export function encodeText(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

export function readModel(files: Files, path: string): Model {
  const root = parseXml(decodeText(files.get(path)));
  const dir = path.split("/").slice(0, -1).join("/");
  const names = new Map([...descend(root, "File")].map((f) => [f.attrs.fileId, f.attrs.filename ?? ""]));
  const materials = new Map<string, Material>();
  for (const m of descend(root, "Material")) {
    const pathOf = (tag: string) => {
      const file = child(m, tag)?.attrs.fileId;
      if (file === undefined) return null;
      try {
        return resolvePath(dir, names.get(file) ?? "");
      } catch (e) {
        // some mods point into another mod; the game shows that part without the texture
        if (e instanceof ModError) return null;
        throw e;
      }
    };
    const track = m.children.find((c) => c.attrs.name === "lengthAndRadius")?.attrs.value;
    materials.set(m.attrs.materialId, {
      name: m.attrs.name ?? "",
      color: numbers(m.attrs.diffuseColor ?? "1 1 1 1").slice(0, 3),
      texture: pathOf("Texture"),
      flat: !child(m, "Texture"),
      blended: m.attrs.alphaBlending === "true",
      glow: !!child(m, "Emissivemap"),
      glowTexture: pathOf("Emissivemap"),
      track: track ? (numbers(track).slice(0, 2) as [number, number]) : null,
    });
  }
  const shapes = new Map<string, Shape>();
  for (const s of descend(root, "IndexedTriangleSet")) shapes.set(s.attrs.shapeId, readShape(s));

  const items: Item[] = [];
  const walk = (node: XmlNode, parent: Matrix) => {
    if (node.attrs.visibility === "false") return;
    const matrix = multiply(parent, local(node));
    if (node.tag === "Shape" && node.attrs.nonRenderable !== "true" && shapes.has(node.attrs.shapeId)) {
      items.push({
        name: node.attrs.name ?? "",
        shapeId: node.attrs.shapeId,
        materialIds: (node.attrs.materialIds ?? "").split(/[\s,]+/).filter(Boolean),
        matrix,
      });
    }
    for (const c of node.children) walk(c, matrix);
  };
  for (const c of child(root, "Scene")?.children ?? []) walk(c, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
  return { materials, shapes, items };
}

/** Models may name a .png while the mod ships a .dds or .tex. If there are several, the game takes the .dds, whatever the model says. */
export function readTexture(files: Files, path: string): Pixels | null {
  const dot = path.lastIndexOf(".");
  for (const ext of [".dds", path.slice(dot), ".png", ".tex"]) {
    const candidate = path.slice(0, dot) + ext;
    if (!files.has(candidate)) continue;
    const bytes = files.get(candidate);
    return bytes[0] === 137 ? decodePng(bytes) : decodeDds(bytes);
  }
  return null;
}

/** For parts that are only shown: an unreadable picture should not stop the whole machine. */
export function tryTexture(files: Files, path: string): Pixels | null {
  try {
    return readTexture(files, path);
  } catch (e) {
    if (e instanceof ModError) return null;
    throw e;
  }
}

/** Wraps the flat track strips around their wheels, as the game's shader does. */
export function bendTracks(model: Model): Model {
  const shapes = new Map(model.shapes);
  for (const item of model.items) {
    const track = item.materialIds.map((id) => model.materials.get(id)?.track).find(Boolean);
    const shape = model.shapes.get(item.shapeId)!;
    if (!track || shapes.get(item.shapeId) !== shape) continue;
    const [length, radius] = track;
    const turn = Math.PI * radius;
    const positions = shape.positions.slice();
    const normals = shape.normals.slice();
    for (let i = 0; i < positions.length; i += 3) {
      const loop = 2 * (length + turn);
      const z = positions[i + 2] - Math.floor(positions[i + 2] / loop) * loop;
      let a = 0;
      let base = z;
      if (z > 2 * length + turn) [a, base] = [Math.PI + (z - 2 * length - turn) / radius, 0];
      else if (z > length + turn) [a, base] = [Math.PI, length - (z - length - turn)];
      else if (z > length) [a, base] = [(z - length) / radius, length];
      const [c, s, y, ny, nz] = [Math.cos(a), Math.sin(a), positions[i + 1], normals[i + 1], normals[i + 2]];
      positions[i + 1] = c * y;
      positions[i + 2] = base + s * y;
      normals[i + 1] = c * ny - s * nz;
      normals[i + 2] = s * ny + c * nz;
    }
    shapes.set(item.shapeId, { ...shape, positions, normals });
  }
  return { ...model, shapes };
}

/** Lowest and highest corner of everything solid, without a few stray parts. */
export function bounds(model: Model): [number[], number[]] {
  const axes: number[][] = [[], [], []];
  for (const item of model.items) {
    const m = item.matrix;
    const { positions: p, triangles, subsets } = model.shapes.get(item.shapeId)!;
    subsets.forEach(([first, count], j) => {
      const mat = model.materials.get(item.materialIds[Math.min(j, item.materialIds.length - 1)]);
      if (!mat || mat.glow || mat.blended) return;
      for (let k = first; k < Math.min(first + count, triangles.length); k += 3) {
        const i = triangles[k] * 3;
        for (let a = 0; a < 3; a++) axes[a].push(m[a * 4] * p[i] + m[a * 4 + 1] * p[i + 1] + m[a * 4 + 2] * p[i + 2] + m[a * 4 + 3]);
      }
    });
  }
  const at = (list: number[], q: number) => list[Math.floor((list.length - 1) * q)] ?? 0;
  const sorted = axes.map((l) => l.sort((x, y) => x - y));
  return [sorted.map((l) => at(l, 0.002)), sorted.map((l) => at(l, 0.998))];
}

/** A view for the shop icon that shows the whole machine. */
export function fitCamera(model: Model, az: number): Camera {
  const [low, high] = bounds(model);
  const el = 15;
  const [a, e] = [(az * Math.PI) / 180, (el * Math.PI) / 180];
  const [x, y, z] = high.map((v, i) => Math.max(v - low[i], 0.01));
  const wide = x * Math.abs(Math.cos(a)) + z * Math.abs(Math.sin(a));
  const tall = y * Math.cos(e) + (x * Math.abs(Math.sin(a)) + z * Math.abs(Math.cos(a))) * Math.sin(e);
  return { az, el, zoom: (9 * 0.94) / Math.max(wide, tall), cx: low.map((v, i) => (v + high[i]) / 2) };
}
