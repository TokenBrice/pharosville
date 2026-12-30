import { describe, expect, it } from "vitest";
import manifest from "../../../public/harbour/kit/manifest.json";
import { TITANS, TITAN_NAMES } from "../fleet/titans";
import { snapshotPayloads } from "../__fixtures__/recorded-fleet";
import layout from "../data/layout.json";
import { buildHarbourModel } from "../model/build";
import { makePayloads, T0_MS } from "../sim/test-fixtures";
import type { Boat } from "../model/types";
import { cullLabels } from "./cull";
import { overlaps } from "./measurements";
import { allocationLine, boatFact, circuitStops, landmarkFact, PANEL_LANDMARKS, whereabouts, whyHere } from "./facts";
import { bps, change7d, formatUtcMs, money, pctChange, pegName, share, vesselKind } from "./format";
import { searchCoins } from "./search";

const coin = (symbol: string, name: string, supply: number) => ({ id: symbol.toLowerCase(), symbol, name, supply });
const COINS = [coin("USX", "Solstice USX", 2e8), coin("USDT", "Tether", 1.84e11), coin("USDC", "USD Coin", 7.6e10),
  coin("DAI", "Dai", 4e9), coin("PYUSD", "PayPal USD", 1e9), coin("EURC", "Euro Coin", 2e8), coin("GHO", "Aave GHO", 3e8)];

describe("search", () => {
  it("ranks an exact ticker first", () => expect(searchCoins("dai", COINS)[0].symbol).toBe("DAI"));
  it("breaks prefix ties by supply, not by ticker length", () => expect(searchCoins("us", COINS).map((c) => c.symbol).slice(0, 3)).toEqual(["USDT", "USDC", "USX"]));
  it("matches name words and subsequences", () => {
    expect(searchCoins("paypal", COINS)[0].symbol).toBe("PYUSD");
    expect(searchCoins("tthr", COINS)[0].symbol).toBe("USDT");
  });
  it("drops mid-word and subsequence noise when a strong match exists", () => {
    const items = [...COINS, coin("MSUSD", "Metronome Synth USD", 5e7), coin("EUSD", "Electronic USD", 4e7), { id: "chain:Tron", symbol: "Tron", name: "Tron harbour", supply: 9.5e10 }];
    expect(searchCoins("tron", items).map((c) => c.symbol)).toEqual(["Tron"]);
  });
  it("returns nothing for an empty or hopeless query", () => {
    expect(searchCoins("  ", COINS)).toEqual([]);
    expect(searchCoins("zzqx", COINS)).toEqual([]);
  });
});

