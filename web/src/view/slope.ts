import * as THREE from "three";
import type { PaintColor } from "../core/colors";
import { type Coat, MachineKit, newCoat, setCoat, type Hit } from "./machine";

/** Lane width in meters, a little more than the tiller. */
const LANE = 7.9;
const VIEW = THREE.MathUtils.degToRad(40);
const TILT = THREE.MathUtils.degToRad(17);
const FOV = 16;
const MAX_LANES = 24;
/** Screen-right on the snow, and how far a machine's middle lies that way from its lane. */
const ACROSS = new THREE.Vector3(Math.cos(VIEW), 0, -Math.sin(VIEW));
const SHIFT = 0.75;

const LOOKS = {
  day: { haze: "#93acce", sky: "#e2ebff", bounce: "#8c9fbe", fill: 1.9, key: "#fff1da", power: 2.4, from: [-34, 40, 30] },
  dusk: { haze: "#2b3a5c", sky: "#7f97cf", bounce: "#2c3a5e", fill: 0.95, key: "#8fa6e0", power: 0.55, from: [30, 30, -20] },
};
export type Daytime = keyof typeof LOOKS;

interface Lane {
  group: THREE.Group;
  /** one per machine of the team */
  bodies: THREE.Group[];
  coat: Coat;
}

const SNOW = /* glsl */ `
// ridges per meter, wider than real ones so they survive the distance
#define RIDGES 2.2
uniform float uGroomed[${MAX_LANES}];
uniform float uLanes;
uniform float uDusk;
uniform float uTurn;
uniform float uFront[${MAX_LANES}];
varying vec3 vWorld;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
// how far the tiller has come: 1 behind it, 0 on untouched snow
float groomed(vec2 p) {
  float lane = floor(p.x / ${LANE.toFixed(2)} + 0.5);
  if (lane < 0.0 || lane >= uLanes) return 0.0;
  float side = abs(p.x - lane * ${LANE.toFixed(2)});
  float edge = 3.55 + 0.12 * noise(vec2(p.y * 1.3, lane * 7.0));
  float across = 1.0 - smoothstep(edge - 0.1, edge + 0.1, side);
  return across * (1.0 - smoothstep(-0.08, 0.08, p.y - uGroomed[int(lane)]));
}
float snowHeight(vec2 p, float near) {
  float g = groomed(p);
  // wind drifts: long and soft one way, short the other
  vec2 q = mat2(0.86, 0.5, -0.5, 0.86) * p;
  float wild = noise(q * vec2(0.09, 0.3)) * 0.9 + noise(q * vec2(0.35, 0.8) + 9.0) * 0.12 + noise(p * 14.0) * 0.012 * near;
  float ridge = abs(fract(p.x * RIDGES) - 0.5) * 2.0;
  float cord = smoothstep(0.05, 0.95, ridge) * 0.17 * near + noise(p * vec2(9.0, 3.0)) * 0.004;
  return mix(wild, cord - 0.05, g);
}
// light the headlamps throw on the snow
float headlight(vec2 p) {
  float sum = 0.0;
  for (int i = 0; i < ${MAX_LANES}; i++) {
    if (float(i) >= uLanes) break;
    vec2 d = p - vec2(float(i) * ${LANE.toFixed(2)}, uFront[i]);
    d = mat2(cos(uTurn), sin(uTurn), -sin(uTurn), cos(uTurn)) * d - vec2(0.0, 2.2);
    float along = smoothstep(0.0, 3.0, d.y) * exp(-d.y * 0.24);
    sum += along * exp(-pow(d.x / (1.3 + max(d.y, 0.0) * 0.32), 2.0));
  }
  return sum;
}`;

