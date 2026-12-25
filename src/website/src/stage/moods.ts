import type { CaseId } from "../live/cases";
import { PAINT } from "./cast";
import {
  add,
  after,
  by,
  clamp,
  smooth,
  spin,
  turned,
  type Body,
} from "./maths";

type Mood = {
  first: number;
  lasts: number;
  whenPicked: number;
  bursts?: { power: number; shards: number; away: number };
  wear: (body: Body, beat: number) => Body;
};

const TRIES = 1.05;
const SWOLLEN = 0.36;

export const MOODS: Record<CaseId, Mood> = {
  crash: {
    first: 7.2,
    lasts: 10.5,
    whenPicked: 9.75,
    bursts: { power: 3.6, shards: 30, away: 0.6 },
    wear(body, beat) {
      const due = this.lasts - beat;
      if (due > TRIES) {
        const shiver = Math.sin(beat * 1.9) > 0.9 ? Math.sin(beat * 46) : 0;
        return {
          ...body,
          turn: after(body.turn, spin([0, 0, 1], shiver * 0.05)),
        };
      }
      const shake = due < 0.35 ? 0.03 : 0;
      return {
        ...body,
        colour: PAINT.green,
        at: add(body.at, [
          Math.sin(beat * 90) * shake,
          Math.cos(beat * 77) * shake,
          0,
        ]),
      };
    },
  },
  memory: {
    first: 1.4,
    lasts: 9.4,
    whenPicked: 7.2,
    bursts: { power: 4.2, shards: 38, away: 0.8 },
    wear(body, beat) {
      const full = smooth(beat / this.lasts);
      const throb = Math.sin(beat * (4 + full * 14)) * 0.018;
      const size = body.size * (1 + full * (SWOLLEN + throb));
      const outward = turned(body.turn, [1, 1, 1]);
      return {
        ...body,
        size,
        at: add(body.at, by(outward, (size - 1) * 0.465)),
      };
    },
  },
  image: { first: -1.4, lasts: 6.5, whenPicked: 0, wear: (body) => body },
  pending: { first: 0.9, lasts: 5.6, whenPicked: 0.8, wear: (body) => body },
  port: {
    first: 0,
    lasts: Infinity,
    whenPicked: 0,
    wear: (body, beat) => ({
      ...body,
      turn: after(
        body.turn,
        spin([0, 0, 1], 0.16 + Math.sin(beat * 1.3) * 0.03)
      ),
    }),
  },
};

const PULLED = [0.5, 1.15, 1.8];
const GIVES_UP = 3.4;

export const layersAt = (beat: number) =>
  PULLED.map((from) => (beat > GIVES_UP ? 0 : clamp((beat - from) / 0.45)));

export const givesUp = (beat: number, dt: number) =>
  beat > GIVES_UP && beat - dt <= GIVES_UP;

const lane = (round: number) => Math.sin(round * 1.7) * 0.85;

export function hover(beat: number, round: number) {
  const move = smooth((beat - 0.1) / 1.5);
  const dip = smooth((beat - 1.9) / 0.7) - smooth((beat - 2.75) / 0.5);
  const leaning = move > 0 && move < 1 ? 0.12 : 0;
  return {
    x: lane(round) + (lane(round + 1) - lane(round)) * move,
    y: 2.42 + Math.sin(beat * 2.2) * 0.07 - dip * 0.4,
    lean: Math.sin(beat * 1.6) * 0.09 - leaning,
    yaw: 0.35 + Math.sin(beat) * 0.12,
    bumps: beat > 2.6 && beat < 2.75,
  };
}
