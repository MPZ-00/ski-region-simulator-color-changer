import { zipSync, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { Archive } from "../src/core/archive";
import { describe as describeColor, parseColors } from "../src/core/colors";
import { ModError } from "../src/core/errors";
import { decodeDds, decodePng, encodePng, type Pixels } from "../src/core/image";
import { zipName } from "../src/core/names";
import { buildPack, openPack, type Pack } from "../src/core/pack";
import { applyPaint } from "../src/core/paint";
import { findRegion, removePatch, splitRegions } from "../src/core/pick";
import { render } from "../src/core/render";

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
const latin = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const read = (b: Uint8Array) => new TextDecoder().decode(b);

/** 40 x 20: left half in one color, right half in another. */
const halves = (left: number[], right: number[]): Pixels => {
  const data = new Uint8ClampedArray(40 * 20 * 4);
  for (let i = 0; i < 800; i++) data.set([...(i % 40 < 20 ? left : right), 255], i * 4);
  return { width: 40, height: 20, data, alpha: false };
};
const at = (img: Pixels, x: number, y: number) => [...img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3)];
const [white] = parseColors([{ name: "white" }]);

describe("marking paint", () => {
  it("finds a color in the whole texture and leaves others alone", () => {
    const img = halves([200, 20, 20], [210, 165, 20]);
    for (let y = 0; y < 20; y++) img.data.set([200, 20, 20], (y * 40 + 38) * 4);
    const out = applyPaint(splitRegions(img, [findRegion(img, 5, 5)]), white.color, white.lettering, []);
    expect(at(out, 5, 5)).toEqual(white.color);
    expect(at(out, 38, 5)).toEqual(white.color);
    expect(at(out, 28, 5)).toEqual([210, 165, 20]);
  });
  it("stops grey paint at the panel's edge", () => {
    const img = halves([160, 160, 160], [35, 35, 35]);
    const region = findRegion(img, 5, 5);
    expect(region.strong).toBe(false);
    const out = applyPaint(splitRegions(img, [region]), [200, 0, 0], [0, 0, 0], []);
    expect(at(out, 5, 5)).toEqual([200, 0, 0]);
    expect(at(out, 30, 5)).toEqual([35, 35, 35]);
  });
  it("keeps shading", () => {
    const img = halves([160, 160, 160], [152, 152, 152]);
    const out = applyPaint(splitRegions(img, [findRegion(img, 5, 5)]), [200, 0, 0], [0, 0, 0], []);
    expect(at(out, 35, 5)[0]).toBeLessThan(at(out, 5, 5)[0]);
    expect(at(out, 35, 5)[0]).toBeGreaterThan(180);
  });
  it("takes back only the clicked patch", () => {
    const img = halves([200, 20, 20], [30, 30, 30]);
    for (let y = 0; y < 20; y++) img.data.set([200, 20, 20], (y * 40 + 38) * 4);
    const [left] = removePatch(img, [findRegion(img, 5, 5)], 38, 5);
    expect([left.mask[5 * 40 + 5], left.mask[5 * 40 + 38]]).toEqual([1, 0]);
    expect(removePatch(img, [left], 5, 5)).toEqual([]);
  });
});

describe("plain DDS", () => {
  it("reads both byte orders", () => {
    const make = (masks: number[]) => {
      const b = new Uint8Array(132);
      const v = new DataView(b.buffer);
      v.setUint32(0, 0x44445320);
      v.setUint32(12, 1, true);
      v.setUint32(16, 1, true);
      v.setUint32(80, 65, true);
      v.setUint32(88, 32, true);
      masks.forEach((m, i) => v.setUint32(92 + i * 4, m, true));
      b.set([1, 2, 3, 4], 128);
      return b;
    };
    expect([...decodeDds(make([0xff0000, 0xff00, 0xff, 0xff000000])).data]).toEqual([3, 2, 1, 4]);
    expect([...decodeDds(make([0xff, 0xff00, 0xff0000, 0xff000000])).data]).toEqual([1, 2, 3, 4]);
    expect(code(() => decodeDds(make([0xf, 0xf0, 0xf00, 0])))).toBe("bad-texture");
    expect(code(() => decodeDds(make([0xff, 0xff00, 0xff0000, 0]).subarray(0, 130)))).toBe("bad-texture");
  });
});

