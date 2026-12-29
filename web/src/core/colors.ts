import { COLORS, type RGB } from "./config";
import { ModError } from "./errors";

const LIGHT: RGB = [235, 235, 235];
const DARK: RGB = [14, 14, 15];

export interface PaintColor {
  /** shown in the shop */
  label: string;
  /** used in file names */
  slug: string;
  /** one color per paint of the machine */
  paints: RGB[];
  lettering: RGB;
}

export interface ColorInput {
  name: string;
  /** #RRGGBB per paint, may be left out for built-in names */
  paints?: string[];
  /** #RRGGBB, picked by contrast when left out */
  lettering?: string;
}

function hex(code: string): RGB {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(code);
  if (!m) throw new ModError("bad-color", code);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

/** Light or dark, whichever has the higher WCAG contrast. */
export function letteringFor(color: RGB): RGB {
  const [r, g, b] = color.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = r * 0.2126 + g * 0.7152 + b * 0.0722;
  return (lum + 0.05) / 0.055 > 0.9 / (lum + 0.05) ? DARK : LIGHT;
}

export type Hue = "red" | "orange" | "brown" | "yellow" | "green" | "turquoise" | "blue" | "purple" | "pink" | "grey" | "black" | "white";
export type Shade = "light" | "dark" | "";

/** What people would call a color, so its name can follow the color picker. */
export function describe(color: RGB): [Shade, Hue] {
  const [r, g, b] = color.map((v) => v / 255);
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
  const [light, spread] = [(max + min) / 2, max - min];
  if (light < 0.12) return ["", "black"];
  if (light > 0.9) return ["", "white"];
  const shade: Shade = light < 0.27 ? "dark" : light > 0.72 ? "light" : "";
  if (spread < 0.15) return [shade, "grey"];
  const turn = max === r ? (g - b) / spread : max === g ? (b - r) / spread + 2 : (r - g) / spread + 4;
  const hue = (turn * 60 + 360) % 360;
  const names: [number, Hue][] = [[14, "red"], [41, "orange"], [68, "yellow"], [165, "green"], [195, "turquoise"], [250, "blue"], [292, "purple"], [342, "pink"], [360, "red"]];
  const name = names.find(([end]) => hue <= end)![1];
  if (name === "orange" && light < 0.4) return [light < 0.2 ? "dark" : "", "brown"];
  return [shade, name];
}

/** File names stay plain ASCII, whatever the color is called in the shop. */
function toSlug(label: string): string {
  const plain: Record<string, string> = { ß: "ss", ł: "l", ø: "o", æ: "ae", œ: "oe", đ: "d" };
  return label
    .toLowerCase()
    .replace(/[ßłøæœđ]/g, (c) => plain[c])
    .normalize("NFKD")
    .replace(/[^a-z0-9]/g, "");
}

export function parseColors(inputs: ColorInput[]): PaintColor[] {
  if (!inputs.length) throw new ModError("no-colors");
  const seen = new Set<string>();
  return inputs.map(({ name, paints, lettering }) => {
    const label = name.trim().normalize("NFC").replace(/\p{L}+/gu, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
    const slug = toSlug(label);
    if (!/^\p{L}[\p{L}\p{N} ]*$/u.test(label) || !slug) throw new ModError("bad-name", name);
    if (seen.has(slug)) throw new ModError("duplicate-color", label);
    seen.add(slug);
    const colors = (paints ?? [Object.hasOwn(COLORS, slug) ? COLORS[slug] : name]).map(hex);
    return { label, slug, paints: colors, lettering: lettering ? hex(lettering) : letteringFor(colors[0]) };
  });
}
