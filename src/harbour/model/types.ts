/**
 * HarbourModel: the truth layer. Pure data, no renderer, no clock reads.
 * Built by buildHarbourModel(payloads, nowMs) from the seven same-origin endpoints.
 *
 * Inputs are typed as the narrow slices of the shared API types this layer reads, so the full
 * payloads are assignable and test fixtures stay small.
 */
import type { ApiMeta } from "@shared/types/api-meta";
import type { ChainsResponse, ChainSummary } from "@shared/types/chains";
import type { CauseFamily } from "./obituary";
import type { DeadStablecoin, PegSummaryCoin, StablecoinData, StressSignalEntry } from "@shared/types/market";
import type { MintBurnFlowsResponse } from "@shared/types/mint-burn";

/** Hourly valuation completeness, as the shared contract types it. */
type HourValuation = MintBurnFlowsResponse["hourly"][number]["valuation"];
import type { SafetyGradeEntry } from "@shared/types/safety-grades";
import type { StabilityIndexCurrent } from "@shared/types/stability";
import type { PharosVilleApiEndpointKey } from "@shared/types/pharosville-endpoint-keys";
import type { HullClass } from "../layout/types";

export type { HullClass };
export type EndpointKey = PharosVilleApiEndpointKey;

// ------------------------------------------------------------------ inputs

type SupplyBuckets = Record<string, number | null>;
export type CoinRow = Pick<StablecoinData, "id" | "name" | "symbol" | "pegType" | "chainCirculating" | "chains">
  & Partial<Pick<StablecoinData, "price">>
  & { frozen?: boolean; circulating: SupplyBuckets }
  & Partial<Record<"circulatingPrevDay" | "circulatingPrevWeek" | "circulatingPrevMonth", SupplyBuckets | null | undefined>>;
export interface StablecoinsPayload { peggedAssets: CoinRow[] }

/** pv5 explainers arrive loosely typed: the client guard does not check them, so build.ts sanitises every field. */
type Loose<T> = { [K in keyof T]?: T[K] | null | undefined };
export type ChainRow = Pick<ChainSummary, "id" | "name" | "totalUsd"> & Partial<Pick<ChainSummary, "dominanceShare" | "healthScore" | "change24hPct" | "change7dPct" | "change30dPct">>
  & { healthBand?: string | null; healthFactors?: Loose<ChainHealthFactorsReading> | null; dominantStablecoin?: Loose<ChainDominantCoin> | null };
export interface ChainsPayload extends Partial<Pick<ChainsResponse, "globalTotalUsd" | "unattributedTotalUsd" | "globalChange24hPct" | "globalChange7dPct" | "globalChange30dPct">> { chains: ChainRow[] }

export interface StabilityPayload {
  current: (Pick<StabilityIndexCurrent, "score" | "band"> & Partial<Pick<StabilityIndexCurrent, "avg24h" | "computedAt" | "methodologyVersion">> & {
    inputDegradation?: { dewsUnavailable?: boolean; depegEventsUnavailable?: boolean } | null;
    components?: Loose<PsiComponentsReading> | null;
    contributors?: Array<Loose<PsiContributor>> | null;
  }) | null;
  methodology?: { version?: string | null } | null;
  history?: Array<{ date: number; score: number; methodologyVersion?: string | null; band?: string | null; components?: Loose<PsiComponentsReading> | null }>;
}
export type PegCoinRow = Pick<PegSummaryCoin, "id" | "currentDeviationBps" | "activeDepeg"> & Partial<Pick<PegSummaryCoin, "pegScore" | "methodologyVersion">>;
export interface PegSummaryPayload { coins: PegCoinRow[]; methodology?: { version?: string | null; asOf?: number } | null }
export interface StressPayload {
  signals: Record<string, (Pick<StressSignalEntry, "score" | "band"> & {
    signals?: Record<string, { value?: number | null; available?: boolean } | null> | null;
    amplifiers?: Loose<DewsAmplifiers> | null;
  }) | null>;
  methodology?: { version?: string | null } | null;
  updatedAt?: number;
  coverageRatio?: number;
}
export interface SafetyGradesPayload {
  grades: Array<Pick<SafetyGradeEntry, "id" | "grade"> & { ratingStatus?: string | undefined; notRatedReason?: string | null | undefined }>;
  methodologyVersion?: string | null;
  updatedAt?: number;
}
export interface MintBurnPayload {
  gauge?: Loose<FlowGauge> | null;
  hourly: Array<Pick<MintBurnFlowsResponse["hourly"][number], "hourTs" | "netFlowUsd" | "mintVolumeUsd" | "burnVolumeUsd"> & { valuation?: HourValuation | undefined }>;
  coins?: Array<Pick<MintBurnFlowsResponse["coins"][number], "stablecoinId" | "mintVolume24hUsd" | "burnVolume24hUsd" | "netFlow24hUsd" | "netFlow7dUsd"> & {
    coverage?: Pick<NonNullable<MintBurnFlowsResponse["coins"][number]["coverage"]>, "status"> & Partial<Pick<NonNullable<MintBurnFlowsResponse["coins"][number]["coverage"]>, "has24hWindow" | "historyStartAt" | "isPartial">>;
    valuation?: { window24h: { completeness: "complete" | "partial" | "unknown"; mintCompleteness?: "complete" | "partial" | "unknown"; burnCompleteness?: "complete" | "partial" | "unknown" }; netFlow7d?: "complete" | "partial" | "unknown" };
    pressureShiftState?: string | null; netFlowDirection24h?: string | null; flowIntensity?: number | null;
  }>;
  scope?: { chainIds: string[]; label?: string } | undefined;
}

