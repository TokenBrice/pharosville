import { completeSupply, sameBuckets } from "./supply";
import { PSI_SWEEP_DURATION } from "@shared/lib/psi-colors";
import { hourlyObservations, validObservationDate } from "@shared/lib/dated-observations";
import type { DeadStablecoin } from "@shared/types/market";
import type { CemeteryScenery } from "./static-data";
import { causeFamily } from "./cemetery-classify";
import {
  isTokenizedFund,
  type Boat,
  type ChainsPayload,
  type ConditionBand,
  type DewsBand,
  type EndpointTruth,
  type FlowsReading,
  type HarbourReadings,
  type MintBurnPayload,
  type CoinRow,
  type PsiReading,
  type SeaStateReading,
  type StabilityPayload,
  type StormFlag,
  type StormSignalShape,
  type TideFactsReading,
  type WeatherReading,
} from "./types";

/*
 * The sea state's peg coverage, declared here (module augmentation) rather than in types.ts, which is a transitive
 * source of the versioned sim seeds (data/sim-seeds.json `algorithms`): a type-only field must not invalidate them.
 * Fold into types.ts at the next seed-digest republish.
 */
declare module "./types" {
  interface SeaStateReading {
    /** Share of live-core supply with a peg observation or a confirmed depeg (1 = full coverage); absent when unknown. */
    coverage?: number;
    /** Share of live-core supply with neither a peg observation nor a confirmed depeg (1 − coverage). */
    unobservedShare?: number;
    /** Confirmed off-peg share (every unobserved coin on peg); equals offPegShare. */
    minOffPegShare?: number;
    /** Confirmed plus unobserved share (every unobserved coin off peg). */
    maxOffPegShare?: number;
    /** [minOffPegShare, maxOffPegShare] spans a sea-state threshold: `step` is withheld (null), never calm. */
    uncertain?: boolean;
  }
}

const PSI_BANDS = new Set<string>(Object.keys(PSI_SWEEP_DURATION));
export const DEWS_LEVEL: Record<DewsBand, number> = { CALM: 0, WATCH: 1, ALERT: 2, WARNING: 3, DANGER: 4 };
const DEWS_BY_LEVEL: DewsBand[] = ["CALM", "WATCH", "ALERT", "WARNING", "DANGER"];

export function asDewsBand(band: string | null | undefined): DewsBand | null {
  return band != null && band in DEWS_LEVEL ? (band as DewsBand) : null;
}

/** PSI → the Pharos. Unknown band = unlit lantern (never BEDROCK). */
export function psiReading(stability: StabilityPayload | null, truth: EndpointTruth): PsiReading {
  const cur = stability?.current ?? null;
  const band = cur && PSI_BANDS.has(cur.band) ? (cur.band as ConditionBand) : null;
  const score = cur && Number.isFinite(cur.score) ? cur.score : null;
  const lit = band != null && score != null && truth.state === "current";
  return {
    lit,
    score,
    computedAt: validObservationDate(cur?.computedAt) ? cur.computedAt : null,
    band,
    avg24h: cur?.avg24h ?? null,
    sweepSec: lit && band ? PSI_SWEEP_DURATION[band] : null,
    reach: lit && score != null ? Math.min(1, Math.max(0, score / 100)) : null,
    lamp: !lit || !band ? null : band === "BEDROCK" || band === "STEADY" ? "white"
      : band === "TREMOR" || band === "FRACTURE" ? "amber" : "red",
    stale: truth.state === "stale",
    qualified: lit && psiQualified(cur?.inputDegradation),
    inputDegradation: { dewsUnavailable: cur?.inputDegradation?.dewsUnavailable === true,
      depegEventsUnavailable: cur?.inputDegradation?.depegEventsUnavailable === true },
  };
}

/** DA-09: the PSI was computed without its early-warning inputs (DEWS or depeg events unavailable). */
export function psiQualified(d: { dewsUnavailable?: boolean; depegEventsUnavailable?: boolean } | null | undefined): boolean {
  return d?.dewsUnavailable === true || d?.depegEventsUnavailable === true;
}

/** The declared sea-state step of a supply-weighted off-peg share (thresholds 0.5 %, 2 %, 10 %). */
export function seaStep(share: number): 0 | 1 | 2 | 3 {
  return share < 0.005 ? 0 : share < 0.02 ? 1 : share < 0.1 ? 2 : 3;
}

/**
 * Sea state: supply-weighted share off peg, in 4 declared steps. Live-core supply falls in three buckets: confirmed
 * off peg (activeDepeg), observed on peg (a peg reading, no depeg) and unobserved (no peg reading). Unobserved supply
 * could sit on either side, so the share is the interval [confirmed, confirmed + unobserved]: the step is kept only
 * when both ends land in the same step, and withheld (null, `uncertain`) otherwise — missing evidence is never calm.
 */
