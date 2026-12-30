import type { Boat, FlowsReading } from "../model/types";
import { linear, packSailBits, SAIL_CREAM, SAIL_MOTIFS, SUMI_CLOTH, WB_NIGHT_CLOTH } from "./livery";
import { hexToHsl } from "../world/woodblock-palette";

/**
 * P2-A OPT-IN WOODBLOCK CHART LENSES: a re-inking of the fleet's cloth by one reading at a time, for the visitor who
 * asks (FleetSystem.setChartLens / the 'picking' service; never on by default). Each class prints in its own block:
 * a distinct value (luminance) AND a distinct sail motif, so the classes stay apart without hue (colour-blind safe),
 * all of them outside the One Scarlet band and the warm-hue guard (the lens never borrows alarm red). A coin whose
 * reading is missing, stale or incomplete prints plain washi grey (no motif): never a guessed class, never calm.
 *
 * - grade: the safety grade's letter (safetyGrades current): A, B, C, D, F; NR / none → washi.
 * - tide:  7 d supply momentum (stablecoins current; supply vs supplyPrevWeek, both finite and > 0): ±TIDE_BAND.
 * - flow:  24 h net mint − burn over supply (mintBurn current, the flow reading available and fresh, the coin's
 *          24 h window complete, as ui/flow-copy coinNet reads it: net24h): ±FLOW_BAND.
 * - chain: supply concentration across chains (stablecoins current; chainShares' Herfindahl index).
 *
 * Reserve Anchorage funds keep their linen and wrecks their timber under every lens (no reading of this kind).
 * Pure: the lens is applied when set and when a model installs, never per frame (fleet-system applyLens).
 */
export type ChartLens = "grade" | "tide" | "flow" | "chain";
export const CHART_LENSES: readonly ChartLens[] = ["grade", "tide", "flow", "chain"];
export const isChartLens = (v: unknown): v is ChartLens => typeof v === "string" && (CHART_LENSES as readonly string[]).includes(v);

/** One printed class: its key, its plain-words label (the DOM twin), its cloth (sRGB hex) and motif (SAIL_MOTIFS index). */
export interface LensClass { key: string; label: string; cloth: string; motif: number }
/** A boat's ink under a lens: the class (or the missing washi), with its cloth, accent and hull in linear rgb. */
export interface LensInk extends LensClass {
  missing: boolean;
  accent: string;
  cloth3: [number, number, number];
  accent3: [number, number, number];
  hull3: [number, number, number];
  dark: boolean;
}

const M = (name: (typeof SAIL_MOTIFS)[number]) => SAIL_MOTIFS.indexOf(name);
/** The missing reading: plain washi (no motif), its hull a weathered grey. Lighter than every class. */
export const LENS_MISSING: LensClass = { key: "missing", label: "No current reading", cloth: "#e4dfd3", motif: -1 };
export const LENS_MISSING_HULL = "#9a958a";

export const LENS_PALETTES: Readonly<Record<ChartLens, readonly LensClass[]>> = {
  grade: [
    { key: "A", label: "Grade A", cloth: "#27507a", motif: M("frame") },
    { key: "B", label: "Grade B", cloth: "#3f8090", motif: M("two-panels") },
    { key: "C", label: "Grade C", cloth: "#d9cb98", motif: M("three-panels") },
    { key: "D", label: "Grade D", cloth: "#b39a52", motif: M("head-band") },
    { key: "F", label: "Grade F", cloth: "#2a2a2c", motif: M("diagonal") },
  ],
  tide: [
    { key: "expanding", label: "Supply up over 7 days", cloth: "#2f6f5e", motif: M("foot-band") },
    { key: "steady", label: "Supply steady over 7 days", cloth: "#c2b898", motif: M("frame") },
    { key: "contracting", label: "Supply down over 7 days", cloth: "#7a8bb5", motif: M("head-band") },
  ],
  flow: [
    { key: "inflow", label: "Net minted in 24 h", cloth: "#2c5d8a", motif: M("foot-band") },
    { key: "balanced", label: "Mint and burn balanced in 24 h", cloth: "#c4bba0", motif: M("frame") },
    { key: "outflow", label: "Net burned in 24 h", cloth: "#857040", motif: M("diagonal") },
  ],
  chain: [
    { key: "concentrated", label: "Supply concentrated on one chain", cloth: "#4a4636", motif: M("head-band") },
    { key: "mixed", label: "Supply across a few chains", cloth: "#9aa57a", motif: M("two-panels") },
    { key: "spread", label: "Supply spread across many chains", cloth: "#3b6e8f", motif: M("three-panels") },
  ],
};

/** 7 d supply change (fraction) beyond which the tide lens calls her expanding / contracting. */
export const TIDE_BAND = 0.01;
/** 24 h net flow over supply (fraction) beyond which the flow lens calls it an inflow / outflow. */
export const FLOW_BAND = 0.001;
/** Herfindahl index of chain shares: ≥ CHAIN_CONCENTRATED one chain dominates; < CHAIN_SPREAD widely spread. */
export const CHAIN_CONCENTRATED = 0.75, CHAIN_SPREAD = 0.4;

