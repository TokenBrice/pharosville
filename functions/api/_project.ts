import { datedObservations, validObservationDate } from "../../shared/lib/dated-observations";
import { RUNTIME_ACTIVE_IDS } from "../../shared/lib/stablecoins/runtime-active-ids";
import type { PharosVilleApiEndpointKey } from "../../shared/types/pharosville-endpoint-keys";

/** JSON.parse has already checked the wire format, not an upstream schema. */
export type ProjectionJson = null | boolean | number | string | ProjectionJson[] | { [key: string]: ProjectionJson };
type JsonObject = { [key: string]: ProjectionJson };

/**
 * Full world AND on-demand panel contract, not upstream analytical extras.
 * Copy metadata intact; never turn missing/null readings into healthy defaults.
 */
function pick(value: ProjectionJson, fields: readonly string[]): ProjectionJson {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(fields.filter((field) => Object.hasOwn(value, field)).map((field) => [field, value[field]]));
}

const isObject = (value: ProjectionJson | undefined): value is JsonObject => value !== null && typeof value === "object" && !Array.isArray(value);
const PSI_COMPONENT_FIELDS = ["severity", "breadth", "stressBreadth", "trend"] as const;
/** pv5: PSI contributors kept on the wire (largest |factor| first; mirrors shared PSI_CONTRIBUTORS_MAX). */
export const PROJECTED_PSI_CONTRIBUTORS = 8;
/** pv5: stress rows in these bands keep compact sub-signals + amplifiers; CALM / UNKNOWN rows stay score + band. */
export const PROJECTED_STRESS_DETAIL_BANDS: readonly string[] = ["WATCH", "ALERT", "WARNING", "DANGER"];

function dictionary(value: ProjectionJson, fields: readonly string[]): ProjectionJson {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, row]) => [key, pick(row, fields)]));
}

function projectStablecoins(payload: ProjectionJson): ProjectionJson {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload) || !Array.isArray(payload.peggedAssets)) return payload;
  return {
    ...pick(payload, ["_meta"]) as JsonObject,
    peggedAssets: payload.peggedAssets.map((row) => {
      if (row === null || typeof row !== "object" || Array.isArray(row)) return row;
      const coin = pick(row, ["id", "name", "symbol", "pegType", "chains", "circulating", "circulatingPrevDay", "circulatingPrevWeek", "circulatingPrevMonth", "chainCirculating", "frozen"]) as JsonObject;
      if (Object.hasOwn(row, "chainCirculating")) coin.chainCirculating = dictionary(row.chainCirculating, ["current"]);
      return coin;
    }),
  };
}

function projectChains(payload: ProjectionJson): ProjectionJson {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload) || !Array.isArray(payload.chains)) return payload;
  return { ...pick(payload, ["_meta", "globalChange24hPct", "globalChange7dPct", "globalChange30dPct"]) as JsonObject, chains: payload.chains.map((row) => {
    const chain = pick(row, ["id", "name", "totalUsd", "healthScore", "change24hPct", "change7dPct", "change30dPct", "healthBand", "healthFactors", "dominantStablecoin"]);
    if (!isObject(chain) || !isObject(row)) return chain;
    if (Object.hasOwn(row, "healthFactors")) chain.healthFactors = pick(row.healthFactors, ["concentration", "quality", "pegStability", "backingDiversity", "chainEnvironment"]);
    if (Object.hasOwn(row, "dominantStablecoin")) chain.dominantStablecoin = pick(row.dominantStablecoin, ["id", "symbol", "share"]);
    return chain;
  }) };
}

