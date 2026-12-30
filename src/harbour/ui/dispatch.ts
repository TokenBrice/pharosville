import { hasObservations } from "./source-state";
/**
 * The Harbour Dispatch: one sourced opening line for the arrival, plus the expandable slip behind it. A pure
 * selector over the installed model and its readings; it reads no clock and fetches nothing.
 *
 * Every word is a reading. The headline names the Pharos's score only while its lamp is lit on a current reading,
 * counts depegs from the Shoals (current peg readings), counts individual DEWS Alert-or-worse coins (current stress
 * readings: a small coin can be in distress while the supply-weighted weather is CALM), and otherwise says the
 * watch is calm across the vessels actually on the register, but only while both the stress and the peg readings are
 * current: a stale or missing feed is named as such, never read as calm. A net flow is printed only when that coin's 24 h
 * window is fully covered and valued (null is never written as $0). The featured voyage is the vessel's reported
 * supply by chain (the ports it calls at), never an observed cross-chain transfer.
 */
import type { Boat, DewsBand, EndpointKey, HarbourModel, HarbourReadings } from "../model/types";
import { isCoreBoat } from "../model/types";
import { coinNet } from "./flow-copy";
import { money } from "./format";
import type { Selection } from "./place-index";
import { ALERT_BANDS, alertCoins } from "./watch";

export type DispatchSeverity = "alarm" | "warn" | "calm";
export type DispatchKind = "depeg" | "alert" | "flow" | "voyage";

export interface DispatchEntry {
  id: string;
  kind: DispatchKind;
  headline: string;
  detail: string;
  /** When the source reading was taken (ms), or null when the reading carries no time. */
  sourceTimeMs: number | null;
  severity: DispatchSeverity;
  /** Where activating the entry flies (and what it opens). */
  target: Selection;
}

export interface HarbourDispatch {
  /** The one opening line (always sourced). */
  headline: string;
  severity: DispatchSeverity;
  /** The primary action: inspect the most severe active vessel (null on a calm watch). */
  cta: { label: string; subject: Selection } | null;
  /** The expandable slip, most salient first. */
  entries: DispatchEntry[];
  /** The newest source time behind the headline (ms), or null. */
  sourceTimeMs: number | null;
}

/** How many depeg and warning entries the slip lists (the headline counts them all). */
export const DISPATCH_DEPEGS = 3;
export const DISPATCH_ALERTS = 3;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const titleCase = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();
const current = (m: HarbourModel, key: EndpointKey) => m.truth[key]?.state === "current";
const sourceTime = (m: HarbourModel, key: EndpointKey): number | null => {
  const t = m.truth[key]?.sourceUpdatedAtMs;
  return typeof t === "number" && Number.isFinite(t) ? t : null;
};
const bandSeverity = (b: DewsBand): DispatchSeverity => (b === "DANGER" ? "alarm" : "warn");
const SEVERITY_RANK: Record<DispatchSeverity, number> = { alarm: 0, warn: 1, calm: 2 };
const KIND_RANK: Record<DispatchKind, number> = { depeg: 0, alert: 1, flow: 2, voyage: 3 };

/** The live, on-water vessels (core stablecoins, not wrecked). */
const liveVessels = (m: HarbourModel): Boat[] => m.boats.filter((b) => isCoreBoat(b) && b.state !== "wrecked");
/** A per-coin feed is readable only while it AND the fleet it is joined to (the stablecoins register) are current. */
const liveFeed = (m: HarbourModel, key: EndpointKey): boolean => current(m, key) && current(m, "stablecoins");
/** Why a feed cannot vouch for a calm sea, in the truth copy's words. */
const feedGap = (m: HarbourModel, key: EndpointKey, reading: string): string =>
  `${reading} ${m.truth[key]?.state === "stale" ? "stale" : "unavailable"}`;

/**
 * The dispatch for the installed model. `readings` defaults to the model's own (pass a revision's readings to
 * preview a newer install). Null without a model.
 */