type Truth = Partial<Record<string, { state: string }>> | null | undefined;
type FlowCoin = NonNullable<FlowsReading["coins"]>[number];
/** What the lenses read besides the boat: the endpoints' freshness and the per-coin flow rows (indexed once). */
export interface LensEvidence { truth: Truth; flows: ReadonlyMap<string, FlowCoin> | null }
/** Index the model's evidence for the lenses (once per model / lens change). */
export function lensEvidence(model: { truth?: Truth; readings?: { flows?: FlowsReading | null } } | null | undefined): LensEvidence {
  const f = model?.readings?.flows;
  const flows = f && f.available && !f.stale && f.coins ? new Map(f.coins.map((c) => [c.stablecoinId, c])) : null;
  return { truth: model?.truth, flows };
}
const current = (truth: Truth, key: string) => truth?.[key]?.state === "current";
/** A coin's 24 h net mint − burn (USD) when its window is fully covered and valued (ui/flow-copy coinNet, 1 d); else null. */
export function net24h(c: FlowCoin): number | null {
  const cov = c.coverage;
  if (!cov || cov.status !== "full" || cov.has24hWindow !== true || cov.isPartial !== false) return null;
  if (c.valuation?.window24h.completeness !== "complete") return null;
  return typeof c.netFlow24hUsd === "number" && Number.isFinite(c.netFlow24hUsd) ? c.netFlow24hUsd : null;
}

/** The class key a boat takes under `lens`, or null (missing / stale / incomplete reading). */
export function lensClassKey(lens: ChartLens, boat: Pick<Boat, "id" | "grade" | "supply" | "supplyPrevWeek" | "chainShares">, ev: LensEvidence): string | null {
  switch (lens) {
    case "grade": {
      if (!current(ev.truth, "safetyGrades")) return null;
      const l = boat.grade?.trim().charAt(0).toUpperCase() ?? "";
      return /^[ABCDF]$/.test(l) ? l : null;
    }
    case "tide": {
      if (!current(ev.truth, "stablecoins")) return null;
      const now = boat.supply, prev = boat.supplyPrevWeek;
      if (now == null || prev == null || !Number.isFinite(now) || !Number.isFinite(prev) || now <= 0 || prev <= 0) return null;
      const delta = now - prev, band = TIDE_BAND * prev;
      return delta > band ? "expanding" : delta < -band ? "contracting" : "steady";
    }
    case "flow": {
      if (!current(ev.truth, "mintBurn") || !current(ev.truth, "stablecoins") || !ev.flows) return null;
      const row = ev.flows.get(boat.id), supply = boat.supply;
      if (!row || supply == null || !Number.isFinite(supply) || supply <= 0) return null;
      const net = net24h(row);
      if (net == null) return null;
      const r = net / supply;
      return r > FLOW_BAND ? "inflow" : r < -FLOW_BAND ? "outflow" : "balanced";
    }
    case "chain": {
      if (!current(ev.truth, "stablecoins")) return null;
      let sum = 0, hhi = 0;
      for (const c of boat.chainShares ?? []) if (Number.isFinite(c.share) && c.share > 0) { sum += c.share; hhi += c.share * c.share; }
      if (!(sum > 0)) return null;
      hhi /= sum * sum;
      return hhi >= CHAIN_CONCENTRATED ? "concentrated" : hhi < CHAIN_SPREAD ? "spread" : "mixed";
    }
  }
}

const inkCache = new Map<string, LensInk>();
function inkOf(c: LensClass, missing: boolean): LensInk {
  const key = `${c.cloth}|${c.motif}|${missing}`;
  let ink = inkCache.get(key);
  if (!ink) {
    const dark = hexToHsl(c.cloth).l < WB_NIGHT_CLOTH.darkL;
    const accent = missing ? c.cloth : dark ? SAIL_CREAM : SUMI_CLOTH;
    const cloth3 = linear(c.cloth);
    const hull3: [number, number, number] = missing ? linear(LENS_MISSING_HULL) : [cloth3[0] * 0.55, cloth3[1] * 0.55, cloth3[2] * 0.55];
    ink = { ...c, missing, accent, cloth3, accent3: linear(accent), hull3, dark };
    inkCache.set(key, ink);
  }
  return ink;
}

/** A boat's ink under `lens` (cached per class: no allocation once warm). */
export function lensInk(lens: ChartLens, boat: Pick<Boat, "id" | "grade" | "supply" | "supplyPrevWeek" | "chainShares">, ev: LensEvidence): LensInk {
  const key = lensClassKey(lens, boat, ev);
  const c = key == null ? undefined : LENS_PALETTES[lens].find((p) => p.key === key);
  return c ? inkOf(c, false) : inkOf(LENS_MISSING, true);
}

/** The lens's legend (its DOM / keyboard twin): every class in order, then the missing washi; motif by name. */
export function lensLegend(lens: ChartLens): Array<{ key: string; label: string; cloth: string; motif: string }> {
  return [...LENS_PALETTES[lens], LENS_MISSING].map((c) => ({ key: c.key, label: c.label, cloth: c.cloth, motif: c.motif >= 0 ? SAIL_MOTIFS[c.motif] : "plain" }));
}

/**
 * Write a lens ink over a hull's paint texels (PAINT_TEXELS × 4 floats, fleet-system paintFor's layout): the topside
 * (texel 0, only where the hull carries a livery), the sail cloth (texel 4; the v3 press prints mode 3 with the motif
 * and accent in texel 5, the missing washi plain mode 1; v2: dyed canvas, mode 1). The deck's phase (offset 11) is
 * the caller's to keep.
 */
export function inkPaint(p: Float32Array, ink: LensInk, woodblock: boolean): Float32Array {
  if (p[7] > 0.5) p.set(ink.hull3, 0);
  p.set(ink.cloth3, 16);
  if (woodblock && ink.motif >= 0) {
    p[19] = 3;
    p.set(ink.accent3, 20);
    p[23] = packSailBits(ink.motif, 0, ink.dark, false);
  } else {
    p[19] = 1;
    p.fill(0, 20, 24);
  }
  return p;
}
