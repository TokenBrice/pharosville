import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred } from "../engine/deferred";
import { buildSimLayout } from "./layout-graph";
import { buildPlan, legTimes, seedLegTimes, type BoatPlan } from "./plan";
import { planPathRequests, reservePlanHolds } from "./plan-paths";
import { outingSeed, seedOutings } from "./outings";
import { matchingSeeds } from "./seeds";

vi.mock("./layout-graph", () => ({ buildSimLayout: vi.fn(() => ({ slots: [] })) }));
vi.mock("./plan", () => ({ buildPlan: vi.fn(), legTimes: vi.fn(() => [["exact", {}]]), seedLegTimes: vi.fn() }));
vi.mock("./outings", () => ({ outingSeed: vi.fn(() => ({ lanes: [1] })), seedOutings: vi.fn() }));
vi.mock("./seeds", () => ({ matchingSeeds: vi.fn() }));
vi.mock("./plan-paths", () => ({ buildPlanLegPath: vi.fn(), pathKey: vi.fn(), planPathRequests: vi.fn(), pathBuffers: vi.fn(() => new Set()), reservePlanHolds: vi.fn(() => []) }));

beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function worker(fetcher: ReturnType<typeof vi.fn>) {
  const scope = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: vi.fn() };
  vi.stubGlobal("self", scope); vi.stubGlobal("fetch", fetcher);
  await import("./warm-legs.worker");
  return scope;
}

function typedCalls(scope: { postMessage: ReturnType<typeof vi.fn> }): Array<[Record<string, unknown>, Transferable[]?]> {
  return scope.postMessage.mock.calls as Array<[Record<string, unknown>, Transferable[]?]>;
}

