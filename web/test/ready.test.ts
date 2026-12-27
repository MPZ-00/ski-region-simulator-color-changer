import { describe, expect, it } from "vitest";
import type { Pixels } from "../src/core/image";
import { type Look, readyPlan } from "../src/core/ready";

const filled = (size: number, color: number[]): Pixels => {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) data.set([...color, 255], i * 4);
  return { width: size, height: size, data, alpha: false };
};
const look = (over: Partial<Look>): Look => ({ model: "", textures: [], picture: () => null, flat: () => null, ...over });

describe("ready-made markings", () => {
  const leitwolf = (color: number[], size = 8) =>
    look({ model: "vehicles/PrinothNewLeitwolf2021.i3d", textures: ["other.png", "newtextures/everest/Grigio2.PNG"], picture: () => filled(size, color) });
  it("marks a known machine, whatever the case and ending of its files", () => {
    const plan = readyPlan(leitwolf([127, 127, 127]))!;
    expect(plan.textures.map((t) => t.path)).toEqual(["newtextures/everest/Grigio2.PNG"]);
    expect(plan.textures[0].regions[0].mask.every((m) => m === 1)).toBe(true);
  });
  it("marks plain colors", () => {
    expect(readyPlan(look({ model: "Formatic350.i3d", flat: () => [255, 255, 255] }))?.materials).toEqual(["28"]);
  });
  it("leaves changed and unknown machines to the user", () => {
    expect(readyPlan(leitwolf([200, 20, 20]))).toBeNull();
    expect(readyPlan(look({ model: "Formatic350.i3d" }))).toBeNull();
    expect(readyPlan(look({ model: "constructor" }))).toBeNull();
    // the texture is smaller than the spot
    expect(readyPlan(look({ model: "PrinothNewLeitwolf.i3d", textures: ["newtextures/NewLeitwolf.png"], picture: () => filled(8, [159, 159, 159]) }))).toBeNull();
  });
});
