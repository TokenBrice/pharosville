/**
 * The one-fact lines and the "why it is here" sentences. Pure functions of (model, whereabouts),
 * so the hover tag, the panel and the tests all read the same words.
 */
import { isCoreBoat, isTokenizedFund, type Boat, type DewsBand, type HarbourModel, type StormSignalShape } from "../model/types";
import { mastForBand, type OfficeState } from "../readings/bind";
import { deadSummaries, FAMILIES } from "../model/obituary";
import { HERO_CAP, isHero } from "../fleet/wreck-forms";
import type { CauseFamily } from "./cemetery-classify";
import { bps, money, monthYear, pctChange, share, supplyFigure, titleCase } from "./format";
import { flowValued, flowWindow, grossFlow, NET_UNAVAILABLE, VALUATION_UNKNOWN } from "./flow-copy";
import { hasObservations, observedEmpty, readingCoverage, readingSentence, sourceTruth } from "./source-state";

export type WhereKind = "alongside" | "moored" | "casting-off" | "sailing" | "outing" | "shoals" | "wreck" | "far" | "reserve" | "route-unavailable" | "unknown";
export interface Whereabouts {
  kind: WhereKind;
  place: string | null;
  /** Selected boat only. Departure first, next stop second. A null stop means Far Ports. */
  order?: Array<string | null> | null;
  staleRoute?: boolean;
}

export const epitaphOf = (id: string): string | null => deadSummaries().get(id)?.epitaph ?? null;
/** “Epitaph.” with exactly one closing stop. */
export const quoted = (s: string) => `“${s}${/[.!?…]$/.test(s) ? "" : "."}”`;

const FAR_PORTS = "the Far Ports";
export const FAR_PORTS_LINE = "Far Ports can group smaller holdings, chains without a pier and supply with no reported chain allocation.";
export const STATION_RULE = "The station repeats the supply-weighted stress band: Calm, no shapes; Watch, one cone; Alert, two cones; Warning, two cones and one drum; Danger, two cones and two drums with a red pennant.";
export const BOAT_SIGNALS_RULE = "The five highest-scoring Alert-or-worse coins may fly a masthead signal: Alert, a cone; Warning, a drum; Danger, a cone and a drum. Early warning, not a depeg.";
export { BY_EAR, SOUND_DECORATIVE, SOUND_FLOW, SOUND_FOG, SOUND_PHAROS, SOUND_SURF, SOUND_WEATHER } from "../audio/legend";

/** The renderer hoists the first N shapes: cone, cone, drum, drum. */
export function stationLine(band: DewsBand | null): string {
  const mast = mastForBand(band);
  if (mast.cones == null || band == null) return "Station: unavailable.";
  const shapes = ["no shapes", "one cone", "two cones", "two cones and one drum", "two cones and two drums"][mast.cones];
  return `Station: ${titleCase(band)}; ${shapes}${mast.pennant ? " with a red pennant" : ""}.`;
}

export function stationFact(m: HarbourModel | null): string {
  const w = m?.readings.weather;
  return stationLine(w && !w.stale && sourceTruth(m, "stress").state === "current" && sourceTruth(m, "stablecoins").state === "current" && (readingCoverage(m, "stress") ?? 0) > 0 && w.cloudCover != null && w.wind != null ? w.band : null);
}

export function alertCountLine(m: HarbourModel | null): string {
  const c = m?.readings.stormCones;
  if (!c || !hasObservations(m, "stress")) return readingSentence(m, "stress");
  return sourceTruth(m, "stress").state === "current" && sourceTruth(m, "stablecoins").state === "current"
    ? `${c.count} covered ${c.count === 1 ? "coin is" : "coins are"} at Alert or worse.` : `Last received Alert-or-worse count: ${c.count}.`;
}

function allocationGap(b: Boat): number | null {
  if (b.supply == null) return null;
  const gap = b.supply - b.chainShares.reduce((n, c) => n + c.usd, 0);
  // Summing many chain amounts can leave a fraction of a cent in either direction.
  return Math.abs(gap) + Number.EPSILON * b.supply < 0.01 ? 0 : gap;
}

