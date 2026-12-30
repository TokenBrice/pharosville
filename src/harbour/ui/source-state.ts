import type { HarbourUIStore } from "./store";
import { useSyncExternalStore } from "react";
import { asDewsBand, DEWS_LEVEL } from "../model/readings";
import { isTokenizedFund, type EndpointKey, type EndpointTruth, type HarbourModel, type HarbourPayloads } from "../model/types";
import { truthCopy, type ReadingName } from "./truth-copy";

/** Individual stress signals, independent of the supply-weighted weather. */
export function isAlertBand(value: string | null | undefined): boolean {
  const band = asDewsBand(value);
  return band != null && DEWS_LEVEL[band] >= DEWS_LEVEL.ALERT;
}

export const READING_NAMES: Record<EndpointKey, ReadingName> = {
  stablecoins: "Supply", chains: "Chain comparisons", stability: "PSI", pegSummary: "Peg readings",
  stress: "Stress readings", safetyGrades: "Safety grades", mintBurn: "Flow readings",
};
const ABSENT: EndpointTruth = { state: "unavailable", reason: "no-observation", ageSec: null, serverStatus: null };

/** A peg or stress observation is still useful when its USD weight is unknown. */
function coverage(model: HarbourModel | null, key: EndpointKey, includeConfirmed = false) {
  if (!model || (key !== "pegSummary" && key !== "stress")) return null;
  let total = 0, observed = 0, count = 0, incomplete = false;
  for (const b of model.boats) {
    if (b.state === "wrecked" || isTokenizedFund(b)) continue;
    const seen = key === "pegSummary" ? (includeConfirmed && b.activeDepeg) || (b.pegDeviationBps != null && Number.isFinite(b.pegDeviationBps)) : b.dews != null;
    if (seen) count++;
    if (b.supply == null) { incomplete = true; continue; }
    total += b.supply;
    if (seen) observed += b.supply;
  }
  return { count, share: incomplete || !Number.isFinite(total) || (total === 0 && count > 0) ? null : total > 0 ? observed / total : 0 };
}

export function readingCoverage(model: HarbourModel | null, key: EndpointKey): number | null {
  return coverage(model, key)?.share ?? null;
}

export function hasObservations(model: HarbourModel | null, key: EndpointKey): boolean {
  return !!coverage(model, key)?.count;
}

export function sourceTruth(model: HarbourModel | null, key: EndpointKey): EndpointTruth {
  return model?.truth[key] ?? ABSENT;
}

/** True only when a reading is dated, current, and (for peg/stress) observed across 100% of tracked supply. */
export function isCompactCurrent(model: HarbourModel | null, key: EndpointKey): boolean {
  const t = sourceTruth(model, key);
  if (t.state !== "current" || t.sourceUpdatedAtMs == null) return false;
  if (key === "pegSummary" || key === "stress") {
    const obs = coverage(model, key);
    return !!obs && obs.count > 0 && obs.share === 1;
  }
  return true;
}

/** Partial observations must stay distinguishable from complete coverage after rounding. */
function coveragePercent(share: number): number {
  return share === 1 ? 100 : Math.min(99.99, Number((share * 100).toFixed(2)));
}

/** Coverage text for captions: non-zero coverage that would round to 0% never reads as no coverage. */
export function coverageLabel(share: number): string {
  const pct = coveragePercent(share);
  return share > 0 && pct === 0 ? "<1%" : `${pct}%`;
}

export function readingSentence(model: HarbourModel | null, key: EndpointKey): string {
  // A confirmed depeg supports the observation sentence, even when a numeric deviation is unavailable for sound.
  const observed = coverage(model, key, true);
  const share = observed?.share;
  const truth = sourceTruth(model, key);
  const partial = !!observed?.count && share != null && share < 1;
  const pct = partial && share != null ? coveragePercent(share) : null;
  // A tiny positive coverage that rounds to 0% is disclosed as partial, never as zero coverage.
  const tiny = partial && share != null && share > 0 && pct === 0;
  const sentence = truthCopy({ kind: "reading", reading: READING_NAMES[key],
    truth: observed?.count === 0 && truth.state === "current" ? ABSENT : truth,
    ...(partial && !tiny && pct != null ? { coveragePct: pct } : {}),
  });
  const withCoverage = tiny ? `${READING_NAMES[key]}: partial. Observed across <1% of tracked supply. ${sentence}` : sentence;
  return observed?.count && share == null ? `${sentence} Supply coverage unavailable.` : withCoverage;
}

export function observedEmpty(model: HarbourModel | null, reading: "shoals" | "alerts"): string {
  const key = reading === "shoals" ? "pegSummary" : "stress";
  return sourceTruth(model, key).state === "current" && sourceTruth(model, "stablecoins").state === "current" && hasObservations(model, key)
    ? truthCopy({ kind: "observed-empty", reading }) : readingSentence(model, key);
}

export function qualificationCopy(model: HarbourModel | null): string {
  const psi = model?.readings.psi;
  return psi?.lit && psi.qualified && sourceTruth(model, "stability").state === "current"
    ? truthCopy({ kind: "psi-qualification", ...psi.inputDegradation }) : "";
}

export function modelPayloads(store: HarbourUIStore): Readonly<HarbourPayloads> | undefined {
  const services = store.ctx?.services;
  return services?.get("model-payloads") ?? services?.get("feed")?.payloads;
}

/** Older stores expose only the live feed. Withhold rows received after the installed model. */
export function installedData<K extends EndpointKey>(store: HarbourUIStore, model: HarbourModel | null, key: K) {
  const snap = modelPayloads(store)?.[key];
  return snap && model?.truth[key]?.receivedAtMs === snap.fetchedAtMs ? snap.data : undefined;
}

// Visible disclosures share one clock; no route/model rebuilds or timer when the last one closes.
let clockNow = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();
function subscribeClock(fn: () => void): () => void {
  listeners.add(fn);
  if (timer == null) {
    clockNow = Date.now();
    timer = setInterval(() => { clockNow = Date.now(); for (const listener of listeners) listener(); }, 60_000);
  }
  return () => { listeners.delete(fn); if (!listeners.size) { clearInterval(timer); timer = undefined; } };
}
/** Never report a clock older than the timestamp guard's own: a payload arriving between 60 s ticks must not look
 *  future-dated to report/digest reads (`truth.ts`), which flipped currentSource false for up to a minute. */
export const useReadingNow = (minMs = 0): number => {
  const tick = useSyncExternalStore(subscribeClock, () => clockNow, () => clockNow);
  return Math.max(tick, minMs);
};
