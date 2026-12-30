// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportFixture } from "../../__fixtures__/report";
import { StoreContext } from "../hooks";
import type { HarbourUIStore, UIState } from "../store";
import type { RitePerformance } from "./rite-context";
import { AudioRite } from "./AudioRite";
import { DayBook } from "../DayBook";
import { browserObservation, READING_KEY, serializeObservation } from "./digest";

const now = Date.UTC(2026, 10, 8, 12);
function harness(sound?: { mode: string; subscribe: (fn: () => void) => () => void }) {
  const f = reportFixture();
  const services = new Map<string, unknown>([["feed", { payloads: f.payloads }], ["events", { book: [], arrivedAtMs: now - 60e3, droppedCount: 0, subscribe: () => () => {} }]]);
  if (sound) services.set("sound", sound);
  const state = { model: f.model, reducedMotion: false } as UIState;
  return { f, store: { ctx: { services }, getSnapshot: () => state, subscribe: () => () => {}, select: vi.fn() } as unknown as HarbourUIStore };
}
class FakeContext {
  static made: FakeContext[] = [];
  resume = vi.fn(async () => {}); close = vi.fn(async () => {});
  constructor() { FakeContext.made.push(this); }
}
beforeEach(() => { localStorage.clear(); FakeContext.made = []; vi.spyOn(Date, "now").mockReturnValue(now); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function rite() {
  let finish!: () => void, caption!: (t: string) => void;
  const stop = vi.fn(() => finish());
  const perf: RitePerformance = { stop, done: new Promise<void>((r) => { finish = r; }) };
  const start = vi.fn(async (_ctx: AudioContext, cb: (t: string) => void) => { caption = cb; return perf; });
  return { start, stop, finish: () => finish(), say: (t: string) => act(() => caption(t)) };
}

describe("an audible rite", () => {
  it("starts only on click, on the context the click made, captions every sound and stops on Stop, Escape and unmount", async () => {
    vi.stubGlobal("AudioContext", FakeContext);
    const { store } = harness(), r = rite();
    const ui = render(<StoreContext.Provider value={store}><AudioRite label="Hear it" start={r.start} /></StoreContext.Provider>);
    expect(FakeContext.made).toHaveLength(0);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hear it" })); });
    expect(FakeContext.made).toHaveLength(1); // made inside the click itself, before the player chunk loads
    await waitFor(() => expect(r.start).toHaveBeenCalledWith(FakeContext.made[0], expect.any(Function)));
    await screen.findByRole("button", { name: "Stop" });
    expect(FakeContext.made[0].resume).toHaveBeenCalled();
    r.say("First stroke."); r.say("Second stroke.");
    expect(screen.getAllByText("Second stroke.")).toHaveLength(2); // the live caption and the transcript
    expect(screen.getByText("Transcript")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });
    expect(r.stop).toHaveBeenCalledOnce();
    expect(FakeContext.made[0].close).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    const r2 = rite();
    ui.rerender(<StoreContext.Provider value={store}><AudioRite label="Hear it" start={r2.start} /></StoreContext.Provider>);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hear it" })); });
    await act(async () => { fireEvent.keyDown(await screen.findByRole("button", { name: "Stop" }), { key: "Escape" }); });
    expect(r2.stop).toHaveBeenCalledOnce();
    const r3 = rite();
    ui.rerender(<StoreContext.Provider value={store}><AudioRite label="Hear it" start={r3.start} /></StoreContext.Provider>);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hear it" })); });
    await screen.findByRole("button", { name: "Stop" });
    ui.unmount();
    expect(r3.stop).toHaveBeenCalledOnce();
  });

  it("stops when the harbour sound is switched off, and says so plainly when Web Audio is missing", async () => {
    vi.stubGlobal("AudioContext", FakeContext);
    const fns = new Set<() => void>(), sound = { mode: "music", subscribe: (fn: () => void) => { fns.add(fn); return () => fns.delete(fn); } };
    const { store } = harness(sound), r = rite();
    render(<StoreContext.Provider value={store}><AudioRite label="Hear it" start={r.start} /></StoreContext.Provider>);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hear it" })); });
    await screen.findByRole("button", { name: "Stop" });
    sound.mode = "off";
    await act(async () => { for (const fn of fns) fn(); });
    expect(r.stop).toHaveBeenCalledOnce();
    cleanup();
    vi.stubGlobal("AudioContext", undefined);
    render(<StoreContext.Provider value={store}><AudioRite label="Hear it" start={r.start} /></StoreContext.Provider>);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hear it" })); });
    expect(await screen.findByText("Web Audio is not available in this browser; nothing was played.")).toBeTruthy();
  });
});

describe("the Day book's Sounding Stone and the Watch Slip", () => {
  it("loads the Sounding Stone only on click and captions a missing comparison as stillness, not calm", async () => {
    const createGain = vi.fn(() => ({ gain: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, cancelScheduledValues() {} }, connect: (n: unknown) => n, disconnect() {} }));
    const createOscillator = vi.fn(() => ({ frequency: { value: 0 }, connect: (n: unknown) => n, start() {}, stop() {} }));
    vi.stubGlobal("AudioContext", class extends FakeContext { currentTime = 0; destination = {}; createGain = createGain; createOscillator = createOscillator; });
    const { store } = harness();
    render(<StoreContext.Provider value={store}><DayBook /></StoreContext.Provider>);
    expect(createOscillator).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hear since last reading" })); });
    expect(await screen.findByText("No comparable earlier reading: the stone stays still. Stillness here is not calm.")).toBeTruthy();
    expect(createOscillator).toHaveBeenCalledTimes(2); // the single held breath
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });
  });

  it("folds the watch into a compact slip from the saved reading", async () => {
    const { store } = harness(), old = reportFixture(() => {}, now - 86400e3);
    localStorage.setItem(READING_KEY, serializeObservation(browserObservation(old.model, old.payloads, old.nowMs)!));
    vi.resetModules(); // a fresh visit: the reading session is read once per page
    const [{ HarbourReports: Reports }, { StoreContext: Context }] = await Promise.all([import("./HarbourReports"), import("../hooks")]);
    render(<Context.Provider value={store}><Reports /></Context.Provider>);
    const fold = screen.getByRole("button", { name: "Fold the watch" });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(fold);
    const slip = screen.getByRole("complementary", { name: "Watch slip" });
    expect(slip.textContent).toContain("Watch slip · 2026-11-07 12:00:00 UTC → 2026-11-08 12:00:00 UTC");
    expect(slip.textContent).toContain("PSI 91.0 → 91.0 (+0.0)");
    expect(fold.getAttribute("aria-expanded")).toBe("true");
  });
});

it("reports an unavailable AudioContext on first play and replay", async () => {
  vi.stubGlobal("AudioContext", class { constructor() { throw new DOMException("disabled", "NotSupportedError"); } });
  const { store } = harness(), r = rite();
  render(<StoreContext.Provider value={store}><AudioRite label="Hear it" start={r.start} /></StoreContext.Provider>);
  for (let i = 0; i < 2; i++) {
    fireEvent.click(screen.getByRole("button", { name: "Hear it" }));
    expect(await screen.findByText(/Web Audio is not available/)).toBeTruthy();
  }
  expect(r.start).not.toHaveBeenCalled();
});