export function supplyTotalLine(model: HarbourModel | null, label: "reserve AUM" | "AUM" | "" = ""): string {
  const reserve = !!label;
  const total = reserve ? model?.reserveSupplyTotal : model?.supplyTotal;
  if (total != null) return reserve ? `${money(total)} ${label}` : money(total);
  const partial = model?.boats.some((b) => b.state !== "wrecked" && isTokenizedFund(b) === reserve && (b.supply != null || b.partialSupply));
  return `${label ? label + " " : ""}unavailable${partial ? " (partial reporting)" : ""}`;
}

export function allocationLine(boats: readonly Boat[]): string | null {
  let gap = 0;
  for (const b of boats) {
    const delta = allocationGap(b);
    if (delta == null) return "Total supply unavailable. Chain holdings cannot be reconciled.";
    gap += delta;
  }
  return allocationText(gap);
}

function allocationText(gap: number): string | null {
  if (gap < 0) return "Reported totals do not reconcile.";
  return gap > 0 ? `${gap < 1 ? "$" + gap.toFixed(2) : money(gap)} has no reported chain allocation.` : null;
}

const ROUTE_UNAVAILABLE = "Route unavailable. Holding the last safe position.";

/**
 * Sim phase index (PHASES order) + slot facts → where the boat is, in words. `outing`: the sim's
 * pose flag for a decorative harbour outing (D22): out for a sail, bound back to her own berth.
 */
export function whereabouts(phase: number, slotKind: string | null, slotPlace: string | null, outing = false): Whereabouts {
  if (phase >= 1 && phase <= 3 && (slotKind === "wreck" || slotKind === "shoals")) return { kind: "sailing", place: slotKind === "wreck" ? "Wreck Cove" : "the Shoals" };
  if (slotKind === "wreck") return { kind: "wreck", place: null };
  if (slotKind === "shoals") return { kind: "shoals", place: null };
  if (slotKind === "reserve") return { kind: "reserve", place: "Reserve Anchorage" };
  const place = slotKind === "far" ? FAR_PORTS : slotPlace;
  if (outing && phase >= 1 && phase <= 3) return { kind: "outing", place };
  switch (phase) {
    case 0: return { kind: "alongside", place };
    case 1: return { kind: "casting-off", place };
    case 2: case 3: return { kind: "sailing", place };
    case 4: return { kind: slotKind === "far" ? "far" : "moored", place };
    case 5: return { kind: slotKind === "far" ? "far" : slotKind ? "moored" : "route-unavailable", place };
    default: return { kind: "unknown", place };
  }
}

export function whereLine(b: Boat, w: Whereabouts): string {
  switch (w.kind) {
    case "alongside": return w.place ? `alongside ${w.place}` : "alongside";
    case "moored": return w.place ? `moored off ${w.place}` : "at her mooring";
    case "far": return `in ${FAR_PORTS}`;
    case "reserve": return "in Reserve Anchorage";
    case "casting-off": return w.place ? `casting off for ${w.place}` : "casting off";
    case "sailing": return w.place === "Wreck Cove" ? "under tow to Wreck Cove" : w.place === "the Shoals" ? "drifting to the Shoals" : w.place ? `sailing to ${w.place}` : "under sail";
    case "outing": return "out for a sail";
    case "shoals": return `on the Shoals ${bps(b.pegDeviationBps)}`;
    case "wreck": return "wrecked";
    case "route-unavailable": return ROUTE_UNAVAILABLE;
    default: return "";
  }
}

/** DA-04: the words for a hoisted masthead signal (hover and panel say the same). */
export const SIGNAL_HOISTED = "signal hoisted: early warning, not a depeg";
/** A signal on a coin that IS off peg: the depeg is told by the Shoals, never by the signal. */
export const SIGNAL_HOISTED_DEPEG = "signal hoisted: early warning; the Shoals tell the depeg";
const signalWords = (b: Boat) => (b.activeDepeg ? SIGNAL_HOISTED_DEPEG : SIGNAL_HOISTED);
const SHAPE_WORDS: Record<StormSignalShape, string> = { cone: "a cone", drum: "a drum", "cone+drum": "a cone and a drum" };

/** Shoals panel line for the depeg moment (life/moments-stage.ts). */
export const REEF_FLARE_LINE = "The beacon\u2019s fire flares three times when a coin is confirmed off its peg (two readings in a row); the Day book records it.";

