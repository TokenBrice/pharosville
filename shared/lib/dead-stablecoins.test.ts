import { describe, expect, it } from "vitest";
import deadStablecoinAsset from "../data/dead-stablecoins.json";
import runtimeSlim from "../data/stablecoins/runtime-slim.json";
import { DEAD_STABLECOINS } from "./dead-stablecoins";
import { DeadStablecoinAssetSchema, parseDeadStablecoinAssets, parseFrozenStablecoinAssets } from "./stablecoins/dead-schema";

const frozen = runtimeSlim.filter((coin) => coin.status === "frozen");

describe("cemetery assets", () => {
  it("checks the dead registry without changing the records cast at runtime", () => {
    expect(parseDeadStablecoinAssets(deadStablecoinAsset, "shared/data/dead-stablecoins.json")).toEqual(DEAD_STABLECOINS);
  });

  it("validates normalized frozen rows including VNDC and keeps contract metadata out of the strict schema", () => {
    const rows = parseFrozenStablecoinAssets(frozen, "runtime-slim.json");
    expect(rows).toHaveLength(frozen.length);
    const vndc = rows.find((row) => row.id === "vndc-jade-labs");
    expect(vndc).toMatchObject({ pegCurrency: "VND", deathDate: "2026-03-23" });
    expect(vndc?.contracts?.[0]).not.toHaveProperty("decimals");
    expect(parseDeadStablecoinAssets(rows, "normalized frozen rows")).toEqual(rows);
  });

  it.each(["VND", "HKD", "INR", "PLN", "CZK", "AED"])("accepts the synced %s peg", (pegCurrency) => {
    expect(DeadStablecoinAssetSchema.safeParse({ ...deadStablecoinAsset[0], pegCurrency }).success).toBe(true);
  });

  it.each(["2026-01", "2026-12", "2000-02-29", "2024-02-29", "2026-04-30"])("accepts a valid calendar date %s", (deathDate) => {
    expect(DeadStablecoinAssetSchema.safeParse({ ...deadStablecoinAsset[0], deathDate }).success).toBe(true);
  });

  it.each([
    ...["javascript:alert(1)", "not a url", "http://example.org", "ftp://example.org", "//example.org", "https:example.org",
      "https://user@example.org", "https://user:pass@example.org", "https://"].map((sourceUrl) => ({ sourceUrl })),
    ...["2026-00", "2026-13", "2026-13-32", "2026-04-31", "2026-02-29", "1900-02-29", "2024-02-00", "2026-1"].map((deathDate) => ({ deathDate })),
    ...[-1, 0, Infinity, NaN].map((peakMcap) => ({ peakMcap })),
    { sourceLabel: "   " }, { obituary: "\t" },
  ])("rejects %o in both registry formats", (patch) => {
    expect(() => parseDeadStablecoinAssets([{ ...deadStablecoinAsset[0], ...patch }], "dead")).toThrow("Invalid dead");
    const coin = frozen[0];
    expect(() => parseFrozenStablecoinAssets([{ ...coin, obituary: { ...coin.obituary, ...patch } }], "frozen")).toThrow("Invalid frozen");
  });
});
