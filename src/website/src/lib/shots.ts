export const SHOTS = {
  crash: [1200, 780],
  memory: [1200, 780],
  image: [1200, 780],
  pending: [1200, 780],
  port: [1200, 780],
  overview: [1200, 780],
  topology: [1200, 780],
  audit: [1200, 780],
  cost: [1200, 780],
  scale: [1024, 768],
  changes: [1024, 768],
} as const satisfies Record<string, readonly [number, number]>;

export type ShotName = keyof typeof SHOTS;

export const PHONE = [570, 830] as const;
