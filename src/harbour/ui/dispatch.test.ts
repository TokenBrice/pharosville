import { describe, expect, it } from "vitest";
import { buildHarbourModel } from "../model/build";
import type { DewsBand, HarbourModel, HarbourPayloads } from "../model/types";
import { readDispatch } from "./dispatch";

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
    const d = readDispatch(snapshot());
    expect(d.psi).toEqual({ score: 94.1, band: "BEDROCK" });
    expect(d.alerts).toHaveLength(28);
    expect(d.lead?.symbol).toBe("HCHF");
    expect(d.alerts?.slice(0, 3).map((b) => [b.symbol, b.dews, b.dewsScore])).toEqual([
      ["HCHF", "WARNING", 75], ["dEURO", "WARNING", 73], ["AL0", "WARNING", 70],
    ]);
    expect(d.depegs).toBeNull();
    expect(d.extras).toHaveLength(1);
    expect(d.extras[0].target).toEqual({ kind: "boat", id: "usdt-tether" });
    expect(d.extras[0].detail).toMatch(/reported supply/);
  });

  it("leads with the worst confirmed depeg and keeps both registers complete", () => {
    const m = snapshot();
    for (const [id, bps] of [["deuro-deuro", 120], ["alert-5", -410], ["quiet-coin", null]] as const) {
      Object.assign(m.boats.find((b) => b.id === id)!, { activeDepeg: true, pegDeviationBps: bps });
    }
    const d = readDispatch(m);
    expect(d.lead?.id).toBe("alert-5");
    expect(d.depegs?.map((b) => b.symbol)).toEqual(["AL5", "dEURO", "QUIET"]);
    expect(d.alerts).toHaveLength(28);
  });

  it("distinguishes empty observed registers from missing readings", () => {
    const m = snapshot();
    m.boats = m.boats.map((b) => ({ ...b, dews: "CALM" as const }));
    expect(readDispatch(m)).toMatchObject({ alerts: [], depegs: null, lead: null });
    m.boats = m.boats.map((b) => ({ ...b, pegDeviationBps: 0 }));
    expect(readDispatch(m)).toMatchObject({ alerts: [], depegs: [], lead: null });
    expect(readDispatch(null)).toEqual({ alerts: null, depegs: null, lead: null, psi: null, extras: [] });
  });

  it("withholds stale or missing registers even if the model retains observations", () => {
    const m = snapshot();
    m.boats[0].activeDepeg = true;
    m.truth.stress.state = "stale";
    m.readings.psi.lit = false;
    expect(readDispatch(m)).toMatchObject({ alerts: null, psi: null, lead: { id: m.boats[0].id } });
    m.truth.stress.state = "unknown";
    m.truth.pegSummary.state = "stale";
    expect(readDispatch(m)).toMatchObject({ alerts: null, depegs: null, lead: null });
    m.truth.stress.state = m.truth.pegSummary.state = "current";
    m.truth.stablecoins.state = "stale";
    expect(readDispatch(m)).toMatchObject({ alerts: null, depegs: null, lead: null, extras: [] });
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
    const flow = readDispatch(m).extras.find((e) => e.id.startsWith("flow:"))!;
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
