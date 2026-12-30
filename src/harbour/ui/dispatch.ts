import { DEWS_LEVEL } from "../model/readings";
import { isCoreBoat, type Boat, type HarbourModel } from "../model/types";
import { coinNet } from "./flow-copy";
import { money } from "./format";
import type { Selection } from "./place-index";
import { hasObservations, isAlertBand, sourceTruth } from "./source-state";

interface DispatchEntry { id: string; target: Selection; headline: string; detail: string }

interface Dispatch {
  /** The PSI, only while its source is current and the lantern is lit. */
  psi: { score: number; band: string | null } | null;
  /** Coins at Alert or worse, worst first; null when the stress reading is not current (never a calm default). */
  alerts: Boat[] | null;
  /** Coins observed off peg (the Shoals), furthest first; null when the peg reading is not current. */
  depegs: Boat[] | null;
  /** The one vessel the line offers to inspect: the furthest off peg, else the worst early warning. */
  lead: Boat | null;
  extras: DispatchEntry[];
}

/**
 * The opening frame's live reading, from the installed model alone (no request, no invented figure). Each register
 * speaks only while its own source is current; a stale or unavailable reading is left to the corner's state word
 * and the Keeper's Log rather than printed as if it were today's.
 */
export function readDispatch(model: HarbourModel | null): Dispatch {
  const core = (model?.boats ?? []).filter((b) => isCoreBoat(b) && b.state !== "wrecked");
  const current = (k: Parameters<typeof sourceTruth>[1]) => sourceTruth(model, k).state === "current";
  const p = model?.readings.psi;
  const psi = p?.lit && !p.stale && p.score != null && Number.isFinite(p.score) && current("stability") ? { score: p.score, band: p.band ?? null } : null;
  const fleetCurrent = current("stablecoins");
  const alerts = fleetCurrent && current("stress") && hasObservations(model, "stress") ? core.filter((b) => isAlertBand(b.dews))
    .sort((a, b) => DEWS_LEVEL[b.dews!] - DEWS_LEVEL[a.dews!] || (b.dewsScore ?? 0) - (a.dewsScore ?? 0)) : null;
  const depegs = fleetCurrent && current("pegSummary") && (hasObservations(model, "pegSummary") || core.some((b) => b.activeDepeg)) ? core.filter((b) => b.activeDepeg)
    .sort((a, b) => Math.abs(b.pegDeviationBps ?? 0) - Math.abs(a.pegDeviationBps ?? 0)) : null;

  // ---- the largest comparable, fully covered and valued 24 h net flow (never a null written as $0)
  const extras: DispatchEntry[] = [];
  const flows = model?.readings.flows;
  if (current("mintBurn") && flows?.available && !flows.stale) {
    let best: { id: string; net: number } | null = null;
    for (const c of flows.coins ?? []) {
      const net = coinNet(c as unknown as Parameters<typeof coinNet>[0], 1, null);
      if (net == null || !Number.isFinite(net) || net === 0) continue;
      if (!best || Math.abs(net) > Math.abs(best.net) || (Math.abs(net) === Math.abs(best.net) && c.stablecoinId < best.id)) best = { id: c.stablecoinId, net };
    }
    if (best) {
      const b = model?.boats.find((b) => b.id === best.id);
      extras.push({
        id: `flow:${best.id}`,
        target: b ? { kind: "boat", id: b.id } : { kind: "landmark", id: best.net >= 0 ? "mint" : "burn" },
        headline: `${b?.symbol ?? best.id} ${money(best.net, { signed: true })} net ${best.net >= 0 ? "minted" : "burned"} in 24 h`,
        detail: `Largest fully covered net flow${flows.scope.length ? ` · on ${flows.scope.join(", ")}` : ""}`,
      });
    }
  }

  // ---- a featured live voyage: the largest vessel calling at several chains
  if (fleetCurrent) {
    const voyage = core.filter((b) => b.state === "circuit" && b.circuit.filter((c) => c.chain).length >= 2)
      .sort((a, b) => (b.supply ?? -1) - (a.supply ?? -1) || a.id.localeCompare(b.id))[0];
    if (voyage) {
      const ports = voyage.circuit.map((c) => c.chain ?? "the Far Ports");
      extras.push({
        id: `voyage:${voyage.id}`, target: { kind: "boat", id: voyage.id },
        headline: `${voyage.symbol} on a ${ports.length}-port circuit`,
        detail: `Calls at ${ports.join(" · ")}: the chains holding its reported supply`,
      });
    }
  }

  return { psi, alerts, depegs, lead: depegs?.[0] ?? alerts?.[0] ?? null, extras };
}
