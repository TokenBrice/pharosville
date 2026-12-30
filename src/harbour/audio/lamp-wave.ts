/**
 * Dusk/Dawn Lamp-Wave for the audio (Phase 3B): a pure-TS mirror of lights/lamp-wave.ts's rank/arrival
 * math (zero three, zero Web Audio, zero DOM) that turns the lamps' wave into sparse decorative chimes:
 * one gentle D–G–A punctuation per wall-clock step and an arrival cascade from Pharos out to the edge
 * (or inward from the edge when the Pharos is dark). Reduced motion collapses both to a single D–A dyad.
 */
export interface LampWaveParams {
  x: number; z: number; footY: number; rMin: number; rMax: number; hTop: number; spread: number; fromEdge: number;
}
export type LampAnchor = { id: string; x: number; y: number; z: number; rank?: number };
export type LampEvent = { atOffsetSec: number; freqHz: number; pan: number; vel: number; kind: "wall" | "arrive" };
export interface LampLayout {
  pharos?: { position: readonly [number, number, number] };
  archipelago?: { portMonuments?: ReadonlyArray<{ id?: string; slug?: string; position: readonly [number, number, number] }> };
  civic?: ReadonlyArray<{ kind: string; position: readonly [number, number, number] }>;
}

export const LAMP_WAVE_START = 0.45;
export const LAMP_WAVE_SPREAD = 0.4;
export const TOWER_BAND = 0.06;
export const JITTER = 0.04;
export const LAMP_ARRIVE_WIDTH = 0.15;
export const LAMP_WAVE_HZ = [293.66, 293.66 * 4 / 3, 293.66 * 3 / 2, 587.32, 587.32 * 3 / 2] as const;
export const MIN_WALL_GAP_SEC = 2.5;
export const MIN_ARRIVE_GAP_SEC = 0.18;
const WALL_HZ = [LAMP_WAVE_HZ[0], LAMP_WAVE_HZ[1], LAMP_WAVE_HZ[2]] as const;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const fract = (v: number) => v - Math.floor(v);

/** CPU mirror of lights/lamp-wave.ts's hbLampJitter. */
export function computeLampJitter(x: number, z: number): number {
  return fract(Math.sin(Math.floor(x * 2) * 12.9898 + Math.floor(z * 2) * 78.233) * 43758.5453);
}

/** CPU mirror of lights/lamp-wave.ts's hbLampRank (fromEdge already baked into the returned rank). */
export function computeLampRank(x: number, y: number, z: number, jitter: number, p: LampWaveParams): number {
  const r = Math.hypot(x - p.x, z - p.z);
  let rank = r < p.rMin
    ? TOWER_BAND * (1 - clamp01((y - p.footY) / Math.max(p.hTop, 1)))
    : TOWER_BAND + (1 - TOWER_BAND) * clamp01((r - p.rMin) / Math.max(1, p.rMax - p.rMin));
  rank = clamp01(rank * (1 - JITTER) + jitter * JITTER);
  return rank + (1 - 2 * rank) * p.fromEdge;
}

/** 8–12 representative lamp anchors: the Pharos lantern, the port monuments and the three civic beacons. */
export function buildLampAnchors(layout: LampLayout, wave: LampWaveParams): LampAnchor[] {
  const out: LampAnchor[] = [];
  const ids = new Set<string>(), places = new Set<string>();
  const add = (id: string, x: number, y: number, z: number) => {
    if (out.length >= 12 || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const place = `${Math.round(x * 10)},${Math.round(y * 10)},${Math.round(z * 10)}`;
    if (ids.has(id) || places.has(place)) return;
    ids.add(id); places.add(place);
    out.push({ id, x, y, z, rank: computeLampRank(x, y, z, computeLampJitter(x, z), wave) });
  };
  const ph = layout.pharos?.position;
  if (ph) add("pharos", ph[0], ph[1] + 82, ph[2]);
  const pm = layout.archipelago?.portMonuments ?? [];
  for (let i = 0; i < pm.length; i++) {
    const m = pm[i]!, pos = m.position;
    add(`monument-${m.id ?? m.slug ?? i}`, pos[0], pos[1], pos[2]);
  }
  for (const kind of ["mint", "burn", "shipyard"] as const) {
    const c = layout.civic?.find((v) => v.kind === kind);
    if (c) add(`civic-${kind}`, c.position[0], c.position[1] + (kind === "mint" ? 12 : kind === "burn" ? 8 : 4), c.position[2]);
  }
  return out.sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || a.id.localeCompare(b.id));
}

/** What the lamp-wave tracker needs to know on each poll. */
export interface LampTrackState {
  nowSec: number; windowGlow: number; lampArrive: number; wave: LampWaveParams; reduced: boolean;
  anchors: readonly LampAnchor[]; panOf: (x: number, z: number) => number;
  /** The Kindling (uLampSweep): the live rank delay of a point's bearing until the beam's next pass; none by default. */
  sweepDelay?: (x: number, z: number) => number;
}

/** Tracks glow/arrival crossings and returns the chimes to dispatch (offset on the audio clock). */
export class LampWaveTracker {
  private prevGlow: number | null = null;
  private prevArrive: number | null = null;
  private lastWallAt = -Infinity;
  private wallStep = 0;
  private arriveFreeAt = -Infinity;

