import { describe, expect, it, vi } from "vitest";
import { truthCopy } from "../truth-copy";
import { reportFixture } from "../../__fixtures__/report";
import { browserObservation, createReadingSession, LEGACY_READING_KEY, MARK_LIMIT, parseObservation, parseRing, READING_KEY, READING_LIMIT, returnDigest, serializeObservation, serializeRing, shoalsChange, soundingDelta, visitMark, visitTrail, watchSlip, type BrowserObservation, type ReadingStorage } from "./digest";

const now = Date.UTC(2026, 10, 8, 12);
function observation(at = now): BrowserObservation {
  const f = reportFixture(() => {}, at);
  return browserObservation(f.model, f.payloads, at)!;
}
function storage(raw: string | null = null): ReadingStorage {
  let value = raw;
  return { getItem: vi.fn(() => value), setItem: vi.fn((_k, v) => { value = v; }), removeItem: vi.fn(() => { value = null; }) };
}
const lines = (previous: BrowserObservation | null, current: BrowserObservation | null) => returnDigest(previous, current).map((r) => r.text);

describe("one bounded browser observation", () => {
  it("has no first-visit comparison, saves once and freezes the prior baseline", () => {
    const prior = observation(now - 86400e3), current = observation();
    const disk = storage(serializeObservation(prior)), session = createReadingSession(() => disk, now);
    expect(session.getSnapshot().prior).toEqual(prior);
    expect(session.save(current)).toBe(true);
    expect(session.getSnapshot().prior).toEqual(prior);
    expect(session.save(observation(now + 1))).toBe(false);
    expect(disk.setItem).toHaveBeenCalledTimes(1);
    expect(disk.setItem).toHaveBeenCalledWith(READING_KEY, serializeRing({ last: current, marks: [visitMark(prior), visitMark(current)] }));
    const first = createReadingSession(() => storage(), now);
    expect(lines(first.getSnapshot().prior, current)).toEqual(["Comparison unavailable."]);
    expect(first.save(current)).toBe(true);
    expect(first.getSnapshot().prior).toBeNull();
    expect(lines(prior, current)[0]).toBe("Compared with this browser's reading at 2026-11-07 12:00:00 UTC.");
  });

  it("treats the old observation schema as no baseline", () => {
    const old = JSON.stringify({ ...observation(), version: 1 });
    expect(createReadingSession(() => storage(old), now).getSnapshot().prior).toBeNull();
    const wire = JSON.parse(serializeObservation(observation()));
    expect(wire.v).toBe(3);
    for (const v of [1, 2, 4]) expect(parseObservation(JSON.stringify({ ...wire, v }), now)).toBeNull();
  });

  it("silently tolerates corrupt records and denied reads/writes/removals", () => {
    for (const raw of ["{", "null", "[]", "{}", JSON.stringify({ ...observation(), version: 4 })]) {
      expect(createReadingSession(() => storage(raw), now).getSnapshot().prior).toBeNull();
    }
    const denied = createReadingSession(() => { throw new Error("denied"); }, now);
    expect(denied.getSnapshot().unavailable).toBe(true);
    expect(denied.save(observation())).toBe(false);
    expect(() => denied.forget()).not.toThrow();
    const disk = storage(serializeObservation(observation(now - 1)));
    disk.setItem = () => { throw new Error("quota"); };
    disk.removeItem = () => { throw new Error("denied"); };
    const session = createReadingSession(() => disk, now);
    expect(session.save(observation())).toBe(false);
    expect(session.getSnapshot().unavailable).toBe(true);
    expect(lines(session.getSnapshot().unavailable ? null : session.getSnapshot().prior, observation())).toEqual(["Comparison unavailable."]);
    expect(() => session.forget()).not.toThrow();
    expect(session.getSnapshot().prior).toBeNull();
  });

  it("rejects oversized UTF-8, malformed, non-finite, future, duplicate and inconsistent records", () => {
    expect(parseObservation(" ".repeat(READING_LIMIT + 1), now)).toBeNull();
    expect(parseObservation("é".repeat(READING_LIMIT / 2 + 1), now)).toBeNull();
    const bad: Array<(r: BrowserObservation) => void> = [
      (r) => { r.savedAt = now + 1; },
      (r) => { r.sourceTimes.stability = now + 1; },
      (r) => { r.psi.date = now + 1; },
      (r) => { r.psi.score = Infinity; },
      (r) => { r.psi.score = -1; },
      (r) => { r.psi.method = " "; },
      (r) => { r.supply.push(r.supply[0]); },
      (r) => { r.pegs.push(r.pegs[0]); },
      (r) => { r.supply[0].usd = -1; },
      (r) => { r.supply[0].buckets = ["same", "same"]; },
      (r) => { r.pegs[0].id = "outside-supply"; },
      (r) => { r.supply = []; },
    ];
    for (const mutate of bad) { const record = observation(); mutate(record); expect(parseObservation(serializeObservation(record), now)).toBeNull(); }
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const disk = storage(), session = createReadingSession(() => disk, now);
    expect(session.save({ ...observation(), supply: [] })).toBe(false);
    expect(session.canSave()).toBe(true);
    expect(session.save(observation(now + 1))).toBe(true);
    expect(disk.setItem).toHaveBeenCalledOnce();
    clock.mockRestore();
  });

  it("round-trips interned identities and rejects broken references and unknown fields", () => {
    const record = observation();
    record.supply[0].buckets = ["peggedUSD", "peggedEUR"];
    record.pegs[0].method = "peg-row-2";
    const raw = serializeObservation(record);
    expect(parseObservation(raw, now)).toEqual(record);
    const mutations = [
      (w: Record<string, unknown>) => { w.g = 999; },
      (w: Record<string, unknown>) => { (w.p as unknown[])[3] = 999; },
      (w: Record<string, unknown>) => { (w.e as unknown[][])[0][0] = 999; },
      (w: Record<string, unknown>) => { (w.e as unknown[][])[0][2] = 999; },
      (w: Record<string, unknown>) => { (w.c as unknown[][])[0][3] = 999; },
      (w: Record<string, unknown>) => { w.extra = true; },
    ];
    for (const mutate of mutations) {
      const wire = JSON.parse(raw) as Record<string, unknown>;
      mutate(wire);
      expect(parseObservation(JSON.stringify(wire), now)).toBeNull();
    }
  });

  it("records admitted current coherent sources only, preserving zero and null supply", () => {
    const f = reportFixture();
    f.model.hasFleet = false;
    expect(browserObservation(f.model, f.payloads, now)).toBeNull();
    f.model.hasFleet = true;
    for (const key of ["stablecoins", "stability", "pegSummary"] as const) {
      f.model.truth[key].state = "stale";
      expect(browserObservation(f.model, f.payloads, now)).toBeNull();
      f.model.truth[key].state = "current";
    }
    f.payloads.stability!.fetchedAtMs!++;
    expect(browserObservation(f.model, f.payloads, now)).toBeNull();
    const zero = reportFixture((u) => {
      const rows = u.stablecoins.peggedAssets as Array<Record<string, unknown>>;
      rows[0].circulating = { peggedUSD: 0 }; rows[1].circulating = { peggedUSD: null };
      (u.stability.current as Record<string, unknown>).score = 0;
    });
    const record = browserObservation(zero.model, zero.payloads, now)!;
    expect(record.psi.score).toBe(0);
    expect(record.supply.find((r) => r.id === "usdc-circle")!.usd).toBe(0);
    expect(record.supply.find((r) => r.id === "tether")!.usd).toBeNull();
    zero.model.readings.psi.score = null;
    expect(browserObservation(zero.model, zero.payloads, now)).toBeNull();
    expect(browserObservation(null, {}, now)).toBeNull();
  });

  it("keeps sanitized incomplete supply out of saved totals and digest movers", () => {
    const f = reportFixture((u) => { (u.stablecoins.peggedAssets as Array<Record<string, unknown>>)[0].circulating = { peggedUSD: 10e6, peggedEUR: null }; });
    const current = browserObservation(f.model, f.payloads, now)!;
    expect(current.supply.find((r) => r.id === "usdc-circle")!.usd).toBeNull();
    expect(parseObservation(serializeObservation(current), now)).toEqual(current);
    const prior = observation(now - 1);
    prior.supply.find((r) => r.id === "usdc-circle")!.usd = 8e6;
    expect(lines(prior, current).some((s) => s.startsWith("USDC:"))).toBe(false);
    expect(lines(prior, current)).toContain("1 coins lack a comparable reading.");
  });

  it("never compares PSI when either input coverage is degraded or unknown, even if flags match", () => {
    for (const field of ["dewsUnavailable", "depegEventsUnavailable"] as const) {
      for (const degradation of [true, null]) {
        for (const side of ["prior", "current", "both"]) {
          const prior = observation(now - 1), current = observation();
          if (side !== "current") prior.psi[field] = degradation;
          if (side !== "prior") current.psi[field] = degradation;
          const line = lines(prior, current).find((s) => s.startsWith("PSI"))!;
          expect(line).toContain("PSI comparison unavailable.");
          if (degradation === true) expect(line).toContain(truthCopy({ kind: "psi-qualification", [field]: true }));
        }
      }
    }
    const f = reportFixture((u) => { delete (u.stability.current as Record<string, unknown>).inputDegradation; });
    expect(browserObservation(f.model, f.payloads, now)!.psi.dewsUnavailable).toBeNull();
  });

  it("compares only compatible PSI and peg methods/coverage; reports coverage separately", () => {
    const prior = observation(now - 86400e3), current = observation();
    prior.psi.score = 0; current.psi.score = 1;
    expect(lines(prior, current).some((s) => s.includes("+1.0 points."))).toBe(true);
    current.psi.method = "psi-2"; current.pegMethod = "peg-2";
    expect(lines(prior, current)).toContain("PSI comparison unavailable.");
    expect(lines(prior, current)).toContain("Off-peg comparison unavailable.");
    current.psi.method = `${prior.psi.method} `;
    const untrimmed = parseObservation(serializeObservation(current), now)!;
    expect(untrimmed.psi.method).toBe(current.psi.method);
    expect(lines(prior, untrimmed)).toContain("PSI comparison unavailable.");
    current.psi.method = prior.psi.method; current.psi.dewsUnavailable = true;
    expect(lines(prior, current).find((s) => s.startsWith("PSI"))).toContain("PSI comparison unavailable.");
    current.pegMethod = prior.pegMethod;
    current.pegs[0].method = "peg-row-2";
    expect(lines(prior, current)).toContain("Off-peg comparison unavailable.");
    current.pegs = [{ ...prior.pegs[0], offPeg: true }, { id: "new", offPeg: true, method: "peg-1" }];
    current.supply = [current.supply[0], { id: "new", symbol: "NEW", usd: 2e6, buckets: ["peggedUSD"] }];
    expect(lines(prior, current)).toContain("Off-peg coins among 1 comparable covered coins: 0 in the saved reading; 1 in this reading.");
    expect(lines(prior, current)).toContain("Coverage changes: 1 added and 1 removed supply IDs; 1 added and 0 removed covered peg IDs.");
    expect(lines(prior, current).join(" ")).not.toMatch(/while.*away|entered|left|issued|minted/);
    expect(lines(current, prior)).toEqual(["Comparison unavailable."]);
  });

  it("ranks at most three matched complete supply differences, suppresses null/bucket changes and keeps zeros", () => {
    const prior = observation(now - 1), current = observation();
    prior.supply = ["z", "d", "b", "a", "null", "bucket"].map((id) => ({ id, symbol: id, usd: id === "null" ? null : 0, buckets: ["peggedUSD"] }));
    current.supply = prior.supply.map((r) => ({ ...r, usd: 1e6, buckets: r.id === "bucket" ? ["peggedEUR"] : r.buckets }));
    const movers = returnDigest(prior, current).filter((r) => r.text.endsWith("reported USD supply value."));
    expect(movers.map((r) => r.text)).toEqual(["a: +$1.00M reported USD supply value.", "b: +$1.00M reported USD supply value.", "d: +$1.00M reported USD supply value."]);
    expect(movers.every((r) => !r.inputs.some(([key]) => key.includes("%")))).toBe(true);
  });

  it("forgets disk and frozen baseline and prevents this visit from silently saving it again", () => {
    const disk = storage(serializeObservation(observation(now - 1))), session = createReadingSession(() => disk, now), fn = vi.fn();
    const unsubscribe = session.subscribe(fn);
    session.forget();
    expect(disk.removeItem).toHaveBeenCalledWith(READING_KEY);
    expect(session.getSnapshot().prior).toBeNull();
    expect(session.canSave()).toBe(false);
    expect(session.save(observation())).toBe(false);
    expect(fn).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("bounds UTF-8 size and validates serialization/save of a full 625-coin fleet with 350 covered peg rows", () => {
    const f = reportFixture((u) => {
      const base = (u.stablecoins.peggedAssets as Array<Record<string, unknown>>)[0];
      u.stablecoins.peggedAssets = Array.from({ length: 625 }, (_, i) => ({ ...base, id: `stablecoin-test-coin-${i}`, symbol: `C${i}`, circulating: { peggedUSD: i * 1e6 } })) as typeof u.stablecoins.peggedAssets;
      u.pegSummary.coins = Array.from({ length: 350 }, (_, i) => ({ id: `stablecoin-test-coin-${i}`, currentDeviationBps: 0, activeDepeg: false, pegScore: 100, methodologyVersion: "peg-1" }));
    });
    const record = browserObservation(f.model, f.payloads, now)!;
    expect(record).not.toBeNull();
    const serialized = serializeObservation(record), bytes = new TextEncoder().encode(serialized).byteLength;
    const disk = storage(), session = createReadingSession(() => disk, now);
    expect(session.save(record)).toBe(true);
    expect(record.supply).toHaveLength(625);
    expect(record.pegs).toHaveLength(350);
    expect(parseObservation(serialized, now)).toEqual(record);
    expect(bytes).toBeLessThanOrEqual(READING_LIMIT - 8 * 1024);
  });
});

describe("the harbour remembers (pharosville.reading.v2)", () => {
  function keyed(entries: Record<string, string> = {}) {
    const disk = new Map(Object.entries(entries));
    return { disk, store: { getItem: vi.fn((k: string) => disk.get(k) ?? null), setItem: vi.fn((k: string, v: string) => { disk.set(k, v); }), removeItem: vi.fn((k: string) => { disk.delete(k); }) } };
  }

  it("salvages valid marks and last from a damaged ring", () => {
    const last = observation(), early = visitMark(observation(now - 60000));
    const wire = JSON.parse(serializeRing({ last, marks: [early, visitMark(last)] })!);
    wire.marks.splice(1, 0, ["broken"]);
    wire.marks[2][1][3] = now + 1;
    expect(parseRing(JSON.stringify(wire), now)).toEqual({ last, marks: [early, visitMark(last)] });
  });

  it("respects deletion before a queued save and appends to the latest disk marks", () => {
    const first = observation(now - 60000), second = observation(now - 30000), last = observation();
    const { disk, store } = keyed({ [READING_KEY]: serializeObservation(first) });
    const session = createReadingSession(() => store, now);
    disk.set(READING_KEY, serializeRing({ last: second, marks: [visitMark(first), visitMark(second)] })!);
    expect(session.save(last)).toBe(true);
    expect(parseRing(disk.get(READING_KEY)!, now)?.marks).toHaveLength(3);
    const pending = createReadingSession(() => store, now);
    disk.clear();
    expect(pending.save(last)).toBe(false);
    expect(pending.getSnapshot().prior).toBeNull();
    expect(disk.size).toBe(0);
  });

  it("migrates a v1 snapshot losslessly into the v2 ring and retires the v1 key only after v2 is written", () => {
    const prior = observation(now - 86400e3), current = observation();
    prior.supply[0].buckets = ["peggedEUR", "peggedUSD"];
    const { disk, store } = keyed({ [LEGACY_READING_KEY]: serializeObservation(prior) });
    const session = createReadingSession(() => store, now);
    expect(session.getSnapshot().prior).toEqual(prior);
    expect(session.getSnapshot().marks).toEqual([visitMark(prior)]);
    expect(session.save(current)).toBe(true);
    expect(disk.has(LEGACY_READING_KEY)).toBe(false);
    const ring = parseRing(disk.get(READING_KEY)!, now + 1)!;
    expect(ring.last).toEqual(current);
    expect(ring.marks).toEqual([visitMark(prior), visitMark(current)]);
    const next = createReadingSession(() => store, now + 1);
    expect(next.getSnapshot().prior).toEqual(current);
    expect(next.getSnapshot().marks).toHaveLength(2);
  });

  it("keeps the whole record within 64 KiB, dropping the oldest marks first and keeping at most MARK_LIMIT", () => {
    const last = observation();
    const marks = Array.from({ length: 80 }, (_, i) => ({ ...visitMark(observation(now - (80 - i) * 3600e3)), offPeg: Array.from({ length: 60 }, (_, j) => `stablecoin-with-a-long-id-${i}-${j}`) }));
    const raw = serializeRing({ last, marks: [...marks, visitMark(last)] })!;
    expect(new TextEncoder().encode(raw).byteLength).toBeLessThanOrEqual(READING_LIMIT);
    const ring = parseRing(raw, now)!;
    expect(ring.marks.length).toBeLessThanOrEqual(MARK_LIMIT);
    expect(ring.marks.at(-1)!.savedAt).toBe(last.savedAt);
    expect(ring.marks.length).toBeLessThan(MARK_LIMIT); // the size bound bit before the count bound
    expect(ring.last).toEqual(last);
  });

  it("rejects a disordered or future mark list but keeps the valid latest observation", () => {
    const last = observation(), early = visitMark(observation(now - 7200e3));
    const raw = serializeRing({ last, marks: [visitMark(last), early] })!;
    expect(parseRing(raw, now)).toEqual({ last, marks: [visitMark(last)] });
    expect(parseRing(serializeRing({ last: null, marks: [{ ...early, savedAt: now + 5 }] })!, now)).toEqual({ last: null, marks: [] });
    expect(parseRing("{\"v\":2,\"last\":null,\"marks\":[],\"x\":1}", now)).toBeNull();
  });

  it("forgets both keys", () => {
    const { disk, store } = keyed({ [LEGACY_READING_KEY]: serializeObservation(observation(now - 1)), [READING_KEY]: "{}" });
    createReadingSession(() => store, now).forget();
    expect(disk.size).toBe(0);
  });

  it("names coins newly on and off the Shoals among comparable peg readings, with exact observation times, never 'while away'", () => {
    const prior = observation(now - 2 * 86400e3), current = observation();
    prior.pegs[0].offPeg = true; current.pegs[0].offPeg = false;
    expect(shoalsChange(prior, current)).toEqual({ entered: [], left: ["USDC"], comparable: 1, unmatchedPrev: 0, unmatchedCur: 0 });
    const text = lines(prior, current);
    expect(text[1]).toBe("2.0 days between the two readings. This browser recorded nothing in between, so this compares two moments, not the path between them.");
    expect(text).toContain("On peg now, off peg in the saved reading: USDC.");
    // Removing the only previously off-peg coin while one unchanged coin remains must disclose the gap.
    const priorGap = observation(now - 86400e3);
    priorGap.pegs = [{ id: "usdc-circle", offPeg: false, method: "peg-1" }, { id: "usdx", offPeg: true, method: "peg-1" }];
    const curGap = observation();
    curGap.pegs = [{ id: "usdc-circle", offPeg: false, method: "peg-1" }];
    expect(shoalsChange(priorGap, curGap)).toEqual({ entered: [], left: [], comparable: 1, unmatchedPrev: 1, unmatchedCur: 0 });
    const gapSlip = watchSlip(priorGap, curGap, []);
    expect(gapSlip.join(" ")).toContain("1 comparable coin");
    expect(gapSlip.join(" ")).toContain("1 uncompared");
    current.pegMethod = "peg-2";
    expect(shoalsChange(prior, current)).toBeNull();
    expect(lines(prior, current).join(" ")).not.toContain("off peg in the saved reading");
  });

  it("folds the watch into an honest slip and feeds the Sounding Stone only verified deltas", () => {
    const prior = observation(now - 86400e3), current = observation();
    prior.psi.score = 60; current.psi.score = 62.5; current.supply[0].usd! += 2e9;
    const d = soundingDelta(prior, current);
    expect(d).toMatchObject({ previousAtMs: prior.savedAt, currentAtMs: current.savedAt, psi: { from: 60, to: 62.5 }, supply: { count: 2 }, shoals: { entered: [], left: [] } });
    expect(d.supply!.to - d.supply!.from).toBe(2e9);
    const slip = watchSlip(prior, current, [visitMark(prior)]);
    expect(slip[0]).toBe("Watch slip · 2026-11-07 12:00:00 UTC → 2026-11-08 12:00:00 UTC");
    expect(slip[1]).toBe("PSI 60.0 → 62.5 (+2.5)");
    expect(slip[2]).toBe("Supply (2 comparable coins) $15.0M → $2.02B");
    current.psi.dewsUnavailable = true;
    expect(soundingDelta(prior, current).psi).toBeNull();
    expect(watchSlip(prior, current, [])[1]).toBe("PSI: not comparable");
    expect(soundingDelta(null, current)).toEqual({ previousAtMs: null, currentAtMs: null, psi: null, supply: null, shoals: null });
    expect(watchSlip(null, current, [])).toEqual(["Watch slip: no comparable earlier reading in this browser."]);
  });

  it("traces PSI across three or more remembered readings, marking incomparable ones", () => {
    const a = observation(now - 2 * 86400e3), b = observation(now - 86400e3), c = observation();
    b.psi.dewsUnavailable = true;
    expect(visitTrail([visitMark(a)], c)).toBeNull();
    expect(visitTrail([visitMark(a), visitMark(b)], c)!.text).toBe("PSI across your last 3 readings: 91.0 (2026-11-06) → not comparable (2026-11-07) → 91.0 (2026-11-08).");
  });
});