export interface PayloadByKey {
  stablecoins: StablecoinsPayload;
  chains: ChainsPayload;
  stability: StabilityPayload;
  pegSummary: PegSummaryPayload;
  stress: StressPayload;
  safetyGrades: SafetyGradesPayload;
  mintBurn: MintBurnPayload;
}

export type FeedFailureKind = "offline" | "timeout" | "http" | "invalid-payload" | "network";

/** One endpoint's last good payload plus the freshness evidence that came with it. */
export interface EndpointSnapshot<T> {
  data: T | null;
  /** Parsed _meta / X-Data-Age evidence at fetch time. */
  meta: ApiMeta | null;
  /** Wall-clock ms when `data` was received. */
  fetchedAtMs: number | null;
  /** Last fetch error (data may still hold an older good payload). */
  error?: string | null;
  staleFallback?: boolean;
  degradedTransport?: boolean;
  failureKind?: FeedFailureKind | null;
  failureStreak?: number;
  nextRetryAtMs?: number | null;
}

export type HarbourPayloads = { [K in EndpointKey]?: EndpointSnapshot<PayloadByKey[K]> };

export interface BuildOptions {
  /** Wall-clock time for freshness (defaults to the model clock; differs only under dev time pins). */
  truthNowMs?: number;
  /** Chains that own a pier, in layout order (layout.piers[].chain). Default: top 8 by supply. */
  pieredChains?: readonly string[];
  /** Optional full dead-coin override; default is the exact build-time cemetery scenery projection. */
  dead?: readonly DeadStablecoin[];
}

// ------------------------------------------------------------------ outputs

export type RigFamily = "usd" | "eur" | "gold" | "fiat" | "other";
export type BoatListingClass = "core-stablecoin" | "tokenized-fund";
export type BoatState = "circuit" | "moored" | "shoals" | "wrecked" | "reserve";
export type DewsBand = "CALM" | "WATCH" | "ALERT" | "WARNING" | "DANGER";
/** "far" = the Far Ports (chains without a pier + unattributed supply); "reserve" = Reserve Anchorage. */
export type Where = string;

export interface FundMeta {
  /** True for NAV-accreting shares, false for fixed-par ($1) shares, null when inferred from live grades without synced metadata. */
  navToken: boolean | null;
  pegCurrency: string;
  archetype: string | null;
  backedIds: string[];
  liveAdapterBackedIds?: string[];
}

export interface ReportedSupply {
  /** Complete reported USD value only. The hull's size is never a substitute. */
  supply: number | null;
  /** Some valid buckets, but no complete total. */
  partialSupply?: boolean;
}

export interface VariantSummary extends ReportedSupply {
  id: string;
  symbol: string;
  name: string;
  kind: string;
}

export interface ReviewHoldEntry extends ReportedSupply {
  id: string;
  symbol: string;
  name: string;
}