describe("seed request overlap", () => {
  it("retains circuit reservations for late rejected paths after transferring the initial plan", async () => {
    const scope = await worker(vi.fn().mockResolvedValue(Response.json({ legs: [], outings: {} })));
    vi.mocked(matchingSeeds).mockResolvedValue(true);
    scope.onmessage!({ data: { type: "warm", layout: { piers: [] }, coast: null } });
    await vi.waitFor(() => expect(scope.postMessage).toHaveBeenCalledTimes(2));
    const boat = { id: "boat", kind: "circuit", segStart: Float64Array.of(0), segEnd: Float64Array.of(100), segKind: Uint8Array.of(1), segSlot: Int32Array.of(0), segFrom: Int32Array.of(0), segLoop: Uint8Array.of(0) } as BoatPlan;
    vi.mocked(buildPlan).mockReturnValue({ key: "fleet", boats: [boat], stats: {} } as ReturnType<typeof buildPlan>);
    vi.mocked(planPathRequests).mockReturnValue({ now: [], soon: [] });
    scope.postMessage.mockImplementation((message, transfer) => structuredClone(message, transfer ? { transfer } : undefined));
    scope.onmessage!({ data: { type: "prepare", id: 1, model: { planKey: "fleet", boats: [{ state: "circuit" }] }, nowMs: 0, knownPlainPaths: [] } });
    await vi.waitFor(() => expect(boat.segKind.byteLength).toBe(0));
    scope.onmessage!({ data: { type: "paths", id: 2, planRevision: 1, layoutKey: "fleet", legs: [] } });
    await vi.waitFor(() => expect(scope.postMessage).toHaveBeenCalledTimes(4));
    const retained = vi.mocked(reservePlanHolds).mock.calls.at(-1)![1] as BoatPlan[];
    expect(retained[0].segKind).toEqual(Uint8Array.of(1));
    expect(typedCalls(scope).at(-1)![0]).toMatchObject({ id: 2, holds: [] });
  });

  it.each([true, false])("fetches before any coast message, retaining seed match=%s behavior without posting the seed payload", async (matches) => {
    const response = deferred<Response>(), fetcher = vi.fn(() => response.promise);
    const scope = await worker(fetcher);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(buildSimLayout).not.toHaveBeenCalled();
    const seeds = { legs: [["seed", {}]], outings: { lanes: [] } };
    response.resolve(Response.json(seeds));
    await Promise.resolve();
    expect(scope.postMessage).not.toHaveBeenCalled();
    const layout = { piers: [] };
    vi.mocked(matchingSeeds).mockResolvedValue(matches);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    scope.onmessage!({ data: { type: "warm", layout, coast: null } });
    await vi.waitFor(() => expect(scope.postMessage).toHaveBeenCalledTimes(2));
    expect(matchingSeeds).toHaveBeenCalledWith(seeds, layout, null);
    if (matches) {
      expect(seedLegTimes).toHaveBeenCalledWith(expect.anything(), seeds.legs);
      expect(seedOutings).toHaveBeenCalledWith(expect.anything(), seeds.outings);
      expect(legTimes).not.toHaveBeenCalled(); expect(outingSeed).not.toHaveBeenCalled();
    } else {
      expect(seedLegTimes).not.toHaveBeenCalled(); expect(seedOutings).not.toHaveBeenCalled();
      expect(legTimes).toHaveBeenCalledOnce(); expect(outingSeed).toHaveBeenCalledOnce();
    }
    const calls = typedCalls(scope);
    expect(calls[0]![0]).toEqual({ type: "fields", field: null, keepOff: null });
    expect(calls[1]![0]).toEqual({ ready: true });
    for (const [message] of calls) {
      expect("legs" in message).toBe(false);
      expect("outings" in message).toBe(false);
    }
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("posts copied obstacle distance arrays once before seeds resolve, never detaching worker-owned fields", async () => {
    const fieldDist = Float32Array.of(1, 2, 3, 4), keepDist = Float32Array.of(5, 6, 7, 8);
    const built = {
      slots: [],
      field: { minX: 1, minZ: 2, cell: 2, nx: 2, nz: 2, dist: fieldDist },
      keepOff: { minX: 1, minZ: 2, cell: 2, nx: 2, nz: 2, dist: keepDist },
    } as unknown as ReturnType<typeof buildSimLayout>;
    vi.mocked(buildSimLayout).mockReturnValue(built);
    const response = deferred<Response>(), fetcher = vi.fn(() => response.promise);
    vi.mocked(matchingSeeds).mockResolvedValue(true);
    const scope = await worker(fetcher);
    let copied: Record<string, unknown> | null = null;
    scope.postMessage.mockImplementation((message, transfer) => {
      const clone = structuredClone(message, transfer ? { transfer } : undefined) as Record<string, unknown>;
      if (clone.type === "fields") copied = clone;
      return clone;
    });
    scope.onmessage!({ data: { type: "warm", layout: { piers: [] }, coast: null } });
    await vi.waitFor(() => expect(scope.postMessage).toHaveBeenCalledOnce());
    const [fieldsMessage, transfer] = typedCalls(scope)[0]!;
    const field = fieldsMessage.field as { dist: Float32Array }, keepOff = fieldsMessage.keepOff as { dist: Float32Array };
    const clonedField = (copied as unknown as { field: { dist: Float32Array }; keepOff: { dist: Float32Array } }).field;
    const clonedKeepOff = (copied as unknown as { field: { dist: Float32Array }; keepOff: { dist: Float32Array } }).keepOff;
    expect(Array.from(clonedField.dist)).toEqual([1, 2, 3, 4]);
    expect(Array.from(clonedKeepOff.dist)).toEqual([5, 6, 7, 8]);
    expect(transfer).toHaveLength(2);
    expect(new Set(transfer).size).toBe(2);
    expect(transfer).not.toContain(fieldDist.buffer);
    expect(transfer).not.toContain(keepDist.buffer);
    // The transferred copies are detached by structuredClone; the worker's retained originals are intact.
    expect(field.dist.byteLength).toBe(0); expect(keepOff.dist.byteLength).toBe(0);
    expect(fieldDist.byteLength).toBe(16); expect(Array.from(fieldDist)).toEqual([1, 2, 3, 4]);
    expect(keepDist.byteLength).toBe(16); expect(Array.from(keepDist)).toEqual([5, 6, 7, 8]);
    response.resolve(Response.json({ legs: [], outings: {} }));
    await vi.waitFor(() => expect(scope.postMessage).toHaveBeenCalledTimes(2));
    expect(typedCalls(scope)[1]![0]).toEqual({ ready: true });
  });

  it("keeps an early seed transport rejection non-fatal and falls back to exact layout answers", async () => {
    const scope = await worker(vi.fn().mockRejectedValue(new Error("seed transfer failed")));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(scope.postMessage).not.toHaveBeenCalled();
    scope.onmessage!({ data: { type: "warm", layout: { piers: [] }, coast: null } });
    await vi.waitFor(() => expect(scope.postMessage).toHaveBeenCalledTimes(2));
    expect(legTimes).toHaveBeenCalledOnce(); expect(outingSeed).toHaveBeenCalledOnce();
    expect(seedLegTimes).not.toHaveBeenCalled(); expect(seedOutings).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    const calls = typedCalls(scope);
    expect(calls[0]![0]).toMatchObject({ type: "fields" });
    expect(calls[1]![0]).toEqual({ ready: true });
    expect(calls.some(([m]) => "error" in m)).toBe(false);
  });

  it("reports a failed HTTP seed response non-fatally without applying partial seeds", async () => {
    const scope = await worker(vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    scope.onmessage!({ data: { type: "warm", layout: { piers: [] }, coast: null } });
    await vi.waitFor(() => expect(scope.postMessage).toHaveBeenCalledTimes(2));
    expect(warn).toHaveBeenCalled();
    expect(seedLegTimes).not.toHaveBeenCalled(); expect(seedOutings).not.toHaveBeenCalled();
    expect(legTimes).toHaveBeenCalledOnce(); expect(outingSeed).toHaveBeenCalledOnce();
    expect(typedCalls(scope)[1]![0]).toEqual({ ready: true });
    expect(typedCalls(scope).some(([m]) => "error" in m)).toBe(false);
  });
});
