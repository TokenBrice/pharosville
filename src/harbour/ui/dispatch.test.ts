import { describe, expect, it } from "vitest";
import { buildHarbourModel } from "../model/build";
import type { DewsBand, HarbourModel, HarbourPayloads } from "../model/types";
import { buildHarbourDispatch } from "./dispatch";
import { readDispatch } from "./DispatchSlip";

const NOW = Date.UTC(2026, 11, 13, 12);
const row = (id: string, symbol: string, supply: number, chains: Record<string, number> = { Ethereum: supply }) => ({
  id, name: id, symbol, pegType: "peggedUSD", circulating: { peggedUSD: supply }, circulatingPrevDay: { peggedUSD: supply },
  circulatingPrevWeek: { peggedUSD: supply }, circulatingPrevMonth: { peggedUSD: supply }, chains: Object.keys(chains),
  chainCirculating: Object.fromEntries(Object.entries(chains).map(([c, v]) => [c, { current: v }])),
});
const snap = <T,>(data: T) => ({ data, fetchedAtMs: NOW, meta: { updatedAt: NOW / 1000, ageSeconds: 0, status: "fresh" as const } });

/**
 * The captured Atlas plate (atlas-day-ui.provenance.json): PSI 94.1 BEDROCK, aggregate weather CALM, 28 individual
 * Alert-or-worse coins led by HCHF WARNING 75, no coin off peg, four chains in flow scope and a null aggregate net.
 */
function snapshot(): HarbourModel {
  const rows = [
    row("usdt-tether", "USDT", 150e9, { Ethereum: 70e9, Tron: 75e9, Solana: 5e9 }),
    row("usdc-circle", "USDC", 60e9, { Ethereum: 40e9, Solana: 10e9, Base: 10e9 }),
    row("hchf-hedera-swiss-franc", "HCHF", 44390.7),
    row("deuro-deuro", "dEURO", 926422.7),
    ...Array.from({ length: 26 }, (_, i) => row(`alert-${i}`, `AL${i}`, 1e6 + i * 1e5)),
    row("quiet-coin", "QUIET", 2e9),
  ];
  const m = buildHarbourModel({ stablecoins: snap({ peggedAssets: rows }), pegSummary: snap({ coins: [] }) } as unknown as HarbourPayloads, NOW, { dead: [] });
  const fresh = { state: "current" as const, ageSec: 0, sourceUpdatedAtMs: NOW - 60_000, serverStatus: null };
  m.truth.stability = { ...fresh }; m.truth.stress = { ...fresh, sourceUpdatedAtMs: NOW - 416_000 }; m.truth.mintBurn = { ...fresh }; m.truth.pegSummary = { ...fresh };
  m.readings.psi = { ...m.readings.psi, lit: true, stale: false, score: 94.1, band: "BEDROCK", lamp: "white" };
  m.readings.weather = { level: 0.05, band: "CALM", cloudCover: 0.16, wind: 0.21, coverage: 0.9, stale: false };
  m.readings.shoals = [];
  m.readings.flows = { hourly: [], net24hUsd: null, scope: ["ethereum", "tron", "arbitrum", "base"], stale: false, available: true,
    coins: [{ stablecoinId: "usdt-tether", mintVolume24hUsd: 4e8, burnVolume24hUsd: 1e8, netFlow24hUsd: null, netFlow7dUsd: null }] };
  const band = (id: string): [DewsBand | null, number | null] => {
    if (id === "hchf-hedera-swiss-franc") return ["WARNING", 75];
    if (id === "deuro-deuro") return ["WARNING", 73];
    if (id.startsWith("alert-")) { const i = Number(id.slice(6)); return [i < 3 ? "WARNING" : "ALERT", 70 - i]; }
    return ["CALM", 10];
  };
  m.boats = m.boats.map((b) => { const [dews, dewsScore] = band(b.id); return { ...b, dews, dewsScore }; });
  return m;
}

