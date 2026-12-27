import * as THREE from "three";
import type { ModConfig, RGB } from "../core/config";
import type { Files } from "../core/files";
import { decodePng, isSticker, type Pixels } from "../core/image";
import { bendTracks as bendModel, bounds, isMirrored, type Material as ModMaterial, type Matrix, readModel, tryTexture } from "../core/model";
import { type PaintLayers, splitPaint } from "../core/paint";
import { type PaintPlan, type Region, splitRegions } from "../core/pick";
import { readyPlan } from "../core/ready";

/** Shared by every material of one machine, so a new color is one assignment. */
export interface Coat {
  uPaint: { value: THREE.Vector3 };
  uLettering: { value: THREE.Vector3 };
  /** meters the tracks have run */
  uScroll: { value: number };
}

type Shader = Parameters<THREE.Material["onBeforeCompile"]>[0];

interface Part {
  /** material id in the model file */
  id: string;
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4 | null;
  source: ModMaterial;
  kind: "plain" | "paint" | "logo" | "track";
  map: THREE.Texture | null;
  boxes: THREE.Vector4[];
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
  x: number;
  y: number;
}

/** One mod, prepared once. Every machine built from it shares its geometry and textures. */
export class MachineKit {
  private readonly parts: Part[] = [];
  /** headlamps, taken from the mod's own light effects */
  readonly lamps: THREE.Vector3[] = [];
  /** moves a machine without known settings onto the middle of its lane */
  readonly offset = new THREE.Vector3();
  private readonly files: Files;
  private readonly side: THREE.Side;
  private readonly pictures = new Map<string, Pixels | null>();
  private readonly marked = new Map<string, { regions: Region[]; map: THREE.Texture }>();
  private readonly flat = new Set<string>();

