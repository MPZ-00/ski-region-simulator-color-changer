import data from "../../../mods.json";

export type RGB = [number, number, number];

export interface Camera {
  az: number;
  el: number;
  zoom: number;
  cx?: number[];
}

export interface ModConfig {
  name: string;
  /** model path without its extension */
  vehicle: string;
  icon: string;
  camera: Camera;
  /** where snowcat and tiller connect */
  hitch: number[];
  /** texture -> the blue it is painted with */
  paint: Record<string, RGB>;
  logos: string[];
  /** boxes (x0, y0, x1, y1) with lettering painted straight into the texture */
  printed: Record<string, number[][]>;
}

export const MODS = data.mods as unknown as ModConfig[];
export const COLORS: Record<string, string> = data.colors;
