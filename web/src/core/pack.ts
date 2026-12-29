import { Archive } from "./archive";
import type { PaintColor } from "./colors";
import { type ModConfig, MODS, type RGB } from "./config";
import { ModError } from "./errors";
import { resolvePath } from "./files";
import { encodeDxt1, encodePng, isSticker, type Pixels, shrink } from "./image";
import { bendTracks, decodeText, encodeText, fitCamera, readModel, readTexture, tryTexture } from "./model";
import { titled, zipName } from "./names";
import { applyPaint, refill } from "./paint";
import { cutText } from "./panels";
import { type PaintPlan, splitRegions } from "./pick";
import { render } from "./render";

/** One shop item of a mod. */
export interface Machine {
  name: string;
  xml: string;
  model: string;
  icon: string;
}

export interface Pack {
  files: Archive;
  machines: Machine[];
  /** for mods whose lettering this tool can recolor */
  config?: ModConfig;
}

// marks files this tool made, so a finished zip is not taken for an original
const MARK = "_paint_";
const OURS = new RegExp(`${MARK}[a-z0-9]+\\.xml$`, "i");

interface Text {
  text: string;
  save(text: string): Uint8Array;
}

/** Older mods are not always UTF-8, and a wrong guess would break their umlauts. */
function readText(bytes: Uint8Array): Text {
  try {
    const text = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(bytes);
    return { text, save: (t) => new TextEncoder().encode(t) };
  } catch {
    return { text: decodeText(bytes), save: (t) => encodeText(t.replace(/[^\0-\xff]/gu, (c) => `&#${c.codePointAt(0)};`)) };
  }
}

/** Blanks out comments but keeps every position. */
const withoutComments = (t: string) => t.replace(/<!--[\s\S]*?-->/g, (c) => " ".repeat(c.length));
const plain = (t: string) =>
  t
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

function shopItems(desc: string): { start: number; end: number; xml: string; icon: string; name: string }[] {
  const clean = withoutComments(desc);
  return [...clean.matchAll(/<storeItem>[\s\S]*?<\/storeItem>/g)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    xml: plain(/<xmlFilename>([\s\S]*?)<\/xmlFilename>/.exec(m[0])?.[1] ?? ""),
    icon: /<image\b[^>]*\bactive="([^"]*)"/.exec(m[0])?.[1] ?? "",
    name: plain(/<name>([\s\S]*?)<\/name>/.exec(m[0])?.[1] ?? ""),
  }));
}

const modelIn = (xml: string) => plain(/<filename>([\s\S]*?)<\/filename>/.exec(withoutComments(xml))?.[1] ?? "");

export function openPack(zip: Uint8Array): Pack {
  const files = new Archive(zip);
  if (!files.has("modDesc.xml")) throw new ModError("not-a-mod");
  const machines: Machine[] = [];
  const seen = new Set<string>();
  let ours = false;
  for (const item of shopItems(readText(files.get("modDesc.xml")).text)) {
    if (OURS.test(item.xml)) {
      ours = true;
      continue;
    }
    try {
      const xml = resolvePath("", item.xml);
      if (seen.has(xml.toLowerCase()) || !files.has(xml)) continue;
      const model = resolvePath("", modelIn(readText(files.get(xml)).text));
      if (!/\.i3d$/i.test(model) || !files.has(model)) continue;
      seen.add(xml.toLowerCase());
      machines.push({ name: item.name || xml, xml, model, icon: item.icon });
    } catch (e) {
      // one broken item should not hide the others
      if (!(e instanceof ModError)) throw e;
    }
  }
  const config = MODS.find((m) => [`${m.vehicle}.i3d`, m.icon, ...Object.keys(m.paint), ...m.logos].every((f) => files.has(f)));
  // recolor.py leaves the original files in its zips
  if (config && !machines.some((m) => m.xml.toLowerCase() === `${config.vehicle}.xml`.toLowerCase())) throw new ModError("already-repainted");
  if (!machines.length) throw new ModError(ours ? "already-repainted" : "unsupported-mod");
  // packs reuse shop names for variants, and only the file name tells those apart
  const names = machines.map((m) => m.name);
  for (const m of machines) {
    if (names.filter((n) => n === m.name).length > 1) m.name += ` (${m.xml.split("/").at(-1)!.replace(/\.xml$/i, "")})`;
  }
  return { files, machines, config };
}

