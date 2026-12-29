import type { PaintColor } from "./core/colors";
import { ModError } from "./core/errors";
import { buildPack, openPack } from "./core/pack";
import type { PaintPlan } from "./core/pick";

export interface Job {
  machines: { zip: Uint8Array; name: string; xml: string; plan: PaintPlan }[];
  colors: PaintColor[];
}

export type Report =
  | { type: "progress"; mod: number; color: number }
  | { type: "zip"; name: string; data: Uint8Array<ArrayBuffer> }
  | { type: "done" }
  | { type: "error"; code: string; detail: string };

const send = (r: Report, move: Transferable[] = []) => postMessage(r, { transfer: move });

addEventListener("message", ({ data: { machines, colors } }: MessageEvent<Job>) => {
  const save = (name: string, data: Uint8Array<ArrayBuffer>) => send({ type: "zip", name, data }, [data.buffer]);
  try {
    machines.forEach(({ zip, name, xml, plan }, mod) => {
      buildPack(openPack(zip), xml, plan, colors, name, save, (color) => send({ type: "progress", mod, color }));
    });
    send({ type: "done" });
  } catch (e) {
    const known = e instanceof ModError;
    send({ type: "error", code: known ? e.code : "unknown", detail: known ? e.detail : String(e) });
  }
});
