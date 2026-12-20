import { describe, expect, it } from "vitest";
import { endpointProjector, PROJECTED_PSI_CONTRIBUTORS, PROJECTED_STRESS_DETAIL_BANDS, type ProjectionJson } from "./_project";
import { PHAROSVILLE_API_CONTRACT_VERSION, PHAROSVILLE_API_PAYLOAD_SCHEMAS, PSI_CONTRIBUTORS_MAX, STRESS_DETAIL_BANDS } from "../../shared/types/pharosville";
import { PHAROSVILLE_PROJECTION_EPOCH } from "../../shared/lib/pharosville-endpoint-registry";

type Row = Record<string, unknown>;
const project = (key: Parameters<typeof endpointProjector>[0], input: ProjectionJson) => {
  const out = endpointProjector(key)(input);
  expect(PHAROSVILLE_API_PAYLOAD_SCHEMAS[key].safeParse(out).success).toBe(true);
  expect(endpointProjector(key)(out)).toEqual(out); // idempotent
  return out as Row;
};

describe("pv5 standalone contract", () => {
  it("advances the contract and the projection epoch together", () => {
    expect(PHAROSVILLE_API_CONTRACT_VERSION).toBe(5);
    expect(PHAROSVILLE_PROJECTION_EPOCH).toBe("pv5");
    expect(PROJECTED_PSI_CONTRIBUTORS).toBe(PSI_CONTRIBUTORS_MAX);
    expect([...PROJECTED_STRESS_DETAIL_BANDS]).toEqual([...STRESS_DETAIL_BANDS]);
  });

  it("retains chain health band, the five factors and the dominant coin, dropping everything else", () => {
    const out = project("chains", { chains: [{ id: "eth", name: "Ethereum", totalUsd: 1, healthScore: 70, change24hPct: null, change7dPct: null, change30dPct: null, healthBand: "healthy", logoPath: "/x.png",
      healthFactors: { concentration: 60, quality: null, pegStability: 90, backingDiversity: 40, chainEnvironment: 75, internal: 1 },
      dominantStablecoin: { id: "usdt", symbol: "USDT", share: 0.6, supplyUsd: 9 } }] });
    expect((out.chains as Row[])[0]).toEqual({ id: "eth", name: "Ethereum", totalUsd: 1, healthScore: 70, change24hPct: null, change7dPct: null, change30dPct: null, healthBand: "healthy",
      healthFactors: { concentration: 60, quality: null, pegStability: 90, backingDiversity: 40, chainEnvironment: 75 },
      dominantStablecoin: { id: "usdt", symbol: "USDT", share: 0.6 } });
  });

  it("never fabricates chain explainers that upstream did not send", () => {
    const out = project("chains", { chains: [{ id: "eth", name: "Ethereum", totalUsd: 1, healthScore: null, change24hPct: null, change7dPct: null, change30dPct: null }] });
    expect((out.chains as Row[])[0]).toEqual({ id: "eth", name: "Ethereum", totalUsd: 1, healthScore: null, change24hPct: null, change7dPct: null, change30dPct: null });
  });

  it("caps PSI contributors to the largest |factor| and keeps history band + components", () => {
    const contributors = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, symbol: `C${i}`, bps: i, mcapUsd: 1e6, ageDays: 2, factor: i % 2 ? -i : i, secret: true }));
    const out = project("stability", { current: { score: 80, band: "STEADY", components: { severity: 1, breadth: 2, trend: 0 }, contributors, computedAt: 5 },
      history: [{ date: 86400, score: 80, band: "STEADY", components: { severity: 1, breadth: 2, stressBreadth: 0, trend: 0, x: 9 }, methodologyVersion: "v1", extra: 1 }] });
    const kept = (out.current as Row).contributors as Row[];
    expect(kept).toHaveLength(8);
    expect(kept.map((c) => c.id)).toEqual(["c11", "c10", "c9", "c8", "c7", "c6", "c5", "c4"]);
    expect(kept[0]).toEqual({ id: "c11", symbol: "C11", bps: 11, mcapUsd: 1e6, ageDays: 2, factor: -11 });
    expect((out.history as Row[])[0]).toEqual({ date: 86400, score: 80, band: "STEADY", components: { severity: 1, breadth: 2, stressBreadth: 0, trend: 0 }, methodologyVersion: "v1" });
  });

  it("keeps stress sub-signals and amplifiers for WATCH and worse only", () => {
    const signals = { supply: { value: 0.4, available: true, detail: "x" }, pool: { value: 0, available: false } };
    const out = project("stress", { updatedAt: 1, signals: {
      calm: { score: 5, band: "CALM", signals, amplifiers: { psi: 1, contagion: 1 } },
      watch: { score: 30, band: "WATCH", signals, amplifiers: { psi: 1.1, contagion: 1.2, other: 3 }, computedAt: 1 },
      danger: { score: 90, band: "DANGER", signals },
      gone: null,
    } });
    const rows = out.signals as Record<string, Row | null>;
    expect(rows.calm).toEqual({ score: 5, band: "CALM" });
    expect(rows.watch).toEqual({ score: 30, band: "WATCH", signals: { supply: { value: 0.4, available: true }, pool: { value: 0, available: false } }, amplifiers: { psi: 1.1, contagion: 1.2 } });
    expect(rows.danger).toEqual({ score: 90, band: "DANGER", signals: { supply: { value: 0.4, available: true }, pool: { value: 0, available: false } } });
    expect(rows.gone).toBeNull();
  });

  it("retains the flight-to-quality gauge and per-coin pressure shift", () => {
    const out = project("mintBurn", { gauge: { score: 12, band: "INFLOW", flightToQuality: true, flightIntensity: 40, trackedCoins: 9, trackedMcapUsd: 1e9, intensitySemantics: "signed-v2" },
      hourly: [], coins: [{ stablecoinId: "a", mintVolume24hUsd: 1, burnVolume24hUsd: 1, netFlow24hUsd: 0, netFlow7dUsd: 0, pressureShiftState: "worsening", netFlowDirection24h: "burning", flowIntensity: -20, pressureShiftScore: 3 }] });
    expect(out.gauge).toEqual({ score: 12, band: "INFLOW", flightToQuality: true, flightIntensity: 40, trackedCoins: 9, trackedMcapUsd: 1e9 });
    expect((out.coins as Row[])[0]).toEqual({ stablecoinId: "a", mintVolume24hUsd: 1, burnVolume24hUsd: 1, netFlow24hUsd: 0, netFlow7dUsd: 0, pressureShiftState: "worsening", netFlowDirection24h: "burning", flowIntensity: -20 });
  });

  it("still parses pv4-shaped bodies (every pv5 field optional)", () => {
    for (const [key, body] of [
      ["chains", { chains: [{ id: "e", name: "E", totalUsd: 1, healthScore: null, change24hPct: null, change7dPct: null, change30dPct: null }] }],
      ["stability", { current: null, history: [{ date: 1, score: 2 }] }],
      ["stress", { signals: { a: { score: 1, band: "WATCH" } } }],
      ["mintBurn", { hourly: [], coins: [] }],
    ] as const) expect(PHAROSVILLE_API_PAYLOAD_SCHEMAS[key].safeParse(body).success).toBe(true);
  });
});