function projectStability(payload: ProjectionJson): ProjectionJson {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload) || !Array.isArray(payload.history)) return payload;
  const out = pick(payload, ["_meta", "current"]) as JsonObject;
  if (Object.hasOwn(payload, "methodology")) out.methodology = pick(payload.methodology, ["version"]);
  const current = payload.current;
  if (current !== null && typeof current === "object" && !Array.isArray(current)) {
    // computedAt is the publication time live smoke age-checks; kept so the projection stays observable.
    const projected = pick(current, ["score", "band", "avg24h", "components", "computedAt", "methodologyVersion"]) as JsonObject;
    if (Object.hasOwn(current, "components")) projected.components = pick(current.components, PSI_COMPONENT_FIELDS);
    if (Object.hasOwn(current, "inputDegradation")) projected.inputDegradation = pick(current.inputDegradation, ["dewsUnavailable", "depegEventsUnavailable"]);
    // pv5: the largest contributors by |factor| (stable, so upstream order breaks ties and re-projection is a no-op)
    if (Array.isArray(current.contributors)) {
      const weight = (row: JsonObject) => (typeof row.factor === "number" && Number.isFinite(row.factor) ? Math.abs(row.factor) : -1);
      projected.contributors = current.contributors.filter(isObject).sort((a, b) => weight(b) - weight(a))
        .slice(0, PROJECTED_PSI_CONTRIBUTORS).map((row) => pick(row, ["id", "symbol", "bps", "mcapUsd", "ageDays", "factor"]));
    }
    out.current = projected;
  }
  // Validate and resolve duplicate dates before the bounded tail, matching the plotted observations.
  const history = payload.history.filter((row): row is JsonObject & { date: number } => row !== null && typeof row === "object" && !Array.isArray(row) && validObservationDate(row.date));
  out.history = datedObservations(history).filter((row) => Number.isFinite(row.score)).slice(-30).map((row) => {
    const point = pick(row, ["date", "score", "band", "components", "methodologyVersion"]) as JsonObject;
    if (Object.hasOwn(row, "components")) point.components = pick(row.components, PSI_COMPONENT_FIELDS);
    return point;
  });
  return out;
}

function projectPegSummary(payload: ProjectionJson): ProjectionJson {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload) || !Array.isArray(payload.coins)) return payload;
  const out = pick(payload, ["_meta"]) as JsonObject;
  // Retain publication time and the methodology identity consumed by the event detector.
  if (Object.hasOwn(payload, "methodology")) out.methodology = pick(payload.methodology, ["asOf", "version"]);
  return { ...out, coins: payload.coins.map((row) => {
    if (row === null || typeof row !== "object" || Array.isArray(row)) return row;
    const coin = pick(row, ["id", "currentDeviationBps", "activeDepeg", "pegScore", "pegReference", "methodologyVersion"]) as JsonObject;
    if (Object.hasOwn(row, "pegReference")) coin.pegReference = pick(row.pegReference, ["valueUsd", "source", "contributorCount"]);
    return coin;
  }) };
}

function projectStress(payload: ProjectionJson): ProjectionJson {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload) || !Object.hasOwn(payload, "signals")) return payload;
  // updatedAt (publication time) stays so live smoke can age-check the projected body.
  const out = pick(payload, ["_meta", "updatedAt"]) as JsonObject;
  if (Object.hasOwn(payload, "methodology")) out.methodology = pick(payload.methodology, ["version"]);
  if (!isObject(payload.signals)) return { ...out, signals: payload.signals };
  // pv5: WATCH-and-worse rows keep compact sub-signals and amplifiers; calm rows stay lean (score + band)
  return { ...out, signals: Object.fromEntries(Object.entries(payload.signals).map(([id, row]) => {
    const entry = pick(row, ["score", "band"]);
    if (!isObject(entry) || !isObject(row) || typeof row.band !== "string" || !PROJECTED_STRESS_DETAIL_BANDS.includes(row.band)) return [id, entry];
    if (isObject(row.signals)) entry.signals = Object.fromEntries(Object.entries(row.signals)
      .filter(([, s]) => s === null || isObject(s))
      .map(([key, s]) => [key, s === null ? null : pick(s, ["value", "available"])]));
    if (Object.hasOwn(row, "amplifiers")) entry.amplifiers = pick(row.amplifiers, ["psi", "contagion"]);
    return [id, entry];
  })) };
}