// ------------------------------------------------------------------ pv5 explainers (absent, never zero, when unsent)

export type ChainHealthBand = "robust" | "healthy" | "mixed" | "fragile" | "concentrated";
/** /api/chains health factors (0..100 each; quality is null when too little supply is graded). */
export interface ChainHealthFactorsReading { concentration: number | null; quality: number | null; pegStability: number | null; backingDiversity: number | null; chainEnvironment: number | null }
export interface ChainDominantCoin { id: string; symbol: string; share: number | null }
/** The PSI's four deductions (points off 100; trend may add back). A missing component stays null, never 0. */
export interface PsiComponentsReading { severity: number | null; breadth: number | null; stressBreadth: number | null; trend: number | null }
/** One of the PSI's largest contributors (≤ 8 on the wire). */
export interface PsiContributor { id: string; symbol: string; bps: number | null; mcapUsd: number | null; ageDays: number | null; factor: number | null }
/** One dated PSI observation for the archival roll (UTC epoch seconds). `band` null = not recorded. */
export interface PsiArchiveDay { date: number; score: number; band: ConditionBand | null; components: PsiComponentsReading | null; methodologyVersion: string | null }
export interface DewsAmplifiers { psi: number | null; contagion: number | null }
/** pv5 DEWS detail, sent only for WATCH-and-worse coins. */
export interface DewsDetail { signals: Array<{ key: string; value: number | null; available: boolean }>; amplifiers: DewsAmplifiers | null }
export type PressureShift = "improving" | "stable" | "worsening" | "nr";
export type NetFlowDirection = "minting" | "burning" | "flat" | "inactive";
export interface CoinFlowSignal { pressureShiftState: PressureShift | null; netFlowDirection24h: NetFlowDirection | null; flowIntensity: number | null }
/** The mint/burn gauge, including the flight-to-quality flag (null = not reported). */
export interface FlowGauge { score: number | null; band: string | null; flightToQuality: boolean | null; flightIntensity: number | null; trackedCoins: number | null; trackedMcapUsd: number | null }

export const isTokenizedFund = (b: { listingClass?: BoatListingClass | undefined; state?: BoatState | undefined } | null | undefined): boolean =>
  b?.listingClass === "tokenized-fund" || b?.state === "reserve";

export const isCoreBoat = (b: { listingClass?: BoatListingClass | undefined; state?: BoatState | undefined } | null | undefined): boolean =>
  !!b && !isTokenizedFund(b);

export interface CircuitStop {
  /** Pier chain name, or null for the Far Ports. */
  chain: string | null;
  where: Where;
  /** Dock-time share (quantized to CIRCUIT_SHARE_STEP, sums to 1). */
  share: number;
  /** Normalized route weight before rounding, after omitting small stops. */
  rawShare: number;
}

export interface Boat extends ReportedSupply {
  id: string;
  symbol: string;
  name: string;
  /** Matched, complete comparison amounts from the same payload as this boat. */
  supplyPrevDay?: number | null;
  supplyPrevWeek?: number | null;
  supplyPrevMonth?: number | null;
  hullClass: HullClass;
  rig: RigFamily;
  pegType: string;
  brandColor: string;
  /** The secondary brand colour (data/brand-colors.json "#primary|#secondary"), or null (single hex / hashed fallback). */
  brandSecondary?: string | null;
  logo: string | null;
  /** Chain supply shares (chain name → share of the boat's chain-attributed supply), descending. */
  chainShares: Array<{ chain: string; share: number; usd: number }>;
  /** Circuit stops by weight. The simulator chooses sailing order. A single stop = moored at home. */
  circuit: CircuitStop[];
  home: Where;
  pegDeviationBps: number | null;
  activeDepeg: boolean;
  /** No peg reading (null deviation or not tracked): unlit stern lamp. */
  nullPeg: boolean;
  dews: DewsBand | null;
  dewsScore: number | null;
  grade: string | null;
  /** Safety-grade status (e.g. "not-rated") and machine reason (e.g. "tokenized-fund-not-graded"). */
  ratingStatus?: string | null;
  gradeReason?: string | null;
  /** Policy 2.0 listing class on water: "core-stablecoin" (default) or "tokenized-fund" (Reserve Anchorage). */
  listingClass?: BoatListingClass;
  /** Tokenized-fund metadata (NAV basis, archetype, backed core stablecoin IDs); absent on core stablecoins. */
  fundMeta?: FundMeta | null;
  state: BoatState;
  /**
   * DA-07 maiden voyage: new to the register this week (model/readings.ts isMaiden). False when the feed is not
   * current or too many coins lack a week-ago supply (a producer gap, not a week of launches).
   */
  maiden: boolean;
  /** DA-04: the storm signal at her masthead (one of the ≤ 5 worst DEWS ALERT+ coins), or null. */
  stormSignal: StormSignalShape | null;
  /** pv5: DEWS sub-signals + amplifiers (WATCH and worse only), as last received; the panel gates on current stress. */
  dewsDetail?: DewsDetail | null;
  /** pv5: per-coin pressure shift / 24 h direction, as last received; the panel gates on current mint/burn. */
  flowSignal?: CoinFlowSignal | null;
}

