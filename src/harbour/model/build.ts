import { boatSupply, bySupply, reportedSupply, supplyTotal } from "./supply";
import { PSI_SWEEP_DURATION } from "@shared/lib/psi-colors";
import DEAD_STABLECOINS from "virtual:pharosville-cemetery";
import LISTING_POLICY from "virtual:pharosville-listing-policy";
import brandColors from "../../../data/brand-colors.json";
import { logosById } from "../../lib/logos";
import { fnv1a, hashColor, hullClassFor, pierIdFor, rigFor } from "./classify";
import { asDewsBand, flowsReading, isMaiden, psiReading, seaStateReading, stormCones, stormFlags, tideFactsReading, weatherReading, weekAgoGapShare, wrecks } from "./readings";
import { allTruth } from "./truth";
import {
  isCoreBoat,
  isTokenizedFund,
  type Boat,
  type BoatState,
  type BuildOptions,
  type ChainDominantCoin,
  type ChainHealthBand,
  type ChainHealthFactorsReading,
  type ChainRow,
  type CircuitStop,
  type CoinFlowSignal,
  type ConditionBand,
  type DewsDetail,
  type FlowGauge,
  type PsiArchiveDay,
  type PsiComponentsReading,
  type PsiContributor,
  type StabilityPayload,
  type StressPayload,
  type MintBurnPayload,
  type CoinRow,
  type FundMeta,
  type Harbour,
  type HarbourModel,
  type HarbourPayloads,
  type ReviewHoldEntry,
  type VariantSummary,
} from "./types";

/** At most this many pier stops per circuit (D10); the rest of the supply sails to the Far Ports. */
export const MAX_PIER_STOPS = 4;
/** A stop below this share is folded into the others. */
export const MIN_STOP_SHARE = 0.05;
/** Dock-time shares are quantized to this step so small supply drift does not re-plan the harbour. */
export const CIRCUIT_SHARE_STEP = 0.05;
export const DEFAULT_PIERED_CHAINS = 8;
export const FAR: string = "far";
export const RESERVE: string = "reserve";

const BRAND = brandColors as Record<string, string>;

const FUND_IDS = new Set(LISTING_POLICY.fundIds);
const REVIEW_HOLD_IDS = new Set(LISTING_POLICY.reviewHoldIds);
const VARIANT_IDS = new Set(LISTING_POLICY.variantIds);
const EXCLUDED_IDS = new Set(LISTING_POLICY.excludedIds);
const FROZEN_IDS = new Set(LISTING_POLICY.frozenIds);
const PARENT_OF_VARIANT = new Map<string, { parentId: string; meta: (typeof LISTING_POLICY.variantsByParent)[string][number] }>();
for (const [parentId, variants] of Object.entries(LISTING_POLICY.variantsByParent)) {
  for (const meta of variants) PARENT_OF_VARIANT.set(meta.id, { parentId, meta });
}

function sortedChainUsd(row: CoinRow): Array<[string, number]> {
  return Object.entries(row.chainCirculating ?? {})
    .map(([c, v]) => [c, num(v?.current) ?? 0] as [string, number])
    .filter(([, v]) => v > 0)
    .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
}

function brandColorOf(id: string): string {
  const brand = BRAND[id]?.split("|")[0];
  return brand && /^#[0-9a-f]{6}$/i.test(brand) ? brand.toLowerCase() : hashColor(id);
}