describe("archive", () => {
  it("appends and replaces without touching the rest", () => {
    const zip = zipSync({ "a.txt": text("aaaa".repeat(50)), "dir/B.txt": [text("bbb"), { level: 0 }] });
    const out = unzipSync(new Archive(zip).append(new Map([["dir/b.txt", text("new")], ["c.txt", text("ccc")]])));
    expect(Object.keys(out).sort()).toEqual(["a.txt", "c.txt", "dir/b.txt"]);
    expect([read(out["dir/b.txt"]), read(out["c.txt"]), read(out["a.txt"]).length]).toEqual(["new", "ccc", 200]);
  });
  it("never copies records it did not check", () => {
    const names = (zip: Uint8Array) => Object.keys(unzipSync(new Archive(zip).append(new Map([["new.txt", text("n")]])))).sort();
    expect(names(zipSync({ "a.txt": text("a"), "../../evil/": new Uint8Array(0) }))).toEqual(["a.txt", "new.txt"]);
    const hidden = zipSync({ "a.txt": text("a"), "../evil.txt": text("x") });
    // the end record claims one file, the directory holds two
    const end = new DataView(hidden.buffer, hidden.byteOffset + hidden.length - 22);
    end.setUint16(8, 1, true);
    end.setUint16(10, 1, true);
    expect(names(hidden)).toEqual(["a.txt", "new.txt"]);
  });
  it("drops second names, links and data between files", () => {
    const evil = text("../../evil.txt");
    const zip = zipSync({ "a.txt": [text("abc"), { extra: { 0x7075: evil }, os: 3, attrs: 0xa1ff0000, comment: "../../evil.txt" }] });
    const out = new Archive(zip).append(new Map([["new.txt", text("n")]]));
    expect(new TextDecoder("latin1").decode(zip)).toContain("evil");
    expect(new TextDecoder("latin1").decode(out)).not.toContain("evil");
    const view = new DataView(out.buffer);
    let dir = 0;
    while (view.getUint32(dir, true) !== 0x02014b50) dir++;
    expect([out[dir + 5], view.getUint16(dir + 30, true), view.getUint32(dir + 38, true)]).toEqual([0, 0, 0]);
    expect(read(unzipSync(out)["a.txt"])).toBe("abc");
  });
  it("rejects dangerous or broken zips", () => {
    expect(code(() => new Archive(text("no zip")))).toBe("not-a-zip");
    for (const name of ["../x", "/x", "a//x", "C:/x", "..\\x", "a/..\0b"]) expect(code(() => new Archive(zipSync({ [name]: text("x") })))).toBe("bad-model");
    const lying = zipSync({ "a.txt": text("a".repeat(500)) });
    const view = new DataView(lying.buffer, lying.byteOffset);
    let dir = 0;
    while (view.getUint32(dir, true) !== 0x02014b50) dir++;
    const renamed = lying.slice();
    renamed[dir + 46] = 98;
    expect(code(() => new Archive(renamed))).toBe("not-a-zip");
    const small = lying.slice();
    new DataView(small.buffer).setUint32(dir + 24, 100, true);
    expect(code(() => new Archive(small).get("a.txt"))).toBe("not-a-zip");
    const huge = lying.slice();
    new DataView(huge.buffer).setUint32(dir + 24, 0xf0000000, true);
    expect(code(() => new Archive(huge))).toBe("too-large");
    expect(code(() => new Archive(lying.subarray(0, lying.length - 30)))).toBe("not-a-zip");
  });
});

