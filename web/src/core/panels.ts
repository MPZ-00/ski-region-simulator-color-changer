import type { Item, Material, Matrix, Model, Shape } from "./model";
import { groups } from "./parts";

/** Faces of a plain colored surface that get their own paint. They become a material of their own in the model file. */
export interface Cut {
  shape: string;
  subset: number;
  /** face numbers in the original file */
  faces: number[];
  paint: number;
}

/** bends sharper than this, such as the gap between cab and hood, separate two panels */
const SHARP = Math.cos((50 * Math.PI) / 180);
/** a smaller share of the surface is no panel of its own */
const CRUMB = 0.08;
/** the same for one inside of its neighbor, like the wall behind the seats */
const INNER = 0.15;
const minus = (a: number[], b: number[]) => a.map((v, i) => v - b[i]);

const surface = (shape: Shape, [first, count]: [number, number]) => {
  let sum = 0;
  for (let i = first; i + 2 < first + count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((x) => shape.positions[shape.triangles[i + k] * 3 + x]));
    const [u, w] = [minus(b, a), minus(c, a)];
    sum += Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2;
  }
  return sum;
};

export type Piece = Omit<Cut, "paint">;

const centers = (shape: Shape, faces: number[], m: Matrix) =>
  faces.map((f) => {
    const p = [0, 1, 2].map((a) => [0, 1, 2].reduce((sum, k) => sum + shape.positions[shape.triangles[f * 3 + k] * 3 + a], 0) / 3);
    return [0, 4, 8].map((r) => m[r] * p[0] + m[r + 1] * p[1] + m[r + 2] * p[2] + m[r + 3]);
  });
const range = (first: number, count: number) => Array.from({ length: Math.floor(count / 3) }, (_, i) => first / 3 + i);

/**
 * The part of a plain surface that a face belongs to. A surface made of several pieces changes piece by piece.
 * Only a body that is one big piece gets divided along its edges, and its panels take the small pieces next to them along.
 */
export function partAt(model: Model, same: (material: string) => boolean, id: string, face: number): Piece[] {
  const shape = model.shapes.get(id)!;
  const subset = shape.subsets.findIndex(([first, count]) => face * 3 >= first && face * 3 < first + count);
  const pieces = model.items.flatMap((item) => {
    const s = model.shapes.get(item.shapeId)!;
    return s.subsets.flatMap((part, j) => (same(item.materialIds[Math.min(j, item.materialIds.length - 1)]) ? [{ item, shape: s, subset: j, size: surface(s, part) }] : []));
  });
  const all = pieces.reduce((sum, p) => sum + p.size, 0);
  const whole = { shape: id, subset, faces: range(...shape.subsets[subset]) };
  if (surface(shape, shape.subsets[subset]) <= 0.6 * all) return [whole];

  const panel = { ...whole, faces: panelAt(shape, subset, face) };
  const mine = new Set(panel.faces);
  const at = centers(shape, whole.faces, pieces.find((p) => p.shape === shape)!.item.matrix);
  const taken = new Set([`${id}/${subset}`]);
  const along = pieces.flatMap((p): Piece[] => {
    const key = `${p.item.shapeId}/${p.subset}`;
    if (taken.has(key) || p.size > 0.08 * all) return [];
    taken.add(key);
    const faces = range(...p.shape.subsets[p.subset]);
    // a sample is enough to tell which panel is next to it
    const some = centers(p.shape, faces.filter((_, i) => i % Math.ceil(faces.length / 100) === 0), p.item.matrix);
    let votes = 0;
    for (const c of some) {
      let [best, gap] = [0, Infinity];
      at.forEach((q, i) => {
        const d = Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2]);
        if (d < gap) [best, gap] = [i, d];
      });
      votes += mine.has(whole.faces[best]) ? 1 : -1;
    }
    return votes > 0 ? [{ shape: p.item.shapeId, subset: p.subset, faces }] : [];
  });
  return [panel, ...along];
}