describe("the harbour dispatch", () => {
  it("reads the captured calm-sea plate: PSI, 28 individual alerts and Inspect HCHF, with no invented flow", () => {
    const d = buildHarbourDispatch(snapshot())!;
    expect(d.headline).toBe("PSI 94.1 · 28 coins at Alert or worse");
    expect(d.severity).toBe("warn");
    expect(d.cta).toEqual({ label: "Inspect HCHF", subject: { kind: "boat", id: "hchf-hedera-swiss-franc" } });
    const alerts = d.entries.filter((e) => e.kind === "alert");
    expect(alerts.map((e) => e.headline)).toEqual(["HCHF · DEWS Warning 75", "dEURO · DEWS Warning 73", "AL0 · DEWS Warning 70"]);
    expect(alerts[0]).toMatchObject({ severity: "warn", target: { kind: "boat", id: "hchf-hedera-swiss-franc" }, sourceTimeMs: NOW - 416_000 });
    expect(alerts[0].detail).toBe("28 coins at Alert or worse · supply-weighted weather Calm");
    // a null net is never a $0 claim, and there is no flow entry at all
    expect(d.entries.some((e) => e.kind === "flow")).toBe(false);
    expect(JSON.stringify(d)).not.toMatch(/\$0\b/);
    // the featured voyage is the largest multi-chain vessel, captioned as reported supply by chain
    const voyage = d.entries.find((e) => e.kind === "voyage")!;
    expect(voyage.target).toEqual({ kind: "boat", id: "usdt-tether" });
    expect(voyage.detail).toMatch(/reported supply/);
    // salience: warnings before the calm entries
    expect(d.entries.map((e) => e.kind)).toEqual(["alert", "alert", "alert", "voyage"]);
    for (const e of d.entries) expect(e.id && e.headline && e.detail).toBeTruthy();
  });

  it("leads with the Shoals when coins are off peg, and inspects the worst depeg", () => {
    const m = snapshot();
    m.readings.shoals = [{ id: "deuro-deuro", bps: 120, supply: 9e5 }, { id: "alert-5", bps: -410, supply: 1.5e6 }, { id: "quiet-coin", bps: 60, supply: 2e9 }];
    const d = buildHarbourDispatch(m)!;
    expect(d.headline).toBe("PSI 94.1 · 3 depegs on The Shoals");
    expect(d.severity).toBe("alarm");
    expect(d.cta).toEqual({ label: "Inspect AL5", subject: { kind: "boat", id: "alert-5" } });
    expect(d.entries.slice(0, 3).map((e) => [e.kind, e.headline])).toEqual([
      ["depeg", "AL5 410 bps off peg"], ["depeg", "dEURO 120 bps off peg"], ["depeg", "QUIET 60 bps off peg"],
    ]);
    // a coin already listed off peg is not listed again as a warning
    expect(d.entries.filter((e) => e.kind === "alert").map((e) => e.target.id)).not.toContain("deuro-deuro");
  });

  it("says calm only when genuinely quiet, and only names what current readings support", () => {
    const m = snapshot();
    m.boats = m.boats.map((b) => ({ ...b, dews: "CALM" as const }));
    expect(buildHarbourDispatch(m)!.headline).toContain("Peg readings unavailable");
    m.boats = m.boats.map((b) => ({ ...b, pegDeviationBps: 0 }));
    const quiet = buildHarbourDispatch(m)!;
    const vessels = m.boats.filter((b) => b.state !== "wrecked").length;
    expect(quiet.headline).toBe(`PSI 94.1 · Calm watch across ${vessels} vessels`);
    expect(quiet.cta).toBeNull();
    expect(buildHarbourDispatch(null)).toBeNull();
  });

  it("never declares a calm watch on stale or missing stress (or peg) readings: it names the gap", () => {
    const vessels = (m: HarbourModel) => m.boats.filter((b) => b.state !== "wrecked").length;
    // stale stress readings are no alerts, and no calm either; an unlit Pharos is no score
    const stale = snapshot();
    stale.truth.stress.state = "stale";
    stale.readings.psi = { ...stale.readings.psi, lit: false };
    const d = buildHarbourDispatch(stale)!;
    expect(d.headline).toBe(`Stress readings stale · ${vessels(stale)} vessels on the register`);
    expect(d.headline).not.toMatch(/calm/i);
    expect(d.entries.some((e) => e.kind === "alert")).toBe(false);
    expect(d.cta).toBeNull();
    const missing = snapshot();
    missing.truth.stress.state = "unknown";
    expect(buildHarbourDispatch(missing)!.headline).toBe(`PSI 94.1 · Stress readings unavailable · ${vessels(missing)} vessels on the register`);
    // quiet stress but a stale peg feed: nothing can say no coin is off peg
    const peg = snapshot();
    peg.boats = peg.boats.map((b) => ({ ...b, dews: "CALM" as const }));
    peg.truth.pegSummary.state = "stale";
    expect(buildHarbourDispatch(peg)!.headline).toBe(`PSI 94.1 · Peg readings stale · ${vessels(peg)} vessels on the register`);
  });

  it("names the largest fully covered and valued net flow, never a partial one", () => {
    const m = snapshot();
    const covered = { status: "full" as const, has24hWindow: true, isPartial: false, historyStartAt: 0 };
    const complete = { window24h: { completeness: "complete" as const } };
    m.readings.flows.coins = [
      { stablecoinId: "usdt-tether", mintVolume24hUsd: 9e8, burnVolume24hUsd: 1e8, netFlow24hUsd: 8e8, netFlow7dUsd: null, coverage: { ...covered, isPartial: true }, valuation: complete },
      { stablecoinId: "usdc-circle", mintVolume24hUsd: 1e8, burnVolume24hUsd: 4e8, netFlow24hUsd: -3e8, netFlow7dUsd: null, coverage: covered, valuation: complete },
      { stablecoinId: "quiet-coin", mintVolume24hUsd: 2e8, burnVolume24hUsd: 1e8, netFlow24hUsd: 1e8, netFlow7dUsd: null, coverage: covered, valuation: { window24h: { completeness: "partial" as const } } },
    ];
    const flow = buildHarbourDispatch(m)!.entries.find((e) => e.kind === "flow")!;
    expect(flow.headline).toBe("USDC −$300M net burned in 24 h");
    expect(flow.target).toEqual({ kind: "boat", id: "usdc-circle" });
    expect(flow.detail).toBe("Largest fully covered net flow · on ethereum, tron, arbitrum, base");
  });
});

describe("readDispatch PSI register", () => {
  const psiModel = (psi: { lit: boolean; stale: boolean; score: number | null; band: string | null }) => ({
    boats: [],
    truth: { stability: { state: "current" }, stress: { state: "unknown" }, pegSummary: { state: "unknown" } },
    readings: { psi },
  }) as unknown as HarbourModel;

  it("keeps a current lit PSI reading", () => {
    expect(readDispatch(psiModel({ lit: true, stale: false, score: 94.1, band: "BEDROCK" })).psi).toEqual({ score: 94.1, band: "BEDROCK" });
  });

  it("omits a stale PSI reading even when its score and band are present", () => {
    expect(readDispatch(psiModel({ lit: true, stale: true, score: 94.1, band: "BEDROCK" })).psi).toBeNull();
  });
});
