import type { Pixels } from "./image";
import { findRegion, type PaintPlan } from "./pick";

/** Where the paint of a well-known machine is, and how much of the texture it covers there. */
type Spot = { texture: string; at: [x: number, y: number]; share: number; optional?: boolean } | { material: string };

const spot = (texture: string, x: number, y: number, share: number): Spot => ({ texture: texture.toLowerCase(), at: [x, y], share });
/** A small part that some versions of a mod do not have. */
const extra = (...where: Parameters<typeof spot>): Spot => ({ ...spot(...where), optional: true });
const SHELL_2021 = [[spot("newtextures/Everest/grigio2", 0, 0, 1)]];

/** By the model's file name, because different mods share it with several layouts each. Texture paths have no ending, mods mix .tex, .dds and .png. */
const READY: Record<string, Spot[][]> = {
  "pistenbully600.i3d": [
    [
      spot("textures/pistenbully600_diffuse", 1591, 1643, 0.209),
      spot("vehicles/pistenbully600/carter600SCR", 731, 651, 0.621),
      extra("vehicles/pistenbully600/anello", 216, 424, 0.624),
    ],
    [spot("textures/pistenbully600_diffuse", 1591, 1643, 0.133), spot("vehicles/pistenbully600/carter", 594, 1221, 0.173)],
  ],
  "groomer400.i3d": [[spot("textures/pistenbully400_diffuse", 557, 598, 0.047)]],
  "pistenbully400.i3d": [[spot("textures/pistenbully400_diffuse", 1321, 1982, 0.089), spot("carter4004F", 725, 620, 0.243), spot("rosso", 0, 0, 1)]],
  "pistenbully400pro.i3d": [[spot("textures/pistenbully400_diffusePRO", 1321, 1982, 0.086), spot("rosso", 0, 0, 1)]],
  "formatic350.i3d": [[{ material: "28" }]],
  "prinothnewleitwolf.i3d": [[spot("newtextures/NewLeitwolf", 1130, 1771, 0.164)]],
  "prinothnewleitwolfx.i3d": [[spot("newtextures/NewLeitwolfX", 1720, 1796, 0.139)]],
  "prinothnewleitwolfc.i3d": [[spot("newtextures/NewLeitwolfC", 1130, 1771, 0.224)]],
  "prinothnewleitwolf_grosseck.i3d": [[spot("Grosseck/NewLeitwolf", 1132, 1771, 0.075)]],
  "prinothnewleitwolf2021.i3d": SHELL_2021,
  "prinothnewleitwolf2021nw.i3d": SHELL_2021,
};

export interface Look {
  model: string;
  textures: string[];
  picture(path: string): Pixels | null;
  /** whether a material is a plain color without a texture */
  flat(material: string): boolean;
}

/** The paint of a machine this tool knows, in whatever color it is. Null if the layout differs, then the user marks it. */
export function readyPlan({ model, ...look }: Look): PaintPlan | null {
  const name = model.split("/").at(-1)!.toLowerCase();
  for (const spots of Object.hasOwn(READY, name) ? READY[name] : []) {
    const plan = follow(spots, look);
    if (plan) return plan;
  }
  return null;
}

function follow(spots: Spot[], { textures, picture, flat }: Omit<Look, "model">): PaintPlan | null {
  const plan: PaintPlan = { textures: [], materials: [], cuts: [] };
  for (const s of spots) {
    if ("material" in s) {
      if (!flat(s.material)) return null;
      plan.materials.push({ id: s.material, paint: 0 });
      continue;
    }
    const path = textures.find((t) => t.toLowerCase().replace(/\.[^.]*$/, "") === s.texture);
    const img = path && picture(path);
    const [x, y] = s.at;
    const region = img && x < img.width && y < img.height ? findRegion(img, x, y) : null;
    const share = region ? region.mask.reduce((a, b) => a + b, 0) / region.mask.length : 0;
    // rust and lamps count in for some colors, so there may well be more, but not less
    if (!path || !region || share < s.share * 0.65 || share > s.share * 3) {
      if (s.optional) continue;
      return null;
    }
    plan.textures.push({ path, regions: [region] });
  }
  return plan;
}