  reset(): void {
    this.prevGlow = null; this.prevArrive = null;
    this.lastWallAt = -Infinity; this.wallStep = 0; this.arriveFreeAt = -Infinity;
  }

  step(s: LampTrackState): LampEvent[] {
    if (!Number.isFinite(s.windowGlow) || !Number.isFinite(s.lampArrive) || !Number.isFinite(s.nowSec)) return [];
    if (this.prevGlow === null || this.prevArrive === null) {
      this.prevGlow = s.windowGlow; this.prevArrive = s.lampArrive;
      return [];
    }
    const pg = this.prevGlow, pa = this.prevArrive;
    this.prevGlow = s.windowGlow; this.prevArrive = s.lampArrive;
    const out: LampEvent[] = [];
    const pan = (x: number, z: number) => Math.max(-1, Math.min(1, s.panOf(x, z)));
    // the anchors' own ranks are cached per layout; the sweep moves every frame (never inside the tower's bracket)
    const rankOf = (a: LampAnchor) => (a.rank ?? computeLampRank(a.x, a.y, a.z, computeLampJitter(a.x, a.z), s.wave))
      + (s.sweepDelay && Math.hypot(a.x - s.wave.x, a.z - s.wave.z) >= s.wave.rMin ? s.sweepDelay(a.x, a.z) : 0);

    // Wall-clock punctuation: one gentle D–G–A note per crossing, at least MIN_WALL_GAP_SEC apart.
    if (s.reduced) {
      const crossed = (pg < LAMP_WAVE_START && s.windowGlow >= LAMP_WAVE_START)
        || (pg >= LAMP_WAVE_START && s.windowGlow < LAMP_WAVE_START);
      if (crossed && s.nowSec - this.lastWallAt >= MIN_WALL_GAP_SEC) {
        this.lastWallAt = s.nowSec;
        out.push({ atOffsetSec: 0, freqHz: LAMP_WAVE_HZ[0], pan: 0, vel: 0.22, kind: "wall" });
        out.push({ atOffsetSec: 0, freqHz: LAMP_WAVE_HZ[2], pan: 0, vel: 0.22, kind: "wall" });
      }
    } else if (s.wave.spread > 0 && s.windowGlow !== pg) {
      const t = (a: LampAnchor) => LAMP_WAVE_START + s.wave.spread * rankOf(a);
      const rise = s.windowGlow > pg;
      const crossed = s.anchors.filter((a) => {
        const th = t(a);
        return rise ? pg < th && s.windowGlow >= th : pg >= th && s.windowGlow < th;
      }).sort((a, b) => (rise ? 1 : -1) * (t(a) - t(b)));
      const a = crossed[0];
      if (a && s.nowSec - this.lastWallAt >= MIN_WALL_GAP_SEC) {
        this.lastWallAt = s.nowSec;
        const freqHz = WALL_HZ[this.wallStep++ % WALL_HZ.length]!;
        out.push({ atOffsetSec: 0, freqHz, pan: pan(a.x, a.z), vel: 0.22 + 0.1 * clamp01(rankOf(a)), kind: "wall" });
      }
    }

    // Arrival cascade: lamps catch in rank order while the clock's glow is lit.
    if (s.windowGlow >= LAMP_WAVE_START) {
      if (s.reduced) {
        if (pa < 0.5 && s.lampArrive >= 0.5) {
          out.push({ atOffsetSec: 0, freqHz: LAMP_WAVE_HZ[0], pan: 0, vel: 0.24, kind: "arrive" });
          out.push({ atOffsetSec: 0, freqHz: LAMP_WAVE_HZ[2], pan: 0, vel: 0.24, kind: "arrive" });
        }
      } else {
        const fromEdge = s.wave.fromEdge >= 0.5;
        const hit = s.anchors.map((a) => ({ a, r: rankOf(a) }))
          // only anchors the clock's glow has already lit (dusk 0.45..0.85 lights them by rank)
          .filter(({ r }) => {
            const ai = r * (1 - LAMP_ARRIVE_WIDTH);
            return pa < ai && s.lampArrive >= ai && (s.wave.spread <= 0 || s.windowGlow >= LAMP_WAVE_START + s.wave.spread * r);
          })
          .sort((u, v) => u.r - v.r);
        if (hit.length) {
          const count = Math.min(8, hit.length);
          const first = Math.max(s.nowSec, this.arriveFreeAt);
          for (let j = 0; j < count; j++) {
            const { a, r } = hit[count === hit.length ? j : Math.round((j * (hit.length - 1)) / (count - 1))]!;
            const idx = Math.min(4, Math.floor(clamp01(r) * 5));
            out.push({
              atOffsetSec: first - s.nowSec + j * MIN_ARRIVE_GAP_SEC,
              freqHz: LAMP_WAVE_HZ[fromEdge ? 4 - idx : idx]!,
              pan: pan(a.x, a.z),
              vel: 0.24 + 0.12 * (count > 1 ? j / (count - 1) : 0),
              kind: "arrive",
            });
          }
          this.arriveFreeAt = first + count * MIN_ARRIVE_GAP_SEC;
        }
      }
    }
    return out.sort((a, b) => a.atOffsetSec - b.atOffsetSec || (a.kind === b.kind ? 0 : a.kind === "wall" ? -1 : 1));
  }
}
