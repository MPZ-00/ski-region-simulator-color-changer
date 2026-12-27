import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseColors } from "../src/core/colors";
import { unzip } from "../src/core/files";
import { decodeDds, decodePng } from "../src/core/image";
import { buildMod, openMod } from "../src/core/mod";

const ROOT = resolve(import.meta.dirname, "../..");
const NAMES = ["Pistenbully600PolarLEVELRED_Zermatt", "groomer600LEVELRED_Zermatt"];
// the mods are not part of this repo, so this only runs where someone put them into mods/
const present = NAMES.every((n) => existsSync(join(ROOT, "mods", `${n}.zip`)));

describe.skipIf(!present)("same result as recolor.py", () => {
  const dir = mkdtempSync(join(tmpdir(), "snowcat-"));
  const colors = parseColors([{ name: "white" }, { name: "grün żółty", paint: "#7A0C1C" }, { name: "yellow", paint: "#F0B400", lettering: "#D8DCE0" }]);

  beforeAll(() => {
    mkdirSync(join(dir, "in"));
    for (const n of NAMES) copyFileSync(join(ROOT, "mods", `${n}.zip`), join(dir, "in", `${n}.zip`));
    execFileSync("uv", ["run", join(ROOT, "recolor.py"), "white", "grün żółty=#7A0C1C", "yellow=#F0B400/#D8DCE0", "-m", join(dir, "in"), "-o", join(dir, "out")]);
  }, 300_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it.each(NAMES)("%s", (name) => {
    const start = performance.now();
    const zips = new Map<string, Uint8Array>();
    buildMod(openMod(readFileSync(join(dir, "in", `${name}.zip`))), colors, (n, data) => zips.set(n, data));
    const seconds = (performance.now() - start) / 1000;
    expect([...zips.keys()].sort()).toEqual(readdirSync(join(dir, "out")).filter((n) => n.startsWith(name)).sort());
    expect(zips.size).toBe(3);
    for (const [file, zip] of zips) compare(file, zip, seconds);
  }, 300_000);

  function compare(name: string, zip: Uint8Array, seconds: number) {
    const wanted = readFileSync(join(dir, "out", name));
    if (process.env.KEEP) writeFileSync(join(process.env.KEEP, name), zip);
    const [ours, theirs] = [unzip(zip), unzip(wanted)];
    expect([...ours.keys()].sort()).toEqual([...theirs.keys()].sort());

    let worst = 0;
    const icons: string[] = [];
    for (const [file, a] of ours) {
      const b = theirs.get(file)!;
      if (Buffer.compare(a, b) === 0) continue;
      const png = file.endsWith(".png");
      // everything that is not a new picture has to match byte for byte
      expect(png || file.startsWith("storepics/"), file).toBe(true);
      const [x, y] = png ? [decodePng(a), decodePng(b)] : [decodeDds(a), decodeDds(b)];
      expect([x.width, x.height], file).toEqual([y.width, y.height]);
      let max = 0;
      let sum = 0;
      for (let i = 0; i < x.data.length; i++) {
        const d = Math.abs(x.data[i] - y.data[i]);
        if (d > max) max = d;
        sum += d;
      }
      if (png) {
        expect(x.alpha, file).toBe(y.alpha);
        worst = Math.max(worst, max);
      } else icons.push((sum / x.data.length).toFixed(2));
    }
    console.log(`${name}: ${seconds.toFixed(1)} s, ${(zip.length / 1e6).toFixed(1)} MB (python ${(wanted.length / 1e6).toFixed(1)} MB), worst texture difference ${worst}, mean icon difference ${icons.join(" ")}`);
    expect(worst).toBeLessThanOrEqual(2);
    for (const d of icons) expect(Number(d)).toBeLessThan(6);
  }
});