function projectSafetyGrades(payload: ProjectionJson): ProjectionJson {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload) || !Array.isArray(payload.grades)) return payload;
  return { ...pick(payload, ["_meta", "updatedAt", "methodologyVersion"]) as JsonObject, grades: payload.grades
    .filter((row) => {
      if (row === null || typeof row !== "object" || Array.isArray(row) || typeof row.id !== "string") return true;
      if (RUNTIME_ACTIVE_IDS.has(row.id)) return true;
      // Preserve unsynced tokenized-fund not-rated rows so buildHarbourModel's live fallback catches newly added funds before weekly sync.
      return row.ratingStatus === "not-rated" && typeof row.notRatedReason === "string" && row.notRatedReason.startsWith("tokenized-fund");
    })
    .map((row) => pick(row, ["id", "grade", "ratingStatus", "notRatedReason"])) };
}

function projectMintBurn(payload: ProjectionJson): ProjectionJson {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload) || !Array.isArray(payload.hourly)) return payload;
  const out = pick(payload, ["_meta", "gauge", "scope", "coins"]) as JsonObject;
  if (Object.hasOwn(payload, "gauge")) out.gauge = pick(payload.gauge, ["score", "band", "flightToQuality", "flightIntensity", "trackedCoins", "trackedMcapUsd"]);
  out.hourly = payload.hourly.map((row) => pick(row, ["hourTs", "netFlowUsd", "mintVolumeUsd", "burnVolumeUsd", "valuation"]));
  if (Object.hasOwn(payload, "scope")) out.scope = pick(payload.scope, ["chainIds"]);
  if (Array.isArray(payload.coins)) out.coins = payload.coins.map((row) => {
    if (row === null || typeof row !== "object" || Array.isArray(row)) return row;
    const coin = pick(row, ["stablecoinId", "mintVolume24hUsd", "burnVolume24hUsd", "netFlow24hUsd", "netFlow7dUsd", "coverage", "pressureShiftState", "netFlowDirection24h", "flowIntensity"]) as JsonObject;
    if (Object.hasOwn(row, "coverage")) coin.coverage = pick(row.coverage, ["status", "has24hWindow", "historyStartAt", "isPartial"]);
    if (Object.hasOwn(row, "valuation")) {
      coin.valuation = pick(row.valuation, ["window24h", "netFlow7d"]);
      if (coin.valuation !== null && typeof coin.valuation === "object" && !Array.isArray(coin.valuation) && Object.hasOwn(coin.valuation, "window24h")) coin.valuation.window24h = pick(coin.valuation.window24h, ["completeness", "mintCompleteness", "burnCompleteness"]);
    }
    return coin;
  });
  return out;
}

const PROJECTORS: Record<PharosVilleApiEndpointKey, (payload: ProjectionJson) => ProjectionJson> = {
  stablecoins: projectStablecoins,
  chains: projectChains,
  stability: projectStability,
  pegSummary: projectPegSummary,
  stress: projectStress,
  safetyGrades: projectSafetyGrades,
  mintBurn: projectMintBurn,
};

const ENVELOPES: Record<PharosVilleApiEndpointKey, (payload: JsonObject) => boolean> = {
  stablecoins: (payload) => Array.isArray(payload.peggedAssets),
  chains: (payload) => Array.isArray(payload.chains),
  stability: (payload) => Array.isArray(payload.history),
  pegSummary: (payload) => Array.isArray(payload.coins),
  stress: (payload) => isObject(payload.signals),
  safetyGrades: (payload) => Array.isArray(payload.grades),
  mintBurn: (payload) => Array.isArray(payload.hourly),
};

/**
 * Whether a parsed 200 is the endpoint's answer at all. Only the top level counts: a malformed row inside a recognised
 * envelope stays, so client validation can reject it.
 */
export function isEndpointEnvelope(key: PharosVilleApiEndpointKey, payload: ProjectionJson): boolean {
  return isObject(payload) && !payload.error && ENVELOPES[key](payload);
}

export function endpointProjector(key: PharosVilleApiEndpointKey): (payload: ProjectionJson) => ProjectionJson {
  return PROJECTORS[key];
}