export function seaStateReading(boats: Boat[], pegAvailable: boolean, truth: EndpointTruth): SeaStateReading {
  const stale = truth.state === "stale";
  const unknown: SeaStateReading = { offPegShare: null, step: null, stale };
  if (!pegAvailable) return unknown;
  let tot = 0, off = 0, unobserved = 0;
  for (const b of boats) {
    if (b.state === "wrecked" || isTokenizedFund(b)) continue;
    if (b.supply == null) return unknown;
    tot += b.supply;
    if (b.activeDepeg) off += b.supply;
    else if (b.nullPeg) unobserved += b.supply;
  }
  if (tot <= 0 || !Number.isFinite(tot)) return unknown;
  const min = off / tot, max = (off + unobserved) / tot, minStep = seaStep(min);
  const bounds = { coverage: (tot - unobserved) / tot, unobservedShare: unobserved / tot, minOffPegShare: min, maxOffPegShare: max };
  const uncertain = unobserved > 0 && minStep !== seaStep(max);
  return { offPegShare: min, step: uncertain ? null : minStep, stale, ...bounds, uncertain };
}

/** The one law of a continuous DEWS level 0..4: cloud cover and mean wind (0..1). Writes `out` when given one (no allocation). */
export function weatherForLevel(level: number, out: { cloud: number; wind: number } = { cloud: 0, wind: 0 }): { cloud: number; wind: number } {
  out.cloud = Math.min(1, 0.15 + level * 0.22);
  out.wind = Math.min(1, 0.2 + level * 0.2);
  return out;
}

/** Weather: supply-weighted DEWS band over the supply that has a reading; withholds CALM when missing supply could lift the band. */
export function weatherReading(boats: Boat[], stressAvailable: boolean, truth: EndpointTruth): WeatherReading {
  const stale = truth.state === "stale";
  const unknown: WeatherReading = { level: null, band: null, cloudCover: null, wind: null, coverage: null, observedKey: null, stale };
  if (!stressAvailable) return unknown;
  let tot = 0, seen = 0, acc = 0;
  const ids: string[] = [];
  for (const b of boats) {
    if (b.state === "wrecked" || isTokenizedFund(b)) continue;
    if (b.supply == null) return unknown;
    tot += b.supply;
    if (b.dews == null) continue;
    seen += b.supply;
    acc += b.supply * DEWS_LEVEL[b.dews];
    ids.push(b.id);
  }
  if (!Number.isFinite(tot) || !Number.isFinite(acc)) return unknown;
  if (seen <= 0) return { ...unknown, coverage: tot > 0 ? 0 : null };
  ids.sort();
  let h = 2166136261;
  for (let i = 0; i < ids.length; i++) {
    const s = ids[i];
    for (let j = 0; j < s.length; j++) h = Math.imul(h ^ s.charCodeAt(j), 16777619);
    h = Math.imul(h ^ 124, 16777619);
  }
  const observedKey = `${ids.length}:${(h >>> 0).toString(16)}`;
  const level = acc / seen;
  const band = DEWS_BY_LEVEL[Math.min(4, Math.round(level))];
  const coverage = tot > 0 ? seen / tot : null;
  // Never claim CALM when unobserved supply could raise the supply-weighted band above CALM (weighted level >= 0.5).
  if (band === "CALM" && tot > 0 && seen < tot) {
    const maxLevel = (acc + (tot - seen) * 4) / tot;
    if (Math.round(maxLevel) > 0) return { ...unknown, coverage, observedKey };
  }
  const { cloud, wind } = weatherForLevel(level);
  return {
    level,
    band,
    cloudCover: cloud,
    wind,
    coverage,
    observedKey,
    stale,
  };
}

const frac = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Global supply change from /api/chains (fractions, as sent), for the tide gauge's panel and hover. */
export function tideFactsReading(chains: ChainsPayload | null, truth: EndpointTruth): TideFactsReading {
  const available = chains != null && truth.state !== "unavailable";
  return {
    change24h: available ? frac(chains?.globalChange24hPct) : null,
    change7d: available ? frac(chains?.globalChange7dPct) : null,
    change30d: available ? frac(chains?.globalChange30dPct) : null,
    available,
    stale: truth.state === "stale",
  };
}

export function flowsReading(mint: MintBurnPayload | null, truth: EndpointTruth, coreIds?: ReadonlySet<string>): FlowsReading {
  if (!mint) return { hourly: [], net24hUsd: null, scope: [], stale: truth.state === "stale", available: false };
  const hourly = hourlyObservations(mint.hourly)
    .map((h) => ({ hourTs: h.hourTs, netUsd: h.netFlowUsd, mintUsd: h.mintVolumeUsd, burnUsd: h.burnVolumeUsd, ...(h.valuation === undefined ? {} : { valuation: h.valuation }) }));
  let net: number | null = 0;
  for (const h of hourly) net = net == null || h.netUsd == null ? null : net + h.netUsd;
  const coins = mint.coins && coreIds ? mint.coins.filter((c) => coreIds.has(c.stablecoinId)) : mint.coins;
  return {
    hourly,
    ...(coins ? { coins } : {}),
    net24hUsd: hourly.length ? net : null,
    scope: mint.scope?.chainIds ?? [],
    stale: truth.state === "stale",
    available: hourly.length > 0,
  };
}