describe("format", () => {
  it("preserves chart, archive and caption UTC precision and missing-time labels", () => {
    const stamp = Date.UTC(2026, 11, 31, 23, 59, 58, 999);
    expect(formatUtcMs(stamp)).toBe("2026-12-31 23:59:58 UTC");
    expect(formatUtcMs(stamp, "minutes")).toBe("2026-12-31 23:59 UTC");
    expect(formatUtcMs(stamp, "plain")).toBe("2026-12-31 23:59:58");
    for (const missing of [null, undefined, NaN, Infinity, 1e16]) {
      expect(formatUtcMs(missing)).toBe("unverified");
      expect(formatUtcMs(missing, "seconds", "time unverified")).toBe("time unverified");
    }
  });
  it("distinguishes zero supply from missing or unusable weekly comparisons", () => {
    expect(change7d({ supply: 0, supplyPrevWeek: 100 })).toBe(-1);
    expect(change7d({ supply: 100, supplyPrevWeek: 80 })).toBe(0.25);
    expect(change7d({ supply: null, supplyPrevWeek: 100 })).toBeNull();
    expect(change7d({ supply: 100, supplyPrevWeek: 0 })).toBeNull();
    expect(change7d({ supply: 100 })).toBeNull();
  });
  it("money", () => {
    expect(money(184.09e9)).toBe("$184.1B");
    expect(money(4.213e9)).toBe("$4.21B");
    expect(money(312e6)).toBe("$312M");
    expect(money(-41.8e6, { signed: true })).toBe("−$41.8M");
    expect(money(999_499)).toBe("$999K");
    expect(money(999_999)).toBe("$1.00M");
    expect(money(999_999_999)).toBe("$1.00B");
    expect(money(999.96e9)).toBe("$1.00T");
    expect(money(null)).toBe("—");
  });
  it("bps and percentages use a true minus", () => {
    expect(bps(-35.2)).toBe("−35 bps");
    expect(bps(12)).toBe("+12 bps");
    expect(pctChange(-0.0001)).toBe("−0.01%");
    expect(pctChange(0.1234)).toBe("+12.3%");
    expect(share(0.583)).toBe("58%");
    expect(share(0.0004)).toBe("<0.1%");
  });
  it("vessel kind follows the family silhouette, then the class", () => {
    expect(vesselKind("gold", "large")).toBe("trireme");
    expect(vesselKind("gold", "small")).toBe("bireme");
    expect(vesselKind("eur", "medium")).toBe("Greek merchantman");
    expect(vesselKind("usd", "flagship")).toBe("grain ship");
    expect(vesselKind("usd", "odd")).toBe("odd");
  });
  it("names each Titan by its authored silhouette despite the common rig template", () => {
    const hulls = manifest.hulls.filter((h) => h.family === "titan");
    expect(manifest.titans.coins).toEqual(TITANS);
    expect(Object.keys(TITAN_NAMES).sort()).toEqual(hulls.map((h) => h.id).sort());
    expect(new Set(Object.values(TITAN_NAMES)).size).toBe(10);
    const types = ["Syracusia", "deceres", "pentere", "corbita", "Thalamegos", "trireme", "liburna", "galley", "naus", "lembos"];
    for (const type of types) {
      const match = new RegExp(`\\b${type}\\b`, "i");
      const hull = hulls.find((h) => match.test(h.look!))!;
      expect(TITAN_NAMES[hull.id]).toMatch(match);
    }
    expect(TITAN_NAMES[TITANS["rlusd-ripple"]]).toContain("trireme");
  });
  it("peg names", () => { expect(pegName("peggedUSD")).toBe("US dollar"); expect(pegName("peggedXYZ")).toBe("XYZ"); });
});

describe("honest landmark facts without a model", () => {
  it("never invents zero wrecks, zero dollars or an empty registry for a missing model", () => {
    for (const id of ["wreck-cove", "far-ports", "registry"]) {
      const { fact } = landmarkFact(id, null, null);
      expect(fact, id).toBe("awaiting data");
      expect(fact, id).not.toMatch(/0 wrecks|\$0\.|0 stablecoins/);
    }
    expect(PANEL_LANDMARKS.has("tide-gauge")).toBe(false);
  });
  it("gives the new buildings a fact without the tide board", () => {
    expect(landmarkFact("mint", null, null).fact).toMatch(/no flow reading/);
    expect(landmarkFact("slipway", null, null, { yard: 43 }).fact).toBe("43 records · Awaiting admission to the tracked fleet.");
    expect(landmarkFact("customs-house", null, null).fact).not.toMatch(/tide/);
  });
});

const boat = (over: Partial<Boat> = {}): Boat => ({
  id: "usdt", symbol: "USDT", name: "Tether", supply: 184.1e9, hullClass: "flagship", rig: "usd", pegType: "peggedUSD",
  brandColor: "#26a17b", logo: null, chainShares: [{ chain: "Tron", share: 0.51, usd: 93e9 }, { chain: "Ethereum", share: 0.4, usd: 73e9 }],
  circuit: [{ chain: "Tron", where: "pier-tron", share: 0.55, rawShare: 0.51 }, { chain: "Ethereum", where: "pier-ethereum", share: 0.45, rawShare: 0.4 }],
  home: "pier-tron", pegDeviationBps: -8, activeDepeg: false, nullPeg: false, dews: "CALM", dewsScore: 15, grade: "A-", state: "circuit", maiden: false, stormSignal: null, ...over,
});

