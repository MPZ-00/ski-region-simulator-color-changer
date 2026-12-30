import * as THREE from "three";
import type { ModConfig, RGB } from "../core/config";
import type { Files } from "../core/files";
import { HOLE, hasHoles, isSticker, type Pixels } from "../core/image";
import { bendTracks as bendModel, bounds, isMirrored, type Material as ModMaterial, type Matrix, type Model, readModel, tryTexture } from "../core/model";
import { type PaintLayers, readable } from "../core/paint";
import { type Cut, type CutModel, cutModel, partAt } from "../core/panels";
import { piecesOf } from "../core/parts";
import { clickPaint, type PaintPlan, type Region, splitRegions } from "../core/pick";
import { readyPlan } from "../core/ready";

/** Shared by every material of one machine, so a new color is one assignment. */
export const MAX_PAINTS = 8;

export interface Coat {
  uPaints: { value: THREE.Vector3[] };
  uLettering: { value: THREE.Vector3 };
  /** meters the tracks have run */
  uScroll: { value: number };
}

type Shader = Parameters<THREE.Material["onBeforeCompile"]>[0];

interface Part {
  /** material id in the model file */
  id: string;
  geometry: THREE.BufferGeometry;
  /** shape and original number of every face */
  faces: { shape: string; face: number }[];
  matrix: THREE.Matrix4 | null;
  source: ModMaterial;
  kind: "plain" | "logo" | "track";
  map: THREE.Texture | null;
  /** the texture has erased spots that must not be drawn */
  holes: boolean;
  late: boolean;
}

const TO_LINEAR = /* glsl */ `
vec3 toLinear(vec3 c) {
  return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, vec3(lessThanEqual(c, vec3(0.04045))));
}`;

// the mod stores each track as a flat strip, the game's crawlerShader wraps it around the wheels
const BEND = /* glsl */ `
uniform float uScroll;
uniform vec2 uTrack;
void bend(inout vec3 p, inout vec3 n) {
  float len = uTrack.x;
  float turn = 3.14159265 * uTrack.y;
  float z = mod(p.z + uScroll, 2.0 * (len + turn));
  float a = 0.0;
  float base = 0.0;
  if (z <= len) { p.z = z; return; }
  if (z <= len + turn) { a = (z - len) / uTrack.y; base = len; }
  else if (z <= 2.0 * len + turn) { a = 3.14159265; base = len - (z - len - turn); }
  else { a = 3.14159265 + (z - 2.0 * len - turn) / uTrack.y; }
  float c = cos(a);
  float s = sin(a);
  p.z = base + s * p.y;
  p.y = c * p.y;
  n.yz = vec2(c * n.y - s * n.z, s * n.y + c * n.z);
}`;

function bendTracks(shader: Shader, coat: Coat, track: [number, number]) {
  shader.uniforms.uScroll = coat.uScroll;
  shader.uniforms.uTrack = { value: new THREE.Vector2(...track) };
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", `#include <common>\n${BEND}`)
    .replace("void main() {", "void main() {\n  vec3 bentPosition = position;\n  vec3 bentNormal = normal;\n  bend(bentPosition, bentNormal);")
    .replace("#include <beginnormal_vertex>", "vec3 objectNormal = bentNormal;")
    .replace("#include <begin_vertex>", "vec3 transformed = bentPosition;");
}

