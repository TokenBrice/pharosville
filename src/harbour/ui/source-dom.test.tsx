// @vitest-environment jsdom
import { useSyncExternalStore } from "react";
import type { Services } from "../engine/services";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectedFixtures, TRUTH_COIN_ID, TRUTH_NOW, upstreamFixtures, type UpstreamFixtures } from "../__fixtures__/projection";
import { PHAROSVILLE_ENDPOINT_REGISTRY } from "@shared/lib/pharosville-endpoint-registry";
import { HarbourFeed } from "../data/fetch";
import { buildHarbourModel } from "../model/build";
import type { EndpointKey, HarbourModel } from "../model/types";
import { Freshness } from "./bits";
import { CornerMark } from "./CornerMark";
import { transportCopy } from "./feed-health";
import * as digest from "./harbour-report/digest";
import * as reports from "./harbour-report/report";
import { DispatchSlip } from "./DispatchSlip";
import { HoverTag } from "./HoverTag";
import { Ledger } from "./Ledger";
import { SidePanel } from "./Panel";
import { coverageLabel, readingCoverage, readingSentence, useReadingNow } from "./source-state";
import type { PickHit } from "./services";
import type { UIState } from "./store";
import { newLedgerContext, type LedgerContext } from "./ledger-state";

const { state, services, store } = vi.hoisted(() => {
  const state = { ledger: undefined as LedgerContext | undefined, model: null as HarbourModel | null, selected: null as PickHit | null, hover: null as PickHit | null, ledgerOpen: true, chartMode: false, reducedMotion: true, tick: 0 };
  const services = new Map<string, unknown>() as Services;
  const listeners = new Set<() => void>();
  return { state, services, store: {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    updateLedger: (patch: Partial<LedgerContext>) => { state.ledger = { ...state.ledger!, ...patch }; for (const fn of listeners) fn(); },
    ctx: { services }, getSnapshot: () => state, select: vi.fn(), set: vi.fn(), goHome: vi.fn(),
    holdHover: vi.fn(), boat: (id: string) => state.model?.boats.find((b) => b.id === id), underWay: () => 0, boatsInZone: () => [],
    whereaboutsOf: () => ({ kind: "moored", place: "Ethereum" }),
  } };
});
vi.mock("./hooks", () => ({
  useStore: () => store, useUI: () => state,
  useUISlice: (select: (s: UIState) => unknown) => useSyncExternalStore(store.subscribe, () => select(state as UIState)),
  usePresence: (open: boolean) => [open, open], useSticky: (value: unknown) => value,
  useFrame: () => {}, useFrameWrite: () => {}, touchFirst: () => false,
}));
vi.mock("./measurements", () => ({ useMeasurements: () => ({ invalidate: () => {} }), setStyle: () => {} }));
vi.mock("../audio/SoundToggle", () => ({ SoundToggle: () => null, SoundMutePill: () => null }));

const feeds: HarbourFeed[] = [];
const keys = Object.keys(PHAROSVILLE_ENDPOINT_REGISTRY) as EndpointKey[];
async function setup(mutate: (upstream: UpstreamFixtures) => void = () => {}, opts: { unavailable?: EndpointKey[]; warning?: EndpointKey[] } = {}) {
  const input = upstreamFixtures(); mutate(input);
  const projected = projectedFixtures(input);
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    const key = keys.find((k) => PHAROSVILLE_ENDPOINT_REGISTRY[k].path === path)!;
    return opts.unavailable?.includes(key) ? new Response("unavailable", { status: 503 })
      : new Response(JSON.stringify(projected[key]), { headers: opts.warning?.includes(key) ? { Warning: '110 - "Response is stale"' } : {} });
  }));
  const feed = new HarbourFeed({ now: () => Date.now(), setTimer: () => 0, clearTimer: () => {}, isHidden: () => false });
  await feed.start(); feeds.push(feed); services.set("feed", feed);
  state.model = buildHarbourModel(feed.payloads, TRUTH_NOW);
  return feed;
}
function panel(hit: PickHit) { state.selected = hit; return render(<SidePanel onClose={() => {}} />); }
const landmark = (id: string): PickHit => ({ kind: "landmark", id });
/** UI AD N2 sets a reading's UTC stamp in a nowrap span: a sentence is matched by its element's whole text. */
const whole = (text: string) => (_: string, el: Element | null) => el?.textContent === text && ![...(el?.children ?? [])].some((c) => c.textContent === text);
function parity(hit: PickHit, sentence: string) {
  state.hover = hit;
  let ui = render(<HoverTag />);
  expect(within(ui.container).getAllByText(whole(sentence)).length).toBeGreaterThan(0);
  ui.unmount(); state.hover = null;
  ui = panel(hit);
  expect(within(ui.container).getAllByText(whole(sentence)).length).toBeGreaterThan(0);
  ui.unmount();
  ui = render(<Ledger onClose={() => {}} />);
  expect(within(ui.container).getAllByText(whole(sentence)).length).toBeGreaterThan(0);
  ui.unmount();
}