/** DA-07 Boat panel line. */
export const MAIDEN_LINE = "new to the register this week";
/** DA-07 hover: the bunting she is dressed in, in the panel's words. */
export const MAIDEN_HOVER = `dressed overall: ${MAIDEN_LINE}`;
/** Hover for a coin launched during this visit, dressed for her first circuit (M8d: "launched today"). */
export const LAUNCH_HOVER = "Dressed overall: joined the tracked register this visit.";

/** "USDT · $184.0B · alongside Tron" (+ " · signal hoisted: early warning, not a depeg" under a DA-04 signal). */
export function boatFact(b: Boat, w: Whereabouts): string {
  if (isTokenizedFund(b)) return [b.symbol, "tokenized fund", supplyFigure(b), "in Reserve Anchorage"].filter(Boolean).join(" · ");
  return [b.symbol, supplyFigure(b), whereLine(b, w), b.stormSignal ? signalWords(b) : "", b.maiden ? MAIDEN_HOVER : ""].filter(Boolean).join(" · ");
}

/** DA-04 Boat panel line, or null when she flies no signal and is not at Alert or worse. */
export function stormSignalLine(b: Boat, stressCurrent: boolean): string | null {
  if (b.stormSignal) return `${SHAPE_WORDS[b.stormSignal]} at the masthead, ${signalWords(b)}`;
  if (stressCurrent && (b.dews === "ALERT" || b.dews === "WARNING" || b.dews === "DANGER")) return "none at the masthead: only the five worst early-warning scores hoist one";
  return null;
}


/** T6 chain panel line for an office state, from the same 30-day figure (a fraction), or null when neutral. */
export function officeLine(state: OfficeState | undefined, change30d: number | null | undefined): string | null {
  if (state === "works") return `Office under works: supply ${pctChange(change30d, 1)} over 30 d`;
  if (state === "furled") return `Awnings furled: ${pctChange(change30d, 1)} over 30 d`;
  return null;
}

/** The single sentence that explains the boat's position from the data. */
export function whyHere(b: Boat, w: Whereabouts): string {
  if (isTokenizedFund(b) || w.kind === "reserve") {
    return b.fundMeta?.backedIds.length
      ? "Anchored in Reserve Anchorage off the Bonded Warehouse. Retained as a tokenized fund because active stablecoins hold it as reserve backing; excluded from core stablecoin totals and Safety Scores."
      : "Anchored in Reserve Anchorage off the Bonded Warehouse. Retained as a tokenized fund outside core stablecoin totals and Safety Scores.";
  }
  if (w.kind === "route-unavailable") return ROUTE_UNAVAILABLE;
  if (w.kind === "sailing" && w.place === "Wreck Cove") return "Under tow to Wreck Cove: this coin has died.";
  if (b.state === "wrecked" || w.kind === "wreck") {
    const ep = epitaphOf(b.id);
    return ep ? `Beached in Wreck Cove. ${quoted(ep)}` : "Beached in Wreck Cove: this coin has died.";
  }
  if (b.state === "shoals" || w.kind === "shoals") {
    const d = b.pegDeviationBps;
    const side = d == null ? "away from" : d < 0 ? "below" : "above";
    return `${w.kind === "sailing" && w.place === "the Shoals" ? "Drifting to" : "Anchored on"} the Shoals because it trades ${d == null ? "" : `${Math.abs(Math.round(d))} bps `}${side} its peg.`;
  }
  const home = b.circuit[0]?.chain ?? FAR_PORTS;
  const out = w.kind === "outing" ? " This decorative sail returns to the same berth." : "";
  if (!b.chainShares.length) return `No chain amounts were reported. The chart uses ${home} as a fallback home.${out}`;
  const top = b.chainShares[0];
  const gap = allocationGap(b);
  const pct = b.supply != null && b.supply > 0 ? +(100 * top.usd / b.supply).toFixed(2) : 0;
  const amount = pct === 100 && ((gap ?? 0) > 0 || b.chainShares.length > 1) ? ">99.99" : pct || "<0.01";
  const holding = b.supply != null && b.supply > 0 && gap != null && gap >= 0
    ? `${top.chain} accounts for ${amount}% of total supply.`
    : `${top.chain} accounts for ${share(top.share)} of reported chain holdings.`;
  const single = b.circuit.length === 1 ? ` The chart uses ${home} as the home port.` : "";
  const remainder = gap != null && gap > 0 ? ` ${allocationText(gap)}` : "";
  return holding + remainder + single + out;
}

