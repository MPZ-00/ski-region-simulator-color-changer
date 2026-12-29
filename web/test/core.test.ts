import { zipSync, zlibSync } from "fflate";
import { decode } from "fast-png";
import { describe, expect, it } from "vitest";
import { letteringFor, parseColors } from "../src/core/colors";
import { ModError } from "../src/core/errors";
import { Archive } from "../src/core/archive";
import { resolvePath } from "../src/core/files";
import { chunk, decodeDds, decodePng, encodeDxt1, encodePng, type Pixels } from "../src/core/image";
import { openPack } from "../src/core/pack";
import { applyPaint, refill } from "../src/core/paint";
import { findRegion, splitRegions } from "../src/core/pick";
import { parseXml } from "../src/core/xml";

const code = (run: () => unknown) => {
  try {
    run();
  } catch (e) {
    if (e instanceof ModError) return e.code;
    throw e;
  }
  return "no error";
};
const text = (s: string) => new TextEncoder().encode(s);
const image = (width: number, pixels: number[][], alpha = false): Pixels => ({
  width,
  height: pixels.length / width,
  data: new Uint8ClampedArray(pixels.flatMap((p) => [p[0], p[1], p[2], p[3] ?? 255])),
  alpha,
});

describe("colors", () => {
  it("names and tags colors", () => {
    const [red, green] = parseColors([{ name: "red" }, { name: "dark GREEN", paints: ["#0B3D2E"], lettering: "d8dce0" }]);
    expect(red).toMatchObject({ label: "Red", slug: "red", paints: [[200, 16, 46]], lettering: [235, 235, 235] });
    expect(green).toMatchObject({ label: "Dark Green", slug: "darkgreen", lettering: [216, 220, 224] });
  });
  it("keeps accents in the shop and out of file names", () => {
    const all = parseColors(["grün", "żółty", "weiß matt", "bleu foncé"].map((name) => ({ name, paints: ["#123456"] })));
    expect(all.map((c) => [c.label, c.slug])).toEqual([["Grün", "grun"], ["Żółty", "zolty"], ["Weiß Matt", "weissmatt"], ["Bleu Foncé", "bleufonce"]]);
  });
  it("picks readable lettering", () => {
    expect(letteringFor([240, 180, 0])).toEqual([14, 14, 15]);
    expect(letteringFor([26, 26, 28])).toEqual([235, 235, 235]);
  });
  it("rejects bad input", () => {
    expect(code(() => parseColors([]))).toBe("no-colors");
    expect(code(() => parseColors([{ name: "purple" }]))).toBe("bad-color");
    expect(code(() => parseColors([{ name: "constructor" }]))).toBe("bad-color");
    expect(code(() => parseColors([{ name: "a</name>", paints: ["#000000"] }]))).toBe("bad-name");
    expect(code(() => parseColors([{ name: "красный", paints: ["#000000"] }]))).toBe("bad-name");
    expect(code(() => parseColors([{ name: "grün", paints: ["#000000"] }, { name: "grun", paints: ["#000000"] }]))).toBe("duplicate-color");
    expect(code(() => parseColors([{ name: "red" }, { name: "Red" }]))).toBe("duplicate-color");
  });
});

describe("images", () => {
  it("keeps the color of transparent pixels", () => {
    const img = image(2, [[10, 20, 30, 0], [200, 100, 50, 255], [1, 2, 3, 128], [9, 9, 9, 7]], true);
    const png = encodePng(img);
    expect(decodePng(png)).toEqual(img);
    expect(decode(png, { checkCrc: true }).channels).toBe(4);
  });
  it("writes opaque pictures without alpha", () => {
    const img = image(3, Array.from({ length: 9 }, (_, i) => [i * 28, 255 - i * 20, i]));
    const png = encodePng(img);
    expect(decode(png, { checkCrc: true }).channels).toBe(3);
    expect(decodePng(png)).toEqual(img);
  });
  it("round-trips DXT1 closely", () => {
    const img = image(8, Array.from({ length: 64 }, (_, i) => [i * 4, i * 4, i * 4]));
    const back = decodeDds(encodeDxt1(img));
    expect(Math.max(...back.data.map((v, i) => Math.abs(v - img.data[i])))).toBeLessThan(28);
  });
  it("rejects broken pictures", () => {
    expect(code(() => decodeDds(encodeDxt1(image(4, Array(16).fill([1, 2, 3]))).subarray(0, 130)))).toBe("bad-texture");
    expect(code(() => decodePng(text("not a picture, but long enough to have a header")))).toBe("bad-texture");
    expect(code(() => decodePng(encodePng(image(2, Array(4).fill([1, 2, 3]))).subarray(0, 50)))).toBe("bad-texture");
  });
});

