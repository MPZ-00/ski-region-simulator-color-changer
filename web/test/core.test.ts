import { zipSync, zlibSync } from "fflate";
import { decode } from "fast-png";
import { describe, expect, it } from "vitest";
import { letteringFor, parseColors } from "../src/core/colors";
import { ModError } from "../src/core/errors";
import { resolvePath, unzip } from "../src/core/files";
import { chunk, decodeDds, decodePng, encodeDxt1, encodePng, type Pixels } from "../src/core/image";
import { openMod } from "../src/core/mod";
import { applyPaint, refill, splitPaint } from "../src/core/paint";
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
    const [red, green] = parseColors([{ name: "red" }, { name: "dark GREEN", paint: "#0B3D2E", lettering: "d8dce0" }]);
    expect(red).toMatchObject({ label: "Red", slug: "red", color: [200, 16, 46], lettering: [235, 235, 235] });
    expect(green).toMatchObject({ label: "Dark Green", slug: "darkgreen", lettering: [216, 220, 224] });
  });
  it("keeps accents in the shop and out of file names", () => {
    const all = parseColors(["grün", "żółty", "weiß matt", "bleu foncé"].map((name) => ({ name, paint: "#123456" })));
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
    expect(code(() => parseColors([{ name: "a</name>", paint: "#000000" }]))).toBe("bad-name");
    expect(code(() => parseColors([{ name: "красный", paint: "#000000" }]))).toBe("bad-name");
    expect(code(() => parseColors([{ name: "grün", paint: "#000000" }, { name: "grun", paint: "#000000" }]))).toBe("duplicate-color");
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
  const blue: [number, number, number] = [0, 94, 160];
  it("swaps paint and leaves snow and lamps alone", () => {
    // each sample sits further than the noise cleanup reaches
    const row = Array.from({ length: 40 }, () => [90, 90, 90]);
    row[0] = [0, 94, 160];
    row[20] = [240, 241, 242];
    row[39] = [230, 140, 10];
    const out = applyPaint(splitPaint(image(40, row), blue), [200, 16, 46], [235, 235, 235], []).data;
    expect([...out.slice(0, 3)]).toEqual([200, 16, 46]);
    expect([...out.slice(80, 83)]).toEqual([240, 241, 242]);
    expect([...out.slice(156, 159)]).toEqual([230, 140, 10]);
  });
  it("recolors printed lettering", () => {
    const out = applyPaint(splitPaint(image(2, [[0, 94, 160], [0, 0, 0]]), blue), [26, 26, 28], [235, 235, 235], [[0, 0, 2, 1]]).data;
    expect([...out]).toEqual([26, 26, 28, 255, 235, 235, 235, 255]);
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
  it("rejects zips that lie about their size", () => {
    const zip = zipSync({ "a.bin": [new Uint8Array(1000), { level: 0 }] });
    const dir = zip.findLastIndex((_, i) => zip[i] === 0x50 && zip[i + 1] === 0x4b && zip[i + 2] === 1 && zip[i + 3] === 2);
    // a stored entry that claims to unpack to nothing
    new DataView(zip.buffer).setUint32(dir + 24, 0, true);
    expect(code(() => unzip(zip, 500))).toBe("too-large");
    expect(code(() => unzip(zip, 2000))).toBe("no error");
    const many = Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`${i}`, new Uint8Array()]));
    expect(code(() => unzip(zipSync(many)))).toBe("too-large");
  });
  it("rejects escaping zip entries and non-zips", () => {
    for (const n of ["../x.txt", "/x.txt", "mod//x.txt", "mod/./x.txt", "mod\\..\\x.txt", "C:/x.txt"]) {
      expect(code(() => unzip(zipSync({ [n]: text("x") }))), n).toBe("bad-model");
    }
    expect(code(() => unzip(text("hello")))).toBe("not-a-zip");
  });
  it("rejects unknown mods", () => {
    expect(code(() => openMod(zipSync({ "modDesc.xml": text("<modDesc/>") })))).toBe("unsupported-mod");
  });
  it("rejects broken xml", () => {
    for (const x of ["", "<a>", "<a></b>", "<a", '<a b="1>', "</a>"]) expect(code(() => parseXml(x))).toBe("bad-model");
    expect(parseXml('<a x="1 > 0"><!-- <b> --><c y=\'&amp;\'/></a>')).toMatchObject({
      attrs: { x: "1 > 0" },
      children: [{ tag: "c", attrs: { y: "&" } }],
    });
  });
});
