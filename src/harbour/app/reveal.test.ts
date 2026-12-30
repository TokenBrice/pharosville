// @vitest-environment jsdom
import type { ServiceMap, Services } from "../engine/services";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderedFleetState } from "../engine/types";

import { BootFailure, type BootFailureKind, type HarbourLifecycle } from "../engine/failure";
import { deferred } from "../engine/deferred";

interface TestEngine {
  canPublish: boolean;
  lifecycle(state: HarbourLifecycle): void;
  start: ReturnType<typeof vi.fn>;
  abort: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  ctx: { services: Services };
  listeners: Set<(state: RenderedFleetState) => void>;
  render(state: RenderedFleetState): void;
}
const harness = vi.hoisted(() => ({
  engines: [] as TestEngine[],
  preload: vi.fn(async () => {}),
  init: vi.fn(async () => {}),
  mountUI: vi.fn((..._args: unknown[]) => vi.fn()),
  report: vi.fn(),
  hang: false,
  hung: [] as Array<(reason: Error) => void>,
  order: [] as string[],
}));
vi.mock("../engine/engine", () => ({
  Engine: class {
    ctx = { services: new Map<string, unknown>([
      ["feed", { payloads: {} }],
      ["model", { hasFleet: false, boats: [] }],
      ["readiness", { revision: 0, boats: 0, prepared: false }],
      ["simulation-status", { unavailable: false }],
    ]) as Services };
    listeners = new Set<(state: RenderedFleetState) => void>();
    constructor() { harness.engines.push(this); }
    add() { return this; }
    init = harness.init;
    canPublish = true;
    lifecycleListeners = new Set<(state: HarbourLifecycle) => void>();
    onLifecycle(cb: (state: HarbourLifecycle) => void) { this.lifecycleListeners.add(cb); return () => this.lifecycleListeners.delete(cb); }
    lifecycle(state: HarbourLifecycle) { this.canPublish = state.state === "READY" || (state.state === "BOOTING" && !state.code); for (const cb of this.lifecycleListeners) cb(state); }
    start = vi.fn(() => { harness.order.push("start"); });
    abort = vi.fn();
    dispose = vi.fn();
    onRendered(cb: (state: RenderedFleetState) => void) { this.listeners.add(cb); return () => this.listeners.delete(cb); }
    render(state: RenderedFleetState) { for (const cb of this.listeners) cb(state); }
  },
}));
vi.mock("../systems", () => ({ SYSTEMS: [] }));
vi.mock("../ui/mount", () => ({
  // the import settles only once its exports are read: a pending `then` stands in for a hanging chunk
  get then() { return harness.hang ? (_: unknown, reject: (reason: Error) => void) => { harness.hung.push(reject); } : undefined; },
  mountHarbourUI: (...args: unknown[]) => { harness.order.push("mount"); return harness.mountUI(...args); },
}));
vi.mock("../ui/details", () => ({ preloadDetails: harness.preload }));
vi.mock("../../error-reporter", () => ({ reportClientError: harness.report }));
// The sweep's arrival drift-in (wake.ts) drives a real camera rig; this harness has none.
vi.mock("./wake", () => ({ wantsWake: () => false, startWake: () => () => undefined, arrivalFade: () => ({}) }));
import { readPresentation, presentationCopy } from "../ui/presentation";
import { HarbourApp, resetGraphicsRemountBudget } from "./harbour-app";

let root: Root | undefined;
let host: HTMLDivElement;
let warn: ReturnType<typeof vi.spyOn>;
const engine = () => harness.engines[harness.engines.length - 1];
const feed = () => engine().ctx.services.get("feed")! as unknown as { payloads: { stablecoins?: { data: unknown } } };
const readiness = () => engine().ctx.services.get("readiness")!;
const shown = () => document.documentElement.hasAttribute("data-pv-live");
const status = () => host.querySelector("[role=status]")?.textContent;
async function mount() {
  root = createRoot(host);
  await act(async () => { root!.render(createElement(HarbourApp)); });
}
function commit(revision: number, boats: number) {
  feed().payloads.stablecoins = { data: { peggedAssets: Array.from({ length: boats }, (_, id) => ({ id })) } };
  engine().ctx.services.set("model", { hasFleet: true, boats: Array.from({ length: boats }) } as unknown as ServiceMap["model"]);
  Object.assign(readiness(), { revision, boats, prepared: true });
}
async function frame(revision = 0, boats = 0, drawn?: number) {
  await act(async () => { engine().render({ revision, boats, ...(drawn === undefined ? {} : { drawn }) }); });
}
async function advance(ms: number) { await act(async () => { vi.advanceTimersByTime(ms); }); }