describe("paint", () => {
  it("recolors printed lettering, but only on marked paint", () => {
    for (const old of [[0, 94, 160], [200, 20, 20]]) {
      const row = Array.from({ length: 10 }, (_, i) => (i === 9 ? [0, 0, 0] : old));
      const img = image(10, row);
      const paint = (regions: Parameters<typeof splitRegions>[1]) => applyPaint(splitRegions(img, regions), [[26, 26, 28]], [235, 235, 235], [[0, 0, 10, 1]]).data;
      const out = paint([findRegion(img, 3, 0)]);
      expect([[...out.slice(0, 3)], [...out.slice(36, 39)]]).toEqual([[26, 26, 28], [235, 235, 235]]);
      expect([...paint([])]).toEqual([...img.data]);
    }
  });
  it("keeps logo shapes", () => {
    expect([...refill(image(2, [[1, 2, 3, 0], [4, 5, 6, 90]], true), [14, 14, 15]).data]).toEqual([14, 14, 15, 0, 14, 14, 15, 90]);
  });
});

describe("untrusted files", () => {
  it("keeps model paths inside the mod", () => {
    expect(resolvePath("vehicles/a", "../../textures/x.png")).toBe("textures/x.png");
    for (const p of ["../../../x.png", "/x.png", "\\\\host\\s\\x.png", "C:/x.png", "https://host/x.png"]) {
      expect(code(() => resolvePath("vehicles/a", p))).toBe("bad-model");
    }
  });
  it("rejects pictures that lie about their size", () => {
    const head = (w: number, h: number) => {
      const b = new Uint8Array(13);
      new DataView(b.buffer).setUint32(0, w);
      new DataView(b.buffer).setUint32(4, h);
      b.set([8, 2], 8);
      return chunk("IHDR", b);
    };
    const sign = encodePng(image(1, [[1, 2, 3]])).subarray(0, 8);
    const png = (...parts: Uint8Array[]) => Uint8Array.from([sign, ...parts, chunk("IEND", new Uint8Array())].flatMap((p) => [...p]));
    const bomb = chunk("IDAT", zlibSync(new Uint8Array(5_000_000)));
    expect(code(() => decodePng(png(head(4, 4), bomb)))).toBe("too-large");
    expect(code(() => decodePng(png(head(60000, 4), bomb)))).toBe("too-large");
    expect(code(() => decodePng(png(head(4, 4), head(60000, 60000), bomb)))).toBe("bad-texture");
    const profile = chunk("iCCP", Uint8Array.from([97, 0, 0, ...zlibSync(new Uint8Array(1000))]));
    expect(decodePng(png(head(1, 1), profile, chunk("IDAT", zlibSync(Uint8Array.of(0, 7, 8, 9))))).data).toEqual(Uint8ClampedArray.of(7, 8, 9, 255));
  });
  it("rejects zips with too many files", () => {
    const many = Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`${i}`, new Uint8Array()]));
    expect(code(() => new Archive(zipSync(many)))).toBe("too-large");
  });
  it("rejects unknown mods", () => {
    expect(code(() => openPack(zipSync({ "modDesc.xml": text("<modDesc/>") })))).toBe("unsupported-mod");
  });
  it("rejects broken xml", () => {
    for (const x of ["", "<a>", "<a></b>", "<a", '<a b="1>', "</a>"]) expect(code(() => parseXml(x))).toBe("bad-model");
    expect(parseXml('<a x="1 > 0"><!-- <b> --><c y=\'&amp;\'/></a>')).toMatchObject({
      attrs: { x: "1 > 0" },
      children: [{ tag: "c", attrs: { y: "&" } }],
    });
  });
});
