/** The game only loads mods whose file name has plain letters, digits and underscores. */
export function zipName(...parts: string[]): string {
  const name = parts
    .map((p) => p.replace(/\.zip$/i, "").replace(/\s*\(\d+\)$/, "").replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, ""))
    .filter(Boolean)
    .join("_");
  return `${/^[a-z]/i.test(name) ? "" : "Mod_"}${name}.zip`;
}

/** Puts the color into the mod's title, or the game's mod list would show the same name again and again. */
export const titled = (desc: string, label: string) =>
  desc.replace(/<title>[\s\S]*?<\/title>/, (t) => t.replace(/\s*(?:\]\]>\s*)?<\/[a-z]{2}>/g, (end) => ` - ${label}${end}`));