function upload(img: Pixels, colorSpace: string): THREE.Texture {
  const t = new THREE.DataTexture(new Uint8Array(img.data.buffer as ArrayBuffer), img.width, img.height);
  t.colorSpace = colorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/** Packs the paint share into alpha, so the graphics card can mix in any color. */
function uploadLayers({ img, amount, rest }: PaintLayers): THREE.Texture {
  const data = new Uint8ClampedArray(img.data.length);
  for (let i = 0; i < amount.length; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = rest[i * 3 + c];
    data[i * 4 + 3] = amount[i] * 255;
  }
  return upload({ ...img, data }, THREE.NoColorSpace);
}

/** Which paint each texel has. Numbers must not blend, so there is no smoothing. */
function uploadSlots({ img, slot }: PaintLayers): THREE.Texture {
  const many = slot.some((s) => s > 0);
  const t = new THREE.DataTexture(many ? slot : new Uint8Array(1), many ? img.width : 1, many ? img.height : 1, THREE.RedFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

const toMatrix4 = (m: Matrix) => new THREE.Matrix4().set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], 0, 0, 0, 1);

export interface KitSource {
  files: Files;
  model: string;
  config?: ModConfig;
}

/** What a click on a machine hit: a texel, or a plain color. */
export interface Hit {
  material: string;
  texture: string | null;
  shape: string;
  face: number;
  x: number;
  y: number;
  distance: number;
}

/** One mod, prepared once. Every machine built from it shares its geometry and textures. */
export class MachineKit {
  private parts: Part[] = [];
  /** headlamps, taken from the mod's own light effects */
  lamps: THREE.Vector3[] = [];
  /** moves a machine without known settings onto the middle of its lane */
  readonly offset = new THREE.Vector3();
  private readonly files: Files;
  private readonly side: THREE.Side;
  private readonly pictures = new Map<string, Pixels | null>();
  private readonly marked = new Map<string, { path: string; regions: Region[]; map: THREE.Texture; slots: THREE.Texture; boxes: number[][] }>();
  private readonly flat = new Map<string, number>();
  private readonly pieces = new Map<string, ReturnType<typeof piecesOf>>();
  private readonly printed: Map<string, number[][]>;
  private readonly model: Model;
  private readonly textures = new Map<string, THREE.Texture | null>();
  private readonly stickers = new Set<string>();
  private readonly erased = new Set<string>();
  private readonly plain = new Map<string, boolean>();
  private readonly config?: ModConfig;
  private cuts: Cut[] = [];
  private added: CutModel["added"] = new Map();
  private readonly path: string;

  constructor({ files, model: path, config }: KitSource) {
    this.files = files;
    this.path = path;
    this.config = config;
    this.printed = new Map(Object.entries(config?.printed ?? {}).map(([f, boxes]) => [f.toLowerCase(), boxes]));
    // some mods put two colors back to back in the same place, and only the front one counts
    this.side = config ? THREE.DoubleSide : THREE.FrontSide;
    const model = readModel(files, path);
    this.model = model;
    if (!config) {
      const [low, high] = bounds(bendModel(model));
      this.offset.set(-(low[0] + high[0]) / 2, 0.05 - low[1], -(low[2] + high[2]) / 2);
    }
    this.assemble();
  }

  /** Builds the parts, one per material. Cuts add materials, so they need new parts. */
  private assemble() {
    for (const p of this.parts) p.geometry.dispose();
    this.parts = [];
    this.lamps = [];
    const { files, config, textures, stickers } = this;
    const model = cutModel(this.model, this.cuts);
    this.added = model.added;
    const logos = new Set((config?.logos ?? []).map((l) => l.toLowerCase()));

    const groups = new Map<string, { id: string; m: ModMaterial; geometries: THREE.BufferGeometry[]; faces: Part["faces"]; matrix: THREE.Matrix4 | null }>();
    model.items.forEach((item, n) => {
      const shape = model.shapes.get(item.shapeId)!;
      shape.subsets.forEach(([first, count], j) => {
        const id = item.materialIds[Math.min(j, item.materialIds.length - 1)];
        const m = model.materials.get(id);
        if (m?.glowTexture && /corona_white/i.test(m.glowTexture)) {
          const at = new THREE.Vector3().setFromMatrixPosition(toMatrix4(item.matrix));
          if (at.z > 1) this.lamps.push(at);
        }
        if (!m || m.glow) return;
        const g = new THREE.BufferGeometry();
        let index = shape.triangles.subarray(first, first + count);
        // three.js flips mirrored tracks itself, the rest gets its matrix baked in
        if (!m.track && isMirrored(item.matrix)) index = index.map((_, i) => index[i - (i % 3) + 2 - (i % 3)]);
        const pick = (src: Float64Array, size: number) => {
          const out = new Float32Array(index.length * size);
          index.forEach((v, i) => {
            for (let c = 0; c < size; c++) out[i * size + c] = src[v * size + c];
          });
          return out;
        };
        const uv = pick(shape.uvs, 2);
        for (let i = 1; i < uv.length; i += 2) uv[i] = 1 - uv[i];
        g.setAttribute("position", new THREE.BufferAttribute(pick(shape.positions, 3), 3));
        g.setAttribute("normal", new THREE.BufferAttribute(pick(shape.normals, 3), 3));
        g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
        const matrix = toMatrix4(item.matrix);
        // tracks bend in their own space, so they keep their matrix; the rest is merged per material
        const key = m.track ? `${id}/${n}` : id;
        if (!m.track) g.applyMatrix4(matrix);
        const group = groups.get(key) ?? { id, m, geometries: [], faces: [], matrix: m.track ? matrix : null };
        group.geometries.push(g);
        const origin = model.origin.get(item.shapeId);
        for (let f = first / 3; f < (first + count) / 3; f++) group.faces.push({ shape: item.shapeId, face: origin?.[f] ?? f });
        groups.set(key, group);
      });
    });

    for (const { id, m, geometries, faces, matrix } of groups.values()) {
      const key = m.texture?.toLowerCase() ?? "";
      const kind = m.track ? "track" : logos.has(key) ? "logo" : "plain";
      if (m.texture && !textures.has(key)) {
        const img = tryTexture(files, m.texture);
        if (!config && img && isSticker(img)) stickers.add(key);
        if (img && hasHoles(img)) this.erased.add(key);
        textures.set(key, img && upload(img, THREE.SRGBColorSpace));
      }
      this.parts.push({
        id,
        geometry: merge(geometries),
        faces,
        matrix,
        source: m,
        kind,
        map: textures.get(key) ?? null,
        holes: !m.blended && this.erased.has(key),
        late: m.blended || stickers.has(key) || /ad1x1|acmat|decal/.test(m.name),
      });
    }
  }

  dispose() {
    for (const p of this.parts) p.geometry.dispose();
    for (const t of this.textures.values()) t?.dispose();
    for (const m of this.marked.values()) {
      m.map.dispose();
      m.slots.dispose();
    }
  }

  picture(path: string): Pixels | null {
    const key = path.toLowerCase();
    if (!this.pictures.has(key)) this.pictures.set(key, tryTexture(this.files, path));
    return this.pictures.get(key)!;
  }

  private setRegions(path: string, regions: Region[]) {
    const key = path.toLowerCase();
    const old = this.marked.get(key);
    old?.map.dispose();
    old?.slots.dispose();
    this.marked.delete(key);
    const img = this.picture(path);
    if (!img || !regions.length) return;
    const layers = splitRegions(img, regions);
    this.marked.set(key, { path, regions, map: uploadLayers(layers), slots: uploadSlots(layers), boxes: readable(layers, this.printed.get(key) ?? []) });
  }

  /** Marks the paint of a machine this tool knows. False if the user has to do it. */
  markReady(): boolean {
    const plan = readyPlan({
      model: this.path,
      textures: [...new Set(this.parts.flatMap((p) => p.source.texture ?? []))],
      picture: (path) => this.picture(path),
      flat: (id) => !!this.parts.find((p) => p.id === id)?.source.flat,
    });
    if (plan) this.plan = plan;
    return !!plan;
  }

  /** Gives the clicked part a paint, or takes it away if it already has that one. Machines built before keep their old look. */
  mark({ material, texture, shape, face, x, y }: Hit, paint: number) {
    const key = texture?.toLowerCase() ?? "";
    const base = texture ? this.marked.get(key)?.regions.find((r) => r.mask.includes(1))?.paint : this.flat.get(material);
    if (!texture || this.isPlain(texture)) {
      const old = this.cuts.find((c) => c.shape === shape && c.faces.includes(face));
      if (old || (base !== undefined && base !== paint)) {
        const same = (id: string) => (texture ? this.model.materials.get(id)?.texture?.toLowerCase() === key : id === material);
        const paintOf = new Map(this.cuts.flatMap((c) => c.faces.map((f) => [`${c.shape}/${f}`, c.paint] as const)));
        // only what looks the same now changes together
        const moved = partAt(this.model, same, shape, face)
          .map((p) => ({ ...p, faces: p.faces.filter((f) => paintOf.get(`${p.shape}/${f}`) === old?.paint) }))
          .filter((p) => p.faces.length);
        const gone = new Set(moved.flatMap((p) => p.faces.map((f) => `${p.shape}/${f}`)));
        const rest = this.cuts.map((c) => ({ ...c, faces: c.faces.filter((f) => !gone.has(`${c.shape}/${f}`)) })).filter((c) => c.faces.length);
        // a part that is cut out already goes back to its surface, unless it gets a third paint
        this.cuts = old && (old.paint === paint || base === paint) ? rest : [...rest, ...moved.map((p) => ({ ...p, paint }))];
        this.assemble();
        return;
      }
    }
    if (!texture) {
      if (this.flat.get(material) === paint) this.flat.delete(material);
      else this.flat.set(material, paint);
      return;
    }
    if (!this.pieces.has(key)) this.pieces.set(key, piecesOf(this.model, texture));
    this.setRegions(texture, clickPaint(this.picture(texture)!, this.pieces.get(key)!, this.marked.get(key)?.regions ?? [], x, y, paint));
  }

  /** Whether a texture is one color all over. Its parts all look the same and often share their place in it. */
  private isPlain(texture: string): boolean {
    const key = texture.toLowerCase();
    if (!this.plain.has(key)) {
      const data = this.picture(texture)?.data ?? [];
      const [low, high] = [[255, 255, 255], [0, 0, 0]];
      for (let i = 0; i < data.length; i++) {
        if (i % 4 === 3) continue;
        low[i % 4] = Math.min(low[i % 4], data[i]);
        high[i % 4] = Math.max(high[i % 4], data[i]);
      }
      this.plain.set(key, high.every((h, c) => h - low[c] < 10));
    }
    return this.plain.get(key)!;
  }

  /** What is marked right now. The regions in it never change, so an old plan can be put back. */
  get plan(): PaintPlan {
    return {
      textures: [...this.marked.values()].map(({ path, regions }) => ({ path, regions })),
      materials: [...this.flat].map(([id, paint]) => ({ id, paint })),
      cuts: this.cuts,
    };
  }
  set plan({ textures, materials, cuts }: PaintPlan) {
    if (cuts !== this.cuts) {
      this.cuts = cuts;
      this.assemble();
    }
    const wanted = new Map(textures.map((t) => [t.path.toLowerCase(), t]));
    for (const { path } of [...this.marked.values()]) if (!wanted.has(path.toLowerCase())) this.setRegions(path, []);
    for (const [key, { path, regions }] of wanted) if (this.marked.get(key)?.regions !== regions) this.setRegions(path, regions);
    this.flat.clear();
    for (const { id, paint } of materials) this.flat.set(id, paint);
  }

  /** Finds the solid surface under the pointer. Stickers are looked through, windows are not. */
  hit(ray: THREE.Raycaster, group: THREE.Object3D): Hit | null {
    let glass = Infinity;
    for (const h of ray.intersectObject(group, true)) {
      const part = h.object.userData.part as Part | undefined;
      if (!part || part.source.track) continue;
      if (part.late || part.kind === "logo") {
        if (part.kind !== "logo") glass = Math.min(glass, h.distance);
        continue;
      }
      if (h.distance - glass > 0.12) return null;
      const material = this.added.get(part.id)?.from ?? part.id;
      const { texture, flat } = this.model.materials.get(material)!;
      const at = { material, ...part.faces[h.faceIndex ?? 0], distance: h.distance };
      if (flat) return { ...at, texture: null, x: 0, y: 0 };
      const img = texture && this.picture(texture);
      if (!img || !h.uv) return null;
      const texel = (v: number, size: number) => Math.min(Math.floor((v - Math.floor(v)) * size), size - 1);
      const [x, y] = [texel(h.uv.x, img.width), texel(h.uv.y, img.height)];
      if (part.holes && img.data[(y * img.width + x) * 4 + 3] < HOLE) continue;
      return { ...at, texture, x, y };
    }
    return null;
  }

  build(coat: Coat): THREE.Group {
    const group = new THREE.Group();
    for (const p of this.parts) {
      const marked = p.source.blended ? undefined : this.marked.get(p.source.texture?.toLowerCase() ?? "");
      const map = marked?.map ?? p.map;
      const flat = this.added.get(p.id)?.paint ?? this.flat.get(p.id);
      const { width, height } = (map?.image ?? { width: 1, height: 1 }) as { width: number; height: number };
      const lettered = (marked?.boxes ?? []).map(([x0, y0, x1, y1]) => new THREE.Vector4(x0 / width, y0 / height, x1 / width, y1 / height));
      const material = new THREE.MeshStandardMaterial({
        map,
        color: new THREE.Color().setRGB(p.source.color[0], p.source.color[1], p.source.color[2], THREE.SRGBColorSpace),
        roughness: marked || flat !== undefined ? 0.45 : 0.75,
        metalness: 0,
        side: this.side,
        shadowSide: THREE.DoubleSide,
        transparent: p.late,
        depthWrite: !p.late,
      });
      if (p.late && !p.source.blended) {
        material.polygonOffset = true;
        material.polygonOffsetFactor = -2;
        material.polygonOffsetUnits = -2;
      }
      const track = p.source.track;
      // the tracks use the painted texture too, but only its unpainted metal
      const layered = map?.colorSpace === THREE.NoColorSpace;
      material.customProgramCacheKey = () => `${p.kind}/${layered}/${lettered.length}/${flat}/${p.holes}`;
      material.onBeforeCompile = (shader) => {
        shader.uniforms.uPaints = coat.uPaints;
        shader.uniforms.uSlots = { value: marked?.slots ?? null };
        shader.uniforms.uLettering = coat.uLettering;
        shader.uniforms.uBoxes = { value: lettered };
        shader.uniforms.uHoles = { value: p.map };
        if (track) bendTracks(shader, coat, track);
        const boxes = lettered.length;
        const head = `uniform vec3 uPaints[${MAX_PAINTS}];\nuniform sampler2D uSlots;\nuniform sampler2D uHoles;\nuniform vec3 uLettering;\n${boxes ? `uniform vec4 uBoxes[${boxes}];` : ""}\n${TO_LINEAR}`;
        shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\n${head}`);
        if (p.holes) {
          // smaller versions of the texture would tear thin parts apart
          shader.fragmentShader = shader.fragmentShader.replace("#include <alphatest_fragment>", `if (textureLod(uHoles, vMapUv, 0.0).a < ${HOLE / 255}) discard;`);
        }
        if (layered) {
          shader.fragmentShader = shader.fragmentShader.replace(
            "#include <map_fragment>",
            /* glsl */ `
            vec4 layer = texture2D(map, vMapUv);
            vec3 paint = uPaints[int(texture2D(uSlots, vMapUv).r * 255.0 + 0.5)];
            vec3 mixed = layer.rgb + layer.a * paint;
            if (layer.a > 0.0) mixed = min(mixed, max(paint, layer.rgb));
            ${boxes ? `vec2 at = fract(vMapUv);
            for (int i = 0; i < ${boxes}; i++) {
              if (all(greaterThan(at, uBoxes[i].xy)) && all(lessThan(at, uBoxes[i].zw))) mixed = mix(uLettering, paint, layer.a);
            }` : ""}
            diffuseColor.rgb *= toLinear(mixed);`,
          );
        } else if (flat !== undefined) {
          shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>", `diffuseColor.rgb = toLinear(uPaints[${flat}]);`);
        } else if (p.kind === "logo") {
          shader.fragmentShader = shader.fragmentShader.replace(
            "#include <map_fragment>",
            "diffuseColor = vec4(toLinear(uLettering), texture2D(map, vMapUv).a);",
          );
        }
      };
      const mesh = new THREE.Mesh(p.geometry, material);
      mesh.userData.part = p;
      if (p.matrix) {
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(p.matrix);
        mesh.frustumCulled = false;
      }
      if (track) {
        const depth = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
        depth.onBeforeCompile = (shader) => bendTracks(shader, coat, track);
        mesh.customDepthMaterial = depth;
      } else if (p.holes) {
        // the alpha of a painted texture is the paint share, so the shadow uses the original
        mesh.customDepthMaterial = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide, map: p.map, alphaTest: HOLE / 255 });
      }
      mesh.castShadow = !p.late;
      mesh.receiveShadow = true;
      mesh.renderOrder = p.source.blended ? 2 : p.late ? 1 : 0;
      group.add(mesh);
    }
    return group;
  }
}

function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  if (list.length === 1) return list[0];
  const out = new THREE.BufferGeometry();
  for (const name of ["position", "normal", "uv"]) {
    const arrays = list.map((g) => g.getAttribute(name).array as Float32Array);
    const all = new Float32Array(arrays.reduce((n, a) => n + a.length, 0));
    let at = 0;
    for (const a of arrays) {
      all.set(a, at);
      at += a.length;
    }
    out.setAttribute(name, new THREE.BufferAttribute(all, name === "uv" ? 2 : 3));
  }
  return out;
}

export const newCoat = (): Coat => ({
  uPaints: { value: Array.from({ length: MAX_PAINTS }, () => new THREE.Vector3()) },
  uLettering: { value: new THREE.Vector3() },
  uScroll: { value: 0 },
});

export function setCoat(coat: Coat, paints: RGB[], lettering: RGB) {
  paints.forEach((p, i) => coat.uPaints.value[i].set(p[0], p[1], p[2]).divideScalar(255));
  coat.uLettering.value.set(lettering[0], lettering[1], lettering[2]).divideScalar(255);
}
