import { readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MODS } from "../src/core/config";
import type { Files } from "../src/core/files";
import { encodePng } from "../src/core/image";
import { findConfig, openMod } from "../src/core/mod";

const tiller = MODS[1];
const painted = (color: number[]): Files => {
  const data = new Uint8ClampedArray(64 * 64 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([...color, 255], i);
  const png = encodePng({ width: 64, height: 64, data, alpha: false });
  return { has: () => true, get: () => png };
};

describe("known mods", () => {
  it("takes only the blue version, others are marked by hand", () => {
    const only = (color: number[]): Files => {
      const files = painted(color);
      return { ...files, has: (f) => [`${tiller.vehicle}.i3d`, `${tiller.vehicle}.xml`, tiller.icon, ...Object.keys(tiller.paint)].includes(f) };
    };
    expect(findConfig(only(Object.values(tiller.paint)[0]))?.name).toBe(tiller.name);
    expect(findConfig(only([200, 20, 20]))).toBeUndefined();
    expect(findConfig(only([230, 230, 230]))).toBeUndefined();
  });
  for (const { name } of MODS) {
    const zip = new URL(`../../mods/${name}.zip`, import.meta.url);
    it.runIf(existsSync(zip))(`still knows ${name}`, () => expect(openMod(readFileSync(zip)).config.name).toBe(name));
  }
});