export interface StopRow {
  name: string;
  chain: string | null;
  /** Approximate fraction of docked time, excluding sailing. */
  dockShare: number;
  folded: string[];
}

/** Never substitute descending holding size for a missing sailing order. */
export function circuitStops(b: Boat, w: Whereabouts): StopRow[] {
  if (w.staleRoute || (b.state !== "circuit" && b.state !== "moored") || w.kind === "unknown" || w.kind === "route-unavailable" || w.kind === "shoals") return [];
  const order = b.circuit.length === 1 ? [b.circuit[0].chain] : w.order;
  if (!order || order.length !== b.circuit.length) return [];
  const rows: StopRow[] = [];
  for (const chain of order) {
    const stop = b.circuit.find((c) => c.chain === chain);
    if (!stop) return [];
    rows.push({
      name: chain ?? FAR_PORTS, chain, dockShare: stop.share,
      folded: chain ? [] : b.chainShares.filter((x) => !order.includes(x.chain)).map((x) => x.chain),
    });
  }
  return rows;
}

/** 24 h mint and burn totals of the flows reading (null when there is none). */
export function flowTotals(m: HarbourModel | null): { mint: number; burn: number; net: number | null } | null {
  const f = m?.readings.flows;
  if (!f?.available || !f.hourly.length) return null;
  return { mint: f.hourly.reduce((s, h) => s + h.mintUsd, 0), burn: f.hourly.reduce((s, h) => s + h.burnUsd, 0), net: flowValued(f.hourly) ? f.net24hUsd : null };
}

/**
 * The Shoals' coverage gap: the sea state is withheld because supply without a peg reading could put it in another
 * step. Reports the confirmed off-peg share and the unobserved share only when both stablecoins and peg readings are
 * current; null when stale/unavailable or when the step stands.
 */
export function seaGapLine(m: HarbourModel | null): string | null {
  if (!m || sourceTruth(m, "pegSummary").state !== "current" || sourceTruth(m, "stablecoins").state !== "current") return null;
  const s = m.readings.seaState;
  if (!s?.uncertain || s.unobservedShare == null || s.minOffPegShare == null) return null;
  const confirmed = s.minOffPegShare > 0 ? `${share(s.minOffPegShare)} of tracked supply is confirmed off peg` : "No tracked supply is confirmed off peg";
  return `Sea state withheld: ${confirmed}, and ${share(s.unobservedShare)} has no peg reading.`;
}

/** Optional live counts a landmark tag can quote. */
export interface PlaceCounts { yard?: number | undefined; roads?: number | undefined }

