import type { RGB } from "./config";
import type { Pixels } from "./image";
import { findRegion, type PaintPlan } from "./pick";

/** Where the paint of a well-known machine is, and the color it must have there. */
type Spot = { texture: string; at: [x: number, y: number]; color: RGB } | { material: string; color: RGB };

const spot = (texture: string, x: number, y: number, ...color: RGB): Spot => ({ texture: texture.toLowerCase(), at: [x, y], color });
const SHELL_2021 = [spot("newtextures/Everest/grigio2", 0, 0, 127, 127, 127)];

/** by the model's file name; texture paths have no ending, because mods mix .tex, .dds and .png */
const READY: Record<string, Spot[]> = {
  "pistenbully600.i3d": [spot("textures/pistenbully600_diffuse", 1591, 1643, 255, 20, 24), spot("vehicles/pistenbully600/carter600SCR", 731, 651, 244, 13, 7)],
  "pistenbully400.i3d": [spot("textures/pistenbully400_diffuse", 1321, 1982, 255, 20, 4), spot("carter4004F", 725, 620, 255, 20, 4), spot("rosso", 0, 0, 255, 3, 3)],
  "pistenbully400pro.i3d": [spot("textures/pistenbully400_diffusePRO", 1321, 1982, 255, 20, 4), spot("rosso", 0, 0, 255, 3, 3)],
  "formatic350.i3d": [{ material: "28", color: [255, 255, 255] }],
  "prinothnewleitwolf.i3d": [spot("newtextures/NewLeitwolf", 1130, 1771, 159, 159, 159)],
  "prinothnewleitwolfx.i3d": [spot("newtextures/NewLeitwolfX", 1720, 1796, 163, 163, 163)],
  "prinothnewleitwolfc.i3d": [spot("newtextures/NewLeitwolfC", 1130, 1771, 0, 110, 187)],
  "prinothnewleitwolf_grosseck.i3d": [spot("Grosseck/NewLeitwolf", 1132, 1771, 255, 106, 0)],
  "prinothnewleitwolf2021.i3d": SHELL_2021,
  "prinothnewleitwolf2021nw.i3d": SHELL_2021,
};

const close = (a: ArrayLike<number>, b: RGB) => b.every((v, i) => Math.abs(v - a[i]) <= 12);

export interface Look {
  model: string;
  textures: string[];
  picture(path: string): Pixels | null;
  /** color of a material without a texture */
  flat(material: string): RGB | null;
}

/** The paint of a machine this tool knows. Null if it is another one or was changed, then the user marks it. */
export function readyPlan({ model, textures, picture, flat }: Look): PaintPlan | null {
  const spots = Object.hasOwn(READY, fileName(model)) ? READY[fileName(model)] : [];
  const plan: PaintPlan = { textures: [], materials: [] };
  for (const s of spots) {
    if ("material" in s) {
      const color = flat(s.material);
      if (!color || !close(color, s.color)) return null;
      plan.materials.push(s.material);
      continue;
    }
    const path = textures.find((t) => t.toLowerCase().replace(/\.[^.]*$/, "") === s.texture);
    const img = path && picture(path);
    if (!img) return null;
    const [x, y] = s.at;
    const i = (y * img.width + x) * 4;
    if (x >= img.width || y >= img.height || !close(img.data.subarray(i, i + 3), s.color)) return null;
    plan.textures.push({ path, regions: [findRegion(img, x, y)] });
  }
  return spots.length ? plan : null;
}

const fileName = (path: string) => path.split("/").at(-1)!.toLowerCase();
