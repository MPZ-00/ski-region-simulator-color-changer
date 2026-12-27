import type { ErrorCode } from "../core/errors";

const size = (bytes: number) => `${(bytes / 1e6).toFixed(0)} MB`;

export const en = {
  title: "Snowcat colors",
  intro1: "Paint the PistenBully 600 for Ski Region Simulator.",
  intro2: "Every machine you park here becomes its own item in the shop.",
  drop: "Drop your original mod zips on the snow",
  choose: "Choose files",
  works: "Works with the 600 Polar Level Red and its tiller, one of them or both.",
  local: "Your files stay on your computer.",
  offline: "Download this page to use it offline",
  source: "Source code",
  legal: "Imprint and privacy",
  loading: "Unpacking",
  name: "Color name",
  paint: "Paint",
  lettering: "Lettering",
  auto: "auto",
  remove: "Remove",
  add: "Add color",
  turn: "Drag to turn the machines",
  day: "Day",
  dusk: "Dusk",
  make: "Make zips",
  back: "Change colors",
  done: "Slope is groomed",
  install: "Back up your savegame. Then put the zips into the game's mods folder and replace the old ones.",
  count: (colors: number) => `${colors} ${colors === 1 ? "color" : "colors"}, plus the original blue`,
  working: (color: string, done: number, total: number) => `Painting ${color}, ${done + 1} of ${total}`,
  save: (file: string, bytes: number) => `Save ${file} (${size(bytes)})`,
  noWebgl: "Your browser can't show 3D here. Turn on hardware acceleration or try another browser.",
  errors: {
    "not-a-zip": "This is not a zip file, or it is damaged.",
    "too-large": "This file unpacks to more than a mod should.",
    "unsupported-mod": "This mod is not supported yet.",
    "already-repainted": "This one is already repainted. Use the original zip, the finished one has all colors.",
    "bad-model": "Something in this mod is broken or was changed.",
    "bad-texture": "A picture in this mod can't be read.",
    "bad-color": "Use a color code like #C8102E.",
    "bad-name": "Use letters, numbers and spaces, with at least one Latin letter.",
    "duplicate-color": "Another machine already has this name.",
    "no-colors": "Add a color first.",
    unknown: "Something went wrong. Please try again.",
  } satisfies Record<ErrorCode | "unknown", string>,
};

export type Texts = typeof en;
