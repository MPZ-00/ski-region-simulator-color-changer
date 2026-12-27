import type { PaintColor } from "./core/colors";
import { ModError } from "./core/errors";
import { buildMod, openMod } from "./core/mod";
import { buildPack, openPack } from "./core/pack";
import type { PaintPlan } from "./core/pick";

export interface Job {
  zips: Uint8Array[];
  /** a mod without ready-made settings, painted where the user clicked */
  pack?: { zip: Uint8Array; name: string; xml: string; plan: PaintPlan };
  colors: PaintColor[];
}

export type Report =
  | { type: "progress"; mod: number; color: number }
  | { type: "zip"; name: string; data: Uint8Array<ArrayBuffer> }
  | { type: "done" }
  | { type: "error"; code: string; detail: string };

const send = (r: Report, move: Transferable[] = []) => postMessage(r, { transfer: move });

addEventListener("message", ({ data: { zips, pack, colors } }: MessageEvent<Job>) => {
  const save = (name: string, data: Uint8Array<ArrayBuffer>) => send({ type: "zip", name, data }, [data.buffer]);
  try {
    zips.forEach((zip, mod) => {
      buildMod(openMod(zip), colors, save, (color) => send({ type: "progress", mod, color }));
    });
    if (pack) buildPack(openPack(pack.zip), pack.xml, pack.plan, colors, pack.name, save, (color) => send({ type: "progress", mod: 0, color }));
    send({ type: "done" });
  } catch (e) {
    const known = e instanceof ModError;
    send({ type: "error", code: known ? e.code : "unknown", detail: known ? e.detail : String(e) });
  }
});