/** The panel a face belongs to, together with its mirror image on the other side. */
export function panelAt(shape: Shape, subset: number, face: number): number[] {
  const [first, count] = shape.subsets[subset];
  const total = Math.floor(count / 3);
  const start = first / 3;
  const point = (v: number) => [0, 1, 2].map((a) => shape.positions[v * 3 + a]);
  const corners = Array.from({ length: total }, (_, f) => [0, 1, 2].map((k) => shape.triangles[first + f * 3 + k]));
  const places = corners.map((c) => c.map(point));
  const middle = places.map((p) => [0, 1, 2].map((a) => (p[0][a] + p[1][a] + p[2][a]) / 3));
  const area: number[] = [];
  const facing = places.map(([a, b, c]) => {
    const [u, w] = [minus(b, a), minus(c, a)];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const length = Math.hypot(...n);
    area.push(length / 2);
    return n.map((v) => v / (length || 1));
  });

  const borders = new Map<string, { faces: number[]; length: number }>();
  places.forEach((p, f) => {
    const keys = p.map((q) => q.map((v) => v.toFixed(4)).join());
    for (let k = 0; k < 3; k++) {
      const key = [keys[k], keys[(k + 1) % 3]].sort().join("|");
      const border = borders.get(key) ?? { faces: [], length: Math.hypot(...minus(p[k], p[(k + 1) % 3])) };
      border.faces.push(f);
      borders.set(key, border);
    }
  });
  const { find, join } = groups(total);
  for (const { faces } of borders.values()) {
    for (const f of faces.slice(1)) if (facing[f].reduce((sum, v, i) => sum + v * facing[faces[0]][i], 0) > SHARP) join(f, faces[0]);
  }

  // strips along the edges and other crumbs belong to the panel they touch most
  const whole = area.reduce((a, b) => a + b, 0);
  const sizes = () => {
    const out = new Map<number, number>();
    area.forEach((a, f) => out.set(find(f), (out.get(find(f)) ?? 0) + a));
    return out;
  };
  const box = (id: number) => {
    const [low, high] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
    places.forEach((p, f) => {
      if (find(f) !== id) return;
      for (const q of p) q.forEach((v, a) => ([low[a], high[a]] = [Math.min(low[a], v), Math.max(high[a], v)]));
    });
    return [low, high];
  };
  const inside = (id: number, other: number) => {
    const [[low, high], [from, to]] = [box(id), box(other)];
    return low.every((v, a) => v > from[a] - 0.01 && high[a] < to[a] + 0.01);
  };
  for (let again = true; again; ) {
    again = false;
    const size = sizes();
    const touching = new Map<number, Map<number, number>>();
    for (const { faces, length } of borders.values()) {
      for (const f of faces) {
        for (const g of faces) {
          const [a, b] = [find(f), find(g)];
          if (a === b) continue;
          if (!touching.has(a)) touching.set(a, new Map());
          touching.get(a)!.set(b, (touching.get(a)!.get(b) ?? 0) + length);
        }
      }
    }
    for (const [crumb, near] of [...touching].sort((a, b) => size.get(a[0])! - size.get(b[0])!)) {
      if (find(crumb) !== crumb || size.get(crumb)! > whole * INNER) continue;
      const [best] = [...near].sort((a, b) => b[1] - a[1])[0];
      if (find(best) === crumb || (size.get(crumb)! > whole * CRUMB && !inside(crumb, find(best)))) continue;
      join(crumb, best);
      again = true;
    }
  }
  const size = sizes();
  const isPanel = (f: number) => size.get(find(f))! > whole * CRUMB;
  const solid = middle.map((_, f) => f).filter(isPanel);
  if (solid.length) {
    const loose = new Map<number, number[]>();
    middle.forEach((_, f) => !isPanel(f) && loose.set(find(f), [...(loose.get(find(f)) ?? []), f]));
    for (const faces of loose.values()) {
      const at = [0, 1, 2].map((a) => faces.reduce((sum, f) => sum + middle[f][a], 0) / faces.length);
      let [best, gap] = [solid[0], Infinity];
      for (const f of solid) {
        const d = Math.hypot(...minus(middle[f], at));
        if (d < gap) [best, gap] = [f, d];
      }
      join(faces[0], best);
    }
  }

  const panels = new Map<number, { size: number; at: number[] }>();
  middle.forEach((m, f) => {
    const p = panels.get(find(f)) ?? { size: 0, at: [0, 0, 0] };
    p.size += area[f];
    m.forEach((v, a) => (p.at[a] += v * area[f]));
    panels.set(find(f), p);
  });
  const low = [0, 1, 2].map((a) => middle.reduce((m, p) => Math.min(m, p[a]), Infinity));
  const high = [0, 1, 2].map((a) => middle.reduce((m, p) => Math.max(m, p[a]), -Infinity));
  const reach = Math.hypot(...minus(high, low));
  const self = find(face - start);
  const mine = panels.get(self)!;
  const wanted = new Set([self]);
  for (const [id, p] of panels) {
    if (id === self || Math.abs(p.size - mine.size) > 0.06 * mine.size) continue;
    const [a, b] = [p, mine].map((q) => q.at.map((v, i) => v / q.size - (low[i] + high[i]) / 2));
    if ([0, 1, 2].some((axis) => a.every((v, i) => Math.abs(v - (i === axis ? -b[i] : b[i])) < 0.02 * reach))) wanted.add(id);
  }
  return middle.map((_, f) => f).filter((f) => wanted.has(find(f))).map((f) => f + start);
}