/** DA-04 masthead shape, in the Storm-signal Station's vocabulary: ALERT cone, WARNING drum, DANGER cone + drum. */
export type StormSignalShape = "cone" | "drum" | "cone+drum";
export interface StormFlag { id: string; symbol: string; band: DewsBand; score: number | null; shape: StormSignalShape }

export interface Harbour {
  chain: string;
  where: Where;
  piered: boolean;
  supplyUsd: number;
  share: number;
  /** Boats that dock here (any circuit stop or home). */
  visitors: number;
  /** /api/chains totalUsd when present. */
  chainsTotalUsd: number | null;
  healthScore: number | null;
  /** pv5 /api/chains explainers; null when not sent. */
  healthBand?: ChainHealthBand | null;
  healthFactors?: ChainHealthFactorsReading | null;
  dominantStablecoin?: ChainDominantCoin | null;
}

export type Freshness = "current" | "stale" | "unknown" | "unavailable";
export interface EndpointTruth {
  state: Freshness;
  ageSec: number | null;
  sourceUpdatedAtMs?: number | null;
  receivedAtMs?: number | null;
  reason?: "stale-fallback" | "source-stale" | "unverified-source" | "no-observation" | null;
  /** Server-reported status at fetch time. */
  serverStatus: ApiMeta["status"] | null;
}

export type ConditionBand = "BEDROCK" | "STEADY" | "TREMOR" | "FRACTURE" | "CRISIS" | "MELTDOWN";

export interface PsiReading {
  /** False when there is no reading: unlit lantern, never a calm default. */
  lit: boolean;
  score: number | null;
  /** Validated computation time (UTC epoch seconds) from the same installed score snapshot. */
  computedAt?: number | null;
  band: ConditionBand | null;
  avg24h: number | null;
  /** Seconds per beam revolution (PSI_SWEEP_DURATION); null when unlit. */
  sweepSec: number | null;
  lamp: "white" | "amber" | "red" | null;
  stale: boolean;
  /**
   * Lit, but computed without early-warning inputs (`current.inputDegradation.dewsUnavailable` or
   * `.depegEventsUnavailable` true): the horn shutter narrows the beam; the Pharos panel says so.
   */
  qualified: boolean;
  /** Qualification evidence travels with the installed score, even while a newer feed is preparing. */
  inputDegradation?: Readonly<{ dewsUnavailable: boolean; depegEventsUnavailable: boolean }>;
  /** pv5: the score's four components from the same snapshot (null when not sent or not all finite). */
  components?: PsiComponentsReading | null;
  /** pv5: the largest contributors, largest |factor| first ([] when not sent). */
  contributors?: PsiContributor[];
  /** Methodology version from the same installed stability snapshot (used by the Tide-Stone). */
  methodologyVersion?: string | null;
}