describe("facts", () => {
  it("one-fact tag lines", () => {
    expect(boatFact(boat(), whereabouts(0, "berth", "Tron"))).toBe("USDT · $184.1B · alongside Tron");
    expect(boatFact(boat(), whereabouts(2, "berth", "Ethereum"))).toBe("USDT · $184.1B · sailing to Ethereum");
    // a decorative harbour outing (D22) never reads as a voyage to a chain
    expect(boatFact(boat(), whereabouts(2, "berth", "Ethereum", true))).toBe("USDT · $184.1B · out for a sail");
    expect(whereabouts(0, "berth", "Ethereum", true).kind).toBe("alongside");
    expect(boatFact(boat({ pegDeviationBps: -35, state: "shoals" }), whereabouts(5, "shoals", null))).toBe("USDT · $184.1B · on the Shoals −35 bps");
    const towing = whereabouts(2, "wreck", null), drifting = whereabouts(3, "shoals", null);
    const dead = boat({ state: "wrecked" }), offPeg = boat({ state: "shoals", pegDeviationBps: -35 });
    expect(boatFact(dead, towing)).toContain("under tow to Wreck Cove");
    expect(whyHere(dead, towing)).toBe("Under tow to Wreck Cove: this coin has died.");
    expect(boatFact(offPeg, drifting)).toContain("drifting to the Shoals");
    expect(whyHere(offPeg, drifting)).toMatch(/^Drifting to the Shoals/);
    const held = whereabouts(5, null, null);
    expect(boatFact(offPeg, held)).toContain("Route unavailable. Holding the last safe position.");
    expect(whyHere(offPeg, held)).toBe("Route unavailable. Holding the last safe position.");
    expect(whyHere(dead, whereabouts(5, "wreck", null))).toMatch(/^Beached in Wreck Cove/);
    expect(boatFact(boat({ maiden: true }), whereabouts(0, "berth", "Tron"))).toBe("USDT · $184.1B · alongside Tron · dressed overall: new to the register this week");
  });
  it("explains the position from the data", () => {
    expect(whyHere(boat(), whereabouts(0, "berth", "Tron"))).toContain("Tron accounts for 50.52% of total supply.");
    expect(whyHere(boat({ state: "shoals", pegDeviationBps: -35 }), whereabouts(5, "shoals", null))).toMatch(/35 bps below its peg/);
    expect(whyHere(boat({ circuit: [{ chain: null, where: "far", share: 1, rawShare: 1 }] }), whereabouts(4, "far", null))).toMatch(/Far Ports/);
  });
  it("landmarks without data say so instead of inventing one", () => {
    expect(landmarkFact("pharos", null, null).fact).toMatch(/unlit/);
    expect(landmarkFact("church", null, null).decorative).toBe(true);
  });
});

