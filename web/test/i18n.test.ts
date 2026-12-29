import { describe, expect, it } from "vitest";
import { type Hue, parseColors, type Shade } from "../src/core/colors";
import { LANGUAGES, pickLanguage } from "../src/i18n";

const HUES: Hue[] = ["red", "orange", "brown", "yellow", "green", "turquoise", "blue", "purple", "pink", "grey", "black", "white"];
const SHADES: Shade[] = ["", "light", "dark"];

describe("languages", () => {
  it("follows the address, then the browser, then falls back to English", () => {
    expect(pickLanguage("#pl", ["de-DE"])).toBe("pl");
    expect(pickLanguage("", ["ja", "de-AT", "en"])).toBe("de");
    expect(pickLanguage("#constructor", ["ja"])).toBe("en");
  });
  it.each(Object.entries(LANGUAGES))("%s has color names the game files can use", (_, { texts }) => {
    const names = HUES.flatMap((h) => SHADES.map((s) => texts.colorName(s, h)));
    expect(new Set(parseColors(names.map((name) => ({ name, paints: ["#123456"] }))).map((c) => c.slug)).size).toBe(36);
    expect(Math.max(...names.map((n) => n.length))).toBeLessThanOrEqual(24);
  });
  it("counts in Polish", () => {
    expect([1, 2, 5, 12].map(LANGUAGES.pl.texts.count)).toEqual(["1 wersja", "2 wersje", "5 wersji", "12 wersji"]);
  });
});