describe("icons", () => {
  it("shows the front color where two faces share a place", () => {
    const quad = (n: number) => ({
      positions: Float64Array.from([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
      normals: Float64Array.from([0, 0, n, 0, 0, n, 0, 0, n]),
      uvs: new Float64Array(6),
      triangles: Uint32Array.from(n > 0 ? [0, 1, 2] : [0, 2, 1]),
      subsets: [[0, 3]] as [number, number][],
    });
    const material = (color: number[]) => ({ name: "m", color, texture: null, flat: true, blended: false, glow: false, glowTexture: null, track: null });
    const middle = (order: string[], mirror = 1) => {
      const model = {
        materials: new Map([["front", material([1, 0, 0])], ["back", material([0, 0, 1])]]),
        shapes: new Map([["front", quad(1)], ["back", quad(-1)]]),
        items: order.map((id) => ({ name: id, shapeId: id, materialIds: [id], matrix: [mirror, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] })),
      };
      const [r, , b] = at(render(model, () => null, { az: 0, el: 0, zoom: 3, cx: [0, 0, 0] }, 64, true), 32, 32);
      return r > b ? "front" : "back";
    };
    expect([middle(["front", "back"]), middle(["back", "front"]), middle(["back", "front"], -1)]).toEqual(["front", "front", "front"]);
  });
});

describe("packs", () => {
  const model = `<?xml version="1.0"?><i3D version="1.6"><Files><File fileId="1" filename="..\\tex/Cab.png"/><File fileId="2" filename="../../other_mod/x.png"/></Files>
<Materials><Material name="cab" materialId="1" diffuseColor="1 1 1 1"><Texture fileId="1"/></Material><Material name="arm" materialId="2" diffuseColor="0.5 0.5 0.5 1"/><Material name="far" materialId="3"><Texture fileId="2"/></Material></Materials>
<Shapes><IndexedTriangleSet name="s" shapeId="1"><Vertices count="3"><v p="0 0 0" n="0 0 1" t0="0 0"/><v p="2 0 0" n="0 0 1" t0="1 0"/><v p="0 2 1" n="0 0 1" t0="0 1"/></Vertices><Triangles count="1"><t vi="0 1 2"/></Triangles></IndexedTriangleSet></Shapes>
<Scene><Shape name="s" shapeId="1" nodeId="1" materialIds="1"/></Scene></i3D>`;
  const item = (n: string) =>
    `<storeItem><en><name>${n}</name></en><de><name><![CDATA[${n} DE]]></name></de><image active="shop/${n}.dds"/><xmlFilename>v/${n}.xml</xmlFilename></storeItem>`;
  const vehicle = (n: string) => `<vehicle><name><en>${n}</en><de>M\xfcller ${n}</de></name><filename>v/${n}.i3d</filename></vehicle>`;
  const zip = zipSync({
    "modDesc.xml": text(`<modDesc><title><en>Pack</en><de><![CDATA[Paket]]></de></title><extraSourceFiles><sourceFile filename="lua/Shop.lua"/><sourceFile filename="lua/spec.lua"/></extraSourceFiles><storeItems><!-- ${item("Old")} -->${item("One")}${item("Two")}</storeItems></modDesc>`),
    "v/One.xml": latin(vehicle("One")),
    "v/Two.xml": latin(vehicle("Two")),
    "v/One.i3d": text(model),
    "v/Two.i3d": text(model.replace("../../other_mod/x.png", "../tex/only_two.png").replace("</Files>", '<File fileId="3" filename="../tex/scripted.png"/></Files>')),
    "tex/only_two.png": text("x"),
    "tex/scripted.dds": text("x"),
    "lua/Shop.lua": text("g_shopScreen.sectionList[1] = 'x'; addModEventListener(shop)"),
    "lua/spec.lua": text("setTexture('scripted' .. ext)"),
    "tex/cab.png": encodePng(halves([200, 20, 20], [30, 30, 30])),
  });
  const colors = parseColors([{ name: "żółty", paint: "#F0B400" }, { name: "purple", paint: "#6B2FA0" }]);
  const build = (from: Pack, xml: string) => {
    const zips = new Map<string, Uint8Array>();
    buildPack(from, xml, plan, colors, "My Pack (1).zip", (name, data) => zips.set(name, data));
    return zips;
  };
  const pack = openPack(zip);
  const region = findRegion(decodePng(pack.files.get("tex/cab.png")), 5, 5);
  const plan = { textures: [{ path: "tex/Cab.png", regions: [region] }], materials: ["2"] };
  const zips = build(pack, "v/One.xml");
  const out = zips.get("My_Pack_One_zolty.zip")!;

  it("lists machines, but not commented ones", () => {
    expect(pack.machines.map((m) => m.name)).toEqual(["One", "Two"]);
    expect(code(() => openPack(zipSync({ "readme.txt": text("x") })))).toBe("not-a-mod");
  });
  it("tells machines with the same name apart", () => {
    const files = unzipSync(zip);
    files["modDesc.xml"] = text(read(files["modDesc.xml"]).replace("<name>Two</name>", "<name>One</name>"));
    expect(openPack(zipSync(files)).machines.map((m) => m.name)).toEqual(["One (One)", "One (Two)"]);
  });
  it("makes one mod per color, each with only its own color", () => {
    expect([...zips.keys()]).toEqual(["My_Pack_One_zolty.zip", "My_Pack_One_purple.zip"]);
    const [first, second] = [...zips.values()].map((z) => unzipSync(z));
    expect(Object.keys(first).some((f) => f.includes("purple"))).toBe(false);
    expect(Object.keys(second).some((f) => f.includes("zolty"))).toBe(false);
    expect(read(second["v/One_paint_purple.i3d"])).toContain('diffuseColor="0.4196 0.1843 0.6275 1"');
    for (const [files, label] of [[first, "Żółty"], [second, "Purple"]] as const) {
      const desc = read(files["modDesc.xml"]).replace(/<!--.*?-->/g, "");
      expect(desc.match(/<storeItem>/g)).toHaveLength(1);
      expect(desc).toContain(`<title><en>Pack - ${label}</en><de><![CDATA[Paket - ${label}]]></de></title>`);
    }
  });
  it("leaves out the other machines and shop scripts, but nothing a script may need", () => {
    const files = unzipSync(out);
    for (const f of ["v/Two.xml", "v/Two.i3d", "v/One.xml", "tex/only_two.png", "tex/cab.png"]) expect(files[f], f).toBeUndefined();
    expect(files["tex/scripted.dds"]).toBeDefined();
    expect(files["lua/spec.lua"]).toBeDefined();
    expect(read(files["modDesc.xml"])).not.toContain("Shop.lua");
    expect(read(files["modDesc.xml"])).toContain("lua/spec.lua");
  });
  it("paints one machine", () => {
    const files = unzipSync(out);
    const desc = read(files["modDesc.xml"]);
    expect(desc).toContain("<name>One - Żółty</name>");
    expect(desc).toContain("<![CDATA[One DE - Żółty]]>");
    expect(desc).toContain("<xmlFilename>v/One_paint_zolty.xml</xmlFilename>");
    expect(desc).not.toContain("Two - ");
    const xml = new TextDecoder("latin1").decode(files["v/One_paint_zolty.xml"]);
    expect(xml).toContain("M\xfcller One &#379;\xf3&#322;ty</de>");
    expect(xml).toContain("<filename>v/One_paint_zolty.i3d</filename>");
    const i3d = read(files["v/One_paint_zolty.i3d"]);
    expect(i3d).toContain('filename="..\\tex/Cab_paint_onezolty.png"');
    expect(i3d).toContain('diffuseColor="0.9412 0.7059 0.0000 1"');
    expect(i3d).toContain("../../other_mod/x.png");
    expect(at(decodePng(files["tex/Cab_paint_onezolty.png"]), 5, 5)).toEqual([240, 180, 0]);
    expect(files["shop/One_paint_onezolty.dds"].length).toBeGreaterThan(1000);
  });
  it("asks for the original instead of a finished zip", () => {
    expect(code(() => openPack(out))).toBe("already-repainted");
  });
});

describe("names", () => {
  it("gives zips a name the game accepts", () => {
    expect(zipName("Formatic_Pack (1).zip", "", "purple")).toBe("Formatic_Pack_purple.zip");
    expect(zipName("600 Größe.zip", "red")).toBe("Mod_600_Gr_e_red.zip");
  });
  it("calls colors what people call them", () => {
    const name = (paint: string) => describeColor(parseColors([{ name: "x", paint }])[0].color).join(" ").trim();
    expect(["#F0B400", "#E8E9EB", "#1A1A1C", "#C8102E", "#3A3D42", "#6B2FA0", "#7E89A0", "#0B3D2E", "#6B3F1D", "#A0C4FF", "#FF69B4"].map(name)).toEqual(
      ["yellow", "white", "black", "red", "dark grey", "purple", "grey", "dark green", "brown", "light blue", "pink"],
    );
  });
});