export function stormCones(boats: Boat[], stressAvailable: boolean): HarbourReadings["stormCones"] {
  if (!stressAvailable) return null;
  let n = 0;
  for (const b of boats) if (b.state !== "wrecked" && !isTokenizedFund(b) && b.dews != null && DEWS_LEVEL[b.dews] >= DEWS_LEVEL.ALERT) n++;
  return { count: n, shown: Math.min(5, n), extra: Math.max(0, n - 5) };
}

export function wrecks(dead: readonly (DeadStablecoin | CemeteryScenery)[]): HarbourReadings["wrecks"] {
  return [...dead]
    .sort((a, b) => (a.deathDate < b.deathDate ? -1 : a.deathDate > b.deathDate ? 1 : a.id < b.id ? -1 : 1))
    .map((d) => ({ id: d.id, name: d.name, symbol: d.symbol, cause: d.causeOfDeath, family: causeFamily(d), deathDate: d.deathDate, peakMcap: d.peakMcap ?? null }));
}

// ------------------------------------------------------------------ D-3 cues (PLAN §6)

/** DA-04: at most this many coins fly a masthead storm signal (the station's "up to five"). */
export const STORM_FLAGS_MAX = 5;
/** DA-04: the masthead shape per band, the Storm-signal Station's vocabulary. */
export const STORM_SIGNAL_SHAPE: Partial<Record<DewsBand, StormSignalShape>> = { ALERT: "cone", WARNING: "drum", DANGER: "cone+drum" };

/**
 * DA-04: live coins at DEWS ALERT or worse, worst score first (supply breaks ties), at most STORM_FLAGS_MAX, each
 * with its shape. Stale or unavailable stress → [] (the neutral pose: no signal, never a calm one claimed).
 */
export function stormFlags(boats: readonly Boat[], stress: EndpointTruth): StormFlag[] {
  if (stress.state !== "current") return [];
  const out: StormFlag[] = [];
  for (const b of boats) {
    if (b.state === "wrecked" || isTokenizedFund(b) || b.dews == null) continue;
    const shape = STORM_SIGNAL_SHAPE[b.dews];
    if (shape) out.push({ id: b.id, symbol: b.symbol, band: b.dews, score: b.dewsScore, shape });
  }
  const sup = new Map(boats.map((b) => [b.id, b.supply]));
  return out.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || (sup.get(b.id) ?? -1) - (sup.get(a.id) ?? -1) || (a.id < b.id ? -1 : 1)).slice(0, STORM_FLAGS_MAX);
}

/**
 * DA-07: above this share of coins without a week-ago supply, the gaps are the producer's, not a week of
 * launches, and no coin is called new. (Live 2026-10-24: 83 of 624 coins, PAXG among them, had no
 * `circulatingPrevWeek`, so the cue stays dark until the producer fills the bucket.)
 */
export const MAIDEN_MAX_GAP_SHARE = 0.02;

// A missing history window can indicate a new launch. A partially reported one cannot.
const noHistory = (current: CoinRow["circulating"], prior: CoinRow["circulatingPrevWeek"]) =>
  prior == null || !Object.keys(prior).length || (sameBuckets(current, prior) && completeSupply(prior) === 0);

/** No week-ago supply (absent or 0) while supply now is positive. */
export function lacksWeekAgo(row: Pick<CoinRow, "circulating" | "circulatingPrevWeek">): boolean {
  return (completeSupply(row.circulating) ?? 0) > 0 && noHistory(row.circulating, row.circulatingPrevWeek);
}

/** Share of coins with supply now that lack a week-ago supply (the producer-gap test). */
export function weekAgoGapShare(rows: ReadonlyArray<Pick<CoinRow, "circulating" | "circulatingPrevWeek">>): number {
  let n = 0, gap = 0;
  for (const r of rows) {
    if ((completeSupply(r.circulating) ?? 0) <= 0) continue;
    n++;
    if ((completeSupply(r.circulatingPrevWeek) ?? 0) <= 0) gap++;
  }
  return n > 0 ? gap / n : 0;
}

/**
 * DA-07 maiden voyage: `circulatingPrevWeek` absent/0 AND `circulatingPrevMonth` absent/0 (a coin with a
 * month-ago supply is not new this week) AND `circulating` > 0 AND /api/stablecoins current AND the feed-wide
 * gap share ≤ MAIDEN_MAX_GAP_SHARE.
 */
export function isMaiden(row: Pick<CoinRow, "circulating" | "circulatingPrevWeek" | "circulatingPrevMonth">, feedCurrent: boolean, gapShare: number): boolean {
  return feedCurrent && gapShare <= MAIDEN_MAX_GAP_SHARE && lacksWeekAgo(row) && noHistory(row.circulating, row.circulatingPrevMonth);
}