const tag = (path: string, slug: string, ext?: string) => {
  const dot = path.lastIndexOf(".");
  return `${path.slice(0, dot)}${MARK}${slug}${ext ?? path.slice(dot)}`;
};
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const anySlash = (path: string) => path.split("/").map(escaped).join("[\\\\/]+");
const attr = (t: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`).exec(t)?.[1];

/** Points the model at the painted textures and gives plain materials their new color. */
function paintModel(text: string, dir: string, textures: Map<string, string>, materials: Map<string, RGB>): string {
  return text
    .replace(/<File\b[^>]*>/g, (t) => {
      const name = attr(t, "filename");
      let path = "";
      try {
        path = resolvePath(dir, name ?? "").toLowerCase();
      } catch {
        return t;
      }
      const painted = textures.get(path);
      if (!painted || !name) return t;
      const cut = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1;
      return t.replace(`"${name}"`, () => `"${name.slice(0, cut)}${painted}"`);
    })
    .replace(/<Material\b[^>]*>/g, (t) => {
      const color = materials.get(attr(t, "materialId") ?? "");
      if (!color) return t;
      const value = color.map((c) => (c / 255).toFixed(4)).join(" ");
      const old = attr(t, "diffuseColor");
      if (old === undefined) return t.replace(/<Material\b/, `<Material diffuseColor="${value} 1"`);
      return t.replace(/(\sdiffuseColor\s*=\s*)"[^"]*"/, (_, lead) => `${lead}"${value} ${old.trim().split(/\s+/)[3] ?? 1}"`);
    });
}

const stem = (path: string) => path.split("/").at(-1)!.replace(/\.[^.]*$/, "").toLowerCase();
const isText = (path: string) => /\.(xml|i3d|lua|luc)$/i.test(path);

/**
 * Files that only the other machines of a pack use. A file stays if anything that is left mentions its name,
 * and also if nothing ever mentioned it, because scripts may build names on their own.
 */
function unused(files: Archive, items: { xml: string; icon: string }[], keep: string[]): string[] {
  const at = (dir: string, name: string) => {
    try {
      const path = resolvePath(dir, name).toLowerCase();
      const dot = path.lastIndexOf(".");
      return [path, ...[".png", ".dds", ".tex"].map((e) => path.slice(0, dot) + e)].filter((f) => files.has(f));
    } catch {
      return [];
    }
  };
  const suspects = new Set<string>();
  const assets = new Set<string>();
  for (const item of items) {
    at("", item.icon).forEach((f) => assets.add(f));
    for (const xml of at("", item.xml)) {
      suspects.add(xml);
      at("", modelIn(readText(files.get(xml)).text)).forEach((f) => suspects.add(f));
    }
  }
  const texts = keep.map((t) => t.toLowerCase());
  const scripts: string[] = [];
  const read = (path: string) => (/\.lua?c?$/.test(path) ? scripts : texts).push(new TextDecoder("latin1").decode(files.get(path)).toLowerCase());
  for (const f of files.names()) {
    const path = f.toLowerCase();
    if (isText(path) && path !== "moddesc.xml" && !suspects.has(path)) read(path);
  }
  const mentioned = (path: string) => texts.some((t) => t.includes(`${stem(path)}.`)) || scripts.some((t) => t.includes(stem(path)));
  for (let again = true; again; ) {
    again = false;
    for (const f of suspects) {
      if (!mentioned(f)) continue;
      suspects.delete(f);
      read(f);
      again = true;
    }
  }
  for (const f of suspects) {
    if (!f.endsWith(".i3d")) continue;
    const dir = f.split("/").slice(0, -1).join("/");
    for (const [t] of new TextDecoder("latin1").decode(files.get(f)).split("</Files>")[0].matchAll(/<File\b[^>]*>/g)) {
      at(dir, attr(t, "filename") ?? "").forEach((a) => isText(a) || assets.add(a));
    }
  }
  return [...suspects, ...[...assets].filter((f) => !mentioned(f))];
}

/** A second copy of a script that adds a shop category would add that category twice. */
const withoutShopScripts = (desc: string, files: Archive) =>
  desc.replace(/[ \t]*<sourceFile\b[^>]*>(?:\r?\n)?/g, (t) => {
    const path = attr(t, "filename") ?? "";
    if (!files.has(path)) return t;
    const code = new TextDecoder("latin1").decode(files.get(path));
    return code.includes("addModEventListener") && code.includes("g_shopScreen.sectionList") ? "" : t;
  });

/** Makes one mod per color with just the chosen machine. They work next to each other and next to the original. */
export function buildPack(
  { files, machines, config }: Pack,
  xmlPath: string,
  plan: PaintPlan,
  colors: PaintColor[],
  zip: string,
  save: (name: string, zip: Uint8Array<ArrayBuffer>) => void,
  onProgress?: (done: number) => void,
) {
  if (!colors.length) throw new ModError("no-colors");
  const machine = machines.find((m) => m.xml === xmlPath);
  if (!machine || !(plan.textures.length + plan.materials.length + plan.cuts.length)) throw new ModError("bad-model", "nothing to paint");
  const own = machine.xml.split("/").at(-1)!.replace(/\.xml$/i, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const desc = readText(files.get("modDesc.xml"));
  const vehicle = readText(files.get(machine.xml));
  const { text: modelText, added: cutMaterials } = cutText(decodeText(files.get(machine.model)), plan.cuts);
  const dir = machine.model.split("/").slice(0, -1).join("/");
  const items = shopItems(desc.text);
  const item = items.find((i) => i.xml && resolvePath("", i.xml).toLowerCase() === machine.xml.toLowerCase())!;
  const entry = desc.text.slice(item.start, item.end);

  const layers = plan.textures.map(({ path, regions }) => {
    const img = readTexture(files, path);
    if (!img) throw new ModError("bad-texture", path);
    return { path, layers: splitRegions(img, regions) };
  });
  const model = bendTracks(readModel({ has: (p) => files.has(p), get: (p) => (p === machine.model ? encodeText(modelText) : files.get(p)) }, machine.model));
  const logos = (config?.logos ?? []).map((path) => ({ path, img: readTexture(files, path)! }));
  const printed = new Map(Object.entries(config?.printed ?? {}).map(([f, boxes]) => [f.toLowerCase(), boxes]));
  const camera = config?.camera ?? fitCamera(model, /groom|fr(ae|ä|ai)s|tiller/i.test(machine.model + machine.name) ? 150 : 60);
  const originals = new Map<string, Pixels | null>();
  const icon = item.icon ? tag(resolvePath("", item.icon), "", ".dds") : "";
  let drop: string[] | null = null;

  colors.forEach((c, n) => {
    onProgress?.(n);
    const added = new Map<string, Uint8Array>();
    const xmlOut = tag(machine.xml, c.slug);
    const painted = new Map<string, Pixels>();
    const names = new Map<string, string>();
    const pictures = [
      ...layers.map(({ path, layers: l }) => ({ path, img: applyPaint(l, c.paints, c.lettering, printed.get(path.toLowerCase()) ?? []) })),
      ...logos.map(({ path, img }) => ({ path, img: refill(img, c.lettering) })),
    ];
    for (const { path, img } of pictures) {
      const to = tag(path, own + c.slug, ".png");
      painted.set(path.toLowerCase(), img);
      names.set(path.toLowerCase(), to.split("/").at(-1)!);
      added.set(to, encodePng(img));
    }
    const plainColors = new Map([...plan.materials.map(({ id, paint }) => [id, paint] as const), ...cutMaterials].map(([id, paint]) => [id, c.paints[paint]]));
    const modelOut = tag(machine.model, c.slug);
    const painting = paintModel(modelText, dir, names, plainColors);
    added.set(modelOut, encodeText(painting));

    const slashes = new RegExp(anySlash(machine.model), "gi");
    let xml = vehicle.text.replace(slashes, () => modelOut);
    if (xml === vehicle.text) throw new ModError("bad-model", `${machine.model} not found`);
    const cut = xml.indexOf("</name>");
    if (cut >= 0) {
      const from = xml.lastIndexOf("<name>", cut);
      const name = xml.slice(from, cut);
      const label = / *<\/[a-z]{2}>/.test(name) ? name.replace(/<\/([a-z]{2})>/g, (_, lang) => ` ${c.label}</${lang}>`) : `${name} ${c.label}`;
      xml = xml.slice(0, from) + label + xml.slice(cut);
    }
    added.set(xmlOut, vehicle.save(xml));

    let shop = entry
      .replace(/(<xmlFilename>)[\s\S]*?(<\/xmlFilename>)/, (_, a, b) => a + xmlOut + b)
      .replace(/(<name>\s*(?:<!\[CDATA\[)?[\s\S]*?)(\s*(?:\]\]>)?\s*<\/name>)/g, (_, a, b) => `${a} - ${c.label}${b}`);
    if (icon) {
      const iconOut = icon.replace(`${MARK}.dds`, `${MARK}${own}${c.slug}.dds`);
      shop = shop.replace(/(<image\b[^>]*\bactive=)"[^"]*"/, (_, a) => `${a}"${iconOut}"`);
      const original = (path: string) => {
        if (!originals.has(path)) originals.set(path, tryTexture(files, path));
        return originals.get(path)!;
      };
      const texture = (path: string) => painted.get(path.toLowerCase()) ?? original(path);
      const materials = new Map(
        [...model.materials].map(([id, m]) => {
          const img = m.texture && !m.glow ? original(m.texture) : null;
          const color = plainColors.get(id)?.map((v) => v / 255) ?? m.color;
          return [id, { ...m, color, blended: m.blended || (!!img && isSticker(img)) }];
        }),
      );
      added.set(iconOut, encodeDxt1(shrink(render({ ...model, materials }, texture, camera, 1024, !config), 4)));
    }
    // from the last item to the first, so the positions stay right
    let text = desc.text;
    for (const i of [...items].reverse()) text = text.slice(0, i.start) + (i === item ? shop : "") + text.slice(i.end);
    text = titled(withoutShopScripts(text, files), c.label);
    added.set("modDesc.xml", desc.save(text));
    drop ??= unused(files, items, [text, xml, painting]);
    save(zipName(zip, machines.length > 1 ? machine.xml.split("/").at(-1)!.replace(/\.xml$/i, "") : "", c.slug), files.append(added, drop));
  });
  onProgress?.(colors.length);
}
