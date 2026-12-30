import { describe, expect, it } from "vitest";
import type { Pixels } from "../src/core/image";
import { type Look, readyPlan } from "../src/core/ready";

const filled = (size: number, color: number[]): Pixels => {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) data.set([...color, 255], i * 4);
  return { width: size, height: size, data, alpha: false };
};
const look = (over: Partial<Look>): Look => ({ model: "", textures: [], picture: () => null, flat: () => false, ...over });

describe("ready-made markings", () => {
  const leitwolf = (picture: Pixels) => look({ model: "vehicles/PrinothNewLeitwolf2021.i3d", textures: ["other.png", "newtextures/everest/Grigio2.PNG"], picture: () => picture });
  it.each([[[127, 127, 127]], [[200, 20, 20]], [[0, 94, 160]], [[240, 240, 240]], [[20, 20, 20]]])("marks a known machine in any color: %s", (color) => {
    const plan = readyPlan(leitwolf(filled(8, color)))!;
    expect(plan.textures.map((t) => t.path)).toEqual(["newtextures/everest/Grigio2.PNG"]);
    expect(plan.textures[0].regions[0].mask.every((m) => m === 1)).toBe(true);
  });
  it("marks plain colors", () => {
    expect(readyPlan(look({ model: "Formatic350.i3d", flat: () => true }))?.materials).toEqual([{ id: "28", paint: 0 }]);
  });
  it("marks the exhaust rings only if the mod has them", () => {
    const red = (img: Pixels, share: number) => {
      for (let i = 0; i < img.width * img.height * (1 - share); i++) img.data.set([0, 0, 0], i * 4);
      return img;
    };
    const pictures: Record<string, Pixels> = {
      "textures/pistenbully600_diffuse.dds": red(filled(2048, [200, 20, 20]), 0.21),
      "vehicles/pistenbully600/carter600SCR.png": red(filled(1024, [200, 20, 20]), 0.62),
      "vehicles/pistenbully600/anello.png": red(filled(1024, [200, 20, 20]), 0.62),
    };
    const marked = (textures: string[]) => readyPlan(look({ model: "pistenbully600.i3d", textures, picture: (p) => pictures[p] }))?.textures.map((t) => t.path);
    const all = Object.keys(pictures);
    expect(marked(all)).toEqual(all);
    expect(marked(all.slice(0, 2))).toEqual(all.slice(0, 2));
    expect(marked(all.slice(1))).toBeUndefined();
  });
  it("leaves other layouts and unknown machines to the user", () => {
    const half = filled(8, [200, 20, 20]);
    for (let i = 128; i < 256; i += 4) half.data.set([20, 20, 200], i);
    expect(readyPlan(leitwolf(half))).toBeNull();
    expect(readyPlan(look({ model: "Formatic350.i3d" }))).toBeNull();
    expect(readyPlan(look({ model: "constructor" }))).toBeNull();
    // the texture is smaller than the spot
    expect(readyPlan(look({ model: "PrinothNewLeitwolf.i3d", textures: ["newtextures/NewLeitwolf.png"], picture: () => filled(8, [159, 159, 159]) }))).toBeNull();
  });
});