/** Landmark tag facts. Decorative buildings say so, in italics (the caller styles `decorative`). */
export function landmarkFact(id: string, m: HarbourModel | null, underWay: number | null, counts: PlaceCounts = {}): { fact: string; decorative?: boolean } {
  const r = m?.readings;
  switch (id) {
    case "harbour-tug": return { fact: "tows the dead to Wreck Cove · carries no data", decorative: true };
    case "mint": {
      const t = flowTotals(m);
      return { fact: t ? `${grossFlow(t.mint, "mint", flowValued(r!.flows.hourly))} ${flowWindow(r!.flows.hourly)}.` : "fires banked · no flow reading" };
    }
    case "burn": {
      const t = flowTotals(m);
      return { fact: t ? `${grossFlow(t.burn, "burn", flowValued(r!.flows.hourly))} ${flowWindow(r!.flows.hourly)}.` : "fire banked · no flow reading" };
    }
    case "chartroom": {
      const p = r?.psi;
      return { fact: p?.avg24h != null ? `PSI history · 24 h average ${p.avg24h.toFixed(1)}` : "the Pharos’s history" };
    }
    case "keeperslog": {
      const lag = m ? Object.values(m.truth).filter((t) => t.state !== "current").length : null;
      return { fact: lag == null ? "awaiting data" : lag === 0 ? "every reading fresh" : `${lag} ${lag === 1 ? "reading" : "readings"} lagging` };
    }
    case "the-roads": return { fact: counts.roads != null ? `${counts.roads} ${counts.roads === 1 ? "boat" : "boats"} in the Red Passage` : "the central shipping strait" };
    case "pharos": {
      const p = r?.psi;
      if (!p || p.score == null) return { fact: "unlit · no stability reading" };
      return { fact: `${p.lit ? "" : "unlit · last received "}PSI ${p.score.toFixed(1)} · ${titleCase(p.band ?? "")}${p.stale ? " · stale" : ""}` };
    }
    case "shoals": {
      const n = r?.shoals.length ?? 0;
      const fact = n === 0 ? observedEmpty(m, "shoals") : `${sourceTruth(m, "pegSummary").state === "current" ? "" : "Last observed: "}${n} ${n === 1 ? "boat" : "boats"} off peg`;
      const gap = seaGapLine(m);
      return { fact: gap ? `${fact}${n === 0 ? "" : "."} ${gap}` : fact };
    }
    case "customs-house": case "tide-board": {
      const f = r?.flows;
      if (!f?.available || !f.hourly.length) return { fact: "no flow reading" };
      if (f.net24hUsd == null || !flowValued(f.hourly)) return { fact: f.hourly.some((h) => h.netUsd == null) ? NET_UNAVAILABLE : VALUATION_UNKNOWN };
      return { fact: `${money(f.net24hUsd, { signed: true })} net ${f.net24hUsd >= 0 ? "minted" : "burned"} · ${flowWindow(f.hourly)}` };
    }
    case "storm-mast": {
      return { fact: stationFact(m) };
    }
    case "wreck-cove": {
      if (!m) return { fact: "awaiting data" };
      return { fact: `${r?.wrecks.length ?? 0} wrecks, with epitaphs` };
    }
    case "far-ports": {
      if (!m) return { fact: "awaiting data" };
      const far = m.harbours.filter((h) => !h.piered);
      return { fact: `${far.length} chains without a pier · ${money(far.reduce((s, h) => s + h.supplyUsd, 0))}. ${FAR_PORTS_LINE}` };
    }
    case "registry": {
      if (!m) return { fact: "awaiting data" };
      const core = m.coreCount ?? m.boats.filter((b) => isCoreBoat(b) && b.state !== "wrecked").length;
      const reserve = m.reserveCount ?? m.boats.filter(isTokenizedFund).length;
      const coreLabel = `${core} ${core === 1 ? "stablecoin" : "stablecoins"}`;
      return { fact: reserve > 0 ? `${coreLabel} · ${reserve} tokenized ${reserve === 1 ? "fund" : "funds"} ungraded` : `${coreLabel} on the register` };
    }
    case "harbourmaster": return { fact: underWay == null ? "keeps the harbour" : `${underWay} boats under way` };
    case "slipway": return { fact: counts.yard != null ? `${counts.yard} records · Awaiting admission to the tracked fleet.` : "Awaiting admission to the tracked fleet." };
    case "keepers-cottage": return { fact: "the keeper’s home", decorative: true };
    case "oil-store": return { fact: "lamp oil for the Pharos", decorative: true };
    case "church": return { fact: "the town on the hill", decorative: true };
    case "warehouse": case "reserve-anchorage": {
      const n = m?.reserveCount ?? m?.boats.filter(isTokenizedFund).length ?? 0;
      return { fact: n > 0 ? `${n} tokenized ${n === 1 ? "fund" : "funds"} · ${supplyTotalLine(m, "reserve AUM")} · outside core totals` : "no reserve fund readings" };
    }
    default: return { fact: "", decorative: true };
  }
}

/** The harbour's hover; a T6 office state appends the chain panel's own line ("office under works: supply +12.0% over 30 d"). */
export function harbourFact(chain: string, m: HarbourModel | null, office?: OfficeState, change30d?: number | null): string {
  const h = m?.harbours.find((x) => x.chain === chain);
  if (!h) return "harbour";
  const line = officeLine(office, change30d);
  return [`${money(h.supplyUsd)} · ${h.visitors} ${h.visitors === 1 ? "boat calls" : "boats call"}`, line ? line[0].toLowerCase() + line.slice(1) : ""].filter(Boolean).join(" · ");
}

/** Landmarks that open a panel on click (the rest are hover-only). */
export const PANEL_LANDMARKS = new Set(["pharos", "shoals", "customs-house", "tide-board", "storm-mast", "wreck-cove", "far-ports", "registry", "harbourmaster", "slipway",
  "mint", "burn", "chartroom", "keeperslog", "the-roads", "warehouse", "reserve-anchorage"]);

export const wreckDate = (d: string) => monthYear(d);