export interface SeaStateReading {
  /** Supply-weighted share of boats with activeDepeg; null when unknown. */
  offPegShare: number | null;
  /** 0 calm (<0.5 %), 1 (0.5–2 %), 2 (2–10 %), 3 (>10 %); null when unknown. */
  step: 0 | 1 | 2 | 3 | null;
  stale: boolean;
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

export interface WeatherReading {
  /** Supply-weighted DEWS level 0 (CALM) … 4 (DANGER) over covered supply; null when unknown or withheld. */
  level: number | null;
  band: DewsBand | null;
  cloudCover: number | null;
  wind: number | null;
  /** Share of supply with a DEWS reading. */
  coverage: number | null;
  /** Deterministic fingerprint of observed DEWS coin IDs; a membership change rebaselines events and recovery. */
  observedKey?: string | null;
  stale: boolean;
}

export interface FlowsReading {
  /** 24 hourly bars, oldest first; netUsd null = partial valuation (drawn as a gap, not zero). */
  hourly: Array<{ hourTs: number; netUsd: number | null; mintUsd: number; burnUsd: number; valuation?: HourValuation | undefined }>;
  coins?: MintBurnPayload["coins"];
  net24hUsd: number | null;
  /** pv5: the gauge (flight to quality), null when not sent. */
  gauge?: FlowGauge | null;
  scope: string[];
  stale: boolean;
  available: boolean;
}

/**
 * The tide gauge's DOM twin: /api/chains global supply change. All three are FRACTIONS (0.004 = +0.4 %)
 * despite the "Pct" in the field names; null when absent or not finite. The gauge stands at the 7 d figure.
 */
export interface TideFactsReading {
  change24h: number | null;
  change7d: number | null;
  change30d: number | null;
  available: boolean;
  stale: boolean;
}

export interface HarbourReadings {
  psi: PsiReading;
  tide: TideFactsReading;
  /** Per-chain snapshot rows from the same installed /api/chains payload as `truth.chains` (used by outer Nilometers). */
  chainRows?: ReadonlyArray<{ id?: string | undefined; name?: string | undefined; change7dPct?: number | null | undefined; healthScore?: number | null | undefined }>;
  seaState: SeaStateReading;
  weather: WeatherReading;
  flows: FlowsReading;
  /** DA-04: the coins flying a storm signal at the masthead, worst first, ≤ STORM_FLAGS_MAX; [] when stress is not current. */
  stormFlags: StormFlag[];
  /** Storm cones hoisted: one per ALERT+ coin, max 5; `extra` is the "+N". null = unknown. */
  stormCones: { count: number; shown: number; extra: number } | null;
  shoals: Array<{ id: string; bps: number | null; supply: number | null }>;
  /** pv5: the dated PSI observations (≤ 30, oldest first) for the archival roll; [] when none. Archive, never live. */
  psiArchive?: PsiArchiveDay[];
  /** The dead, oldest first. `family`: the cause family (model/obituary.ts) that picks the wreck's form. */
  wrecks: Array<{ id: string; name: string; symbol: string; cause: string; family: CauseFamily; deathDate: string; peakMcap: number | null }>;
}

export interface HarbourModel {
  builtAtMs: number;
  /** Stable key of the inputs that shape the sailing plan; equal keys → identical plan. */
  planKey: string;
  boats: Boat[];
  harbours: Harbour[];
  readings: HarbourReadings;
  truth: Record<EndpointKey, EndpointTruth>;
  /** On-water vessels count (`boats.length === payloadCount`; `peggedAssets.length === boats.length + excludedCount`). */
  payloadCount: number;
  /** Total of live core stablecoins only. Null when the register or any constituent supply is unavailable. */
  supplyTotal: number | null;
  /** Count of live (non-wrecked) core stablecoin vessels on the register (excludes tokenized funds and wrecks). */
  coreCount?: number;
  /** Count of active tokenized-fund vessels anchored in Reserve Anchorage (outside core totals). */
  reserveCount?: number;
  /** Combined AUM of active tokenized funds, null if incomplete. Outside supplyTotal. */
  reserveSupplyTotal?: number | null;
  /** Live tracked stablecoin-variant children grouped by parent core stablecoin ID (excluded from boats and supplyTotal). */
  variantsByParent?: Record<string, VariantSummary[]>;
  /** Active review-hold entries (excluded from core totals and trading fleet). */
  reviewHold?: ReviewHoldEntry[];
  /** Number of upstream /api/stablecoins rows omitted from on-water vessels (variants, review-hold, frozen, excluded, untracked numeric IDs). */
  excludedCount?: number;
  /** stablecoins endpoint usable (data present) — false means AWAITING DATA, empty harbour. */
  hasFleet: boolean;
}
