// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineContext } from "../engine/types";
import type { SoundController } from "./controller";

const harness = vi.hoisted(() => ({
  ready: Promise.resolve(), loading: false,
  Ambience: vi.fn(class {
    constructor(readonly ac: AudioContext) {}
    pause = vi.fn(); resume = vi.fn(); dispose = vi.fn(async () => {});
    fadeIn = vi.fn(); fadeOut = vi.fn(); trim = vi.fn(() => 0);
    musicIn = vi.fn(() => ({})); panelCue = vi.fn(); setPhraseActive = vi.fn();
    engine = { voices: {} };
  }),
  Music: vi.fn(class {
    constructor(readonly ac: AudioContext, readonly destination: unknown, readonly seed: number, readonly options: unknown) {}
    pause = vi.fn(); resume = vi.fn(); dispose = vi.fn(async () => {}); set = vi.fn();
  }),
  Feeder: vi.fn(class { feed = vi.fn(); dispose = vi.fn(); }),
}));
vi.mock("./ambience", () => ({ Ambience: harness.Ambience }));
vi.mock("./feed", () => ({ Feeder: harness.Feeder }));


class Context extends EventTarget {
  static instances: Context[] = [];
  state = "suspended";
  resume = vi.fn(async () => this.change("running"));
  suspend = vi.fn(async () => this.change("suspended"));
  close = vi.fn(async () => this.change("closed"));
  constructor() { super(); Context.instances.push(this); }
  change(state: string): void { this.state = state; this.dispatchEvent(new Event("statechange")); }
}

let ctl: SoundController;
async function controller(): Promise<SoundController> {
  const { getSoundController } = await import("./controller");
  ctl = getSoundController({ services: new Map() } as unknown as EngineContext);
  return ctl;
}

