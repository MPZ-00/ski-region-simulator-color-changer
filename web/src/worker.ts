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
  try {
    zips.forEach((zip, mod) => {
      const opened = openMod(zip);
      const data = buildMod(opened, colors, (color) => send({ type: "progress", mod, color })) as Uint8Array<ArrayBuffer>;
      send({ type: "zip", name: `${opened.config.name}.zip`, data }, [data.buffer]);
    });
    if (pack) {
      const data = buildPack(openPack(pack.zip), pack.xml, pack.plan, colors, (color) => send({ type: "progress", mod: 0, color }));
      send({ type: "zip", name: pack.name, data }, [data.buffer]);
    }
    send({ type: "done" });
  } catch (e) {
    const known = e instanceof ModError;
    send({ type: "error", code: known ? e.code : "unknown", detail: known ? e.detail : String(e) });
  }
});
