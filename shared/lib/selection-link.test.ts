import { describe, expect, it } from "vitest";
import { getChainResilienceTier, resolveChainId } from "./chains";
import { getBackingLabelShort, getGovernanceLabelShort, isThreatBand } from "./classification";
import { canonicalPlaceId, canonicalSubjectUrl, canonicalizeSubjectSearch, formatSubject, parseSubject, parseSubjectUrl, pickToSubject, subjectToPick, type SubjectKind } from "./selection-link";

describe("durable subject codec", () => {
  it.each(["constructor", "toString", "__proto__"])("does not resolve inherited properties for %s", (name) => {
    expect(canonicalPlaceId(name)).toBe(name);
    expect(resolveChainId(name)).toBeNull();
    expect(getChainResilienceTier(name)).toBe(2);
    expect(getBackingLabelShort(name)).toBe(name);
    expect(getGovernanceLabelShort(name)).toBe(name);
    expect(isThreatBand(name)).toBe(false);
  });
  it("keeps place.constructor a string and resolves chain aliases without case sensitivity", () => {
    expect(parseSubject("place.constructor")).toEqual({ kind: "place", id: "constructor" });
    expect(resolveChainId("kaia")).toBe("klaytn");
    expect(resolveChainId("OP-MAINNET")).toBe("optimism");
    expect(resolveChainId("op mainnet")).toBe("optimism");
    expect(resolveChainId("ZKSYNC ERA")).toBe("zksync");
    expect(getChainResilienceTier("ethereum")).toBe(1);
    expect(getChainResilienceTier("harmony")).toBe(3);
  });
  for (const kind of ["ship", "chain", "yard", "wreck", "place"] as SubjectKind[]) {
    it(`round trips ${kind} without resolving membership`, () => {
      const subject = { kind, id: "not-in-a-registry" };
      expect(parseSubject(formatSubject(subject))).toEqual(subject);
      expect(pickToSubject(subjectToPick(subject))).toEqual(subject);
      expect(parseSubjectUrl(new URL(canonicalSubjectUrl(subject, true)))).toEqual({ subject, chart: true, obsolete: false, invalid: false });
    });
  }
  it.each([
    ["", null, false],
    ["?chart=1", null, false],
    ["?sel=bogus", null, true],
    ["?sel=", null, true],
    ["#sel=bogus", null, true],
    ["?sel=bogus#sel=ship.usdc-circle", null, true],
    ["?sel=ship.usdc-circle", { kind: "ship", id: "usdc-circle" }, false],
  ])("distinguishes absent, invalid and valid intent in %s", (tail, subject, invalid) => {
    expect(parseSubjectUrl(new URL(`https://example.org/${tail}`))).toMatchObject({ subject, invalid });
  });
  it("keeps legacy ships and the lighthouse, and marks the removed pigeonnier", () => {
    expect(parseSubject("ship.usdc-circle")).toEqual({ kind: "ship", id: "usdc-circle" });
    expect(canonicalSubjectUrl(parseSubject("lighthouse"))).toBe("https://pharosville.pharos.watch/?sel=place.pharos");
    expect(parseSubjectUrl(new URL("https://example.org/#sel=pigeonnier"))).toMatchObject({ subject: null, obsolete: true });
  });
  it("reads the legacy hash only when the query has no sel", () => {
    const read = (tail: string) => parseSubjectUrl(new URL(`https://example.org/${tail}`));
    expect(read("#sel=ship.usdc-circle&chart=1")).toMatchObject({ subject: { kind: "ship", id: "usdc-circle" }, chart: true });
    expect(read("?sel=chain.ethereum#sel=ship.usdc-circle").subject?.kind).toBe("chain");
    expect(read("?sel=#sel=ship.usdc-circle").subject).toBeNull();
    expect(read("?sel=bogus#sel=ship.usdc-circle").subject).toBeNull();
    expect(read("?chart=0#sel=ship.usdc-circle&chart=1").chart).toBe(false);
  });
  it("rejects case, unbounded, unknown-kind, escaped and markup-shaped inputs", () => {
    expect(parseSubject(`ship.${"a".repeat(123)}`)).not.toBeNull();
    for (const raw of [null, "", `ship.${"a".repeat(124)}`, "SHIP.usdc", "ship.USDC", "boat.usdc", "dock.ethereum", "ship..usdc", "ship.usdc-", "ship.usdc\n", "ship.usdc%2Dcircle", "ship.%253Cscript%253E", '<img src=x>', 'ship.usdc"', "ship.a/b", "chain.OP Mainnet", "ship.a+b"]) {
      expect(parseSubject(raw), String(raw)).toBeNull();
    }
    expect(parseSubjectUrl(new URL("https://example.org/?sel=ship.%75sdc-circle")).subject?.id).toBe("usdc-circle");
    expect(parseSubjectUrl(new URL("https://example.org/?sel=ship.%3Cscript%3E")).subject).toBeNull();
  });
  it("emits only subject and optional chart at the canonical origin", () => {
    const link = parseSubjectUrl(new URL("https://evil.example/?sel=ship.usdc-circle&chart=1&cam=bad&t=22&quality=low&view=all#other"));
    expect(canonicalSubjectUrl(link.subject, link.chart)).toBe("https://pharosville.pharos.watch/?sel=ship.usdc-circle&chart=1");
    expect(canonicalSubjectUrl(null)).toBe("https://pharosville.pharos.watch/");
  });
});

