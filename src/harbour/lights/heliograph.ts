import * as THREE from "three";
import type { Freshness, HarbourModel } from "../model/types";
import { NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { LANTERN_HONEY } from "./lights-service";

/**
 * THE HELIOGRAPH OF THE EIGHT PORTS: the gilt truck (finial) of each harbour office's house-flag topmast, the Central
 * Harbour's (Ethereum) and the seven outer ports', signals its chain's health in a slow flash cadence:
 *   health ≥ HELIO_SOUND      one flash a cycle   (sound)
 *   health ≥ HELIO_FAIR       two flashes         (fair)
 *   below                      three flashes       (weak)
 *   no score                   no flashes          (no reading: calm, never a default)
 * one cycle every HELIO_CYCLE_S. By day it is the bronze truck catching the sun (a heliograph glint, scaled by the sun's
 * height); by night a honey bead held ON the outer-port rung (Law 4: NIGHT_LUMINANCE_LADDER.outerPort, 0.18 B, MAX-
 * blended so it never stacks past it). Never scarlet. When `chains` or `stablecoins` is not current (stale, unknown,
 * unavailable) EVERY finial goes calm and unpulsed: honest silence. Reduced motion: no flashes (the reading stays in the
 * port panel's chain health).
 *
 * Module-level store (like lamp-wave's uniforms): the lights system writes it, the crest flags read it.
 */

/** Seconds per heliograph cycle (the flashes come at its start, then the finial rests). */
export const HELIO_CYCLE_S = 9;
/** One flash's length and the gap from one flash's start to the next (s). */
export const HELIO_FLASH_S = 0.5;
export const HELIO_GAP_S = 0.85;
/** Chain health cut points (the /api/chains healthScore, 0..100). */
export const HELIO_SOUND = 70;
export const HELIO_FAIR = 50;
/** The truck's bronze glint by day (H 39°: outside the One Scarlet and the warm-hue guard) and the night bead's honey. */
export const HELIO_BRONZE = "#e8c98a";
export const HELIO_HONEY = LANTERN_HONEY;
/** Law 4: the night bead's rung (a ratio of the finished beacon B). */
export const HELIO_RUNG = NIGHT_LUMINANCE_LADDER.outerPort;

/** Flashes a cycle for a chain health score (0 = no reading: no flash). */
export function heliographFlashes(health: number | null | undefined): 0 | 1 | 2 | 3 {
  if (typeof health !== "number" || !Number.isFinite(health)) return 0;
  return health >= HELIO_SOUND ? 1 : health >= HELIO_FAIR ? 2 : 3;
}

/** A chain's flashes, gated on its data: both chains and stablecoins current, else calm (0). */
export function heliographSignal(chains: Freshness | undefined, stablecoins: Freshness | undefined, health: number | null | undefined): 0 | 1 | 2 | 3 {
  return chains === "current" && stablecoins === "current" ? heliographFlashes(health) : 0;
}

/** The pulse envelope 0..1 at clock `t` (s) for `flashes` short sin² flashes at the start of each cycle. */
export function heliographPulse(t: number, flashes: number, phase = 0): number {
  if (!(flashes > 0)) return 0;
  const c = (((t + phase) % HELIO_CYCLE_S) + HELIO_CYCLE_S) % HELIO_CYCLE_S;
  const k = Math.floor(c / HELIO_GAP_S);
  if (k >= flashes) return 0;
  const u = (c - k * HELIO_GAP_S) / HELIO_FLASH_S;
  return u >= 1 ? 0 : Math.sin(Math.PI * u) ** 2;
}

const HONEY_LUMA = (() => { const c = new THREE.Color(HELIO_HONEY); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; })();
/**
 * The night bead's colour gain: × this, the honey's exposed (display) luminance lands exactly ON the rung × B (the
 * ladder reference), whatever the press's exposure (÷ exposure: the composite multiplies it back).
 */
export function heliographNightGain(exposure = 1, ladderRef = 1): number {
  return (HELIO_RUNG * ladderRef) / (Math.max(exposure, 1e-3) * HONEY_LUMA);
}

/** "Hyperliquid L1" → "hyperliquid-l1" (the office plots' and the crest atlas's slugs). */
export const chainSlug = (name: string): string => name.trim().toLowerCase().replace(/\s+/g, "-");

export interface HeliographStore {
  /** Harbour-office plots (slug, x, z), from layout.civic: a flag site's chain is the nearest office. */
  plots: Array<{ chain: string; x: number; z: number }>;
  /** Flashes a cycle per chain slug (absent or 0 = calm). */
  flashes: Map<string, number>;
  /** Bumped whenever flashes or plots change. */
  version: number;
}

export const heliographStore: HeliographStore = { plots: [], flashes: new Map(), version: 0 };

/** The office chain nearest (x, z) within `maxDist` m, or null. */
export function heliographChainAt(x: number, z: number, maxDist = 30, store: HeliographStore = heliographStore): string | null {
  let best: string | null = null, bd = maxDist * maxDist;
  for (const p of store.plots) { const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; best = p.chain; } }
  return best;
}

/** Office plots from layout.civic (`harbour-office:<slug>` kinds). */
export function heliographPlots(civic: ReadonlyArray<{ kind: string; position: readonly number[] }> | undefined): HeliographStore["plots"] {
  return (civic ?? []).filter((c) => typeof c.kind === "string" && c.kind.startsWith("harbour-office:"))
    .map((c) => ({ chain: c.kind.slice("harbour-office:".length), x: c.position[0], z: c.position[2] }));
}

/** Re-read every chain's flashes from the model (calm for all when the model's chains or fleet are not current). */
export function heliographFrom(model: Pick<HarbourModel, "harbours" | "truth"> | null | undefined, out: Map<string, number> = new Map()): Map<string, number> {
  out.clear();
  if (!model) return out;
  const chains = model.truth.chains?.state, coins = model.truth.stablecoins?.state;
  for (const h of model.harbours) {
    const n = heliographSignal(chains, coins, h.healthScore);
    if (n > 0) out.set(chainSlug(h.chain), n);
  }
  return out;
}