describe("circuit stops", () => {
  it("separates recorded holdings from rounded dock time and fallback homes", () => {
    const epoch = 1794189387491;
    const m = buildHarbourModel(snapshotPayloads(epoch), epoch, { pieredChains: layout.piers.map((p) => p.chain) });
    const usdt = m.boats.find((b) => b.id === "usdt-tether")!;
    const usdc = m.boats.find((b) => b.id === "usdc-circle")!;
    const xaut = m.boats.find((b) => b.id === "xaut-tether")!;
    const w = { ...whereabouts(0, "berth", "Tron"), order: ["Tron", "BSC", "Ethereum"] };
    expect(whyHere(usdt, w)).toBe("Tron accounts for 52.14% of total supply.");
    expect(circuitStops(usdt, w).map((r) => [r.name, r.dockShare])).toEqual([["Tron", 0.55], ["BSC", 0.05], ["Ethereum", 0.4]]);
    for (const b of [usdt, usdc]) expect(allocationLine([b])).toBeNull();
    expect(whyHere(xaut, whereabouts(4, "mooring", "Ethereum"))).toBe("No chain amounts were reported. The chart uses Ethereum as a fallback home.");
  });

  it("omits a 4% stop without redistributing actual holdings or losing an unknown balance", () => {
    const split = (other: number) => buildHarbourModel(makePayloads({ coins: [{
      id: "split", name: "Split", symbol: "S", chains: ["Ethereum", "Tron", "Solana"], pegType: "peggedUSD", circulating: { peggedUSD: 100 },
      chainCirculating: { Ethereum: { current: 60 }, Tron: { current: 36 }, Solana: { current: other } },
    }] }), T0_MS).boats[0];
    const w = { ...whereabouts(4, "mooring", "Tron"), order: ["Tron", "Ethereum"] };
    expect(circuitStops(split(4), w).map((r) => [r.name, r.dockShare])).toEqual([["Tron", 0.35], ["Ethereum", 0.65]]);
    expect(whyHere(split(4), w)).toBe("Ethereum accounts for 60% of total supply.");
    expect(whyHere(split(0), w)).toBe("Ethereum accounts for 60% of total supply. $4 has no reported chain allocation.");
    expect(allocationLine([split(3.999)])).toBeNull();
    expect(allocationLine([split(4.001)])).toBeNull();
    expect(allocationLine([split(3.99)])).toBe("$0.01 has no reported chain allocation.");
    expect(circuitStops(split(4), { ...w, order: null })).toEqual([]);
    expect(circuitStops(split(4), { ...w, kind: "unknown" })).toEqual([]);
    expect(circuitStops({ ...split(4), state: "shoals" }, w)).toEqual([]);
  });

  it("does not assign the rest of the supply to a single home mooring", () => {
    const b = boat({ supply: 100, state: "moored", chainShares: [{ chain: "Tron", usd: 96, share: 1 }],
      circuit: [{ chain: "Tron", where: "pier-tron", share: 1, rawShare: 1 }] });
    const w = whereabouts(4, "mooring", "Tron");
    expect(whyHere(b, w)).toBe("Tron accounts for 96% of total supply. $4 has no reported chain allocation. The chart uses Tron as the home port.");
    expect(circuitStops(b, w).map((s) => s.name)).toEqual(["Tron"]);
  });

  it("lists the Far Ports group without claiming the unknown balance as a holding", () => {
    const b = boat({
      supply: 100,
      chainShares: [{ chain: "XRPL", share: 0.73, usd: 73 }, { chain: "BSC", share: 0.1, usd: 10 }, { chain: "Polygon", share: 0.046, usd: 4.6 }],
      circuit: [{ chain: null, where: "far", share: 0.8, rawShare: 0.8 }, { chain: "BSC", where: "pier-bsc", share: 0.2, rawShare: 0.2 }],
    });
    const rows = circuitStops(b, { ...whereabouts(4, "far", null), order: [null, "BSC"] });
    expect(rows.map((r) => r.name)).toEqual(["the Far Ports", "BSC"]);
    expect(rows[0].folded).toEqual(["XRPL", "Polygon"]);
    expect(whyHere(b, whereabouts(2, "far", null))).toBe("XRPL accounts for 73% of total supply. $12 has no reported chain allocation.");
  });
});

describe("label culling", () => {
  it("rejects chart names beneath any tool while preserving the existing label priority", () => {
    const tool = { x: 10, y: 10, w: 100, h: 100, visible: true };
    const names = [{ x: 20, y: 20, w: 50, h: 14, visible: true }, { x: 130, y: 20, w: 50, h: 14, visible: true }, { x: 140, y: 20, w: 50, h: 14, visible: true }];
    for (const name of names) if (overlaps(name, tool, 6)) name.visible = false;
    expect(cullLabels(names, 6, { w: 600, h: 720 })).toEqual([false, true, false]);
  });
  it("keeps labels in priority order and drops overlaps", () => {
    const b = (x: number, y: number, visible = true) => ({ x, y, w: 50, h: 14, visible });
    expect(cullLabels([b(10, 10), b(30, 12), b(100, 10), b(200, 10, false)])).toEqual([true, false, true, false]);
    expect(cullLabels([b(-20, 10)], 4, { w: 800, h: 600 })).toEqual([false]);
  });
});
