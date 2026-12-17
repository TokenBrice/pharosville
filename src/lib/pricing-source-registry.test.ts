import { describe, expect, it } from "vitest";
import { buildRegistryMapByKey } from "@shared/lib/pricing-source-registry";

describe("pricing registries", () => {
  it("guards pricing source registry duplicate keys", () => {
    expect(() => buildRegistryMapByKey([
      { key: "duplicate", value: 1 },
      { key: "duplicate", value: 2 },
    ], "test registry")).toThrow(/duplicate/);
  });
});