beforeEach(() => {
  window.innerWidth = 1600; state.ledger = newLedgerContext(); vi.useFakeTimers(); vi.setSystemTime(TRUTH_NOW); services.clear(); state.model = null; state.selected = null; state.hover = null;
  window.history.replaceState({}, "", "/?intro=0");
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
});
afterEach(() => { cleanup(); for (const feed of feeds.splice(0)) feed.stop(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("selected vessel record", () => {
  it("shows live whereabouts in the header and keeps a measured zero alongside unavailable periods", async () => {
    await setup();
    const where = vi.spyOn(store, "whereaboutsOf");
    const ui = panel({ kind: "boat", id: TRUTH_COIN_ID });
    expect(ui.container.querySelector("header .hb-sub")?.textContent).toContain("moored off Ethereum");
    where.mockReturnValue({ kind: "sailing", place: "Tron" });
    state.tick++;
    ui.rerender(<SidePanel onClose={() => {}} />);
    expect(ui.container.querySelector("header .hb-sub")?.textContent).toContain("sailing to Tron");
    const supply = within(screen.getByRole("heading", { name: "Supply (USD)" }).closest("section")!);
    expect(supply.getByText("7 d").parentElement?.textContent).toContain("0.00%");
    expect(supply.getAllByText("Comparison unavailable.")).toHaveLength(2);
  });

  it("collapses wholly missing comparisons into one note without losing the dated supply source", async () => {
    await setup((u) => { delete (u.stablecoins.peggedAssets as Record<string, unknown>[])[0].circulatingPrevWeek; });
    panel({ kind: "boat", id: TRUTH_COIN_ID });
    const supply = within(screen.getByRole("heading", { name: "Supply (USD)" }).closest("section")!);
    expect(supply.getByRole("note").textContent).toBe("No comparisons for 24 h, 7 d or 30 d.");
    expect(supply.queryByText("Comparison unavailable.")).toBeNull();
    // a current source keeps its dated sentence once, in the folio's one verification footer
    expect(supply.queryByText(whole("Supply: current. Updated 2026-11-08 11:59:00 UTC."))).toBeNull();
    const provenance = document.querySelector<HTMLElement>(".hb-provenance")!;
    expect(within(provenance).getByText(whole("Supply: current. Updated 2026-11-08 11:59:00 UTC."))).toBeTruthy();
  });
});

describe("projected source sentences in hover, panel and ledger", () => {
  it("shares the installed Titan name between hover and panel, independent of supply class", async () => {
    await setup();
    const hit = { kind: "boat", id: TRUTH_COIN_ID } as const;
    let variant = "titan_usdc";
    services.set("picking", { hullVariant: () => variant, pick: vi.fn(), screenPosition: vi.fn(), setSelected: vi.fn(), setHover: vi.fn() });
    state.hover = hit;
    const tag = render(<HoverTag />);
    expect(screen.getByText("astrolabe deceres")).toBeTruthy();
    tag.unmount();
    const record = panel(hit);
    expect(screen.getByText(/^USD Coin · astrolabe deceres/)).toBeTruthy();
    expect(screen.getByText("Supply class · large")).toBeTruthy();
    variant = "usd_merchant_large";
    record.rerender(<SidePanel onClose={() => {}} />);
    expect(screen.getByText(/^USD Coin · merchantman/)).toBeTruthy();
  });

  it.each([
    ["Supply", { kind: "boat", id: TRUTH_COIN_ID }], ["Chain comparisons", { kind: "harbour", id: "Ethereum" }],
    ["PSI", landmark("pharos")], ["Peg readings", landmark("shoals")], ["Stress readings", landmark("storm-mast")],
    ["Safety grades", landmark("registry")], ["Flow readings", landmark("mint")],
  ] as const)("%s uses its own projected source on all three surfaces", async (reading, hit) => {
    await setup();
    parity(hit, `${reading}: current. Updated 2026-11-08 11:59:00 UTC.`);
  });

  it.each([
    ["current", "Supply: current. Updated 2026-11-08 11:59:00 UTC."],
    ["stale", "Supply: stale. Last observed 2026-11-08 10:00:00 UTC."],
    ["unknown", "Supply: unavailable. Source freshness is unverified."],
  ] as const)("%s source evidence has DOM parity", async (stateKind, sentence) => {
    await setup((u) => {
      if (stateKind === "stale") u.stablecoins._meta = { updatedAt: TRUTH_NOW / 1000 - 7200, ageSeconds: 7200, status: "stale" };
      if (stateKind === "unknown") delete u.stablecoins._meta;
    });
    expect(state.model!.truth.stablecoins.state).toBe(stateKind);
    parity({ kind: "boat", id: TRUTH_COIN_ID }, sentence);
    if (stateKind === "unknown") {
      panel({ kind: "boat", id: TRUTH_COIN_ID });
      expect(screen.getAllByText("Last received values").length).toBeGreaterThan(0);
      expect(within(screen.getByRole("heading", { name: "Supply (USD)" }).closest("section")!).getByText("$1.00B")).toBeTruthy();
    }
  });

  it("unavailable peg and stress endpoints cannot claim clear water or Calm", async () => {
    await setup(() => {}, { unavailable: ["pegSummary", "stress"] });
    parity(landmark("shoals"), "Peg readings: unavailable.");
    parity(landmark("storm-mast"), "Stress readings: unavailable.");
    panel(landmark("shoals"));
    expect(screen.queryByText(/clear water|No observed depegs|No coin is off/)).toBeNull();
  });

  it("current empty coverage and a zero-boat register are unavailable analytical observations", async () => {
    await setup((u) => { u.pegSummary.coins = []; u.stress.signals = {}; });
    parity(landmark("shoals"), "Peg readings: unavailable.");
    parity(landmark("storm-mast"), "Stress readings: unavailable.");
    await setup((u) => { u.stablecoins.peggedAssets = []; });
    expect(readingCoverage(state.model, "pegSummary")).toBe(0);
    panel(landmark("shoals"));
    expect(screen.queryByText(/No off-peg coins were observed/)).toBeNull();
  });

  it("fully observed zero uses the same bounded empty observation in all three surfaces", async () => {
    await setup();
    parity(landmark("shoals"), "No off-peg coins were observed among covered coins.");
    parity(landmark("storm-mast"), "No Alert-or-worse signals were observed among covered coins.");
  });

  it("partial coverage discloses its share without renormalizing off-peg supply", async () => {
    await setup((u) => {
      const first = (u.stablecoins.peggedAssets as Array<Record<string, unknown>>)[0];
      first.circulating = { peggedUSD: 60e6 }; first.chainCirculating = { Ethereum: { current: 60e6 } };
      (u.stablecoins.peggedAssets as unknown[]).push({ ...first, id: "not-covered", symbol: "NONE", circulating: { peggedUSD: 40e6 }, chainCirculating: { Ethereum: { current: 40e6 } } });
      (u.pegSummary.coins as Array<Record<string, unknown>>)[0].activeDepeg = true;
    });
    expect(readingCoverage(state.model, "pegSummary")).toBe(0.6);
    expect(state.model!.readings.seaState.offPegShare).toBe(0.6);
    parity(landmark("shoals"), "Peg readings: partial. Observed across 60% of tracked supply. Peg readings: current. Updated 2026-11-08 11:59:00 UTC.");
    parity(landmark("storm-mast"), "Stress readings: partial. Observed across 60% of tracked supply. Stress readings: current. Updated 2026-11-08 11:59:00 UTC.");
    panel(landmark("shoals"));
    expect(screen.getByText("At least 60% of tracked supply is observed off peg.")).toBeTruthy();
  });

  it("keeps the weather caption and the stress disclosure in agreement for nearly complete supply", async () => {
    await setup((u) => {
      const first = (u.stablecoins.peggedAssets as Array<Record<string, unknown>>)[0];
      (u.stablecoins.peggedAssets as unknown[]).push({ ...first, id: "unread", circulating: { peggedUSD: 1 }, chainCirculating: {} });
    });
    panel(landmark("storm-mast"));
    expect(screen.getByText(/Stress readings: partial. Observed across 99.99%/)).toBeTruthy();
    expect(screen.getByText(/covering 99.99% of tracked supply/)).toBeTruthy();
  });

  it("discloses non-zero coverage that rounds below a percent as partial, never 0%", async () => {
    await setup((u) => {
      const first = (u.stablecoins.peggedAssets as Record<string, unknown>[])[0];
      (u.stablecoins.peggedAssets as unknown[]).push({
        ...first, id: "whale-unobserved", symbol: "WHALE",
        circulating: { peggedUSD: 1e15 }, chainCirculating: { Ethereum: { current: 1e15 } },
      });
    });
    const share = readingCoverage(state.model, "pegSummary")!;
    expect(share).toBeGreaterThan(0);
    expect(coverageLabel(share)).toBe("<1%");
    expect(readingSentence(state.model, "pegSummary")).toContain("Peg readings: partial. Observed across <1% of tracked supply.");
    panel(landmark("storm-mast"));
    expect(screen.getByText(/covering <1% of tracked supply/)).toBeTruthy();
  });

  it("stale partial coverage retains both qualifications and never rounds into full coverage", async () => {
    await setup((u) => {
      u.pegSummary._meta = { updatedAt: TRUTH_NOW / 1000 - 7200, ageSeconds: 7200, status: "stale" };
      const first = (u.stablecoins.peggedAssets as Array<Record<string, unknown>>)[0];
      (u.stablecoins.peggedAssets as unknown[]).push({ ...first, id: "tiny-unobserved", circulating: { peggedUSD: 1 }, chainCirculating: {} });
      (u.pegSummary.coins as Array<Record<string, unknown>>)[0].activeDepeg = true;
    });
    parity(landmark("shoals"), "Peg readings: partial. Observed across 99.99% of tracked supply. Peg readings: stale. Last observed 2026-11-08 10:00:00 UTC.");
    panel(landmark("shoals"));
    expect(screen.getByText("At least 99.99% of tracked supply is observed off peg.")).toBeTruthy();
    expect(screen.queryByText(/At least 100%/)).toBeNull();
  });

  it.each([[true, false, "stress signals"], [false, true, "depeg events"], [true, true, "stress signals and depeg events"]] as const)("PSI qualification %s/%s survives projection into all three surfaces", async (dewsUnavailable, depegEventsUnavailable, missing) => {
    await setup((u) => { (u.stability.current as Record<string, unknown>).inputDegradation = { dewsUnavailable, depegEventsUnavailable }; });
    parity(landmark("pharos"), `Computed without ${missing}. A horn shutter narrows the beam until those inputs return.`);
  });

  it.each([false, true])("Warning 110 stays stale with undated source %s in all three surfaces", async (undated) => {
    const feed = await setup((u) => { if (undated) delete u.stablecoins._meta; }, { warning: ["stablecoins"] });
    parity({ kind: "boat", id: TRUTH_COIN_ID }, undated ? "Supply: stale. Source freshness is unverified." : "Supply: stale. Last observed 2026-11-08 11:59:00 UTC.");
    render(<CornerMark />);
    expect(screen.getByRole("status").textContent).toContain("Refresh delayed — showing saved readings.");
    expect(feed.payloads.stablecoins!.staleFallback).toBe(true);
  });

  it("mixed boat sections carry independent sources and missing rows have explanatory words", async () => {
    await setup((u) => {
      u.stress._meta = { updatedAt: TRUTH_NOW / 1000 - 7200, ageSeconds: 7200, status: "stale" };
      delete u.safetyGrades._meta;
      u.pegSummary.coins = [];
    });
    panel({ kind: "boat", id: TRUTH_COIN_ID });
    for (const key of ["stablecoins", "pegSummary", "stress", "safetyGrades", "mintBurn"] as const) expect(screen.getAllByText(whole(readingSentence(state.model, key))).length).toBeGreaterThan(0);
    expect(screen.getByText("No peg reading is available for this coin.")).toBeTruthy();
    expect(screen.getByText("Last received grade: A.")).toBeTruthy();
    expect(within(screen.getByRole("heading", { name: "Supply (USD)" }).closest("section")!).getByText("$1.00B")).toBeTruthy();
  });

  it("the ship panel prints each source's foot once, all in one verification footer while every feed is current", async () => {
    await setup();
    panel({ kind: "boat", id: TRUTH_COIN_ID });
    const section = (name: string) => screen.getByRole("heading", { name }).closest("section")!;
    expect(screen.getAllByText(whole(readingSentence(state.model, "stablecoins")))).toHaveLength(1);
    for (const name of ["Supply (USD)", "Supply by chain", "Signals"]) expect(section(name).querySelector(".hb-foot")).toBeNull();
    const provenance = document.querySelector<HTMLElement>(".hb-provenance")!;
    const feet = [...provenance.querySelectorAll(":scope > .hb-foot")];
    expect(feet.length).toBeGreaterThan(1);
    expect(new Set(feet.map((f) => f.textContent)).size).toBe(feet.length);
    expect(within(provenance).getByText(whole(readingSentence(state.model, "stablecoins")))).toBeTruthy();
    expect(provenance.querySelector("summary")!.textContent).toMatch(/^All \d+ feeds current/);
  });

  it("the harbour panel prints the chains foot once: Chain health reads the comparisons' foot", async () => {
    await setup();
    panel({ kind: "harbour", id: "Ethereum" });
    expect(screen.getAllByText(whole(readingSentence(state.model, "chains")))).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Chain health" }).closest("section")!.querySelector(".hb-foot")).toBeNull();
  });

  it("an unverified PSI remains a labelled retained value", async () => {
    await setup((u) => { delete u.stability._meta; });
    parity(landmark("pharos"), "PSI: unavailable. Source freshness is unverified.");
    panel(landmark("pharos"));
    expect(screen.getByText("Last received values")).toBeTruthy();
    expect(screen.getAllByText("91.0")[0]).toBeTruthy();
  });

  it("one visible-disclosure clock advances source ages without rebuilding the model and stops on close", async () => {
    await setup();
    const model = state.model!;
    const ui = render(<><Freshness model={model} source="stablecoins" /><Freshness model={model} source="chains" /></>);
    expect(vi.getTimerCount()).toBe(1);
    expect(screen.getAllByText("Observed just now.")).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(screen.getAllByText("Observed 3 min ago.")).toHaveLength(2);
    expect(state.model).toBe(model);
    ui.unmount(); expect(vi.getTimerCount()).toBe(0);
  });

  it("chain holdings and comparisons, Registry and movers expose their actual source", async () => {
    await setup((u) => { delete u.chains._meta; });
    const ui = panel({ kind: "harbour", id: "Ethereum" });
    expect(screen.getAllByText(whole(readingSentence(state.model, "stablecoins"))).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Chain comparisons: unavailable. Source freshness is unverified.").length).toBeGreaterThan(0);
    ui.unmount(); const registry = panel(landmark("registry"));
    expect(screen.getByText(whole(readingSentence(state.model, "safetyGrades")))).toBeTruthy();
    registry.unmount(); panel(landmark("harbourmaster"));
    expect(screen.getByText("Chain comparisons: unavailable. Source freshness is unverified.")).toBeTruthy();
  });
});

describe("transport health remains independent from observation freshness", () => {
  it("shows delays after two failures, clears on recovery, and lists all seven log sources", async () => {
    const feed = await setup();
    const truth = state.model!.truth;
    render(<CornerMark />);
    const ui = panel(landmark("keeperslog"));
    expect(ui.container.querySelectorAll("tbody tr")).toHaveLength(7);
    vi.mocked(fetch).mockResolvedValue(new Response("down", { status: 503 }));
    await act(async () => { await feed.refresh("stablecoins"); });
    expect(screen.queryByText("Refresh delayed — showing saved readings.")).toBeNull();
    await act(async () => { await feed.refresh("stablecoins"); });
    expect(screen.getAllByText(/Refresh delayed — showing saved readings\./).length).toBeGreaterThan(1);
    expect(state.model!.truth).toBe(truth);
    vi.mocked(fetch).mockImplementation(async (path) => {
      const key = keys.find((k) => PHAROSVILLE_ENDPOINT_REGISTRY[k].path === String(path))!;
      return new Response(JSON.stringify(projectedFixtures()[key]));
    });
    await act(async () => { await feed.refresh("stablecoins"); });
    expect(screen.queryByText(/Refresh delayed/)).toBeNull();
  });

  it("offline advisory changes neither source truth nor timestamps and clears on reconnect", async () => {
    await setup(); const truth = state.model!.truth;
    render(<CornerMark />);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await act(async () => { window.dispatchEvent(new Event("offline")); await Promise.resolve(); });
    expect(screen.getByRole("status").textContent).toContain("You’re offline. Showing saved readings.");
    expect(state.model!.truth).toBe(truth);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event("online")); await Promise.resolve(); });
    expect(screen.getByRole("status").textContent).not.toContain("offline");
    expect(screen.getByRole("status").textContent).not.toContain("Refreshing overdue readings.");
  });

  it("only an admitted overdue request says refreshing, and settlement clears it", async () => {
    const feed = await setup(); render(<CornerMark />);
    let resolve!: (response: Response) => void;
    const projected = projectedFixtures();
    vi.mocked(fetch).mockImplementation(async (path) => {
      if (path === "/api/stablecoins") return new Promise<Response>((r) => { resolve = r; });
      const key = keys.find((k) => PHAROSVILLE_ENDPOINT_REGISTRY[k].path === String(path))!;
      return new Response(JSON.stringify(projected[key]));
    });
    await act(async () => {
      vi.setSystemTime(TRUTH_NOW + 1_000_000);
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(feed.refreshingOverdue).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("Refreshing overdue readings.");
    await act(async () => { resolve(new Response(JSON.stringify(projected.stablecoins))); await feed.refresh("stablecoins"); });
    expect(feed.refreshingOverdue).toBe(false);
    expect(screen.getByRole("status").textContent).not.toContain("Refreshing overdue readings.");
  });

  it("no saved fleet and malformed readings use C's exact variants", () => {
    expect(transportCopy({}, false)).toBe("You’re offline. Fleet readings unavailable.");
    expect(transportCopy({ stablecoins: { data: null, meta: null, fetchedAtMs: null, error: "down", failureStreak: 1 } }, true)).toBe("Fleet readings unavailable.");
    const saved = { data: { peggedAssets: [] }, meta: null, fetchedAtMs: TRUTH_NOW };
    expect(transportCopy({ stablecoins: { ...saved, failureStreak: 2, failureKind: "invalid-payload" } }, true)).toBe("A reading could not be used. Showing saved readings.");
    expect(transportCopy({ stablecoins: saved }, true)).toBe("");
  });
});

describe("the visible reading clock", () => {
  it("keeps the clock stable across renders and advances for a new model between ticks", () => {
    function Probe({ min = 0 }) { return <span data-testid="reading-now">{useReadingNow(min)}</span>; }
    const ui = render(<Probe />);
    expect(ui.getByTestId("reading-now").textContent).toBe(String(TRUTH_NOW));
    vi.setSystemTime(TRUTH_NOW + 45_000);
    ui.rerender(<Probe />);
    expect(ui.getByTestId("reading-now").textContent).toBe(String(TRUTH_NOW));
    ui.rerender(<Probe min={TRUTH_NOW + 45_000} />);
    expect(ui.getByTestId("reading-now").textContent).toBe(String(TRUTH_NOW + 45_000));
    ui.unmount();
  });
});


describe("truth-review PSI provenance and comparisons", () => {
  it.each(["pharos", "chartroom"])("dates %s's live score from its installed computedAt, not publication or a newer feed", async (id) => {
    const feed = await setup((input) => {
      input.stability._meta = { updatedAt: TRUTH_NOW / 1000, ageSeconds: 0, status: "fresh" };
      Object.assign(input.stability.current as object, { score: 91, computedAt: TRUTH_NOW / 1000 - 3600 });
    });
    const snapshot = feed.payloads.stability!;
    feed.payloads.stability = { ...snapshot, data: { ...snapshot.data!, current: { ...snapshot.data!.current!, score: 50, computedAt: TRUTH_NOW / 1000 - 1800 } } };
    const ui = panel(landmark(id));
    expect(ui.container.querySelector(".hb-chart-now title")?.textContent).toBe("Now · 91.0 · 2026-11-08 11:00:00 UTC");
    fireEvent.click(screen.getByText("View values"));
    expect(within(screen.getByRole("table")).getByRole("rowheader", { name: "Now · 2026-11-08 11:00:00" })).toBeTruthy();
  });

  it.each(["pharos", "chartroom"])("omits %s's now mark when the installed computedAt is absent", async (id) => {
    await setup((input) => { delete (input.stability.current as Record<string, unknown>).computedAt; });
    const ui = panel(landmark(id));
    expect(ui.container.querySelector(".hb-chart-now")).toBeNull();
    fireEvent.click(screen.getByText("View values"));
    expect(within(screen.getByRole("table")).queryByRole("rowheader", { name: /^Now/ })).toBeNull();
  });

  it.each(["pharos", "chartroom"])("withholds %s's range across methodology versions", async (id) => {
    await setup((input) => { input.stability.history = [
      { date: TRUTH_NOW / 1000 - 86400, score: 90, methodologyVersion: "v1" },
      { date: TRUTH_NOW / 1000, score: 40, methodologyVersion: "v2" },
    ]; });
    const ui = panel(landmark(id));
    const range = within(ui.container).getByText("Observation range").nextElementSibling;
    expect(range?.textContent).toBe("Comparison unavailable across methodology versions.");
  });
});

it.each(["stale register", "no observations"])("does not announce false calm for %s", async (mode) => {
  await setup((u) => {
    if (mode === "no observations") { u.pegSummary.coins = []; u.stress.signals = {}; }
  });
  if (mode === "stale register") state.model!.truth.stablecoins.state = "stale";
  render(<DispatchSlip />);
  fireEvent.click(screen.getByRole("button", { name: /Harbour dispatch/ }));
  expect(screen.queryByText(/alerts|No coin is observed off peg|No coin is at Alert/)).toBeNull();
});

it("keeps the installed chain period when the live feed has advanced", async () => {
  const feed = await setup();
  services.set("model-payloads", structuredClone(feed.payloads));
  const row = feed.payloads.chains!.data!.chains[0];
  row.change7dPct = 0.5;
  row.change24hPct = 0.5;
  feed.payloads.chains!.fetchedAtMs = TRUTH_NOW + 30000;
  panel({ kind: "harbour", id: "Ethereum" });
  expect(screen.getByText("+0.40%")).toBeTruthy();
  expect(screen.queryByText("+50.0%")).toBeNull();
});

it("reports a confirmed depeg even without a numeric deviation", async () => {
  await setup((u) => {
    Object.assign((u.pegSummary.coins as object[])[0], { activeDepeg: true, currentDeviationBps: null });
  });
  panel(landmark("shoals"));
  expect(screen.getByText("1 boat observed off peg")).toBeTruthy();
  expect(screen.queryByText(/Peg readings unavailable|Positions are last observed|Peg readings: unavailable/)).toBeNull();
});

it("does not reparse the reports on five fleet ticks and shows the installed mover", async () => {
  const feed = await setup();
  services.set("model-payloads", feed.payloads);
  feed.payloads.chains!.data!.chains[0].change24hPct = 0.05;
  const observe = vi.spyOn(digest, "browserObservation"), report = vi.spyOn(reports, "harbourReport");
  const ui = panel(landmark("harbourmaster"));
  expect(screen.getByText(/Largest 24 h gain · Ethereum/)).toBeTruthy();
  const disclosure = screen.getByText("Harbour report").closest("details")!;
  disclosure.open = true;
  fireEvent(disclosure, new Event("toggle"));
  expect(observe).toHaveBeenCalled();
  expect(report).toHaveBeenCalled();
  observe.mockClear(); report.mockClear();
  for (let tick = 1; tick <= 5; tick++) {
    vi.setSystemTime(TRUTH_NOW + tick * 1000);
    state.tick = tick;
    ui.rerender(<SidePanel onClose={() => {}} />);
  }
  expect(observe).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});