describe("friendly share-link aliases", () => {
  const read = (tail: string) => parseSubjectUrl(new URL(`https://example.org/${tail}`));
  it.each([
    ["?coin=usdc-circle", { kind: "ship", id: "usdc-circle" }, "coin"],
    ["?ship=USDT-Tether", { kind: "ship", id: "usdt-tether" }, "ship"],
    ["?ship=ship.usdc-circle", { kind: "ship", id: "usdc-circle" }, "ship"],
    ["?chain=ethereum", { kind: "chain", id: "ethereum" }, "chain"],
    ["?place=pharos", { kind: "place", id: "pharos" }, "place"],
    ["?place=lighthouse", { kind: "place", id: "pharos" }, "place"],
  ])("normalises %s to the canonical subject", (tail, subject, alias) => {
    expect(read(tail)).toEqual({ subject, chart: false, obsolete: false, invalid: false, alias });
  });
  it("lets a canonical sel win, marks bad aliases invalid, and reads chart beside an alias", () => {
    expect(read("?sel=chain.base&coin=usdc-circle")).toEqual({ subject: { kind: "chain", id: "base" }, chart: false, obsolete: false, invalid: false });
    expect(read("?coin=not a coin")).toMatchObject({ subject: null, invalid: true, alias: "coin" });
    expect(read("?coin=usdc-circle&chain=base")).toMatchObject({ subject: { kind: "ship", id: "usdc-circle" }, alias: "coin" });
    expect(read("?coin=usdc-circle&chart=1#sel=chain.base")).toMatchObject({ subject: { kind: "ship", id: "usdc-circle" }, chart: true });
    for (const link of ["?place=pigeonnier", "?place=place.pigeonnier", "?sel=place.pigeonnier"]) {
      expect(read(link)).toMatchObject({ subject: { kind: "place", id: "pigeonnier" }, obsolete: true, invalid: false });
    }
    expect(read("?coin=old%20pigeonnier")).toMatchObject({ subject: null, obsolete: false, invalid: true });
  });
  it("canonicalises once without clobbering unrelated params", () => {
    expect(canonicalizeSubjectSearch("?t=6.5&coin=usdc-circle&chart=1")).toBe("?t=6.5&chart=1&sel=ship.usdc-circle");
    expect(canonicalizeSubjectSearch("?chain=Ethereum&debug")).toBe("?debug=&sel=chain.ethereum");
    expect(canonicalizeSubjectSearch("?chain=ethereum&ship=x&debug")).toBe("?debug=&sel=ship.x"); // alias precedence; all aliases dropped
    expect(canonicalizeSubjectSearch("?place=lighthouse")).toBe("?sel=place.pharos");
    const once = canonicalizeSubjectSearch("?coin=usdc-circle&t=12")!;
    expect(canonicalizeSubjectSearch(once)).toBeNull(); // idempotent
    expect(read(once)).toEqual({ subject: { kind: "ship", id: "usdc-circle" }, chart: false, obsolete: false, invalid: false });
    expect(canonicalizeSubjectSearch("?sel=chain.base&coin=usdc-circle")).toBeNull();
    expect(canonicalizeSubjectSearch("?t=6")).toBeNull();
    expect(canonicalizeSubjectSearch("?coin=%%%")).toBeNull();
    expect(canonicalizeSubjectSearch("")).toBeNull();
  });
});

describe("the Red Passage's one identity", () => {
  it("reads passage (sel, alias, legacy fragment) as the-roads, and writes only the-roads", () => {
    const roads = { kind: "place", id: "the-roads" };
    expect(parseSubject("place.passage")).toEqual(roads);
    expect(parseSubjectUrl(new URL("https://example.org/?place=passage"))).toMatchObject({ subject: roads, invalid: false, alias: "place" });
    expect(parseSubjectUrl(new URL("https://example.org/?sel=place.passage"))).toMatchObject({ subject: roads, invalid: false });
    expect(parseSubjectUrl(new URL("https://example.org/#sel=place.passage"))).toMatchObject({ subject: roads, invalid: false });
    expect(formatSubject({ kind: "place", id: "passage" })).toBe("place.the-roads");
    expect(canonicalizeSubjectSearch("?place=passage&t=6")).toBe("?t=6&sel=place.the-roads");
    expect(pickToSubject({ kind: "landmark", id: "passage" })).toEqual(roads);
    expect(subjectToPick({ kind: "place", id: "passage" })).toEqual({ kind: "landmark", id: "the-roads" });
    // other kinds keep their ids as given
    expect(parseSubject("ship.passage")).toEqual({ kind: "ship", id: "passage" });
  });
});

