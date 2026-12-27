import type { PaintColor } from "./core/colors";
import { ModError } from "./core/errors";
import { buildMod, openMod } from "./core/mod";

export interface Job {
  zips: Uint8Array[];
  colors: PaintColor[];
}

export type Report =
  | { type: "progress"; mod: number; color: number }
  | { type: "zip"; name: string; data: Uint8Array<ArrayBuffer> }
  | { type: "done" }
  | { type: "error"; code: string; detail: string };

const send = (r: Report, move: Transferable[] = []) => postMessage(r, { transfer: move });

addEventListener("message", ({ data: { zips, colors } }: MessageEvent<Job>) => {
  try {
    zips.forEach((zip, mod) => {
      const opened = openMod(zip);
      const data = buildMod(opened, colors, (color) => send({ type: "progress", mod, color })) as Uint8Array<ArrayBuffer>;
      send({ type: "zip", name: `${opened.config.name}.zip`, data }, [data.buffer]);
    });
    send({ type: "done" });
  } catch (e) {
    const known = e instanceof ModError;
    send({ type: "error", code: known ? e.code : "unknown", detail: known ? e.detail : String(e) });
  }
});