/** New order of a shape's faces: what is left of each subset, then what was cut from it. */
function divide(subsets: [number, number][], cuts: Cut[]) {
  return subsets.flatMap(([first, count], subset) => {
    const paintOf = new Map(cuts.filter((c) => c.subset === subset).flatMap((c) => c.faces.map((f) => [f, c.paint] as const)));
    const lists = new Map<number, number[]>();
    for (let f = first / 3; f < (first + count) / 3; f++) {
      const paint = paintOf.get(f) ?? -1;
      lists.set(paint, [...(lists.get(paint) ?? []), f]);
    }
    return [...lists].sort((a, b) => a[0] - b[0]).map(([paint, faces]) => ({ subset, paint, faces }));
  });
}

const byShape = (cuts: Cut[]) => {
  const out = new Map<string, Cut[]>();
  for (const c of cuts) if (c.faces.length) out.set(c.shape, [...(out.get(c.shape) ?? []), c]);
  return out;
};

/** Hands out the same new material numbers for the preview and the file. */
function numbering(ids: Iterable<string>) {
  let last = Math.max(0, ...[...ids].map(Number).filter(Number.isFinite));
  const made = new Map<string, { id: string; from: string; paint: number }>();
  return {
    made,
    of(from: string, paint: number) {
      const key = `${from}/${paint}`;
      if (!made.has(key)) made.set(key, { id: String(++last), from, paint });
      return made.get(key)!.id;
    },
  };
}

export interface CutModel extends Model {
  /** the materials that were added, with their paint and the one they were copied from */
  added: Map<string, { from: string; paint: number }>;
  /** per shape the original number of each face */
  origin: Map<string, number[]>;
}

export function cutModel(model: Model, cuts: Cut[]): CutModel {
  const shapes = new Map(model.shapes);
  const materials = new Map(model.materials);
  const origin = new Map<string, number[]>();
  const numbers = numbering(materials.keys());
  const orders = new Map([...byShape(cuts)].map(([id, list]) => [id, divide(model.shapes.get(id)!.subsets, list)]));
  for (const [id, order] of orders) {
    const shape = model.shapes.get(id)!;
    const faces = order.flatMap((o) => o.faces);
    let at = 0;
    shapes.set(id, {
      ...shape,
      triangles: Uint32Array.from(faces.flatMap((f) => [...shape.triangles.subarray(f * 3, f * 3 + 3)])),
      subsets: order.map((o): [number, number] => [(at += o.faces.length * 3) - o.faces.length * 3, o.faces.length * 3]),
    });
    origin.set(id, faces);
  }
  const items = model.items.map((item): Item => {
    const order = orders.get(item.shapeId);
    return order ? { ...item, materialIds: newIds(order, item.materialIds, numbers) } : item;
  });
  for (const { id, from } of numbers.made.values()) materials.set(id, { ...(model.materials.get(from) as Material), texture: null, flat: true });
  return { materials, shapes, items, origin, added: new Map([...numbers.made.values()].map((m) => [m.id, m])) };
}