describe("comparison folio links (?cmp=)", () => {
  it("reads up to three distinct coins or chains, counting invalid and truncated entries without guessing", async () => {
    const { parseCompareSearch } = await import("./selection-link");
    expect(parseCompareSearch("?cmp=usdc-circle,chain.ethereum,ship.tether")).toEqual({
      subjects: [{ kind: "ship", id: "usdc-circle", bare: true }, { kind: "chain", id: "ethereum" }, { kind: "ship", id: "tether" }], invalid: 0, truncated: 0,
    });
    expect(parseCompareSearch("?cmp=coin.USDC-Circle,,bad%20id,usdc-circle,a,b,c")).toEqual({
      subjects: [{ kind: "ship", id: "usdc-circle" }, { kind: "ship", id: "usdc-circle", bare: true }, { kind: "ship", id: "a", bare: true }], invalid: 1, truncated: 2,
    });
    expect(parseCompareSearch("?coin=usdc-circle")).toEqual({ subjects: [], invalid: 0, truncated: 0 });
  });
  it("enforces the 128-character limit on the complete emitted token and counts overflow beyond 16 parts", async () => {
    const { formatCompare, parseCompareSearch } = await import("./selection-link");
    for (const kind of ["ship", "chain"] as const) {
      const id = "x".repeat(127 - kind.length);
      expect(formatCompare([{ kind, id }])).toBe(`${kind}.${id}`);
      expect(formatCompare([{ kind, id: id + "x" }])).toBeNull();
    }
    const bare = "x".repeat(128);
    expect(formatCompare([{ kind: "ship", id: bare, bare: true }])).toBe(bare);
    const entries = Array.from({ length: 18 }, (_, i) => `ship.c${i}`);
    expect(parseCompareSearch(`?cmp=${entries.join(",")},, %20,`)).toMatchObject({ invalid: 0, truncated: 15 });
  });
  it("never disturbs sel or the friendly aliases, and rewrites only cmp", async () => {
    const { withCompareSearch, formatCompare } = await import("./selection-link");
    expect(parseSubjectUrl(new URL("https://x.org/?cmp=chain.ethereum&coin=usdc-circle"))).toMatchObject({ subject: { kind: "ship", id: "usdc-circle" }, alias: "coin" });
    expect(parseSubjectUrl(new URL("https://x.org/?sel=chain.ethereum&cmp=usdc-circle"))).toMatchObject({ subject: { kind: "chain", id: "ethereum" }, invalid: false });
    expect(canonicalizeSubjectSearch("?cmp=a,b&chain=ethereum")).toBe("?cmp=a%2Cb&sel=chain.ethereum");
    expect(withCompareSearch("?sel=ship.usdc-circle&t=6", [{ kind: "ship", id: "usdc-circle" }, { kind: "chain", id: "ethereum" }])).toBe("?sel=ship.usdc-circle&t=6&cmp=ship.usdc-circle,chain.ethereum");
    expect(withCompareSearch("?cmp=a&sel=ship.x", [])).toBe("?sel=ship.x");
    expect(formatCompare([])).toBeNull();
  });
});

describe("restrike links", () => {
  it("round-trips the pose and proof lens at fixed precision and rejects out-of-range poses", async () => {
    const { formatRestrike, parseRestrikeSearch, restrikeUrl } = await import("./selection-link");
    const pose = { target: [12.345, 3.21, -98.76] as [number, number, number], distance: 300.04, pitchDeg: 26.123, yawDeg: 370, fovDeg: 25 };
    expect(formatRestrike(pose)).toBe("12.3,3.2,-98.8,300,26.12,10,25");
    const url = new URL(restrikeUrl({ kind: "ship", id: "usdc-circle" }, pose, "aizuri-e"));
    expect(url.searchParams.get("sel")).toBe("ship.usdc-circle");
    expect(parseRestrikeSearch(url.search)).toEqual({ pose: { target: [12.3, 3.2, -98.8], distance: 300, pitchDeg: 26.12, yawDeg: 10, fovDeg: 25 }, lens: "aizuri-e" });
    expect(new URL(restrikeUrl(null, pose, "nishiki-e")).searchParams.has("lens")).toBe(false);
    for (const bad of ["1,2,3", "1,2,3,0,10,10,25", "1,2,3,100,95,10,25", "1,2,3,100,10,10,300", "a,2,3,100,10,10,25", "1e9,2,3,100,10,10,25"]) {
      expect(parseRestrikeSearch(`?restrike=${bad}`)).toBeNull();
    }
    expect(parseRestrikeSearch("?restrike=1,2,3,100,10,10,25&lens=scarlet")).toEqual({ pose: { target: [1, 2, 3], distance: 100, pitchDeg: 10, yawDeg: 10, fovDeg: 25 }, lens: null });
    expect(formatRestrike({ ...pose, distance: NaN })).toBeNull();
  });
});
