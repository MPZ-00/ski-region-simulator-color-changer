import { de } from "./de";
import { en, type Texts } from "./en";
import { fr } from "./fr";
import { it } from "./it";
import { pl } from "./pl";

export const LANGUAGES: Record<string, { name: string; texts: Texts }> = {
  en: { name: "English", texts: en },
  de: { name: "Deutsch", texts: de },
  pl: { name: "Polski", texts: pl },
  fr: { name: "Français", texts: fr },
  it: { name: "Italiano", texts: it },
};

/** The language in the address wins, then the first one the browser asks for that exists here. */
export function pickLanguage(hash: string, wanted: readonly string[]): string {
  const codes = [hash.slice(1), ...wanted].map((l) => l.toLowerCase().split("-")[0]);
  return codes.find((c) => Object.hasOwn(LANGUAGES, c)) ?? "en";
}