  constructor({ files, model: path, config }: KitSource) {
    this.files = files;
    // some mods put two colors back to back in the same place, and only the front one counts
    this.side = config ? THREE.DoubleSide : THREE.FrontSide;
    const model = readModel(files, path);
    if (!config) {
      const [low, high] = bounds(bendModel(model));
      this.offset.set(-(low[0] + high[0]) / 2, 0.05 - low[1], -(low[2] + high[2]) / 2);
    }
    const textures = new Map<string, THREE.Texture | null>();
    const stickers = new Set<string>();
    const lower = (r: Record<string, unknown>) => new Map(Object.keys(r).map((k) => [k.toLowerCase(), k]));
    const paint = lower(config?.paint ?? {});
    const logos = new Set((config?.logos ?? []).map((l) => l.toLowerCase()));

    const groups = new Map<string, { id: string; m: ModMaterial; geometries: THREE.BufferGeometry[]; matrix: THREE.Matrix4 | null }>();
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
        const group = groups.get(key) ?? { id, m, geometries: [], matrix: m.track ? matrix : null };
        group.geometries.push(g);
        groups.set(key, group);
      });
    });

    for (const { id, m, geometries, matrix } of groups.values()) {
      const key = m.texture?.toLowerCase() ?? "";
      const painted = paint.get(key);
      const kind = m.track ? "track" : painted ? "paint" : logos.has(key) ? "logo" : "plain";
      if (m.texture && !textures.has(key)) {
        const img = painted ? null : tryTexture(files, m.texture);
        if (!config && img && isSticker(img)) stickers.add(key);
        textures.set(
          key,
          painted ? uploadLayers(splitPaint(decodePng(files.get(painted)), config!.paint[painted])) : img && upload(img, THREE.SRGBColorSpace),
        );
      }
      const map = textures.get(key) ?? null;
      const { width, height } = (map?.image ?? { width: 1, height: 1 }) as { width: number; height: number };
      this.parts.push({
        id,
        geometry: merge(geometries),
        matrix,
        source: m,
        kind,
        map,
        boxes: (painted ? (config!.printed[painted] ?? []) : []).map(
          ([x0, y0, x1, y1]) => new THREE.Vector4(x0 / width, y0 / height, x1 / width, y1 / height),
        ),
        late: m.blended || stickers.has(key) || /ad1x1|acmat|decal/.test(m.name),
      });
    }
  }

  dispose() {
    for (const p of this.parts) {
      p.geometry.dispose();
      p.map?.dispose();
    }
    for (const m of this.marked.values()) m.map.dispose();
  }

  picture(path: string): Pixels | null {
    const key = path.toLowerCase();
    if (!this.pictures.has(key)) this.pictures.set(key, tryTexture(this.files, path));
    return this.pictures.get(key)!;
  }

  regions(path: string): Region[] {
    return this.marked.get(path.toLowerCase())?.regions ?? [];
  }

  /** Marks what counts as paint. Machines built before keep their old look. */
  setRegions(path: string, regions: Region[]) {
    const key = path.toLowerCase();
    this.marked.get(key)?.map.dispose();
    this.marked.delete(key);
    const img = this.picture(path);
    if (img && regions.length) this.marked.set(key, { regions, map: uploadLayers(splitRegions(img, regions)) });
  }

  /** Marks the paint of a machine this tool knows. False if the user has to do it. */
  markReady(model: string): boolean {
    const sources = this.parts.map((p) => p.source);
    const plan = readyPlan({
      model,
      textures: [...new Set(sources.flatMap((m) => m.texture ?? []))],
      picture: (path) => this.picture(path),
      flat: (id) => {
        const m = this.parts.find((p) => p.id === id)?.source;
        return m?.flat ? (m.color.map((v) => Math.round(v * 255)) as RGB) : null;
      },
    });
    plan?.textures.forEach(({ path, regions }) => this.setRegions(path, regions));
    plan?.materials.forEach((m) => this.flat.add(m));
    return !!plan;
  }

  toggleFlat(material: string) {
    if (!this.flat.delete(material)) this.flat.add(material);
  }

  get plan(): PaintPlan {
    return { textures: [...this.marked].map(([path, { regions }]) => ({ path, regions })), materials: [...this.flat] };
  }

  /** Finds the solid surface under the pointer. Stickers are looked through, windows are not. */
  hit(ray: THREE.Raycaster, group: THREE.Object3D): Hit | null {
    let glass = Infinity;
    for (const h of ray.intersectObject(group, true)) {
      const part = h.object.userData.part as Part | undefined;
      if (!part || part.source.track) continue;
      if (part.late) {
        glass = Math.min(glass, h.distance);
        continue;
      }
      if (h.distance - glass > 0.12) return null;
      const { texture, flat } = part.source;
      if (flat) return { material: part.id, texture: null, x: 0, y: 0 };
      const img = texture && this.picture(texture);
      if (!img || !h.uv) return null;
      const at = (v: number, size: number) => Math.min(Math.floor((v - Math.floor(v)) * size), size - 1);
      return { material: part.id, texture, x: at(h.uv.x, img.width), y: at(h.uv.y, img.height) };
    }
    return null;
  }

  build(coat: Coat): THREE.Group {
    const group = new THREE.Group();
    for (const p of this.parts) {
      const marked = p.source.blended ? undefined : this.marked.get(p.source.texture?.toLowerCase() ?? "");
      const map = marked?.map ?? p.map;
      const flat = this.flat.has(p.id);
      const material = new THREE.MeshStandardMaterial({
        map,
        color: new THREE.Color().setRGB(p.source.color[0], p.source.color[1], p.source.color[2], THREE.SRGBColorSpace),
        roughness: p.kind === "paint" || marked || flat ? 0.45 : 0.75,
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
      material.customProgramCacheKey = () => `${p.kind}/${layered}/${p.boxes.length}/${flat}`;
      material.onBeforeCompile = (shader) => {
        shader.uniforms.uPaint = coat.uPaint;
        shader.uniforms.uLettering = coat.uLettering;
        shader.uniforms.uBoxes = { value: p.boxes };
        if (track) bendTracks(shader, coat, track);
        const boxes = p.boxes.length;
        const head = `uniform vec3 uPaint;\nuniform vec3 uLettering;\n${boxes ? `uniform vec4 uBoxes[${boxes}];` : ""}\n${TO_LINEAR}`;
        shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\n${head}`);
        if (layered) {
          shader.fragmentShader = shader.fragmentShader.replace(
            "#include <map_fragment>",
            /* glsl */ `
            vec4 layer = texture2D(map, vMapUv);
            vec3 mixed = layer.rgb + layer.a * uPaint;
            if (layer.a > 0.0) mixed = min(mixed, max(uPaint, layer.rgb));
            ${boxes ? `vec2 at = fract(vMapUv);
            for (int i = 0; i < ${boxes}; i++) {
              if (all(greaterThan(at, uBoxes[i].xy)) && all(lessThan(at, uBoxes[i].zw))) mixed = mix(uLettering, uPaint, layer.a);
            }` : ""}
            diffuseColor.rgb *= toLinear(mixed);`,
          );
        } else if (flat) {
          shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>", "diffuseColor.rgb = toLinear(uPaint);");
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
  uPaint: { value: new THREE.Vector3() },
  uLettering: { value: new THREE.Vector3() },
  uScroll: { value: 0 },
});

export function setCoat(coat: Coat, paint: RGB, lettering: RGB) {
  coat.uPaint.value.set(paint[0], paint[1], paint[2]).divideScalar(255);
  coat.uLettering.value.set(lettering[0], lettering[1], lettering[2]).divideScalar(255);
}