/** The slope with one lane per color. Machines park staggered, the way snowcats groom as a team. */
export class Slope {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 10, 900);
  private readonly kits: { kit: MachineKit; offset: THREE.Vector3 }[] = [];
  private readonly lanes: Lane[] = [];
  private readonly groomed = { value: new Array<number>(MAX_LANES).fill(-1e4) };
  private readonly front = { value: new Array<number>(MAX_LANES).fill(0) };
  private readonly laneCount = { value: 0 };
  private readonly dusk = { value: 0 };
  private readonly angle = { value: 0 };
  private view = { first: 0, run: 0 };
  private size = "";
  /** the piece of the picture that fills the window, in pixels */
  lens = { zoom: 1, x: 0, y: 0 };
  private readonly glow = new THREE.SpriteMaterial({ map: glowTexture(), color: "#fff0c9", blending: THREE.AdditiveBlending, depthWrite: false, visible: false });
  private readonly sky = new THREE.HemisphereLight();
  private readonly sun = new THREE.DirectionalLight();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.NoToneMapping;

    this.scene.background = new THREE.Color();
    this.scene.fog = new THREE.Fog(0);
    const sun = this.sun;
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.03;
    this.scene.add(this.sky, sun, sun.target, this.ground());
    this.setDaytime("day");
  }

  setDaytime(time: Daytime) {
    const look = LOOKS[time];
    (this.scene.background as THREE.Color).set(look.haze);
    this.scene.fog!.color.set(look.haze);
    this.sky.color.set(look.sky);
    this.sky.groundColor.set(look.bounce);
    this.sky.intensity = look.fill;
    this.sun.color.set(look.key);
    this.sun.intensity = look.power;
    this.sun.position.fromArray(look.from).add(this.sun.target.position);
    this.sunFrom.fromArray(look.from);
    this.dusk.value = time === "dusk" ? 1 : 0;
    this.glow.visible = time === "dusk";
  }
  private readonly sunFrom = new THREE.Vector3();

  /** The machines of one team. A tiller hangs on its snowcat, or stands alone when there is none. */
  setKits(machines: { kit: MachineKit; hitch?: number[] }[]) {
    for (const { kit } of this.kits) if (!machines.some((m) => m.kit === kit)) kit.dispose();
    this.kits.length = 0;
    const cat = machines.find((m) => m.hitch && m.hitch[2] < 0);
    for (const m of machines) {
      const offset = m.kit.offset.clone();
      if (cat?.hitch && m.hitch && m !== cat) offset.fromArray(cat.hitch).sub(new THREE.Vector3().fromArray(m.hitch));
      this.kits.push({ kit: m.kit, offset });
    }
    this.clear();
  }

  /** Drops the parked machines, so the next colors are built from the current marks. */
  clear() {
    for (const l of this.lanes) this.scene.remove(l.group);
    this.lanes.length = 0;
  }

  /** What lies under a point of the window, on the first lane. */
  hit(x: number, y: number): { kit: MachineKit; hit: Hit } | null {
    const { clientWidth: w, clientHeight: h } = this.renderer.domElement;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((x / w) * 2 - 1, 1 - (y / h) * 2), this.camera);
    const { group, bodies } = this.lanes[0];
    group.updateMatrixWorld(true);
    const hits = this.kits.flatMap(({ kit }, i) => {
      const hit = kit.hit(ray, bodies[i]);
      return hit ? { kit, hit } : [];
    });
    return hits.sort((a, b) => a.hit.distance - b.hit.distance)[0] ?? null;
  }

  /** The lanes to frame for one machine, large, in the middle. */
  closeUp(width: number, height: number): [count: number, first: number] {
    // the text below keeps its size, so a low window leaves less room for the machine
    const count = Math.max(1.05, Math.min(1.7, (width / height) * 0.95)) * Math.max(1, 800 / height);
    return [count, -(count - 1) / 2 - 0.05];
  }

  setColors(colors: PaintColor[]) {
    while (this.lanes.length > colors.length) this.scene.remove(this.lanes.pop()!.group);
    while (this.lanes.length < colors.length) {
      const coat = newCoat();
      const group = new THREE.Group();
      const bodies: THREE.Group[] = [];
      for (const { kit, offset } of this.kits) {
        const part = kit.build(coat);
        part.position.copy(offset);
        group.add(part);
        bodies.push(part);
        for (const lamp of kit.lamps) {
          const sprite = new THREE.Sprite(this.glow);
          sprite.position.copy(lamp).add(offset);
          sprite.scale.setScalar(0.8);
          group.add(sprite);
        }
      }
      this.scene.add(group);
      this.lanes.push({ group, bodies, coat });
    }
    colors.forEach((c, i) => {
      setCoat(this.lanes[i].coat, c.paints, c.lettering);
      this.drive(i, 0);
    });
    this.laneCount.value = colors.length;
  }

  /** Puts a machine that many meters down its lane, with groomed snow behind it. */
  drive(i: number, meters: number) {
    const { group, coat } = this.lanes[i];
    group.position.copy(this.spot(i));
    group.position.z += meters;
    coat.uScroll.value = meters;
    this.groomed.value[i] = group.position.z - 4.2;
    this.front.value[i] = group.position.z;
  }

  /** Meters a machine has to drive until it has left the picture, at the bottom or on the left. */
  wayOut(i: number): number {
    const fromLeft = ((i - this.view.first + 0.5) * LANE) / Math.cos(VIEW) + 6;
    return Math.min(this.view.run, fromLeft / Math.sin(VIEW));
  }

  /** Turns all machines on the spot, so every color shows the same side. */
  turn(angle: number) {
    this.angle.value = angle;
    for (const l of this.lanes) l.group.rotation.y = angle;
  }

  /** Every lane sits on a line parallel to the screen, so all machines appear the same size. */
  private spot(i: number) {
    return new THREE.Vector3(i * LANE, 0, -i * LANE * Math.tan(VIEW));
  }

  /** Height on screen where the free snow in front of the machines begins. */
  get fieldsTop() {
    return ((1 - this.spot(0).project(this.camera).y) / 2) * this.renderer.domElement.clientHeight;
  }

  /** Shows `count` lanes across the canvas, starting at lane `first`. Both may be fractions. */
  frame(width: number, height: number, count: number, first: number) {
    const size = `${width}/${height}/${devicePixelRatio}`;
    if (size !== this.size) {
      this.size = size;
      this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      this.renderer.setSize(width, height, false);
    }
    const across = (count * LANE) / Math.cos(VIEW);
    const tall = (height * across) / width;
    this.view = { first, run: (tall * 0.63) / Math.sin(TILT) + 9 };
    const distance = tall / 2 / Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const middle = this.spot(first + (count - 1) / 2).addScaledVector(ACROSS, SHIFT);
    // machines stand in the upper part, the snow below belongs to the fields
    const up = new THREE.Vector3(-Math.sin(VIEW) * Math.sin(TILT), Math.cos(TILT), -Math.cos(VIEW) * Math.sin(TILT));
    const target = middle.clone().addScaledVector(up, 1.6 - tall * 0.13);
    this.camera.position.set(Math.sin(VIEW) * Math.cos(TILT), Math.sin(TILT), Math.cos(VIEW) * Math.cos(TILT));
    this.camera.position.multiplyScalar(distance).add(target);
    this.camera.aspect = width / height;
    this.camera.lookAt(target);
    const { zoom, x, y } = this.lens;
    if (zoom > 1) this.camera.setViewOffset(width, height, x, y, width / zoom, height / zoom);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    const fog = this.scene.fog as THREE.Fog;
    fog.near = distance + 12;
    fog.far = distance + 130;
    const s = this.sun;
    s.target.position.copy(middle);
    s.position.copy(middle).add(this.sunFrom);
    const reach = across / 2 + 10;
    Object.assign(s.shadow.camera, { left: -reach, right: reach, top: reach * 0.7, bottom: -reach * 0.7, near: 1, far: 180 });
    s.shadow.camera.updateProjectionMatrix();
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  private ground(): THREE.Mesh {
    const material = new THREE.MeshStandardMaterial({ color: "#a3b9d8", roughness: 1 });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uGroomed = this.groomed;
      shader.uniforms.uLanes = this.laneCount;
      shader.uniforms.uFront = this.front;
      shader.uniforms.uDusk = this.dusk;
      shader.uniforms.uTurn = this.angle;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vWorld;")
        .replace("#include <project_vertex>", "#include <project_vertex>\nvWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${SNOW}`)
        .replace(
          "#include <normal_fragment_maps>",
          /* glsl */ `
          vec2 p = vWorld.xz;
          float texel = length(fwidth(p));
          float near = 1.0 - smoothstep(0.28, 0.6, fwidth(p.x) * RIDGES);
          float e = clamp(texel * 0.4, 0.02, 0.07);
          float h = snowHeight(p, near);
          vec3 n = normalize(vec3(h - snowHeight(p + vec2(e, 0), near), e, h - snowHeight(p + vec2(0, e), near)));
          normal = normalize((viewMatrix * vec4(n, 0.0)).xyz);`,
        )
        .replace(
          "#include <opaque_fragment>",
          "outgoingLight += uDusk * headlight(vWorld.xz) * diffuseColor.rgb * vec3(0.95, 0.8, 0.52);\n#include <opaque_fragment>",
        );
    };
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1600, 1600), material);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = 0.05;
    mesh.receiveShadow = true;
    return mesh;
  }
}

function glowTexture(): THREE.Texture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const r = Math.hypot((i % size) - 31.5, Math.floor(i / size) - 31.5) / 31.5;
    const v = r < 1 ? 255 * Math.min(1, 0.55 * (1 - r) ** 3 + 0.9 * Math.exp(-((r / 0.13) ** 2))) : 0;
    data.set([v, v, v, 255], i * 4);
  }
  const t = new THREE.DataTexture(data, size, size);
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
