import { describe, expect, it } from "vitest";
import { bornOf, causeFamily, cemeteryUrl, daysSinceDeath, deadRecord, deadRecords, deadSummaries, FAMILIES, installDeadRecords } from "./obituary";
import rawDead from "../../../shared/data/dead-stablecoins.json";
import runtimeSlim from "../../../shared/data/stablecoins/runtime-slim.json";
import dead from "@shared/data/dead-stablecoins.json"; // the app's alias projects the complete cemetery book
import narratives from "virtual:pharosville-cemetery-narratives";
import type { DeadStablecoin } from "@shared/types/market";
import scenery from "virtual:pharosville-cemetery";
import { frozenToDeadShape, mergeCemeteryEntries, type RuntimeSlimRow } from "../ui/static-data";
import { wrecks } from "./readings";

describe("the dead, as Wreck Cove tells them", () => {
  const deadRows = rawDead as unknown as DeadStablecoin[];
  const slimRows = runtimeSlim as unknown as RuntimeSlimRow[];
  const merged = mergeCemeteryEntries(deadRows, slimRows);
  const rec = deadSummaries();
  const bySym = (s: string, year?: string) => [...rec.values()].find((r) => r.symbol === s && (!year || r.deathDate.startsWith(year)))!;

  it("merges every frozen runtime-slim obituary with the dead coins and rejects id collisions", () => {
    // (the daily data sync grows both lists: no count is pinned, only that neither is empty and nobody is lost)
    const frozenRows = slimRows.filter((r) => r.status === "frozen");
    expect(deadRows.length).toBeGreaterThan(0);
    expect(frozenRows.length).toBeGreaterThan(0);
    expect(merged).toHaveLength(deadRows.length + frozenRows.length);
    expect(new Set(merged.map((d) => d.id))).toEqual(new Set([...deadRows, ...frozenRows].map((d) => d.id)));
    expect(new Set(merged.map((d) => d.id)).size).toBe(merged.length);
    expect(merged.filter((d) => d.archivedDataAvailable === true)).toHaveLength(frozenRows.length);
    const runtimeShape = (row: (typeof merged)[number]) => {
      const { contracts: _contracts, ...rest } = row;
      return rest;
    };
    expect(narratives).toEqual(merged.map(runtimeShape));
    expect(dead).toEqual(merged.map(runtimeShape)); // DetailPanels' alias resolves to the complete book without unused contracts
    expect(scenery).toHaveLength(merged.length);
    expect(scenery.some((d) => d.id === "mim-abracadabra" && d.symbol === "MIM")).toBe(true);
    const frozen = slimRows.find((r) => r.status === "frozen")!;
    const mapped = frozenToDeadShape(frozen);
    expect(mapped).toMatchObject({
      id: frozen.id, name: frozen.name, symbol: frozen.symbol,
      pegCurrency: frozen.flags?.pegCurrency,
      causeOfDeath: frozen.obituary?.causeOfDeath, deathDate: frozen.obituary?.deathDate,
      obituary: frozen.obituary?.obituary, peakMcap: frozen.obituary?.peakMcap,
      sourceUrl: frozen.obituary?.sourceUrl, sourceLabel: frozen.obituary?.sourceLabel,
      archivedDataAvailable: true,
    });
    expect(() => mergeCemeteryEntries([...deadRows, mapped], [frozen])).toThrow(/collision/i);
    expect(() => frozenToDeadShape({ ...frozen, obituary: undefined })).toThrow(/missing obituary block/);
  });

  it("sorts every dead coin into a cause family", () => {
    expect(rec.size).toBe(merged.length);
    for (const r of rec.values()) expect(FAMILIES[r.family]).toBeDefined();
    expect(bySym("UST").family).toBe("spiral");
    expect(bySym("BUSD").family).toBe("decree");
    expect(bySym("FEI").family).toBe("wind-down"); // a hack hastened a vote to close: still a wind-down
    expect(bySym("CASH", "2022").family).toBe("exploit"); // infinite mint
    expect(bySym("USDC.m").family).toBe("counterparty");
    expect(bySym("VAI").family).toBe("run");
    expect(bySym("MOD").family).toBe("run"); // survived its exploit (funds recovered), then drained away
  });

  it("projects exactly the same wreck forms, order, sizes and hover records without narrative text", () => {
    expect(wrecks(scenery)).toEqual(wrecks(dead as DeadStablecoin[]));
    expect(scenery.every((d) => !("obituary" in d) && !("sourceUrl" in d))).toBe(true);
    for (const d of dead as DeadStablecoin[]) {
      const { obituary: _obituary, sourceUrl: _url, sourceLabel: _label, ...summary } = deadRecord(d);
      expect(rec.get(d.id)).toEqual(summary);
    }
  });

  it("installs complete narratives before detail panels mount", () => {
    installDeadRecords(dead as DeadStablecoin[]);
    expect([...deadRecords().values()]).toEqual((dead as DeadStablecoin[]).map(deadRecord));
    expect(deadRecords().size).toBe(merged.length);
    expect(deadRecords().get("mim-abracadabra")?.symbol).toBe("MIM");
    expect(deadRecords().get("mim-abracadabra")?.obituary).toContain("Abracadabra");
    expect(deadRecords().get("mim-abracadabra")?.logo).toMatch(/\/logos\//);
    expect(rec.get("mim-abracadabra")?.logo).toMatch(/\/logos\//);
  });

  it("reads the families from the data's cause and the obituary's own words", () => {
    expect(causeFamily({ id: "x", causeOfDeath: "liquidity-drain", obituary: "A flash loan exploit in 2023 drained $8.5M." })).toBe("exploit");
    expect(causeFamily({ id: "x", causeOfDeath: "algorithmic-failure", obituary: "Traders exploited the gap between price and collateral." })).toBe("spiral");
    expect(causeFamily({ id: "x", causeOfDeath: "abandoned", obituary: "An $80M hack sealed its fate." })).toBe("wind-down");
  });

  it("states a launch only where the obituary does", () => {
    expect(bornOf("One of the first stablecoins ever created (2014), NuBits held its peg.", "2018-03")).toBe("2014");
    expect(bornOf("Launched in late 2021 as agEUR.", "2026-03")).toBe("late 2021");
    expect(bornOf("It launched in April 2022 on NEAR.", "2022-10")).toBe("April 2022");
    expect(bornOf("Collapsed when holders dumped it.", "2018-03")).toBeNull();
    expect(bornOf("Launched in 2027, somehow.", "2022-10")).toBeNull();
  });

  it("links each grave on pharos.watch and reads month-only dates generously", () => {
    expect(cemeteryUrl("ust-terrausd-2022-05")).toBe("https://pharos.watch/cemetery/#ust-terrausd-2022-05");
    expect(daysSinceDeath("2026-09", Date.UTC(2026, 9, 14))).toBe(14);
    expect(daysSinceDeath("2026-10-01", Date.UTC(2026, 9, 14))).toBe(13);
    expect(daysSinceDeath("unknown", Date.UTC(2026, 9, 14))).toBeNull();
  });
});
