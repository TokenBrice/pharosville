import type { P } from "./kit";

// Surveyed between the Pharos road and the West Quay, x along the bridge, z towards the near bank.
export const POND_CENTER: P = [-198 / Math.SQRT2, 17.45, 136 / Math.SQRT2];
export const POND_YAW = Math.PI / 4;

export const STONE_LAMP_HEIGHT = 1.8;
export const STONE_LAMPS: P[] = [[-11.7, 0.35, 2.8], [10.6, 0.48, -8.4], [3.5, 0.2, 12.65]];

// Radial sections from the waterline through the path shoulder to the toe, buried in the old terraces.
export const BANK: [x: number, z: number, lip: number, sx: number, sz: number, sy: number, tx: number, tz: number, ty: number][] = [
  [11, 0, 0.35, 16, 0, 0.46, 31, 0, -16],
  [9.7, 3, 0.16, 16, 4, 0.82, 31, 8, -16],
  [10.2, 6.1, 0.46, 15, 8, 0.84, 28, 16, -16],
  [8.6, 8.8, 0.3, 12, 12, 0.62, 25, 23, -15],
  [5, 10.2, 0.13, 8, 14, 0.56, 17, 25, -13],
  [2.7, 12.4, 0.22, 4.5, 16, 0.5, 10, 28, -11],
  [-0.2, 12.9, 0.12, 0, 17, 0.48, -1, 32, -10],
  [-3.3, 12.4, 0.35, -4.6, 16.5, 0.55, -6, 29, -9],
  [-5.2, 9.3, 0.38, -7.6, 13.5, 0.63, -11, 27, -7],
  [-7.4, 7.2, 0.22, -11, 11.5, 0.53, -16, 22, -6],
  [-9.5, 5.6, 0.24, -14, 8, 0.58, -20, 14, -3],
  [-10, 2.6, 0.19, -16, 4, 0.61, -21, 8, -2],
  [-10.8, 0, 0.39, -18, 0, 0.74, -23, 0, -1],
  [-11.2, -3, 0.27, -17.8, -4, 0.78, -21, -6, -1.2],
  [-10.2, -5.4, 0.8, -15, -8, 0.94, -18, -10, -2],
  [-7.9, -7.9, 0.7, -12.2, -12.4, 0.87, -15, -15, -2.7],
  [-5.6, -9.5, 0.55, -9.1, -15.6, 0.76, -11, -19, -4],
  [-3, -11.3, 0.29, -4.3, -16, 0.68, -6, -20, -5],
  [0, -13, 0.6, 0, -17, 0.95, 0, -20, -7],
  [3, -12.7, 0.5, 4, -16, 0.83, 5, -20, -8],
  [5.6, -10.1, 0.31, 8, -14, 0.45, 11, -21, -12],
  [7.4, -7.2, 0.42, 11, -11, 0.61, 18, -19, -13],
  [10.2, -5.4, 0.51, 14, -8, 0.5, 27, -15, -16],
  [11.6, -3.1, 0.35, 16, -4, 0.41, 29, -8, -16],
];

const cos = Math.cos(POND_YAW), sin = Math.sin(POND_YAW);
const boundary = BANK.map(section => [section[6], section[7]]);

export function inGarden(x: number, z: number): boolean {
  const dx = x - POND_CENTER[0], dz = z - POND_CENTER[2];
  if (dx * dx + dz * dz > 35 * 35) return false;
  const u = dx * cos - dz * sin, v = dz * cos + dx * sin;
  let inside = false;
  let [ax, az] = boundary.at(-1)!;
  for (const [bx, bz] of boundary) {
    if ((az > v) !== (bz > v) && u < ax + (bx - ax) * (v - az) / (bz - az)) inside = !inside;
    ax = bx;
    az = bz;
  }
  return inside;
}
