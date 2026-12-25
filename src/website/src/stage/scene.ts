import { spin, type Vec } from "./maths";
import type { Block, Place, Stain } from "./painter";

export const HALF = 0.475;
export const ROUND = 0.085;
export const LEAN = -0.24;
export const LEANING = spin([0, 1, 0], LEAN);

export type Sheet = {
  px: number;
  origin: Place;
  night: boolean;
  blocks: Block[];
  stains: Stain[];
};

export interface Scene {
  readonly waits: boolean;
  readonly settled: boolean;
  unit(size: Place): number;
  step(dt: number): void;
  paint(sheet: Sheet): void;
  spots(): Record<string, Vec>;
}