/** A dead coin's tag line: its cause family and the year it died ("Death spiral · † 2022"). */
export function wreckFact(id: string): string {
  const r = deadSummaries().get(id);
  if (!r) return "wrecked";
  return [FAMILIES[r.family].name, /^\d{4}/.test(r.deathDate) ? `† ${r.deathDate.slice(0, 4)}` : ""].filter(Boolean).join(" · ");
}

/** The obituary as the panel prints it: the register's own housekeeping notes left out. */
export const obituaryText = (s: string) => s.replace(/\s*\((?:Excluded from|Note:)[^)]*\)/g, "").trim();

/** The declared visual key, shared by the ledger and subject explanations. */
export const SAIL_RULE = "Ordinary sail motion is decorative. Shoals placement, listing, distressed canvas and the checkered flag indicate an observed depeg; weather strength follows stress.";
export const SEA_RULE = "Sea-state thresholds are below 0.5%, 0.5% to below 2%, 2% to below 10%, and 10% or more of tracked supply observed off peg. When supply without a peg reading could change the step, the sea state is withheld, never drawn calm.";
export const LETTERING_RULE = "Sea zones are lettered on the water. Chain harbours use crests; optional chart labels name the chains.";
export const OFFICE_RULE = "Office works begin at +8% over 30 days and remain until below +6%; furled awnings begin at −8% and remain until above −6%. Unavailable or stale comparisons leave offices neutral.";
export const FLOW_RULE = "Mint and Burn activity uses 60% of the 24-hour mean and 40% of the latest completed hour, on a compressed scale. Direction is unavailable when net valuation is withheld.";
export const HULL_RULE = "Hull supply classes begin at $1M, $10M, $100M, $1B and $10B. The ten named Titans keep their own silhouettes across supply classes.";
export const PRINT_RULE = "Coin marks are printed on cloth. At a distance their contrast softens; hover, select or search to inspect a coin.";
export const WRECK_RULE = "Wreck form follows the recorded cause family; size follows peak-cap rank. A coin whose peak cap reached $1B or more lies monumentally in her own cause's silhouette (or as a monumental great hulk when killed by decree or unknown cause), sized by that peak.";

/**
 * D11 + P2-A truth in copy: the silhouette Wreck Cove actually draws for a dead coin. A $1B+ peak (wreck-forms
 * HERO_CAP) lies monumentally in her own cause family's silhouette (capsized, burned, broken, mast stump, rib cage;
 * decree or unknown cause keeps the monumental great hulk); below $1B, the family's ordinary form stands.
 */
export function wreckFormLine(family: CauseFamily, peakMcap: number | null | undefined): string {
  if (isHero(peakMcap)) {
    if (family === "decree") {
      return `a monumental great hulk, scaled for a recorded peak of $${HERO_CAP / 1e9}B or more`;
    }
    return `monumentally as ${FAMILIES[family].form}, scaled for a recorded peak of $${HERO_CAP / 1e9}B or more`;
  }
  return FAMILIES[family].form;
}
export const WREATH_RULE = "A fresh wreath marks the newest recorded death within 90 days; month-only dates count from month end.";
export const ANNIVERSARY_RULE = "An anniversary requires a recorded full date from an earlier year; month-only dates have no anniversary day.";
export const CEREMONY_RULE = "Confirmed visit events may stage brief ceremonies; the Day book also records events that receive no ceremony. Night and seasons follow the calendar and carry no market reading.";
export const RESERVE_RULE = "Reserve Anchorage holds tokenized funds off the Bonded Warehouse: furled under raw-linen covers with a rectangular reserve ensign and unlit stern lantern. Excluded from core stablecoin totals and Safety Scores; select a fund to trace the stablecoins it backs.";

/** Shared guide/legend wording: teaching stays on demand and adds no analytical mapping. */
export const PHAROS_GUIDE = "A fire in the lantern, thrown out to sea by a bronze mirror. A slow, wide sweep is a calm market; a faster, shorter beam is stress. A dark lantern means no reading. Its light passes over the ships and walls it reaches; a horn shutter narrows it when the index was computed without stress signals or depeg events.";
export const BOATS_GUIDE = "Every active core stablecoin is one boat. Tokenized funds anchor in Reserve Anchorage. Simulated dock time roughly reflects supply across a simplified set of stops. Sailing is not a bridge transfer.";
export const FOG_GUIDE = "When the feed stops refreshing, fog rolls in and every boat finishes its leg and holds. Nothing pretends to be live.";
