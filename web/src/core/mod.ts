import { zipSync, type Zippable } from "fflate";
import type { PaintColor } from "./colors";
import { type ModConfig, MODS, type RGB } from "./config";
import { ModError } from "./errors";
import { type Files, ModFiles, unzip } from "./files";
import { decodePng, encodeDxt1, encodePng, type Pixels, shrink } from "./image";
import { decodeText, encodeText, readModel, readTexture } from "./model";
import { titled, zipName } from "./names";
import { applyPaint, refill, splitPaint } from "./paint";
import { render } from "./render";

export interface LoadedMod {
  config: ModConfig;
  files: ModFiles;
}

// BOM and line endings stay as they are, only the edited places change
const fromUtf8 = (b: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(b);
const toUtf8 = (s: string) => new TextEncoder().encode(s);

function swap(text: string, from: string, to: string): string {
  const pattern = new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  if (text.search(pattern) < 0) throw new ModError("bad-model", `${from} not found`);
  return text.replace(pattern, () => to);
}

function tag(path: string, slug: string): string {
  const dot = path.lastIndexOf(".");
  return `${path.slice(0, dot)}_${slug}${path.slice(dot)}`;
}

function isBlue(png: Uint8Array, blue: RGB): boolean {
  const { amount } = splitPaint(decodePng(png), blue);
  return amount.reduce((n, a) => n + (a > 0.5 ? 1 : 0), 0) > amount.length * 0.01;
}

/** Finds the ready-made settings for a mod. Red or white versions use the same file names, so the paint has to be blue too. */
export const findConfig = (files: Files) =>
  MODS.find(
    (m) =>
      [`${m.vehicle}.i3d`, `${m.vehicle}.xml`, m.icon, ...Object.keys(m.paint), ...m.logos].every((f) => files.has(f)) &&
      Object.entries(m.paint).every(([f, blue]) => isBlue(files.get(f), blue)),
  );

/** Opens a zip and matches it to the supported mods by content, not by file name. */
export function openMod(zip: Uint8Array): LoadedMod {
  const all = unzip(zip);
  for (const path of all.keys()) {
    if (!/(^|\/)modDesc\.xml$/i.test(path)) continue;
    const root = path.slice(0, path.length - "modDesc.xml".length);
    const files = new ModFiles(
      new Map([...all].filter(([n]) => n.startsWith(root)).map(([n, d]) => [n.slice(root.length), d])),
    );
    const config = findConfig(files);
    if (!config) continue;
    const desc = fromUtf8(files.get("modDesc.xml"));
    if (desc.split("<storeItem>").length > 2 || !desc.toLowerCase().includes(`${config.vehicle}.xml`.toLowerCase())) {
      throw new ModError("already-repainted");
    }
    return { config, files };
  }
  throw new ModError("unsupported-mod");
}

const ENTRY = /[ \t]*<storeItem>[\s\S]*?<\/storeItem>\r?\n/;

function shopEntry(desc: string, config: ModConfig, { label, slug }: PaintColor): string {
  const entry = ENTRY.exec(desc)?.[0];
  if (!entry) throw new ModError("bad-model", "no shop entry");
  const named = entry.replaceAll("</name>", ` - ${label}</name>`);
  return swap(swap(named, config.icon, tag(config.icon, slug)), `${config.vehicle}.xml`, tag(`${config.vehicle}.xml`, slug));
}

/** Makes one mod per color. They work next to each other and next to the original. */
export function buildMod(
  mod: LoadedMod,
  colors: PaintColor[],
  save: (name: string, zip: Uint8Array<ArrayBuffer>) => void,
  onProgress?: (done: number) => void,
) {
  if (!colors.length) throw new ModError("no-colors");
  const { config } = mod;
  const base = config.vehicle;
  const modelText = decodeText(mod.files.get(`${base}.i3d`));
  const vehicleText = fromUtf8(mod.files.get(`${base}.xml`));
  const desc = fromUtf8(mod.files.get("modDesc.xml"));

  const layers = new Map(Object.entries(config.paint).map(([f, blue]) => [f, splitPaint(decodePng(mod.files.get(f)), blue)]));
  const logos = new Map(config.logos.map((f) => [f, decodePng(mod.files.get(f))]));
  const model = readModel(mod.files, `${base}.i3d`);
  const textures = new Map<string, Pixels | null>();

  colors.forEach((c, n) => {
    onProgress?.(n);
    const files = mod.files.clone();
    const painted = new Map<string, Pixels>();
    for (const [f, l] of layers) painted.set(f.toLowerCase(), applyPaint(l, c.color, c.lettering, config.printed[f] ?? []));
    for (const [f, img] of logos) painted.set(f.toLowerCase(), refill(img, c.lettering));

    let text = modelText;
    for (const f of [...layers.keys(), ...logos.keys()]) {
      files.set(tag(f, c.slug), encodePng(painted.get(f.toLowerCase())!));
      const name = f.split("/").at(-1)!;
      // the leading quote or slash keeps "logo.png" from matching a longer name
      const lead = f.startsWith("textures/") ? "/" : '"';
      text = swap(text, `${lead}${name}"`, `${lead}${tag(name, c.slug)}"`);
    }
    files.set(tag(`${base}.i3d`, c.slug), encodeText(text));

    const xml = swap(vehicleText, `${base}.i3d`, tag(`${base}.i3d`, c.slug));
    const cut = xml.indexOf("</name>");
    if (cut < 0) throw new ModError("bad-model", "vehicle has no name");
    const head = xml.slice(0, cut).replace(/<\/(en|de)>/g, (_, lang) => ` ${c.label}</${lang}>`);
    files.set(tag(`${base}.xml`, c.slug), toUtf8(head + xml.slice(cut)));

    const texture = (path: string) => {
      const own = painted.get(path.toLowerCase());
      if (own) return own;
      if (!textures.has(path)) textures.set(path, readTexture(mod.files, path));
      return textures.get(path)!;
    };
    files.set(tag(config.icon, c.slug), encodeDxt1(shrink(render(model, texture, config.camera, 1024), 4)));
    const shop = shopEntry(desc, config, c);
    files.set("modDesc.xml", toUtf8(titled(desc.replace(ENTRY, () => shop), c.label)));

    const out: Zippable = {};
    for (const name of [...files.entries.keys()].sort()) {
      // painted textures are compressed already
      out[name] = [files.entries.get(name)!, { level: name.endsWith(".png") ? 0 : 6 }];
    }
    save(zipName(config.name, c.slug), zipSync(out) as Uint8Array<ArrayBuffer>);
  });
  onProgress?.(colors.length);
}
