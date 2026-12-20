import { z } from "zod";
import type { PharosVilleApiEndpointKey } from "./pharosville-endpoint-keys";
import { ChainSummarySchema } from "./chains";
import { PegSummaryCoinSchema, StressSignalEntrySchema } from "./market";
import { SafetyGradeEntrySchema } from "./safety-grades";
import { StabilityIndexCurrentSchema, StabilityIndexHistoryPointSchema } from "./stability";

export { PHAROSVILLE_API_ENDPOINT_KEYS } from "./pharosville-endpoint-keys";
export type { PharosVilleApiEndpointKey } from "./pharosville-endpoint-keys";

/** Standalone route contract, deliberately separate from full upstream schemas. */
export const PHAROSVILLE_API_CONTRACT_VERSION = 5;
const buckets = z.record(z.string(), z.number().nullable());
const meta = { _meta: z.unknown().optional() };
const version = z.string().nullable().optional();
const methodology = z.object({ version }).nullish();
const completeness = z.enum(["complete", "partial", "unknown"]);
const nullableNumber = z.number().finite().nullable();
/** pv5: every newly retained explainer field is optional, so pv4-shaped bodies and fixtures still parse unchanged. */
const optNumber = nullableNumber.optional();
const psiComponents = z.object({ severity: optNumber, breadth: optNumber, stressBreadth: optNumber, trend: optNumber });
/** At most this many PSI contributors cross the wire (largest |factor| first). */
export const PSI_CONTRIBUTORS_MAX = 8;
/** Stress rows below this band carry only score + band; WATCH and worse also carry sub-signals and amplifiers. */
export const STRESS_DETAIL_BANDS = ["WATCH", "ALERT", "WARNING", "DANGER"] as const;

export const PHAROSVILLE_API_PAYLOAD_SCHEMAS = {
  stablecoins: z.object({
    ...meta,
    peggedAssets: z.array(z.object({
      id: z.string(), name: z.string(), symbol: z.string(), pegType: z.string(),
      chains: z.array(z.string()), circulating: buckets,
      circulatingPrevDay: buckets.nullish(), circulatingPrevWeek: buckets.nullish(), circulatingPrevMonth: buckets.nullish(),
      chainCirculating: z.record(z.string(), z.object({ current: nullableNumber }).nullable()),
      frozen: z.boolean().optional(),
    })),
  }),
  chains: z.object({
    ...meta,
    globalChange24hPct: nullableNumber.optional(),
    globalChange7dPct: nullableNumber.optional(),
    globalChange30dPct: nullableNumber.optional(),
    chains: z.array(ChainSummarySchema.pick({ id: true, name: true, totalUsd: true, healthScore: true, change24hPct: true, change7dPct: true, change30dPct: true }).extend({
      healthBand: z.string().nullish(),
      healthFactors: z.object({ concentration: optNumber, quality: optNumber, pegStability: optNumber, backingDiversity: optNumber, chainEnvironment: optNumber }).nullish(),
      dominantStablecoin: z.object({ id: z.string(), symbol: z.string(), share: nullableNumber }).nullish(),
    })),
  }),
  stability: z.object({
    ...meta,
    current: StabilityIndexCurrentSchema.pick({ score: true, band: true, avg24h: true, components: true }).extend({
      computedAt: z.number().nonnegative().optional(), methodologyVersion: version,
      inputDegradation: z.object({ dewsUnavailable: z.boolean().optional(), depegEventsUnavailable: z.boolean().optional() }).nullish(),
      contributors: z.array(z.object({ id: z.string(), symbol: z.string(), bps: optNumber, mcapUsd: optNumber, ageDays: optNumber, factor: optNumber })).max(PSI_CONTRIBUTORS_MAX).optional(),
    }).nullable(),
    methodology,
    history: z.array(StabilityIndexHistoryPointSchema.pick({ date: true, score: true }).extend({ methodologyVersion: version, band: z.string().nullish(), components: psiComponents.nullish() })),
  }),
  pegSummary: z.object({
    ...meta,
    methodology: z.object({ version, asOf: z.number().nonnegative().optional() }).nullish(),
    coins: z.array(PegSummaryCoinSchema.pick({ id: true, currentDeviationBps: true, activeDepeg: true, pegScore: true }).extend({
      methodologyVersion: version,
      pegReference: z.object({ valueUsd: nullableNumber, source: z.string().nullable(), contributorCount: nullableNumber }).nullish(),
    })),
  }),
  stress: z.object({ ...meta, methodology, updatedAt: z.number().nonnegative().optional(), signals: z.record(z.string(), StressSignalEntrySchema.pick({ score: true, band: true }).extend({
    signals: z.record(z.string(), z.object({ value: nullableNumber, available: z.boolean() }).nullable()).optional(),
    amplifiers: z.object({ psi: optNumber, contagion: optNumber }).nullish(),
  }).nullable()) }),
  safetyGrades: z.object({ ...meta, methodologyVersion: version, updatedAt: z.number().nonnegative().optional(), grades: z.array(SafetyGradeEntrySchema.pick({ id: true, grade: true, ratingStatus: true, notRatedReason: true })) }),
  mintBurn: z.object({
    ...meta,
    gauge: z.object({
      score: optNumber, band: z.string().nullish(), flightToQuality: z.boolean().nullish(), flightIntensity: optNumber,
      trackedCoins: optNumber, trackedMcapUsd: optNumber,
    }).nullish(),
    hourly: z.array(z.object({ hourTs: z.number().int().nonnegative(), netFlowUsd: nullableNumber, mintVolumeUsd: z.number().nonnegative(), burnVolumeUsd: z.number().finite().nonnegative(), valuation: completeness.optional() })),
    scope: z.object({ chainIds: z.array(z.string()) }).optional(),
    coins: z.array(z.object({
      stablecoinId: z.string(), mintVolume24hUsd: z.number().nonnegative(), burnVolume24hUsd: z.number().nonnegative(),
      netFlow24hUsd: nullableNumber, netFlow7dUsd: nullableNumber,
      pressureShiftState: z.string().optional(), netFlowDirection24h: z.string().nullish(), flowIntensity: optNumber,
      coverage: z.object({ status: z.enum(["full", "partial-history", "lagging", "bootstrapping", "disabled", "unknown"]), has24hWindow: z.boolean().optional(), historyStartAt: nullableNumber.optional(), isPartial: z.boolean().optional() }).optional(),
      valuation: z.object({ window24h: z.object({ completeness, mintCompleteness: completeness.optional(), burnCompleteness: completeness.optional() }), netFlow7d: completeness.optional() }).optional(),
    })),
  }),
} as const satisfies Record<PharosVilleApiEndpointKey, z.ZodType>;

export const PharosVilleApiPayloadsSchema = z.object(PHAROSVILLE_API_PAYLOAD_SCHEMAS);
export type PharosVilleApiPayloads = z.infer<typeof PharosVilleApiPayloadsSchema>;
export type PharosVilleApiPayload<K extends PharosVilleApiEndpointKey> = PharosVilleApiPayloads[K];