/** The secondary brand colour ("#primary|#secondary"), or null when the coin has a single hex or a hashed fallback. */
export function brandSecondaryOf(id: string): string | null {
  const parts = BRAND[id]?.split("|");
  const primary = parts?.[0], secondary = parts?.[1];
  if (!primary || !/^#[0-9a-f]{6}$/i.test(primary)) return null;
  return secondary && /^#[0-9a-f]{6}$/i.test(secondary) ? secondary.toLowerCase() : null;
}

// ------------------------------------------------------------------ pv5 explainers: sanitised, never defaulted

/** A finite sum: absurd but finite inputs may overflow, and Infinity would turn every share into NaN. */
const sumUsd = (values: Iterable<number>): number => { let t = 0; for (const v of values) t += v; return Math.min(Number.MAX_VALUE, t); };
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const rec = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const oneOf = <T extends string>(v: unknown, all: readonly T[]): T | null => (all.includes(v as T) ? (v as T) : null);
const HEALTH_BANDS: readonly ChainHealthBand[] = ["robust", "healthy", "mixed", "fragile", "concentrated"];
const PSI_BANDS = Object.keys(PSI_SWEEP_DURATION) as ConditionBand[];
const PSI_PARTS = ["severity", "breadth", "stressBreadth", "trend"] as const;

/** The PSI components, or null unless severity, breadth and trend are finite (stressBreadth may be unreported). */
export function psiComponentsOf(v: unknown): PsiComponentsReading | null {
  const c = rec(v);
  if (!c) return null;
  const out = Object.fromEntries(PSI_PARTS.map((k) => [k, num(c[k])])) as unknown as PsiComponentsReading;
  return out.severity == null || out.breadth == null || out.trend == null ? null : out;
}

function psiContributorsOf(v: unknown): PsiContributor[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((row) => {
    const r = rec(row), id = str(r?.id);
    return r && id ? [{ id, symbol: str(r.symbol) ?? id, bps: num(r.bps), mcapUsd: num(r.mcapUsd), ageDays: num(r.ageDays), factor: num(r.factor) }] : [];
  }).slice(0, 8);
}

/** The archival roll's days: finite scores on valid dates, oldest first; an unrecorded band stays null. */
export function psiArchiveOf(stability: StabilityPayload | null): PsiArchiveDay[] {
  return (stability?.history ?? []).flatMap((h) => {
    const date = num(h?.date), score = num(h?.score);
    return date != null && date > 0 && score != null
      ? [{ date, score, band: oneOf(h.band, PSI_BANDS), components: psiComponentsOf(h.components), methodologyVersion: str(h.methodologyVersion) }] : [];
  }).sort((a, b) => a.date - b.date).slice(-30);
}

function chainExplainers(row: ChainRow | undefined): { healthBand: ChainHealthBand | null; healthFactors: ChainHealthFactorsReading | null; dominantStablecoin: ChainDominantCoin | null } {
  const f = rec(row?.healthFactors), d = rec(row?.dominantStablecoin), id = str(d?.id);
  const factors = f && { concentration: num(f.concentration), quality: num(f.quality), pegStability: num(f.pegStability), backingDiversity: num(f.backingDiversity), chainEnvironment: num(f.chainEnvironment) };
  return {
    healthBand: oneOf(row?.healthBand, HEALTH_BANDS),
    healthFactors: factors && Object.values(factors).some((x) => x != null) ? factors : null,
    dominantStablecoin: d && id ? { id, symbol: str(d.symbol) ?? id, share: num(d.share) } : null,
  };
}

function dewsDetailOf(row: StressPayload["signals"][string] | undefined): DewsDetail | null {
  const sig = rec(row?.signals), amp = rec(row?.amplifiers);
  if (!sig && !amp) return null;
  const signals = Object.entries(sig ?? {}).flatMap(([key, v]) => {
    if (v === null) return [{ key, value: null, available: false }];
    const r = rec(v);
    return r ? [{ key, value: num(r.value), available: r.available === true && num(r.value) != null }] : [];
  });
  return { signals, amplifiers: amp ? { psi: num(amp.psi), contagion: num(amp.contagion) } : null };
}

function flowSignalOf(row: NonNullable<MintBurnPayload["coins"]>[number] | undefined): CoinFlowSignal | null {
  if (!row) return null;
  const cov = row.coverage;
  const val = row.valuation?.window24h;
  const complete24h = cov?.status === "full" && cov.isPartial === false && cov.has24hWindow === true
    && val?.completeness === "complete"
    && typeof row.netFlow24hUsd === "number" && Number.isFinite(row.netFlow24hUsd);
  if (!complete24h) return null;
  const out: CoinFlowSignal = {
    pressureShiftState: oneOf(row.pressureShiftState, ["improving", "stable", "worsening", "nr"] as const),
    netFlowDirection24h: oneOf(row.netFlowDirection24h, ["minting", "burning", "flat", "inactive"] as const),
    flowIntensity: num(row.flowIntensity),
  };
  return out.pressureShiftState || out.netFlowDirection24h || out.flowIntensity != null ? out : null;
}

export function flowGaugeOf(v: unknown): FlowGauge | null {
  const g = rec(v);
  if (!g) return null;
  return { score: num(g.score), band: str(g.band), flightToQuality: typeof g.flightToQuality === "boolean" ? g.flightToQuality : null,
    flightIntensity: num(g.flightIntensity), trackedCoins: num(g.trackedCoins), trackedMcapUsd: num(g.trackedMcapUsd) };
}

/** Largest-remainder quantization to `step`, every stop keeping at least one step (while there are steps enough). */
export function quantizeShares(shares: number[], step = CIRCUIT_SHARE_STEP): number[] {
  if (!shares.length) return [];
  const units = Math.round(1 / step), least = shares.length > units ? 0 : 1;
  const raw = shares.map((s) => s * units);
  const q = raw.map((r) => Math.max(least, Math.floor(r)));
  let left = units - q.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) q[order[k][1]]++;
  while (left < 0) { // too many minimum steps: take from the largest
    let mi = 0;
    for (let i = 1; i < q.length; i++) if (q[i] > q[mi]) mi = i;
    q[mi]--; left++;
  }
  return q.map((v) => v / units);
}

