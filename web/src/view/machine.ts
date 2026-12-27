import * as THREE from "three";
import type { RGB } from "../core/config";
import { decodePng, type Pixels } from "../core/image";
import type { LoadedMod } from "../core/mod";
import { type Material as ModMaterial, type Matrix, readModel, readTexture } from "../core/model";
import { splitPaint } from "../core/paint";

/** Shared by every material of one machine, so a new color is one assignment. */
export interface Coat {
  uPaint: { value: THREE.Vector3 };
  uLettering: { value: THREE.Vector3 };
  /** meters the tracks have run */
  uScroll: { value: number };
}

type Shader = Parameters<THREE.Material["onBeforeCompile"]>[0];

interface Part {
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
function uploadLayers(png: Uint8Array, blue: RGB): THREE.Texture {
  const { img, amount, rest } = splitPaint(decodePng(png), blue);
  const data = new Uint8ClampedArray(img.data.length);
  for (let i = 0; i < amount.length; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = rest[i * 3 + c];
    data[i * 4 + 3] = amount[i] * 255;
  }
  return upload({ ...img, data }, THREE.NoColorSpace);
}

const toMatrix4 = (m: Matrix) => new THREE.Matrix4().set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], 0, 0, 0, 1);

/** One mod, prepared once. Every machine built from it shares its geometry and textures. */
export class MachineKit {
  private readonly parts: Part[] = [];
  /** headlamps, taken from the mod's own light effects */
  readonly lamps: THREE.Vector3[] = [];

  constructor(mod: LoadedMod) {
    const { config, files } = mod;
    const model = readModel(files, `${config.vehicle}.i3d`);
    const textures = new Map<string, THREE.Texture | null>();
    const lower = (r: Record<string, unknown>) => new Map(Object.keys(r).map((k) => [k.toLowerCase(), k]));
    const paint = lower(config.paint);
    const logos = new Set(config.logos.map((l) => l.toLowerCase()));

    const groups = new Map<string, { m: ModMaterial; geometries: THREE.BufferGeometry[]; matrix: THREE.Matrix4 | null }>();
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
        const index = shape.triangles.subarray(first, first + count);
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
        const group = groups.get(key) ?? { m, geometries: [], matrix: m.track ? matrix : null };
        group.geometries.push(g);
        groups.set(key, group);
      });
    });

    for (const { m, geometries, matrix } of groups.values()) {
      const key = m.texture?.toLowerCase() ?? "";
      const painted = paint.get(key);
      const kind = m.track ? "track" : painted ? "paint" : logos.has(key) ? "logo" : "plain";
      if (m.texture && !textures.has(key)) {
        const img = painted ? null : readTexture(files, m.texture);
        textures.set(
          key,
          painted ? uploadLayers(files.get(painted), config.paint[painted]) : img && upload(img, THREE.SRGBColorSpace),
        );
      }
      const map = textures.get(key) ?? null;
      const { width, height } = (map?.image ?? { width: 1, height: 1 }) as { width: number; height: number };
      this.parts.push({
        geometry: merge(geometries),
        matrix,
        source: m,
        kind,
        map,
        boxes: (painted ? (config.printed[painted] ?? []) : []).map(
          ([x0, y0, x1, y1]) => new THREE.Vector4(x0 / width, y0 / height, x1 / width, y1 / height),
        ),
        late: m.blended || /ad1x1|acmat|decal/.test(m.name),
      });
    }
  }

  dispose() {
    for (const p of this.parts) {
      p.geometry.dispose();
      p.map?.dispose();
    }
  }

  build(coat: Coat): THREE.Group {
    const group = new THREE.Group();
    for (const p of this.parts) {
      const material = new THREE.MeshStandardMaterial({
        map: p.map,
        color: new THREE.Color().setRGB(p.source.color[0], p.source.color[1], p.source.color[2], THREE.SRGBColorSpace),
        roughness: p.kind === "paint" ? 0.45 : 0.75,
        metalness: 0,
        side: THREE.DoubleSide,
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
      const layered = p.map?.colorSpace === THREE.NoColorSpace;
      material.customProgramCacheKey = () => `${p.kind}/${layered}/${p.boxes.length}`;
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
        } else if (p.kind === "logo") {
          shader.fragmentShader = shader.fragmentShader.replace(
            "#include <map_fragment>",
            "diffuseColor = vec4(toLinear(uLettering), texture2D(map, vMapUv).a);",
          );
        }
      };
      const mesh = new THREE.Mesh(p.geometry, material);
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