beforeEach(() => {
  vi.resetModules();
  vi.doMock("./music", async () => {
    harness.loading = true;
    await harness.ready;
    return { Music: harness.Music, daySeed: () => 7 };
  });
  vi.clearAllMocks();
  localStorage.clear();
  harness.ready = Promise.resolve(); harness.loading = false;
  Context.instances = [];
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.stubGlobal("AudioContext", Context);
});
afterEach(() => { ctl?.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("sound recovery follows the current opted-in owner", () => {
  it("keeps ambience playing after a rejected music import and retries only the missing music", async () => {
    vi.doMock("./music", () => { throw new Error("offline chunk"); });
    const ctl = await controller();
    ctl.setMode("music");
    await vi.dynamicImportSettled();
    const ac = Context.instances[0], amb = harness.Ambience.mock.results[0].value;
    expect(ctl.snapshot).toMatchObject({ mode: "music", status: "playing", musicFailed: true });
    expect(ac.state).toBe("running");
    expect(amb.pause).not.toHaveBeenCalled();
    expect(ac.suspend).not.toHaveBeenCalled();
    ctl.cue("open");
    expect(amb.panelCue).toHaveBeenCalledWith("open", expect.any(Number), undefined);
    vi.doMock("./music", () => ({ Music: harness.Music, daySeed: () => 7 }));
    ctl.retry();
    await vi.dynamicImportSettled();
    expect(harness.Music).toHaveBeenCalledOnce();
    expect(ctl.snapshot).toMatchObject({ mode: "music", status: "playing" });
    expect(ctl.snapshot).not.toMatchObject({ musicFailed: true });
    expect(harness.Ambience).toHaveBeenCalledOnce();
    expect(ac.resume).toHaveBeenCalledOnce();
    expect(localStorage.getItem("harbour.sound")).toBe("on");
    expect(localStorage.getItem("harbour.music")).toBe("on");
  });

  it("suspends native beds when a resume fails with the context still running", async () => {
    const ctl = await controller();
    ctl.toggle();
    await vi.dynamicImportSettled();
    const ac = Context.instances[0], amb = harness.Ambience.mock.results[0].value;
    ac.resume.mockRejectedValueOnce(new Error("device lost"));
    ctl.retry();
    await vi.dynamicImportSettled();
    expect(ctl.snapshot.status).toBe("unavailable");
    expect(amb.pause).toHaveBeenCalled();
    expect(ac.suspend).toHaveBeenCalledOnce();
    expect(ac.state).toBe("suspended");
    ctl.retry();
    await vi.dynamicImportSettled();
    expect(ctl.playing).toBe(true);
  });

  it.each(["pointerup", "click"])("keeps remembered-on activation armed through denied touch attempts until %s runs the context", async (gesture) => {
    localStorage.setItem("harbour.sound", "on");
    class TouchContext extends Context {
      resume = vi.fn(async () => this.change("running"))
        .mockRejectedValueOnce(new Error("touch down is not activation"))
        .mockImplementationOnce(async () => {});
    }
    vi.stubGlobal("AudioContext", TouchContext);
    const ctl = await controller();
    window.dispatchEvent(new Event("pointerdown"));
    await vi.dynamicImportSettled();
    expect(ctl.playing).toBe(false);
    window.dispatchEvent(new Event(gesture));
    await vi.dynamicImportSettled();
    expect(ctl.snapshot.status).toBe("paused");
    window.dispatchEvent(new Event(gesture));
    expect(Context.instances[0].resume).toHaveBeenCalledTimes(3);
    await vi.dynamicImportSettled();
    expect(ctl.playing).toBe(true);
    for (const type of ["pointerdown", "pointerup", "click", "keydown"]) window.dispatchEvent(new Event(type));
    expect(Context.instances[0].resume).toHaveBeenCalledTimes(3);
    expect(localStorage.getItem("harbour.sound")).toBe("on");
  });

  it("lets a newer retry recover after a failure's native suspension settles late", async () => {
    const ctl = await controller();
    ctl.toggle();
    await vi.dynamicImportSettled();
    const ac = Context.instances[0];
    let finishSuspend: () => void = () => { throw new Error("suspend was not requested"); };
    ac.suspend.mockImplementationOnce(() => new Promise<void>((resolve) => {
      finishSuspend = () => { ac.change("suspended"); resolve(); };
    }));
    ac.resume.mockRejectedValueOnce(new Error("device lost"));
    ctl.retry();
    await vi.dynamicImportSettled();
    expect(ctl.snapshot.status).toBe("unavailable");
    expect(ac.suspend).toHaveBeenCalledOnce();
    ctl.retry();
    await vi.dynamicImportSettled();
    expect(ctl.playing).toBe(true);
    finishSuspend();
    await vi.dynamicImportSettled();
    expect(ac.state).toBe("running");
    expect(ctl.playing).toBe(true);
  });

  it.each(["interrupted", "suspended"])("reports %s honestly and resumes the same context synchronously from a retry", async (state) => {
    const ctl = await controller(), changed = vi.fn();
    ctl.subscribe(changed);
    ctl.setMode("ambience");
    expect(Context.instances).toHaveLength(1);
    expect(Context.instances[0].resume).toHaveBeenCalledOnce();
    expect(ctl.snapshot.status).toBe("starting");
    await vi.dynamicImportSettled();
    const ac = Context.instances[0], amb = harness.Ambience.mock.results[0].value;
    expect(ctl.playing).toBe(true);
    const playing = ctl.snapshot;
    ac.change("running");
    expect(ctl.snapshot).toBe(playing);
    ac.change(state);
    expect(ctl.snapshot).toMatchObject({ mode: "ambience", status: "paused" });
    expect(ctl.playing).toBe(false);
    expect(amb.pause).toHaveBeenCalled();
    ctl.cue("open");
    expect(amb.panelCue).not.toHaveBeenCalled();
    const paused = ctl.snapshot, calls = changed.mock.calls.length;
    ac.change(state);
    expect(ctl.snapshot).toBe(paused);
    expect(changed).toHaveBeenCalledTimes(calls);
    ctl.retry();
    expect(ac.resume).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    expect(ctl.playing).toBe(true);
    expect(amb.resume).toHaveBeenCalled();
    expect(harness.Ambience).toHaveBeenCalledOnce();
    expect(Context.instances).toHaveLength(1);
    expect(localStorage.getItem("harbour.sound")).toBe("on");
  });

  it("exposes a rejected resume and retries the existing session without changing preference", async () => {
    const ctl = await controller();
    ctl.setMode("ambience");
    await vi.dynamicImportSettled();
    const ac = Context.instances[0];
    ac.change("interrupted");
    ac.resume.mockRejectedValueOnce(new Error("gesture needed"));
    ctl.retry();
    await vi.dynamicImportSettled();
    expect(ctl.snapshot).toMatchObject({ mode: "ambience", status: "unavailable" });
    ctl.setMode("ambience");
    expect(ac.resume).toHaveBeenCalledTimes(3);
    await vi.dynamicImportSettled();
    expect(ctl.playing).toBe(true);
    expect(Context.instances).toHaveLength(1);
  });

  it("handles construction failure visibly and recreates a closed context only on a gesture", async () => {
    vi.stubGlobal("AudioContext", class { constructor() { throw new Error("device unavailable"); } });
    const ctl = await controller();
    // a fresh visitor's speaker opens the harbour with its music (Phase 2A default)
    expect(() => ctl.toggle()).not.toThrow();
    expect(ctl.snapshot).toMatchObject({ mode: "harbour-music", status: "unavailable" });
    vi.stubGlobal("AudioContext", Context);
    ctl.retry();
    await vi.dynamicImportSettled();
    const old = Context.instances[0], amb = harness.Ambience.mock.results[0].value;
    old.change("closed");
    expect(ctl.snapshot.status).toBe("unavailable");
    expect(Context.instances).toHaveLength(1);
    ctl.retry();
    expect(Context.instances).toHaveLength(2);
    await vi.dynamicImportSettled();
    expect(amb.dispose).toHaveBeenCalledOnce();
    expect(ctl.playing).toBe(true);
    const snapshot = ctl.snapshot;
    old.change("interrupted");
    expect(ctl.snapshot).toBe(snapshot);
  });

  it("reports unsupported audio and an initial resume failure without losing the chosen mode", async () => {
    vi.stubGlobal("AudioContext", undefined);
    const ctl = await controller();
    ctl.toggle();
    expect(ctl.snapshot).toMatchObject({ mode: "harbour-music", status: "unavailable" });
    class RejectedContext extends Context {
      resume = vi.fn(async () => this.change("running")).mockRejectedValueOnce(new Error("unlock denied"));
    }
    vi.stubGlobal("AudioContext", RejectedContext);
    ctl.retry();
    await vi.dynamicImportSettled();
    expect(ctl.snapshot.status).toBe("unavailable");
    const amb = harness.Ambience.mock.results[0].value;
    expect(amb.pause).toHaveBeenCalled();
    ctl.retry();
    expect(Context.instances[0].resume).toHaveBeenCalledTimes(2);
    await vi.dynamicImportSettled();
    expect(ctl.playing).toBe(true);
    expect(Context.instances).toHaveLength(1);
  });

  it("ignores a rejected older resume after a newer gesture recovered the same context", async () => {
    const ctl = await controller();
    ctl.toggle();
    await vi.dynamicImportSettled();
    const ac = Context.instances[0];
    ac.change("interrupted");
    let reject: (reason: Error) => void = () => {};
    ac.resume.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
    ctl.retry();
    ctl.retry();
    await vi.dynamicImportSettled();
    expect(ctl.playing).toBe(true);
    reject(new Error("superseded unlock"));
    await vi.dynamicImportSettled();
    expect(ctl.snapshot).toMatchObject({ mode: "harbour-music", status: "playing" });
    expect(Context.instances).toHaveLength(1);
  });

  it("a late resume rejection cannot poison a newer session", async () => {
    const ctl = await controller();
    ctl.toggle();
    await vi.dynamicImportSettled();
    let reject: (reason: Error) => void = () => {};
    Context.instances[0].resume.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
    ctl.retry();
    ctl.setMode("off");
    ctl.setMode("ambience");
    await vi.dynamicImportSettled();
    reject(new Error("obsolete"));
    await vi.dynamicImportSettled();
    expect(ctl.snapshot).toMatchObject({ mode: "ambience", status: "playing" });
  });

  it.each(["music", "off", "dispose"])("reconciles a deferred music import after off/on on the one context, ending in %s", async (finish) => {
    let resolve: () => void = () => {};
    harness.ready = new Promise<void>((done) => { resolve = done; });
    const ctl = await controller();
    ctl.setMode("ambience");
    await vi.dynamicImportSettled();
    ctl.setMode("music");
    await vi.waitFor(() => expect(harness.loading).toBe(true));
    ctl.setMode("off");
    ctl.setMode("music");
    await vi.dynamicImportSettled();
    // the soft stop kept the context and the ambience: switching back on resumes them, never rebuilds
    expect(harness.Ambience).toHaveBeenCalledOnce();
    expect(Context.instances).toHaveLength(1);
    const current = Context.instances[0];
    if (finish === "dispose") ctl.dispose();
    else if (finish === "off") ctl.setMode("off");
    resolve();
    await vi.dynamicImportSettled();
    if (finish === "music") {
      expect(harness.Music).toHaveBeenCalledOnce();
      expect(harness.Music.mock.calls[0][0]).toBe(current);
      expect(ctl.snapshot).toMatchObject({ mode: "music", status: "playing" });
      ctl.setMode("music");
      expect(harness.Music).toHaveBeenCalledOnce();
    } else {
      expect(harness.Music).not.toHaveBeenCalled();
      expect(ctl.playing).toBe(false);
    }
    expect(Context.instances).toHaveLength(1);
  });
});

describe("the first click's default (Phase 2A, decision #1)", () => {
  it("a fresh visitor's speaker opens the harbour WITH its music, built on the shared pool and the pocket", async () => {
    const ctl = await controller();
    expect(ctl.snapshot).toMatchObject({ mode: "off", status: "off" });
    ctl.toggle();
    await vi.dynamicImportSettled();
    expect(ctl.snapshot).toMatchObject({ mode: "harbour-music", status: "playing" });
    expect(harness.Music).toHaveBeenCalledOnce();
    const amb = harness.Ambience.mock.results[0].value;
    const [, , , options] = harness.Music.mock.calls[0] as unknown as [unknown, unknown, number, {
      voices: unknown; onPhraseActive(a: boolean, t: number): void; onNowSounding(l: string): void;
    }];
    expect(options.voices).toBe(amb.engine.voices);
    options.onPhraseActive(true, 3);
    expect(amb.setPhraseActive).toHaveBeenCalledWith(true, 3);
    options.onNowSounding("Dawn Ink · a test");
    expect(ctl.snapshot).toMatchObject({ mode: "harbour-music", status: "playing", nowSounding: "Dawn Ink · a test" });
    expect(localStorage.getItem("harbour.sound")).toBe("on");
    expect(localStorage.getItem("harbour.music")).toBe("on");
    // off and on again: back to the music; the label leaves with it
    ctl.toggle();
    expect(ctl.snapshot).toMatchObject({ mode: "off", status: "off" });
    ctl.toggle();
    expect(ctl.mode).toBe("harbour-music");
  });

  it.each([[null], ["off"]])("an ACTIVE legacy ambience-only visitor (harbour.music = %s) stays on the ambience: zero surprise music", async (music) => {
    localStorage.setItem("harbour.sound", "on");
    if (music) localStorage.setItem("harbour.music", music);
    const ctl = await controller();
    expect(ctl.mode).toBe("ambience");
    window.dispatchEvent(new Event("pointerdown"));
    await vi.dynamicImportSettled();
    expect(ctl.snapshot).toMatchObject({ mode: "ambience", status: "playing" });
    ctl.toggle();
    ctl.toggle();
    await vi.dynamicImportSettled();
    expect(ctl.snapshot).toMatchObject({ mode: "ambience", status: "playing" });
    expect(harness.Music).not.toHaveBeenCalled();
    expect(localStorage.getItem("harbour.music")).not.toBe("on");
  });

  it("a returning music visitor comes back to the music; one who turned the sound off gets the music on the next click", async () => {
    localStorage.setItem("harbour.sound", "on");
    localStorage.setItem("harbour.music", "on");
    let ctl = await controller();
    expect(ctl.mode).toBe("harbour-music");
    ctl.dispose();
    vi.resetModules();
    localStorage.setItem("harbour.sound", "off");
    localStorage.setItem("harbour.music", "off");
    ctl = await controller();
    expect(ctl.mode).toBe("off");
    ctl.toggle();
    expect(ctl.mode).toBe("harbour-music");
  });
});

describe("the soft stop keeps one context per mount", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("fades, then suspends after 160 ms, trims after a minute and closes after ten", async () => {
    const { CLOSE_AFTER_MS, STOP_FADE_MS, TRIM_AFTER_MS } = await import("./controller");
    const ctl = await controller();
    ctl.toggle();
    await vi.dynamicImportSettled();
    const ac = Context.instances[0], amb = harness.Ambience.mock.results[0].value;
    expect(ctl.playing).toBe(true);
    ctl.toggle();
    expect(amb.fadeOut).toHaveBeenCalledWith(STOP_FADE_MS / 1000);
    expect(amb.pause).toHaveBeenCalled();
    expect(ac.suspend).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(STOP_FADE_MS);
    expect(ac.suspend).toHaveBeenCalledOnce();
    expect(ac.state).toBe("suspended");
    expect(ctl.snapshot).toMatchObject({ mode: "off", status: "off" });
    await vi.advanceTimersByTimeAsync(TRIM_AFTER_MS - STOP_FADE_MS);
    expect(amb.trim).toHaveBeenCalledOnce();
    expect(ac.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(CLOSE_AFTER_MS - TRIM_AFTER_MS);
    expect(amb.dispose).toHaveBeenCalledOnce();
    expect(ac.close).toHaveBeenCalledOnce();
    expect(localStorage.getItem("harbour.sound")).toBe("off");
    // the next toggle-on after close is a fresh context
    ctl.toggle();
    await vi.dynamicImportSettled();
    expect(Context.instances).toHaveLength(2);
    expect(ctl.playing).toBe(true);
  });

  it("rings once per visit even across the ten-minute close: the next feeder is handed the same latches", async () => {
    const { CLOSE_AFTER_MS } = await import("./controller");
    const ctl = await controller();
    ctl.toggle();
    await vi.dynamicImportSettled();
    ctl.toggle();
    await vi.advanceTimersByTimeAsync(CLOSE_AFTER_MS);
    ctl.toggle();
    await vi.dynamicImportSettled();
    const calls = harness.Feeder.mock.calls as unknown as unknown[][];
    expect(calls).toHaveLength(2);
    expect(calls[0]![3]).toMatchObject({ rang: false });
    expect(calls[1]![3]).toBe(calls[0]![3]);
  });

  it("builds the ambience at the stored volume and mode, and says 'unavailable' when its beds cannot be made", async () => {
    localStorage.setItem("harbour.sound.v2", JSON.stringify({ volume: 0 }));
    const ctl = await controller();
    ctl.setVolume(0);
    ctl.setVolume(NaN);
    ctl.setMode("music");
    await vi.dynamicImportSettled();
    const options = (harness.Ambience.mock.calls as unknown as unknown[][])[0]![1] as { volumeStep: number; modeGates: object; onBedsFailed(): void };
    expect(options).toMatchObject({ volumeStep: 0, modeGates: { ambience: false, music: true } });
    expect(ctl.snapshot.status).toBe("playing");
    options.onBedsFailed();
    expect(ctl.snapshot.status).toBe("unavailable");
    ctl.retry();
    await vi.dynamicImportSettled();
    expect(ctl.snapshot.status).toBe("playing");
    expect(harness.Ambience).toHaveBeenCalledTimes(2);
  });

  it("disposing during the soft stop closes at once and cancels the pending trim and close", async () => {
    const { CLOSE_AFTER_MS } = await import("./controller");
    const ctl = await controller();
    ctl.toggle();
    await vi.dynamicImportSettled();
    const ac = Context.instances[0], amb = harness.Ambience.mock.results[0].value;
    ctl.toggle();
    ctl.dispose();
    expect(ac.close).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(CLOSE_AFTER_MS);
    expect(amb.trim).not.toHaveBeenCalled();
    expect(ac.close).toHaveBeenCalledOnce();
  });

  it("re-enabling resumes the same context and ambience and cancels the trim and close", async () => {
    const { CLOSE_AFTER_MS } = await import("./controller");
    const ctl = await controller();
    ctl.toggle();
    await vi.dynamicImportSettled();
    const ac = Context.instances[0], amb = harness.Ambience.mock.results[0].value;
    ctl.toggle();
    await vi.advanceTimersByTimeAsync(1000);
    ctl.toggle();
    await vi.dynamicImportSettled();
    expect(ctl.playing).toBe(true);
    expect(amb.fadeIn).toHaveBeenCalledOnce();
    expect(amb.resume).toHaveBeenCalled();
    expect(harness.Ambience).toHaveBeenCalledOnce();
    expect(Context.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(CLOSE_AFTER_MS);
    expect(amb.trim).not.toHaveBeenCalled();
    expect(ac.close).not.toHaveBeenCalled();
    expect(ctl.playing).toBe(true);
  });

  it("does not loop resumes while Safari holds the context interrupted", async () => {
    const ctl = await controller();
    ctl.toggle();
    await vi.dynamicImportSettled();
    const ac = Context.instances[0];
    const resumes = ac.resume.mock.calls.length;
    ac.change("interrupted");
    expect(ctl.snapshot.status).toBe("paused");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ac.resume).toHaveBeenCalledTimes(resumes);
  });
});
