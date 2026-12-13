/**
 * The harbourmaster's watch (12-M7b, opt-in `W`, D-5) and the idle breath (12-M7a). Pure logic, unit-tested.
 *
 * Watch subjects are ranked from named model fields, at most one per reason, in this order:
 *  - the Pharos: its lamp burns amber or red (readings.psi.lamp, the PSI band), from a current stability reading;
 *  - mover: the largest absolute 24 h supply change (|supply − Σ circulatingPrevDay|), at least WATCH_MOVER_MIN_USD;
 *  - the Shoals: at least WATCH_SHOALS_MIN boats off peg (readings.shoals), from current peg readings;
 *  - depeg: the worst current depeg (activeDepeg, largest |pegDeviationBps|);
 *  - the Storm-signal Station: its shapes are hoisted (readings.weather.band Watch or worse), from current stress readings;
 *  - launch: the largest coin with the model’s qualified maiden flag;
 *  - Wreck Cove: a dead coin's anniversary today (a full recorded death date, the panel's "anniversary today").
 * A landmark speaks its own hover tag's words (facts.ts), so the watch, the tag and the panel say the same thing, and
 * it is a stop only while its reading is current (A15); every stop also needs current fleet readings.
 * The watch is never started by idleness; the idle breath never travels.
 *
 * The Eight Views of PharosVille (Hakkei, Phase 4): each stop carries its print title (HAKKEI_TITLE), and only a
 * ranked stop has one, so a title is printed exactly while the reading that makes the stop holds. Nothing here
 * invents a view: no title without its stop, no stop without its current reading.
 */
import { PHAROSVILLE_ENDPOINT_REGISTRY } from "@shared/lib/pharosville-endpoint-registry";
import { FRESHNESS_RATIOS } from "@shared/lib/status-thresholds";
import { isCoreBoat, type EndpointKey, type HarbourModel } from "../model/types";
import { anniversaryToday, worldToday } from "../model/anniversary";
import { landmarkFact, stationFact } from "./facts";
import { money } from "./format";
import { PLACE_NAME } from "./places";

export const WATCH_MOVER_MIN_USD = 1e6;
/** Dwell at each subject (s) once the glide has landed. */
export const WATCH_DWELL_S = 20;

/** The Shoals are a stop of their own from this many boats off peg (one is the depeg stop's ship). */
export const WATCH_SHOALS_MIN = 2;

export interface WatchCoin { id: string; symbol: string; supply: number | null; activeDepeg: boolean; pegDeviationBps: number | null; prevDay: number | null; maiden: boolean }
export type WatchReason = "mover" | "depeg" | "launch" | "pharos" | "shoals" | "station" | "anniversary";
/**
 * A ship (`id` = coin id) or a landmark (`id` = its landmark id, `name` = its place name). `hakkeiTitle`: the stop's
 * print title among the Eight Views (HAKKEI_TITLE), present on every ranked stop since a stop exists only while its
 * reading holds.
 */
export interface WatchStop { id: string; kind: "boat" | "landmark"; reason: WatchReason; line: string; name?: string; hakkeiTitle?: string }
/** The landmark stops a reading supports now (watchLandmarks), each already in its tag's words. */
export type WatchLandmarks = Partial<Record<"pharos" | "shoals" | "station" | "anniversary", string>>;

/** The Eight Views of PharosVille: one woodblock print title per watch station, printed only at a live stop. */
export const HAKKEI_TITLE: Readonly<Record<WatchReason, string>> = {
  pharos: "Evening Glow at The Pharos",
  mover: "Returning Sails at The Red Passage",
  shoals: "Reefed Canvas on The Shoals",
  depeg: "Distressed Keel on The Reef",
  station: "Squall Warning at The Storm Mast",
  launch: "Maiden Sail from The Shipyard",
  anniversary: "Lanterns on Wreck Cove",
};

const LANDMARK_ID = { pharos: "pharos", shoals: "shoals", station: "storm-mast", anniversary: "wreck-cove" } as const;
const landmarkStop = (reason: keyof typeof LANDMARK_ID, line: string): WatchStop =>
  ({ id: LANDMARK_ID[reason], kind: "landmark", reason, line, name: PLACE_NAME[LANDMARK_ID[reason]], hakkeiTitle: HAKKEI_TITLE[reason] });

export function rankWatch(coins: readonly WatchCoin[], current = { fleet: true, peg: true }, landmarks: WatchLandmarks = {}): WatchStop[] {
  const out: WatchStop[] = [];
  const taken = new Set<string>();
  const add = (c: WatchCoin | undefined, reason: WatchReason, line: string) => { if (c && !taken.has(c.id)) { taken.add(c.id); out.push({ id: c.id, kind: "boat", reason, line, hakkeiTitle: HAKKEI_TITLE[reason] }); } };
  const place = (reason: keyof WatchLandmarks) => { const line = landmarks[reason]; if (line && current.fleet) out.push(landmarkStop(reason, line)); };
  place("pharos");

  let mover: WatchCoin | undefined, dMax = WATCH_MOVER_MIN_USD;
  for (const c of coins) {
    if (!current.fleet || c.supply == null || c.prevDay == null) continue;
    const d = Math.abs(c.supply - c.prevDay);
    if (d >= dMax) { dMax = d; mover = c; }
  }
  if (mover?.supply != null && mover.prevDay != null) add(mover, "mover", `biggest supply change in 24 h among comparable coins (${money(mover.supply - mover.prevDay, { signed: true })})`);
  if (current.peg) place("shoals");

  let depeg: WatchCoin | undefined, bMax = -1;
  for (const c of coins) {
    if (!current.fleet || !current.peg || !c.activeDepeg || c.pegDeviationBps == null) continue;
    const b = Math.abs(c.pegDeviationBps);
    if (b > bMax) { bMax = b; depeg = c; }
  }
  if (depeg) add(depeg, "depeg", `worst depeg now (${Math.round(depeg.pegDeviationBps ?? 0)} bps off peg)`);
  place("station");

  let launch: WatchCoin | undefined;
  for (const c of coins) if (current.fleet && c.maiden && c.supply != null && c.supply > (launch?.supply ?? 0)) launch = c;
  if (launch) add(launch, "launch", "new to the register this week");
  place("anniversary");
  return out;
}