const newIds = (order: ReturnType<typeof divide>, ids: string[], numbers: ReturnType<typeof numbering>) =>
  order.map(({ subset, paint }) => {
    const id = ids[Math.min(subset, ids.length - 1)];
    return paint < 0 ? id : numbers.of(id, paint);
  });

const get = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`).exec(tag)?.[1] ?? "";

/** The same cuts in the text of a model file. Everything else in it stays as it is. */
export function cutText(text: string, cuts: Cut[]): { text: string; added: Map<string, number> } {
  if (!cuts.length) return { text, added: new Map() };
  const materialsEnd = text.indexOf("</Materials>");
  const numbers = numbering([...text.slice(0, materialsEnd).matchAll(/<Material\b[^>]*>/g)].map((m) => get(m[0], "materialId")));
  const wanted = byShape(cuts);
  const orders = new Map<string, ReturnType<typeof divide>>();

  let out = text.replace(/<IndexedTriangleSet\b[^>]*>[\s\S]*?<\/IndexedTriangleSet>/g, (block) => {
    const id = get(block.slice(0, block.indexOf(">")), "shapeId");
    const list = wanted.get(id);
    if (!list) return block;
    const faces = [...block.matchAll(/<t\s[^>]*\/>/g)].map((m) => m[0]);
    const old = [...block.matchAll(/<Subset\s[^>]*\/>/g)].map((m) => m[0]);
    const subsets = old.length ? old : [`<Subset firstVertex="0" numVertices="${get(/<Vertices\b[^>]*>/.exec(block)![0], "count")}" firstIndex="0" numIndices="${faces.length * 3}"/>`];
    const order = divide(subsets.map((s) => [Number(get(s, "firstIndex")), Number(get(s, "numIndices"))]), list);
    orders.set(id, order);
    const sorted = order.flatMap((o) => o.faces);
    let n = 0;
    let at = 0;
    const lines = order.map((o) => {
      const line = subsets[o.subset].replace(/(\sfirstIndex\s*=\s*)"[^"]*"/, `$1"${at}"`).replace(/(\snumIndices\s*=\s*)"[^"]*"/, `$1"${o.faces.length * 3}"`);
      at += o.faces.length * 3;
      return `        ${line}`;
    });
    const table = `<Subsets count="${lines.length}">\n${lines.join("\n")}\n      </Subsets>`;
    const done = block.replace(/<t\s[^>]*\/>/g, () => faces[sorted[n++]]);
    return old.length ? done.replace(/<Subsets\b[\s\S]*?<\/Subsets>/, () => table) : done.replace("</Triangles>", () => `</Triangles>\n      ${table}`);
  });
  out = out.replace(/<Shape\b[^>]*>/g, (tag) => {
    const order = orders.get(get(tag, "shapeId"));
    if (!order) return tag;
    const ids = newIds(order, get(tag, "materialIds").split(/[\s,]+/).filter(Boolean), numbers);
    return tag.replace(/(\smaterialIds\s*=\s*)"[^"]*"/, `$1"${ids.join(", ")}"`);
  });
  const made = [...numbers.made.values()];
  out = out.replace(/<Material\b[^>]*?(?:\/>|>[\s\S]*?<\/Material>)/g, (block) => {
    const tag = block.slice(0, block.indexOf(">") + 1);
    const copies = made.filter((m) => m.from === get(tag, "materialId"));
    return [block, ...copies.map((m) => block.replace(/(\smaterialId\s*=\s*)"[^"]*"/, `$1"${m.id}"`).replace(/\s*<Texture\b[^>]*\/>/, ""))].join("\n    ");
  });
  return { text: out, added: new Map(made.map((m) => [m.id, m.paint])) };
}