describe("composer-completed arrival reveal", () => {
  it("hands arrival focus to the wordmark before fading or removing links", async () => {
    await mount();
    const arrival = host.querySelector<HTMLElement>(".pv-arrival")!;
    const controls = host.querySelector(".pv-world")!.nextElementSibling!;
    const mark = document.createElement("button"); mark.className = "hb-mark-btn"; controls.append(mark);
    arrival.querySelector<HTMLElement>("a")!.focus();
    commit(1, 1); await frame(1, 1);
    expect(document.activeElement).toBe(mark); expect(arrival.inert).toBe(true);
    // Decision #4: the shell stands only through the 500 ms crossfade (plus 100 ms), not the old 1.2 s
    await advance(599); expect(arrival.isConnected).toBe(true);
    await advance(1); expect(arrival.isConnected).toBe(false); expect(document.activeElement).toBe(mark);
  });
  it("marks the first complete nonempty fleet once, separately from an earlier reveal", async () => {
    const mark = vi.spyOn(performance, "mark");
    await mount(); commit(1, 0); await frame(1, 0);
    commit(2, 10); await frame(1, 10); await frame(2, 9);
    expect(mark).not.toHaveBeenCalledWith("pv:first-complete-fleet");
    await frame(2, 10); await frame(2, 10);
    commit(3, 12); await frame(3, 12);
    expect(mark.mock.calls.filter(([key]) => key === "pv:first-complete-fleet")).toHaveLength(1);
  });
  it("keeps display integrity after reveal, including complete → partial → complete revisions", async () => {
    await mount(); commit(1, 12); await frame(1, 12);
    expect(readPresentation(engine().ctx)).toEqual({ status: "complete", revision: 1, displayed: 12, expected: 12 });
    await advance(1300);
    expect(host.querySelector(".pv-arrival")).toBeNull();
    commit(2, 15); await frame(1, 12);
    expect(presentationCopy(readPresentation(engine().ctx))).toBe("The fleet’s readings are still arriving; boats are not shown yet.");
    await frame(2, 10);
    expect(presentationCopy(readPresentation(engine().ctx))).toBe("10 of 15 boats displayed. This view is incomplete.");
    const same = readPresentation(engine().ctx);
    await frame(2, 10);
    expect(readPresentation(engine().ctx)).toBe(same);
    commit(3, 15); await frame(2, 10);
    expect(readPresentation(engine().ctx)).toBe(same);
    await frame(3, 15);
    expect(presentationCopy(readPresentation(engine().ctx))).toBe("");
    Object.assign(engine().ctx.services.get("simulation-status") as object, { unavailable: true });
    await frame(3, 15);
    expect(presentationCopy(readPresentation(engine().ctx))).toBe("The fleet could not be prepared. Readings remain available in Pharos analytics.");
  });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("requestIdleCallback", undefined);
    vi.stubGlobal("cancelIdleCallback", undefined);
    vi.clearAllMocks();
    harness.init.mockResolvedValue(undefined);
    harness.mountUI.mockImplementation(() => vi.fn());
    harness.order.length = 0;
    harness.hang = false;
    resetGraphicsRemountBudget();
    vi.spyOn(console, "error").mockImplementation(() => {});
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    harness.engines.length = 0;
    Object.defineProperty(window, "screen", { configurable: true, value: { width: 1200, height: 800 } });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    document.documentElement.removeAttribute("data-pv-live");
    document.body.innerHTML = '<div id="pv-poster"></div><div id="test-root"></div>';
    host = document.getElementById("test-root") as HTMLDivElement;
  });
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete window.__harbourStats;
  });

  it("terminates a rejected required kit despite prepared fleet data and allows an admitted retry", async () => {
    Object.defineProperty(window, "screen", { configurable: true, value: { width: 1200, height: 800 } });
    harness.init.mockRejectedValueOnce(new BootFailure("loading"));
    await mount(); commit(1, 12); await frame(1, 12);
    expect(shown()).toBe(false);
    expect(status()).toBe("The harbour’s scenery could not load. Check your connection and try again.");
    const old = engine(); expect(old.abort).toHaveBeenCalled(); expect(old.dispose).toHaveBeenCalled();
    const retry = host.querySelector("button")!;
    expect(retry.textContent).toBe("Retry harbour");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 719 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });
    await act(async () => retry.click()); expect(engine()).toBe(old);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    await act(async () => retry.click()); expect(engine()).not.toBe(old);
    commit(1, 0); await frame(1, 0); expect(shown()).toBe(true);
  });

  it("independently blocks every reveal outcome behind a graphics failure latch", async () => {
    await mount(); engine().canPublish = false;
    commit(1, 12); await frame(1, 12); await frame(1, 11); await advance(4000); await frame(1, 11);
    engine().ctx.services.set("model", { hasFleet: false, boats: [] } as unknown as ServiceMap["model"]);
    await frame(); await advance(3000); await frame();
    feed().payloads.stablecoins = { data: null }; await frame();
    expect(shown()).toBe(false); expect(harness.preload).not.toHaveBeenCalled();
  });

  it("ignores restoration after admission is withdrawn during boot", async () => {
    const boot = deferred(); harness.init.mockReturnValueOnce(boot.promise);
    await mount(); const old = engine();
    await act(async () => old.lifecycle({ state: "RECOVERING", code: "context-lost" }));
    expect(shown()).toBe(false);
    await act(async () => root!.unmount()); root = undefined;
    await act(async () => {
      old.lifecycle({ state: "BOOTING", code: "context-lost" }); boot.resolve();
    });
    expect(harness.engines).toHaveLength(1); expect(old.dispose).toHaveBeenCalled();
    expect(shown()).toBe(false);
    expect(harness.mountUI).not.toHaveBeenCalled();
  });

  it("mounts the overlay after engine.start and unmounts it with the world", async () => {
    await mount();
    await vi.dynamicImportSettled();
    await act(async () => {});
    expect(harness.order).toEqual(["start", "mount"]);
    expect(harness.mountUI).toHaveBeenCalledOnce();
    expect(harness.mountUI.mock.calls[0][0]).toBe(engine());
    const unmountUI = harness.mountUI.mock.results[0].value as ReturnType<typeof vi.fn>;
    await act(async () => { root!.unmount(); });
    root = undefined;
    await act(async () => {});
    expect(unmountUI).toHaveBeenCalledOnce();
  });

  it("does not mount the overlay when the engine is aborted after start before the UI chunk resolves", async () => {
    const boot = deferred();
    harness.init.mockReturnValueOnce(boot.promise);
    await mount();
    const world = engine();
    world.start.mockImplementationOnce(() => { harness.order.push("start"); world.canPublish = false; });
    await act(async () => { boot.resolve(); await boot.promise; });
    await vi.dynamicImportSettled();
    await act(async () => {});
    expect(world.start).toHaveBeenCalledOnce();
    expect(harness.mountUI).not.toHaveBeenCalled();
  });

  it("restores the poster during fade, remounts once after restoration, and requires action for another loss before a clean reveal", async () => {
    await mount(); commit(1, 12); await frame(1, 12);
    expect(shown()).toBe(true);
    const old = engine();
    await act(async () => old.lifecycle({ state: "RECOVERING", code: "context-lost" }));
    expect(shown()).toBe(false); expect(old.dispose).not.toHaveBeenCalled();
    expect(status()).toBe("The harbour’s graphics were interrupted. Restoring the view.");
    await advance(1500); expect(host.querySelector(".pv-arrival")).not.toBeNull();
    await act(async () => old.lifecycle({ state: "BOOTING", code: "context-lost" }));
    expect(old.dispose).toHaveBeenCalled(); expect(engine()).not.toBe(old);
    const restored = engine();
    // An incomplete reveal is not a clean settled world: the recovery budget stays spent.
    await vi.dynamicImportSettled();
    await act(async () => {});
    commit(2, 12); await frame(2, 11); await advance(3001); await frame(2, 11);
    expect(status()).toBe("Harbour ready; some boats could not be displayed.");
    await act(async () => restored.lifecycle({ state: "RECOVERING", code: "context-lost" }));
    expect(status()).toBe("The harbour’s graphics could not recover.");
    expect(host.querySelector("button")?.textContent).toBe("Retry harbour");
    await act(async () => restored.lifecycle({ state: "BOOTING", code: "context-lost" }));
    expect(engine()).toBe(restored);
  });

  it("resets the automatic remount budget once a world reaches a clean complete reveal", async () => {
    await mount(); commit(1, 12); await frame(1, 12);
    const old = engine();
    await act(async () => old.lifecycle({ state: "RECOVERING", code: "context-lost" }));
    await advance(1500);
    await act(async () => old.lifecycle({ state: "BOOTING", code: "context-lost" }));
    expect(old.dispose).toHaveBeenCalled();
    const restored = engine();
    expect(restored).not.toBe(old);
    commit(2, 12); await frame(2, 12); await advance(1300);
    expect(shown()).toBe(true);
    // Sustained healthy operation (30 s after reveal), not an immediate complete frame, replenishes the budget.
    await advance(30_000);
    // A long session's clean reveal leaves the next independent GPU reset its own automatic remount.
    await act(async () => restored.lifecycle({ state: "RECOVERING", code: "context-lost" }));
    await act(async () => restored.lifecycle({ state: "BOOTING", code: "context-lost" }));
    expect(restored.dispose).toHaveBeenCalled();
    expect(engine()).not.toBe(restored);
    commit(3, 12); await frame(3, 12);
    expect(shown()).toBe(true);
    expect(status()).toBe("The harbour is live.");
  });

  it("does not replenish the remount budget on complete frames and stops repeated post-reveal failures", async () => {
    await mount(); commit(1, 12); await frame(1, 12);
    const first = engine();
    await act(async () => first.lifecycle({ state: "RECOVERING", code: "context-lost" }));
    await act(async () => first.lifecycle({ state: "BOOTING", code: "context-lost" }));
    expect(first.dispose).toHaveBeenCalled();
    const restored = engine();
    expect(restored).not.toBe(first);
    commit(2, 12); await frame(2, 12); await frame(2, 12);
    expect(shown()).toBe(true);
    // A second failure shortly after reveal must fail honestly instead of starting another remount loop.
    await act(async () => restored.lifecycle({ state: "RECOVERING", code: "context-lost" }));
    expect(status()).toBe("The harbour’s graphics could not recover.");
    expect(host.querySelector("button")?.textContent).toBe("Retry harbour");
    await act(async () => restored.lifecycle({ state: "BOOTING", code: "context-lost" }));
    expect(engine()).toBe(restored);
  });

  it("keeps a live world when the overlay fails after startup and retries a bounded mount", async () => {
    harness.mountUI.mockImplementationOnce(() => { throw new Error("overlay chunk failed"); });
    await mount();
    await vi.dynamicImportSettled();
    await act(async () => {});
    expect(harness.mountUI).toHaveBeenCalledOnce();
    const live = engine();
    expect(live.abort).not.toHaveBeenCalled();
    expect(live.dispose).not.toHaveBeenCalled();
    commit(1, 12); await frame(1, 12);
    expect(shown()).toBe(true);
    expect(status()).toBe("The harbour is live.");
    await advance(750);
    await vi.dynamicImportSettled();
    await act(async () => {});
    expect(harness.mountUI).toHaveBeenCalledTimes(2);
    expect(live.abort).not.toHaveBeenCalled();
    expect(engine()).toBe(live);
  });

  it("bounds overlay mount retries without tearing down the live world", async () => {
    harness.mountUI.mockImplementation(() => { throw new Error("overlay still unavailable"); });
    await mount();
    await vi.dynamicImportSettled();
    await act(async () => {});
    expect(harness.mountUI).toHaveBeenCalledOnce();
    commit(1, 12); await frame(1, 12);
    expect(shown()).toBe(true);
    await advance(750);
    await vi.dynamicImportSettled();
    await act(async () => {});
    expect(harness.mountUI).toHaveBeenCalledTimes(2);
    await advance(1500);
    await vi.dynamicImportSettled();
    await act(async () => {});
    expect(harness.mountUI).toHaveBeenCalledTimes(3);
    await advance(10_000);
    await vi.dynamicImportSettled();
    await act(async () => {});
    expect(harness.mountUI).toHaveBeenCalledTimes(3);
    expect(engine().abort).not.toHaveBeenCalled();
  });

  it("reports an exhausted overlay once and leaves a recovery bar over the live world", async () => {
    harness.mountUI.mockImplementation(() => { throw new Error("overlay still unavailable"); });
    await mount();
    commit(1, 12); await frame(1, 12);
    for (const ms of [0, 750, 1500]) { await advance(ms); await vi.dynamicImportSettled(); await act(async () => {}); }
    expect(harness.mountUI).toHaveBeenCalledTimes(3);
    await advance(600);
    expect(host.querySelector(".pv-arrival")).toBeNull();
    const bar = host.querySelector<HTMLElement>(".pv-recovery")!;
    expect(bar.querySelector("[role=alert]")?.textContent).toBe("The harbour’s controls could not load.");
    for (const control of bar.querySelectorAll<HTMLElement>("button, a")) { control.focus(); expect(document.activeElement).toBe(control); }
    expect(bar.querySelector("button")?.textContent).toBe("Reload page");
    expect(bar.querySelector("a")?.getAttribute("href")).toBe("https://pharos.watch/");
    expect(engine().abort).not.toHaveBeenCalled();
    // one dedupe key: the reporter admits the first attempt and spends nothing on the retries
    expect(new Set(harness.report.mock.calls.map((call) => JSON.stringify(call)))).toEqual(new Set([JSON.stringify(["render", { code: "module-load" }, "harbour-ui-mount"])]));
  });

  it.each<[BootFailureKind, string]>([
    ["loading", "asset-load"], ["shader", "shader-link"], ["graphics-buffers", "renderer-create"],
    ["context-lost", "context-loss"], ["frames", "frame-failure"], ["unknown", "boot-failure"],
  ])("reports a %s boot failure as %s", async (kind, code) => {
    harness.init.mockRejectedValueOnce(new BootFailure(kind));
    await mount();
    expect(harness.report).toHaveBeenCalledExactlyOnceWith("render", { code }, `harbour-boot:${kind}`);
  });

  it("starts no engine in a window that shrank below the gate, and boots once the room is back", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 719 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });
    await mount();
    await act(async () => { window.dispatchEvent(new Event("resize")); });
    expect(harness.engines).toHaveLength(0);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 720 });
    await act(async () => { window.dispatchEvent(new Event("resize")); });
    expect(harness.engines).toHaveLength(1);
  });

  it("disposes the engine though the overlay's own teardown throws", async () => {
    harness.mountUI.mockImplementation(() => vi.fn(() => { throw new Error("overlay teardown failed"); }));
    await mount(); await vi.dynamicImportSettled(); await act(async () => {});
    expect(harness.mountUI).toHaveBeenCalledOnce();
    const world = engine();
    await act(async () => root!.unmount()); root = undefined;
    expect(world.dispose).toHaveBeenCalledOnce();
    expect(document.getElementById("pv-poster")).not.toBeNull();
  });

  it("keeps the budget spent while a restored world stays partial, and gives a manual retry its own", async () => {
    const lose = async (world: TestEngine) => {
      await act(async () => world.lifecycle({ state: "RECOVERING", code: "context-lost" }));
      await act(async () => world.lifecycle({ state: "BOOTING", code: "context-lost" }));
    };
    await mount(); commit(1, 12); await frame(1, 12);
    await lose(engine());
    commit(2, 12); await frame(2, 11); await advance(3001); await frame(2, 11);
    expect(status()).toBe("Harbour ready; some boats could not be displayed.");
    await advance(31_000); await frame(2, 11);
    const partial = engine();
    await lose(partial);
    expect(engine()).toBe(partial);
    expect(status()).toBe("The harbour’s graphics could not recover.");
    await act(async () => host.querySelector("button")!.click());
    const retried = engine();
    expect(retried).not.toBe(partial);
    await lose(retried);
    expect(engine()).not.toBe(retried);
  });

  it("disposes and recovers without waiting for a hanging overlay chunk", async () => {
    harness.hang = true;
    await mount(); commit(1, 12); await frame(1, 12);
    const first = engine();
    await act(async () => first.lifecycle({ state: "RECOVERING", code: "shader" }));
    await act(async () => {});
    expect(first.dispose).toHaveBeenCalledOnce();
    const second = engine();
    expect(second).not.toBe(first);
    await act(async () => root!.unmount()); root = undefined;
    await act(async () => {});
    expect(second.dispose).toHaveBeenCalledOnce();
    expect(harness.mountUI).not.toHaveBeenCalled();
    // settle them, or every later vi.dynamicImportSettled() waits on this test's imports
    expect(harness.hung.length).toBeGreaterThan(0);
    for (const reject of harness.hung.splice(0)) reject(new Error("abandoned chunk"));
    await act(async () => {});
    expect(harness.report).not.toHaveBeenCalled();
  });

  it("does not remount a world that failed while the remount waited for its boot", async () => {
    const boot = deferred(); harness.init.mockReturnValueOnce(boot.promise);
    await mount(); const world = engine();
    await act(async () => world.lifecycle({ state: "RECOVERING", code: "shader" }));
    await act(async () => world.lifecycle({ state: "FAILED", code: "shader" }));
    await act(async () => { boot.resolve(); await boot.promise; });
    expect(harness.engines).toHaveLength(1);
    expect(world.dispose).toHaveBeenCalledOnce();
    expect(status()).toBe("The harbour’s graphics could not be prepared.");
  });

  it("hands arrival focus to the wordmark when the overlay arrives after reveal", async () => {
    harness.mountUI.mockImplementationOnce(() => { throw new Error("overlay chunk failed"); });
    await mount();
    await vi.dynamicImportSettled();
    await act(async () => {});
    const arrival = host.querySelector<HTMLElement>(".pv-arrival")!;
    arrival.querySelector<HTMLElement>("a")!.focus();
    commit(1, 12); await frame(1, 12);
    expect(shown()).toBe(true);
    expect(arrival.inert).toBe(true);
    const controls = host.querySelector(".pv-world")!.nextElementSibling!;
    harness.mountUI.mockImplementationOnce(() => {
      const mark = document.createElement("button"); mark.className = "hb-mark-btn"; controls.append(mark);
      return vi.fn();
    });
    await advance(750);
    await vi.dynamicImportSettled();
    await act(async () => {});
    expect(document.activeElement?.className).toBe("hb-mark-btn");
  });

  it("reveals fast data only on the exact prepared revision's complete fleet render", async () => {
    await mount();
    commit(3, 12);
    expect(shown()).toBe(false); // Installed data, without a composer frame, is insufficient.
    await frame(2, 12);
    expect(shown()).toBe(false);
    await frame(3, 11);
    expect(shown()).toBe(false);
    readiness().prepared = false;
    await frame(3, 12);
    expect(shown()).toBe(false);
    readiness().prepared = true;
    await frame(3, 12);
    expect(shown()).toBe(true);
    expect(status()).toBe("The harbour is live.");
    expect(harness.preload).not.toHaveBeenCalled(); // Warm after the reveal crossfade has the main thread to itself.
    await advance(1199);
    await advance(1);
    expect(host.querySelector(".pv-arrival")).toBeNull();
    expect(harness.preload).not.toHaveBeenCalled();
    await advance(299);
    expect(harness.preload).not.toHaveBeenCalled();
    await advance(1);
    expect(harness.preload).toHaveBeenCalledOnce();
  });

  it("warms DetailPanels in a post-reveal idle callback rather than during the crossfade", async () => {
    const callbacks = new Map<number, () => void>();
    const ric = vi.fn((cb: () => void) => { callbacks.set(1, cb); return 1; });
    const cic = vi.fn();
    vi.stubGlobal("requestIdleCallback", ric);
    vi.stubGlobal("cancelIdleCallback", cic);
    await mount(); commit(1, 12); await frame(1, 12);
    expect(shown()).toBe(true);
    expect(ric).toHaveBeenCalledOnce();
    expect(ric).toHaveBeenCalledWith(expect.any(Function), { timeout: 2000 });
    expect(harness.preload).not.toHaveBeenCalled();
    await advance(1500);
    expect(harness.preload).not.toHaveBeenCalled();
    await act(async () => { callbacks.get(1)?.(); });
    expect(harness.preload).toHaveBeenCalledOnce();
  });

  it("cancels a pending idle warmup on unmount and ignores a late callback", async () => {
    const callbacks = new Map<number, () => void>();
    const ric = vi.fn((cb: () => void) => { callbacks.set(1, cb); return 1; });
    const cic = vi.fn();
    vi.stubGlobal("requestIdleCallback", ric);
    vi.stubGlobal("cancelIdleCallback", cic);
    await mount(); commit(1, 12); await frame(1, 12);
    const late = callbacks.get(1)!;
    await act(async () => root!.unmount());
    root = undefined;
    expect(cic).toHaveBeenCalledWith(1);
    await act(async () => { late(); });
    expect(harness.preload).not.toHaveBeenCalled();
  });

  it("cancels a pending idle fallback warmup on unmount", async () => {
    await mount(); commit(1, 12); await frame(1, 12);
    expect(harness.preload).not.toHaveBeenCalled();
    await act(async () => root!.unmount());
    root = undefined;
    await advance(1500);
    expect(harness.preload).not.toHaveBeenCalled();
  });

  it("reveals after a failed full-pose frame when a later frame culls boats but drawn matches readiness", async () => {
    await mount();
    commit(2, 12);
    // The first full-pose frame never reaches onRendered (the engine absorbs up to two failed frames);
    // culling on the following frames lowers `boats`, while `drawn` retains the revision's proof.
    await frame(2, 4, 12);
    expect(shown()).toBe(true);
    expect(status()).toBe("The harbour is live.");
    expect(warn).not.toHaveBeenCalled();
    expect(harness.preload).not.toHaveBeenCalled();
    await advance(3000);
    expect(shown()).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    expect(harness.preload).toHaveBeenCalledOnce();
  });

  it("holds pending data for 2 seconds from first render, then reveals boatless until one complete fleet arrives", async () => {
    await mount();
    await advance(10_000); // Neither navigation nor init starts the hold.
    expect(shown()).toBe(false);
    await frame();
    await advance(1999);
    await frame();
    expect(shown()).toBe(false);
    await advance(1);
    await frame();
    expect(shown()).toBe(true);
    expect(status()).toBe("Waiting for the fleet’s readings.");
    expect(readiness().boats).toBe(0);
    expect(engine().ctx.services.get("model")).toEqual({ hasFleet: false, boats: [] });
    commit(1, 12);
    await frame(0, 0);
    expect(status()).toBe("Waiting for the fleet’s readings.");
    await frame(1, 11);
    expect(status()).toBe("Waiting for the fleet’s readings.");
    await frame(1, 12);
    expect(status()).toBe("The harbour is live.");
    await advance(1200);
  });

  it("does not use the pending timeout to reveal a successful but unprepared fleet", async () => {
    await mount();
    feed().payloads.stablecoins = { data: { peggedAssets: [{ id: "coin" }] } };
    await frame();
    await advance(3000);
    await frame();
    expect(shown()).toBe(false);
    commit(1, 1);
    await frame(1, 1);
    expect(shown()).toBe(true);
  });

  it("reveals a persistently incomplete prepared fleet after more than 3 seconds with honest copy and one warning", async () => {
    await mount(); commit(2, 12);
    await frame(2, 11);
    await advance(3000); await frame(2, 11);
    expect(shown()).toBe(false); expect(warn).not.toHaveBeenCalled();
    await advance(1); await frame(2, 11);
    expect(shown()).toBe(true);
    expect(status()).toBe("Harbour ready; some boats could not be displayed.");
    expect(warn).toHaveBeenCalledExactlyOnceWith("[harbour] revealing incomplete fleet", { revision: 2, rendered: 11, expected: 12 });
    expect(engine().listeners.size).toBe(1);
    await frame(2, 11);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("does not carry incomplete time across revisions, unprepared states or unmatched rendered revisions", async () => {
    await mount(); commit(1, 12);
    await frame(1, 11); await advance(3000);
    commit(2, 12); await frame(2, 10);
    expect(shown()).toBe(false);
    await advance(3000); readiness().prepared = false; await frame(2, 10);
    await advance(3001); await frame(2, 10);
    expect(shown()).toBe(false);
    readiness().prepared = true; await frame(2, 10);
    await advance(3001); await frame(1, 10);
    await frame(2, 10);
    expect(shown()).toBe(false); expect(warn).not.toHaveBeenCalled();
    await advance(3001); await frame(2, 11); // Partial progress is still incomplete.
    expect(shown()).toBe(true); expect(warn).toHaveBeenCalledOnce();
  });

  it("still reveals a complete revision immediately before the watchdog deadline", async () => {
    await mount(); commit(1, 12);
    await frame(1, 11); await advance(2999); await frame(1, 12);
    expect(shown()).toBe(true); expect(status()).toBe("The harbour is live.");
    expect(warn).not.toHaveBeenCalled();
  });

  it("reveals an unavailable empty model without a feed when layout initialization could not start", async () => {
    await mount();
    engine().ctx.services.delete("feed");
    Object.assign(engine().ctx.services.get("simulation-status")!, { unavailable: true });
    await frame();
    expect(shown()).toBe(true);
    expect(status()).toBe("Harbour ready; live readings unavailable.");
  });

  it("reveals failed data honestly after a base frame, without a live claim or the pending hold", async () => {
    await mount();
    feed().payloads.stablecoins = { data: null };
    expect(shown()).toBe(false);
    await frame();
    expect(shown()).toBe(true);
    expect(status()).toBe("Harbour ready; live readings unavailable.");
  });

  it.each(["recovering", "unavailable"])("reveals worker-startup failure honestly after a base frame despite successful data (%s)", async (phase) => {
    await mount();
    feed().payloads.stablecoins = { data: { peggedAssets: [{ id: "coin" }] } };
    Object.assign(engine().ctx.services.get("simulation-status")!, { unavailable: true, phase, reason: "timeout", attempt: 1, nextRetryAtMs: Date.now() + 1000 });
    expect(shown()).toBe(false);
    await frame();
    expect(shown()).toBe(true);
    expect(status()).toBe("Harbour ready; live readings unavailable.");
    expect(readiness().prepared).toBe(false);
    expect(harness.preload).not.toHaveBeenCalled();
    expect(engine().listeners.size).toBe(1); // A bounded restart can install a coherent fleet.
    Object.assign(engine().ctx.services.get("simulation-status")!, { unavailable: false, phase: "ready", reason: null, attempt: 0, nextRetryAtMs: null });
    commit(1, 1);
    await frame(0, 0);
    expect(status()).toBe("Harbour ready; live readings unavailable.");
    await frame(1, 1);
    expect(status()).toBe("The harbour is live.");
    expect(engine().listeners.size).toBe(1);
  });

  it("accepts the complete fleet after the boatless world is fully visible without a second poster fade", async () => {
    await mount();
    await frame();
    await advance(2000);
    await frame();
    await advance(1300);
    expect(document.getElementById("pv-poster")).toBeNull();
    expect(host.querySelector(".pv-arrival")).toBeNull();
    commit(4, 12);
    await frame(3, 0);
    expect(engine().listeners.size).toBe(1);
    await frame(4, 12);
    expect(engine().listeners.size).toBe(1);
    expect(document.getElementById("pv-poster")).toBeNull();
    expect(host.querySelector(".pv-arrival")).toBeNull();
  });

  it("keeps a late failure honest after the boatless pending reveal", async () => {
    await mount();
    await frame();
    await advance(2000);
    await frame();
    feed().payloads.stablecoins = { data: null };
    await frame();
    expect(status()).toBe("Harbour ready; live readings unavailable.");
  });

  it("accepts valid zero-boat data only after its prepared empty revision is rendered", async () => {
    await mount();
    commit(2, 0);
    await frame(0, 0);
    expect(shown()).toBe(false);
    await frame(2, 0);
    expect(shown()).toBe(true);
    expect(status()).toBe("The harbour is ready. No boats in the current readings.");
  });

  it("restores a fresh poster and deadline on readmission, ignoring the old world and its timers", async () => {
    await mount();
    await frame();
    await advance(2000);
    await frame();
    const previous = engine();
    await act(async () => { root!.unmount(); });
    root = undefined;
    expect(previous.listeners.size).toBe(0);
    await mount();
    expect(shown()).toBe(false);
    expect(document.getElementById("pv-poster")).not.toBeNull();
    await act(async () => { previous.render({ revision: 5, boats: 12 }); });
    await advance(2000);
    expect(shown()).toBe(false); // Stale frame/timer from the first admission cannot reveal the new one.
    expect(document.getElementById("pv-poster")).not.toBeNull();
    await frame();
    await advance(1999);
    await frame();
    expect(shown()).toBe(false);
    await advance(1);
    await frame();
    expect(shown()).toBe(true);
  });
});