/** Age the installed model's evidence; newer feed rows must never be joined to older boats. */
function currentSource(model: HarbourModel | null, key: EndpointKey, nowMs: number): boolean {
  const truth = model?.truth[key];
  return truth?.state === "current" && truth.sourceUpdatedAtMs != null
    && Math.max(0, (nowMs - truth.sourceUpdatedAtMs) / 1000) <= PHAROSVILLE_ENDPOINT_REGISTRY[key].metaMaxAgeSec * FRESHNESS_RATIOS.DEGRADED;
}
export function watchSources(model: HarbourModel | null, nowMs: number): { fleet: boolean; peg: boolean } {
  return { fleet: currentSource(model, "stablecoins", nowMs), peg: currentSource(model, "pegSummary", nowMs) };
}

/** Wreck Cove's line on a dead coin's anniversary, in the panel's words; null when no recorded death falls today. */
export function anniversaryLine(model: HarbourModel | null, today: Date): string | null {
  const dead = (model?.readings?.wrecks ?? []).filter((w) => anniversaryToday(w.deathDate, today));
  if (!dead.length) return null;
  if (dead.length === 1) return `${dead[0].symbol} died on this day in ${dead[0].deathDate.slice(0, 4)}: anniversary today`;
  return `${dead.map((w) => `${w.symbol} (${w.deathDate.slice(0, 4)})`).join(", ")} died on this day: anniversaries today`;
}

/**
 * The landmarks whose current readings make them worth a stop, each in its hover tag's words (never a reason the
 * readings do not give): the Pharos while its lamp burns amber or red, the Shoals from WATCH_SHOALS_MIN boats off peg,
 * the Storm-signal Station while its shapes are hoisted, Wreck Cove on a recorded death's anniversary (the visitor's
 * calendar, `today`). A stale, aged or missing reading is no stop.
 */
export function watchLandmarks(model: HarbourModel | null, nowMs: number, today: Date = worldToday()): WatchLandmarks {
  const r = model?.readings, out: WatchLandmarks = {};
  if (!model || !r) return out;
  const psi = r.psi;
  if (currentSource(model, "stability", nowMs) && psi.lit && !psi.stale && psi.score != null && (psi.lamp === "amber" || psi.lamp === "red")) out.pharos = landmarkFact("pharos", model, null).fact;
  if (currentSource(model, "pegSummary", nowMs) && r.shoals.length >= WATCH_SHOALS_MIN) out.shoals = landmarkFact("shoals", model, null).fact;
  const line = stationFact(model);
  if (currentSource(model, "stress", nowMs) && r.weather.band != null && r.weather.band !== "CALM" && !line.endsWith("unavailable.")) out.station = line;
  const anniversary = anniversaryLine(model, today);
  if (anniversary) out.anniversary = anniversary;
  return out;
}

export function modelWatch(model: HarbourModel | null, nowMs: number, today: Date = worldToday()): WatchStop[] {
  return rankWatch((model?.boats ?? []).filter((b) => isCoreBoat(b) && b.state !== "wrecked").map((b) => ({ id: b.id, symbol: b.symbol, supply: b.supply, prevDay: b.supplyPrevDay ?? null, maiden: b.maiden, activeDepeg: b.activeDepeg, pegDeviationBps: b.pegDeviationBps })), watchSources(model, nowMs), watchLandmarks(model, nowMs, today));
}

/** Idle breath: starts after this much stillness (s), one breath per period (s), ±3 % distance. */
export const IDLE_AFTER_S = 180;
export const BREATH_PERIOD_S = 90;
export const BREATH_K = 0.03;
/** Ground drift amplitude of the breath (m): a few metres round home. */
const BREATH_M = 4;

/** The breath offset after `idleS` seconds without input. Zero before IDLE_AFTER_S; eases in over 20 s. */
export function idleBreath(idleS: number, out: { k: number; dx: number; dz: number }): typeof out {
  const t = idleS - IDLE_AFTER_S;
  if (t <= 0) { out.k = out.dx = out.dz = 0; return out; }
  const ramp = Math.min(1, t / 20), e = ramp * ramp * (3 - 2 * ramp);
  const w = (2 * Math.PI * t) / BREATH_PERIOD_S;
  out.k = BREATH_K * Math.sin(w) * e;
  out.dx = BREATH_M * Math.sin(w * 0.5) * e;
  out.dz = BREATH_M * 0.6 * Math.sin(w * 0.5 + 1.3) * e;
  return out;
}
