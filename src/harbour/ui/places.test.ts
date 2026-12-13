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