function circuitFor(chainUsd: Array<[string, number]>, supply: number, chains: readonly string[], piered: Set<string>): CircuitStop[] {
  const attributed = sumUsd(chainUsd.map(([, v]) => v));
  if (attributed <= 0) {
    const home = chains.find((c) => piered.has(c));
    return [{ chain: home ?? null, where: home ? pierIdFor(home) : FAR, share: 1, rawShare: 1 }];
  }
  const tot = Math.max(supply, attributed);
  const pierShares = chainUsd.filter(([c]) => piered.has(c)).map(([c, v]) => [c, v / tot, v] as const);
  // float dust must not fold a stop of exactly the minimum share
  const stops = (share: number) => share >= MIN_STOP_SHARE - 1e-12;
  const kept = pierShares.slice(0, MAX_PIER_STOPS).filter(([, s]) => stops(s));
  const far = (tot - sumUsd(kept.map(([, , v]) => v))) / tot;
  let cand: Array<[string | null, number]> = kept.map(([c, s]) => [c, s]);
  if (stops(far)) cand.push([null, far]);
  if (cand.length === 0) cand = pierShares.length ? [[pierShares[0][0], 1]] : [[null, 1]];
  const z = cand.reduce((a, [, s]) => a + s, 0);
  cand.sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
  const q = quantizeShares(cand.map(([, s]) => s / z));
  return cand.map(([c, s], i) => ({ chain: c, where: c ? pierIdFor(c) : FAR, share: q[i], rawShare: s / z }));
}

function fundMetaFor(a: CoinRow): FundMeta {
  const meta = LISTING_POLICY.funds[a.id];
  if (meta) {
    return {
      navToken: meta.navToken,
      pegCurrency: meta.pegCurrency,
      archetype: meta.archetype,
      backedIds: [...meta.backedIds],
      ...(meta.liveAdapterBackedIds ? { liveAdapterBackedIds: [...meta.liveAdapterBackedIds] } : {}),
    };
  }
  return {
    navToken: null,
    pegCurrency: a.pegType.replace(/^pegged/, "") || "USD",
    archetype: null,
    backedIds: [],
  };
}

/**
 * Payload → HarbourModel. Pure and deterministic in (payloads, nowMs, options).
 * Applies Policy 2.0 classification: core stablecoins trade in the harbour, tokenized funds anchor
 * in Reserve Anchorage outside core totals, and variants/review-hold/frozen/excluded rows stay off water.
 */