export function buildHarbourDispatch(model: HarbourModel | null, readings: HarbourReadings | null = model?.readings ?? null): HarbourDispatch | null {
  if (!model || !readings) return null;
  const vessels = liveVessels(model);
  const byId = new Map(model.boats.map((b) => [b.id, b] as const));
  const entries: DispatchEntry[] = [];

  // ---- observed depegs on the Shoals (current peg readings)
  const fleetCurrent = current(model, "stablecoins");
  const pegCurrent = liveFeed(model, "pegSummary"), stressCurrent = liveFeed(model, "stress");
  const shoals = pegCurrent ? readings.shoals.filter((s) => byId.has(s.id)) : [];
  const depegs = [...shoals].sort((a, b) => Math.abs(b.bps ?? 0) - Math.abs(a.bps ?? 0) || (b.supply ?? 0) - (a.supply ?? 0) || a.id.localeCompare(b.id));
  for (const s of depegs.slice(0, DISPATCH_DEPEGS)) {
    const b = byId.get(s.id)!;
    entries.push({
      id: `depeg:${s.id}`, kind: "depeg", severity: "alarm", target: { kind: "boat", id: s.id }, sourceTimeMs: sourceTime(model, "pegSummary"),
      headline: s.bps != null ? `${b.symbol} ${Math.round(Math.abs(s.bps))} bps off peg` : `${b.symbol} off peg`,
      detail: `On The Shoals · ${plural(shoals.length, "coin")} off peg in the current peg readings`,
    });
  }

  // ---- individual early warnings (current stress readings), eligible on a calm sea
  const alerts = stressCurrent ? alertCoins(vessels) : [];
  const weather = readings.weather.band && !readings.weather.stale ? titleCase(readings.weather.band) : null;
  const offPeg = new Set(shoals.map((s) => s.id));
  for (const b of alerts.filter((a) => !offPeg.has(a.id)).slice(0, DISPATCH_ALERTS)) {
    const band = b.dews!;
    entries.push({
      id: `alert:${b.id}`, kind: "alert", severity: bandSeverity(band), target: { kind: "boat", id: b.id }, sourceTimeMs: sourceTime(model, "stress"),
      headline: `${b.symbol} · DEWS ${titleCase(band)}${b.dewsScore != null ? ` ${Math.round(b.dewsScore)}` : ""}`,
      detail: `${plural(alerts.length, "coin")} at Alert or worse${weather ? ` · supply-weighted weather ${weather}` : ""}`,
    });
  }

  // ---- the largest comparable, fully covered and valued 24 h net flow (never a null written as $0)
  const flows = readings.flows;
  if (current(model, "mintBurn") && flows.available && !flows.stale) {
    let best: { id: string; net: number } | null = null;
    for (const c of flows.coins ?? []) {
      const net = coinNet(c as unknown as Parameters<typeof coinNet>[0], 1, null);
      if (net == null || !Number.isFinite(net) || net === 0) continue;
      if (!best || Math.abs(net) > Math.abs(best.net) || (Math.abs(net) === Math.abs(best.net) && c.stablecoinId < best.id)) best = { id: c.stablecoinId, net };
    }
    if (best) {
      const b = byId.get(best.id);
      entries.push({
        id: `flow:${best.id}`, kind: "flow", severity: "calm", sourceTimeMs: sourceTime(model, "mintBurn"),
        target: b ? { kind: "boat", id: b.id } : { kind: "landmark", id: best.net >= 0 ? "mint" : "burn" },
        headline: `${b?.symbol ?? best.id} ${money(best.net, { signed: true })} net ${best.net >= 0 ? "minted" : "burned"} in 24 h`,
        detail: `Largest fully covered net flow${flows.scope.length ? ` · on ${flows.scope.join(", ")}` : ""}`,
      });
    }
  }

  // ---- a featured live voyage: the largest vessel calling at several chains
  if (fleetCurrent) {
    const voyage = vessels.filter((b) => b.state === "circuit" && b.circuit.filter((c) => c.chain).length >= 2)
      .sort((a, b) => (b.supply ?? -1) - (a.supply ?? -1) || a.id.localeCompare(b.id))[0];
    if (voyage) {
      const ports = voyage.circuit.map((c) => c.chain ?? "the Far Ports");
      entries.push({
        id: `voyage:${voyage.id}`, kind: "voyage", severity: "calm", target: { kind: "boat", id: voyage.id }, sourceTimeMs: sourceTime(model, "stablecoins"),
        headline: `${voyage.symbol} on a ${ports.length}-port circuit`,
        detail: `Calls at ${ports.join(" · ")}: the chains holding its reported supply`,
      });
    }
  }

  entries.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || KIND_RANK[a.kind] - KIND_RANK[b.kind]);

  // ---- the opening line
  const psi = readings.psi;
  const psiPart = current(model, "stability") && psi.lit && !psi.stale && psi.score != null && Number.isFinite(psi.score) ? `PSI ${psi.score.toFixed(1)}` : null;
  const worstAlert = alerts[0]?.dews ?? null;
  let tail: string, severity: DispatchSeverity;
  if (shoals.length) { tail = `${plural(shoals.length, "depeg")} on The Shoals`; severity = "alarm"; }
  else if (alerts.length) { tail = `${plural(alerts.length, "coin")} at Alert or worse`; severity = worstAlert ? bandSeverity(worstAlert) : "warn"; }
  else if (fleetCurrent && vessels.length) {
    // calm is a reading too: only current stress AND peg readings can say nothing is in distress
    const gap = !stressCurrent || !hasObservations(model, "stress") ? feedGap(model, "stress", "Stress readings") : !pegCurrent || !hasObservations(model, "pegSummary") ? feedGap(model, "pegSummary", "Peg readings") : null;
    tail = gap ? `${gap} · ${plural(vessels.length, "vessel")} on the register` : `Calm watch across ${plural(vessels.length, "vessel")}`;
    severity = "calm";
  } else { tail = fleetCurrent ? "No vessels on the register" : "Awaiting current readings"; severity = "calm"; }
  const headline = psiPart ? `${psiPart} · ${tail}` : tail;
  const lead = entries.find((e) => e.target.kind === "boat" && (e.kind === "depeg" || e.kind === "alert"));
  const symbol = lead ? byId.get(lead.target.id)?.symbol ?? lead.target.id : null;
  const times = [psiPart ? sourceTime(model, "stability") : null, shoals.length ? sourceTime(model, "pegSummary") : alerts.length ? sourceTime(model, "stress") : sourceTime(model, "stablecoins")]
    .filter((t): t is number => t != null);
  return {
    headline, severity, entries,
    cta: lead && symbol ? { label: `Inspect ${symbol}`, subject: lead.target } : null,
    sourceTimeMs: times.length ? Math.max(...times) : null,
  };
}

/** The DEWS bands the dispatch counts (Alert or worse). */
export const DISPATCH_BANDS = ALERT_BANDS;
