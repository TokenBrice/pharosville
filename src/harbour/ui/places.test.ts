import { describe, expect, it } from "vitest";
import layoutJson from "../data/layout.json";
import type { HarbourLayout } from "../layout/types";
import { makeArchipelagoLayout } from "../sim/archipelago-fixture";
import { archipelagoIslands, CHAIN_COLOR, chainColor, chainIslands, islandAt, islandChainAt, officeChain } from "./places";

const v3 = makeArchipelagoLayout();

describe("v3 archipelago places", () => {
  it("reads every island from the layout, with no single-island or clip assumption", () => {
    expect(archipelagoIslands(v3).map((i) => i.id)).toContain("pharos-crag");
    expect(archipelagoIslands(v3)).toHaveLength(11);
    expect(chainIslands(v3).map((i) => i.chain).sort()).toEqual(["Arbitrum", "BSC", "Base", "Ethereum", "Hyperliquid L1", "Polygon", "Solana", "Tron"]);
    // far out in the 1536 m domain (no clip rectangle round the old island)
    expect(islandChainAt(v3, 460, -110)).toBe("Hyperliquid L1");
    expect(islandChainAt(v3, -370, 130)).toBe("Polygon");
  });

  it("resolves land to its island, a chain island to its harbour, and the civic islands to none", () => {
    expect(islandAt(v3, 235, 15)?.id).toBe("island-ethereum");
    expect(islandChainAt(v3, 235, 15)).toBe("Ethereum");
    expect(islandAt(v3, -118, -72)?.id).toBe("pharos-crag");
    expect(islandChainAt(v3, -118, -72)).toBeNull();
    // the garden's spur (a second land polygon) is the garden's
    expect(islandAt(v3, -100, 100)?.id).toBe("stroll-garden");
    expect(islandAt(v3, 0, -300)).toBeNull();
  });

  it("honours holes in an island's land", () => {
    const L = { ...v3, islands: [{ ...v3.islands![0], land: [{ outer: [[-50, -50], [50, -50], [50, 50], [-50, 50]], holes: [[[-10, -10], [10, -10], [10, 10], [-10, 10]]] }], bounds: { min: [-50, 0, -50], max: [50, 5, 50] } }] } as HarbourLayout;
    expect(islandAt(L, 30, 30)).not.toBeNull();
    expect(islandAt(L, 0, 0)).toBeNull();
  });

  it("leaves an older layout's places alone", () => {
    // the shipped layout is the v3 archipelago since Phase 1C; read the same data as an older (v2) layout
    const v2 = { ...(layoutJson as unknown as HarbourLayout), version: 2 } as unknown as HarbourLayout;
    expect(archipelagoIslands(v2)).toEqual([]);
    expect(islandChainAt(v2, 0, 0)).toBeNull();
    expect(officeChain(v2, "harbour-office:hyperliquid-l1")).toBe("Hyperliquid L1");
  });

  it("names harbour offices and colours chains beyond the eight crests stably", () => {
    expect(officeChain(v3, "harbour-office:arbitrum")).toBe("Arbitrum");
    expect(officeChain(v3, "harbour-office:nowhere")).toBeNull();
    expect(chainColor("Ethereum")).toBe(CHAIN_COLOR.Ethereum);
    expect(chainColor("Avalanche")).toBe(chainColor("Avalanche"));
    expect(chainColor("Avalanche")).toMatch(/^hsl\(\d+ 55% 52%\)$/);
  });
});

import prodLayout from "../data/layout.json";
import { bridgeAt, CIVIC_TOP, INSPECTABLE_PLACES, PLACE_NAME, placeName, zoneFor } from "./places";

describe("v3 place lookups (production layout)", () => {
  const L = prodLayout as unknown as HarbourLayout;

  it("finds the Red Passage by its panel id (the v3 zone is 'passage')", () => {
    expect(zoneFor(L, "the-roads")?.id).toBe("passage");
    expect(zoneFor(L, "passage")?.id).toBe("passage");
    expect(zoneFor(L, "shoals")?.kind).toBe("shoals");
    expect(zoneFor(L, "nowhere")).toBeNull();
  });

  it("names the inspectable set pieces", () => {
    for (const id of INSPECTABLE_PLACES) expect(PLACE_NAME[id]).toBeTruthy();
    expect(placeName(L, "heptastadion-arch")).toMatch(/Heptastadion/);
    expect(placeName(L, "the-roads")).toBe("The Red Passage");
  });

  it("anchors civic tags at the decoded v2.1 GLB tops", () => {
    expect(CIVIC_TOP).toMatchObject({
      mint: 18.2, stormstation: 30.0, customs: 23.6, registry: 22.6, burn: 16.5, chartroom: 8.8, harbourmaster: 24.3,
    });
  });

  it("finds the Heptastadion deck under a point on its span, and nothing off it", () => {
    expect(bridgeAt(L, (-92 + 76) / 2, (105 + 42) / 2)?.id).toBe("bridge-heptastadion");
    expect(bridgeAt(L, -92, 105)?.id).toBe("bridge-heptastadion");
    expect(bridgeAt(L, 0, -300)).toBeNull();
  });
});
