import { useSyncExternalStore } from "react";
import { isTokenizedFund, type EndpointKey, type EndpointTruth, type HarbourModel, type HarbourPayloads } from "../model/types";
import { truthCopy, type ReadingName } from "./truth-copy";

export const READING_NAMES: Record<EndpointKey, ReadingName> = {
  stablecoins: "Supply", chains: "Chain comparisons", stability: "PSI", pegSummary: "Peg readings",
  stress: "Stress readings", safetyGrades: "Safety grades", mintBurn: "Flow readings",
};
const ABSENT: EndpointTruth = { state: "unavailable", reason: "no-observation", ageSec: null, serverStatus: null };

/** A peg or stress observation is still useful when its USD weight is unknown. */
function coverage(model: HarbourModel | null, key: EndpointKey) {
  if (!model || (key !== "pegSummary" && key !== "stress")) return null;
  let total = 0, observed = 0, count = 0, incomplete = false;
  for (const b of model.boats) {
    if (b.state === "wrecked" || isTokenizedFund(b)) continue;
    const seen = key === "pegSummary" ? b.pegDeviationBps != null && Number.isFinite(b.pegDeviationBps) : b.dews != null;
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

/** Partial observations must stay distinguishable from complete coverage after rounding. */
export function coveragePercent(share: number): number {
  return share === 1 ? 100 : Math.min(99.99, Number((share * 100).toFixed(2)));
}

export function readingSentence(model: HarbourModel | null, key: EndpointKey): string {
  const observed = coverage(model, key);
  const share = observed?.share;
  const truth = sourceTruth(model, key);
  const sentence = truthCopy({ kind: "reading", reading: READING_NAMES[key],
    truth: observed?.count === 0 && truth.state === "current" ? ABSENT : truth,
    ...(observed?.count && share != null && share < 1 ? { coveragePct: coveragePercent(share) } : {}),
  });
  return observed?.count && share == null ? `${sentence} Supply coverage unavailable.` : sentence;
}

export function observedEmpty(model: HarbourModel | null, reading: "shoals" | "alerts"): string {
  const key = reading === "shoals" ? "pegSummary" : "stress";
  return sourceTruth(model, key).state === "current" && sourceTruth(model, "stablecoins").state === "current" && hasObservations(model, key)
    ? truthCopy({ kind: "observed-empty", reading }) : readingSentence(model, key);
}

export function qualificationCopy(payloads: HarbourPayloads | undefined): string {
  return truthCopy({ kind: "psi-qualification", ...payloads?.stability?.data?.current?.inputDegradation });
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
export const useReadingNow = (): number => useSyncExternalStore(subscribeClock, () => clockNow, () => clockNow);