export function buildHarbourModel(payloads: HarbourPayloads, nowMs: number, options: BuildOptions = {}): HarbourModel {
  // Freshness is judged against wall time; nowMs is the simulation clock (equal in production, offset by dev pins).
  const truth = allTruth(payloads, options.truthNowMs ?? nowMs);
  const coins = payloads.stablecoins?.data?.peggedAssets ?? [];
  const peg = payloads.pegSummary?.data ?? null;
  const stress = payloads.stress?.data ?? null;
  const grades = payloads.safetyGrades?.data ?? null;
  const chainsPayload = payloads.chains?.data ?? null;
  const dead = options.dead ?? DEAD_STABLECOINS;
  const deadIds = new Set(dead.map((d) => d.id));

  const pegById = new Map((peg?.coins ?? []).map((c) => [c.id, c]));
  const flowById = new Map((payloads.mintBurn?.data?.coins ?? []).map((c) => [c.stablecoinId, c]));
  const gradeById = new Map((grades?.grades ?? []).map((g) => [g.id, g]));

  const coreRows: CoinRow[] = [];
  const fundRows: CoinRow[] = [];
  const variantsMap = new Map<string, VariantSummary[]>();
  const reviewHold: ReviewHoldEntry[] = [];
  let excludedCount = 0;

  const seen = new Set<string>();
  for (const a of coins) {
    // one boat per coin (the feed already rejects a register that repeats one)
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    if (EXCLUDED_IDS.has(a.id) || /^\d+$/.test(a.id)) {
      excludedCount++;
      continue;
    }
    if (a.frozen === true || FROZEN_IDS.has(a.id)) {
      excludedCount++;
      continue;
    }
    if (deadIds.has(a.id)) {
      coreRows.push(a);
      continue;
    }
    if (VARIANT_IDS.has(a.id)) {
      excludedCount++;
      const info = PARENT_OF_VARIANT.get(a.id);
      if (info) {
        const list = variantsMap.get(info.parentId) ?? [];
        list.push({
          id: info.meta.id,
          symbol: info.meta.symbol,
          name: info.meta.name,
          kind: info.meta.kind,
          ...reportedSupply(a),
        });
        variantsMap.set(info.parentId, list);
      }
      continue;
    }
    if (REVIEW_HOLD_IDS.has(a.id)) {
      excludedCount++;
      reviewHold.push({
        id: a.id,
        symbol: a.symbol,
        name: a.name,
        ...reportedSupply(a),
      });
      continue;
    }
    const gradeRow = gradeById.get(a.id);
    if (FUND_IDS.has(a.id) || str(gradeRow?.notRatedReason)?.startsWith("tokenized-fund")) {
      fundRows.push(a);
      continue;
    }
    coreRows.push(a);
  }

  // Deterministic ordering for variantsByParent and reviewHold (supply desc, tie-break id asc)
  const bySupplyDesc = <T extends { id: string; supply: number | null }>(x: T, y: T) =>
    bySupply(x, y) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
  const variantsByParent: Record<string, VariantSummary[]> = {};
  for (const parentId of [...variantsMap.keys()].sort()) {
    variantsByParent[parentId] = variantsMap.get(parentId)!.sort(bySupplyDesc);
  }
  reviewHold.sort(bySupplyDesc);

  // Chain totals strictly from live core stablecoins, so circuits, harbours and /api/chains reconcile (a wreck trades nowhere)
  const chainTot = new Map<string, number>();
  for (const a of coreRows) {
    if (deadIds.has(a.id)) continue;
    for (const [c, usd] of sortedChainUsd(a)) chainTot.set(c, sumUsd([chainTot.get(c) ?? 0, usd]));
  }
  const byChainSupply = [...chainTot.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const pieredList = options.pieredChains ?? byChainSupply.slice(0, DEFAULT_PIERED_CHAINS).map(([c]) => c);
  const piered = new Set(pieredList);

  const coinsCurrent = truth.stablecoins.state === "current";
  const gapShare = weekAgoGapShare(coreRows.filter((a) => !deadIds.has(a.id)));

  // Missing totals get a skiff for layout only. Reported chain holdings still drive its circuit.
  const coreBoats: Boat[] = coreRows.map((a) => {
    const amounts = boatSupply(a);
    const chainUsd = sortedChainUsd(a);
    const attributed = sumUsd(chainUsd.map(([, v]) => v));
    const circuit = circuitFor(chainUsd, amounts.supply ?? attributed, a.chains ?? [], piered);
    const p = pegById.get(a.id);
    const sig = stress?.signals?.[a.id];
    const gradeRow = gradeById.get(a.id);
    const activeDepeg = p?.activeDepeg === true;
    const state: BoatState = deadIds.has(a.id) ? "wrecked" : activeDepeg ? "shoals" : circuit.length === 1 ? "moored" : "circuit";
    return {
      id: a.id,
      symbol: a.symbol,
      name: a.name,
      ...amounts,
      hullClass: amounts.supply == null ? "skiff" : hullClassFor(amounts.supply),
      rig: rigFor(a.pegType),
      pegType: a.pegType,
      brandColor: brandColorOf(a.id),
      brandSecondary: brandSecondaryOf(a.id),
      logo: logosById[a.id] ?? null,
      chainShares: chainUsd.map(([chain, usd]) => ({ chain, usd, share: attributed > 0 ? usd / attributed : 0 })),
      circuit,
      home: circuit.reduce((best, s) => (s.share > best.share ? s : best), circuit[0]).where,
      pegDeviationBps: p && typeof p.currentDeviationBps === "number" && Number.isFinite(p.currentDeviationBps) ? p.currentDeviationBps : null,
      activeDepeg,
      nullPeg: !p || typeof p.currentDeviationBps !== "number" || !Number.isFinite(p.currentDeviationBps),
      dews: asDewsBand(sig?.band),
      dewsScore: num(sig?.score),
      grade: gradeRow?.grade ?? null,
      ratingStatus: str(gradeRow?.ratingStatus),
      gradeReason: str(gradeRow?.notRatedReason),
      listingClass: "core-stablecoin",
      fundMeta: null,
      state,
      maiden: state !== "wrecked" && isMaiden(a, coinsCurrent, gapShare),
      stormSignal: null,
      dewsDetail: dewsDetailOf(sig ?? undefined),
      flowSignal: flowSignalOf(flowById.get(a.id)),
    };
  });

  const reserveBoats: Boat[] = fundRows.map((a) => {
    const amounts = boatSupply(a);
    const chainUsd = sortedChainUsd(a);
    const attributed = sumUsd(chainUsd.map(([, v]) => v));
    const gradeRow = gradeById.get(a.id);
    // Reserve Anchorage slots are authored to the `large` (18 m) envelope; cap $10B+ funds at `large` so adjacent hulls never collide.
    const rawCls = amounts.supply == null ? "skiff" : hullClassFor(amounts.supply);
    const hullClass = rawCls === "flagship" ? "large" : rawCls;
    return {
      id: a.id,
      symbol: a.symbol,
      name: a.name,
      ...amounts,
      hullClass,
      rig: rigFor(a.pegType),
      pegType: a.pegType,
      brandColor: brandColorOf(a.id),
      brandSecondary: brandSecondaryOf(a.id),
      logo: logosById[a.id] ?? null,
      chainShares: chainUsd.map(([chain, usd]) => ({ chain, usd, share: attributed > 0 ? usd / attributed : 0 })),
      circuit: [{ chain: null, where: RESERVE, share: 1, rawShare: 1 }],
      home: RESERVE,
      pegDeviationBps: null,
      activeDepeg: false,
      nullPeg: true,
      dews: null,
      dewsScore: null,
      grade: gradeRow?.grade ?? "NR",
      ratingStatus: str(gradeRow?.ratingStatus) ?? "not-rated",
      gradeReason: str(gradeRow?.notRatedReason) ?? "tokenized-fund-not-graded",
      listingClass: "tokenized-fund",
      fundMeta: fundMetaFor(a),
      state: "reserve",
      maiden: false,
      stormSignal: null,
    };
  });

  const boats: Boat[] = [...coreBoats, ...reserveBoats];
  boats.sort(bySupplyDesc);

  const grand = sumUsd(byChainSupply.map(([, v]) => v));
  const visitors = new Map<string, number>();
  for (const b of coreBoats) if (b.state !== "wrecked") for (const s of b.circuit) if (s.chain) visitors.set(s.chain, (visitors.get(s.chain) ?? 0) + 1);
  const chainRows = new Map((chainsPayload?.chains ?? []).map((c) => [c.name, c]));
  const harbours: Harbour[] = byChainSupply.map(([chain, usd]) => {
    const row = chainRows.get(chain);
    return {
      chain,
      where: piered.has(chain) ? pierIdFor(chain) : FAR,
      piered: piered.has(chain),
      supplyUsd: usd,
      share: grand > 0 ? usd / grand : 0,
      visitors: visitors.get(chain) ?? 0,
      chainsTotalUsd: num(row?.totalUsd),
      healthScore: num(row?.healthScore),
      ...chainExplainers(row),
    };
  });

  const liveCore = boats.filter((b) => isCoreBoat(b) && b.state !== "wrecked");
  const liveCoreIds = new Set(liveCore.map((b) => b.id));
  const flags = stormFlags(liveCore, truth.stress);
  const flagById = new Map(flags.map((f) => [f.id, f.shape]));
  for (const b of boats) b.stormSignal = isCoreBoat(b) ? (flagById.get(b.id) ?? null) : null;
  const planKey = planKeyOf(boats);
  return {
    builtAtMs: nowMs,
    planKey,
    boats,
    harbours,
    readings: {
      psi: { ...psiReading(payloads.stability?.data ?? null, truth.stability),
        components: psiComponentsOf(payloads.stability?.data?.current?.components), contributors: psiContributorsOf(payloads.stability?.data?.current?.contributors),
        methodologyVersion: str(payloads.stability?.data?.current?.methodologyVersion) ?? str(payloads.stability?.data?.methodology?.version) },
      tide: tideFactsReading(chainsPayload, truth.chains),
      chainRows: (chainsPayload?.chains ?? []).map((c) => ({ id: c.id ?? undefined, name: c.name ?? undefined, change7dPct: num(c.change7dPct), healthScore: num(c.healthScore) })),
      seaState: seaStateReading(liveCore, peg != null, truth.pegSummary),
      weather: weatherReading(liveCore, stress != null, truth.stress),
      flows: { ...flowsReading(payloads.mintBurn?.data ?? null, truth.mintBurn, liveCoreIds), gauge: flowGaugeOf(payloads.mintBurn?.data?.gauge) },
      stormCones: stormCones(liveCore, stress != null),
      stormFlags: flags,
      shoals: liveCore.filter((b) => b.activeDepeg).map((b) => ({ id: b.id, bps: b.pegDeviationBps, supply: b.supply })),
      wrecks: wrecks(dead),
      psiArchive: psiArchiveOf(payloads.stability?.data ?? null),
    },
    truth,
    payloadCount: boats.length,
    supplyTotal: payloads.stablecoins?.data ? supplyTotal(liveCore) : null,
    coreCount: liveCore.length,
    reserveCount: reserveBoats.length,
    reserveSupplyTotal: payloads.stablecoins?.data ? supplyTotal(reserveBoats) : null,
    variantsByParent,
    reviewHold,
    excludedCount,
    hasFleet: payloads.stablecoins?.data != null,
  };
}

/**
 * Everything that shapes the sailing plan: ids, hull classes, rig families, quantized circuits and whether a
 * hull is wrecked or in Reserve Anchorage. Peg state is deliberately absent: a boat on the Shoals keeps its reservations.
 */
function planKeyOf(boats: Boat[]): string {
  const parts: string[] = [];
  for (const b of boats) {
    const flag = b.state === "wrecked" ? "w" : isTokenizedFund(b) ? "r" : "";
    parts.push(`${b.id}:${b.hullClass}:${b.rig}:${flag}:${b.circuit.map((s) => `${s.where}=${Math.round(s.share * 100)}`).join(",")}`);
  }
  const s = parts.join("|");
  return `${boats.length}-${fnv1a(s).toString(16)}-${fnv1a("#" + s).toString(16)}`;
}
