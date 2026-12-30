// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guideStopFor } from "./guide-stop";
import { Guide, SHOALS_PLATE, WEATHER_MOMENTS } from "./Guide";
import { HarbourUI } from "./App";
import { SidePanel } from "./Panel";
import { StoreContext } from "./hooks";
import { panelFixture } from "./__fixtures__/store";
import { TRUTH_NOW } from "../__fixtures__/projection";

let f: ReturnType<typeof panelFixture>;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(TRUTH_NOW); f = panelFixture(); });
afterEach(() => { cleanup(); f.ctx.services.get("sound")?.dispose(); f.dispose(); vi.useRealTimers(); vi.restoreAllMocks(); });
const mount = () => render(<StoreContext.Provider value={f.store}><Guide /></StoreContext.Provider>);
const mountApp = () => {
  Object.assign(f.ctx.services.get("feed")!, { subscribe: () => () => {} });
  return render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>);
};

describe("optional five-stop guide", () => {
  it("never starts or flies without a request; replays without storage and restores focus", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied"); });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    const fly = vi.spyOn(f.store, "flyTo");
    const origin = document.createElement("button"); document.body.append(origin); origin.focus();
    mount(); expect(screen.queryByRole("dialog")).toBeNull(); expect(fly).not.toHaveBeenCalled();
    act(() => f.store.startGuide());
    expect(screen.getByText("The Pharos: market-wide stability")).toBeTruthy();
    for (const title of ["Boats and piers: supply by chain", "The Shoals: off-peg coins", "Weather: early warning", "The Keeper’s Log: freshness"]) {
      fireEvent.click(screen.getByRole("button", { name: "Next" })); expect(screen.getByText(title)).toBeTruthy();
    }
    expect(fly).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Back" })); expect(screen.getByText("Weather: early warning")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close guide" })); expect(document.activeElement).toBe(origin);
    act(() => f.store.startGuide()); expect(screen.getByText("The Pharos: market-wide stability")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Inspect reading" }));
    expect(fly).toHaveBeenCalledOnce(); expect(f.store.getSnapshot().selected).toEqual({ kind: "landmark", id: "pharos" }); origin.remove();
  });
  it("explains the moonlit Shoals plate, the honest weather moments and the stale kento slip in plain words", () => {
    mount();
    const body = (stop: number) => { act(() => f.store.startGuide(stop)); return document.querySelector(".hb-guide .hb-why")!.textContent!; };
    expect(body(2)).toContain(SHOALS_PLATE);
    expect(SHOALS_PLATE).toMatch(/dark, inverted hull on the pale reef/);
    expect(SHOALS_PLATE).toContain("20 berths");
    const weather = body(3);
    expect(weather).toContain(WEATHER_MOMENTS);
    // the moments are earned only by current readings, never by stale or missing data, and read no clock
    expect(WEATHER_MOMENTS).toMatch(/only when current readings recover/);
    expect(WEATHER_MOMENTS).toMatch(/never while data is stale or missing/);
    expect(WEATHER_MOMENTS).not.toMatch(/\d{1,2}:\d{2}|UTC|ago/);
    expect(body(4)).toContain("print a pixel out of register, like a woodblock slipped off its marks");
    act(() => f.store.closeGuide());
  });
  it.each([
    ["boat", "other", "OTHER"], ["boat", "fund", "FUND"], ["harbour", "Ethereum", "Ethereum"],
  ] as const)("keeps the selected %s %s through navigation and Inspect", (kind, id, name) => {
    const base = f.model.boats[0];
    f.model.boats.push({ ...base, id: "other", symbol: "OTHER" },
      { ...base, id: "fund", symbol: "FUND", listingClass: "tokenized-fund", state: "reserve" });
    const hit = { kind, id };
    f.store.select(hit, { fly: false });
    render(<StoreContext.Provider value={f.store}><SidePanel onClose={() => {}} /><Guide /></StoreContext.Provider>);
    const how = screen.getByRole("button", { name: "How to read this" });
    how.focus(); fireEvent.click(how);
    expect(document.activeElement?.textContent).toContain(name);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(how);
    fireEvent.click(how);
    const guide = within(screen.getByRole("dialog", { name: "How to read the harbour" }));
    fireEvent.click(guide.getByRole("button", { name: "Next" }));
    fireEvent.click(guide.getByRole("button", { name: "Back" }));
    expect(document.activeElement?.textContent).toContain(name);
    if (id === "fund") expect(guide.getByText(/Excluded from core stablecoin totals/)).toBeTruthy();
    const fly = vi.spyOn(f.store, "flyTo");
    fireEvent.click(guide.getByRole("button", { name: "Inspect reading" }));
    expect(fly).toHaveBeenCalledWith(hit);
    expect(f.store.getSnapshot()).toMatchObject({ selected: hit, guideStop: null });
    expect(document.activeElement?.id).toBe("hb-panel-title");
  });

  it("keeps focus on the new guide after Help closes, then returns to the controls", () => {
    mountApp(); act(() => f.store.set({ chartMode: true }));
    const opener = screen.getByRole("button", { name: /Help and controls/ });
    opener.focus(); fireEvent.click(opener);
    const launch = screen.getByRole("button", { name: "How to read the harbour" });
    launch.focus(); fireEvent.click(launch);
    act(() => vi.advanceTimersByTime(50));
    expect(document.activeElement).toBe(screen.getByText("The Pharos: market-wide stability"));
    expect(document.querySelector(".hb-slip")?.getAttribute("data-shown")).toBe("false");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(opener);
    expect(f.store.getSnapshot().chartMode).toBe(true);
  });

  it("explains unavailable targets and keeps navigation available", () => {
    vi.mocked(f.store.picking.worldPosition).mockReturnValue(null);
    mount(); act(() => f.store.startGuide(2));
    expect(screen.getByText(/This subject is unavailable/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Inspect reading" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Next" })); expect(f.store.getSnapshot().guideStop).toBe(3);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }); expect(screen.queryByRole("dialog")).toBeNull();
  });
});

it("W gives the watch arrow priority even away from its controls and Escape stops before its pin or Names", () => {
  const base = { ...f.model.boats[0], supply: 8e6 };
  f.model.boats = [{ ...base, id: "mover", symbol: "M", supplyPrevDay: base.supply - 2e6 },
    { ...base, id: "depeg", symbol: "D", activeDepeg: true, pegDeviationBps: 300, supplyPrevDay: base.supply }];
  f.store.set({ chartMode: true });
  mountApp();
  const mark = screen.getByRole("button", { name: /PharosVille —/ });
  mark.focus();
  fireEvent.keyDown(mark, { key: "ArrowLeft" });
  act(() => f.frame());
  fireEvent.keyDown(mark, { key: "w" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Previous" }));
  const pan = vi.spyOn(f.store, "keyPan");
  mark.focus();
  fireEvent.keyDown(mark, { key: "ArrowRight" });
  act(() => f.frame());
  expect(f.store.getSnapshot().watch?.symbol).toBe("D");
  const input = document.createElement("input");
  document.body.append(input); input.focus();
  for (const key of ["ArrowRight", "ArrowLeft", "w", "Home"]) fireEvent.keyDown(input, { key });
  input.remove();
  expect(f.store.getSnapshot().watch?.symbol).toBe("D");
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  expect(f.store.getSnapshot().watch?.symbol).toBe("M");
  expect(pan).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(f.store.getSnapshot()).toMatchObject({ watch: null, hover: null, chartMode: true });
  expect(document.activeElement).toBe(mark);
  fireEvent.keyDown(mark, { key: "ArrowLeft" });
  expect(pan).toHaveBeenCalledWith("left", true);
});

it("Watch buttons and keys invoke the same store controls", () => {
  const previous = vi.spyOn(f.store, "watchPrevious").mockImplementation(() => {}), next = vi.spyOn(f.store, "watchNext").mockImplementation(() => {}), inspect = vi.spyOn(f.store, "inspectWatch").mockImplementation(() => {});
  mountApp(); act(() => f.store.set({ watch: { symbol: "X", line: "current reason" } }));
  fireEvent.click(screen.getByRole("button", { name: "Previous" })); fireEvent.keyDown(screen.getByRole("region", { name: "Harbourmaster’s watch" }), { key: "ArrowLeft" });
  fireEvent.click(screen.getByRole("button", { name: "Next" })); fireEvent.keyDown(screen.getByRole("region", { name: "Harbourmaster’s watch" }), { key: "ArrowRight" });
  fireEvent.click(screen.getByRole("button", { name: "Inspect" }));
  expect(previous).toHaveBeenCalledTimes(2); expect(next).toHaveBeenCalledTimes(2); expect(inspect).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Stop watch" })); expect(f.store.getSnapshot().watch).toBeNull();
});

it("links matching panels to the relevant guide stop", () => {
  expect(guideStopFor({ kind: "landmark", id: "pharos" })).toBe(0);
  expect(guideStopFor({ kind: "harbour", id: "Ethereum" })).toBe(1);
  expect(guideStopFor({ kind: "landmark", id: "shoals" })).toBe(2);
  expect(guideStopFor({ kind: "landmark", id: "storm-mast" })).toBe(3);
  expect(guideStopFor({ kind: "landmark", id: "keeperslog" })).toBe(4);
  expect(guideStopFor({ kind: "wreck", id: "dead" })).toBeNull();
});

it("returns keyboard focus to the Watch launcher after Stop", () => {
  const origin = document.createElement("button"); document.body.append(origin); origin.focus();
  mountApp(); act(() => f.store.set({ watch: { symbol: "X", line: "current reason" } }));
  const stop = screen.getByRole("button", { name: "Stop watch" }); act(() => stop.focus()); fireEvent.click(stop);
  expect(document.activeElement).toBe(origin); origin.remove();
});

it("falls back to the wordmark when the guide launcher has closed", () => {
  const mark = document.createElement("button"); mark.className = "hb-mark-btn"; document.body.append(mark);
  mount(); act(() => f.store.startGuide()); fireEvent.click(screen.getByRole("button", { name: "Close guide" }));
  expect(document.activeElement).toBe(mark); mark.remove();
});

it("discloses every degraded PSI input at the Pharos stop with the shared wording (truth review)", () => {
  const current = f.model.readings.psi;
  mount(); act(() => f.store.startGuide(0));
  for (const [degradation, missing] of [
    [{ dewsUnavailable: true }, "stress signals"],
    [{ depegEventsUnavailable: true }, "depeg events"],
    [{ dewsUnavailable: true, depegEventsUnavailable: true }, "stress signals and depeg events"],
  ] as const) {
    current.qualified = true;
    current.inputDegradation = Object.assign({ dewsUnavailable: false, depegEventsUnavailable: false }, degradation);
    act(() => f.store.startGuide(1)); act(() => f.store.startGuide(0));
    expect(screen.getByText(`Computed without ${missing}. A horn shutter narrows the beam until those inputs return.`)).toBeTruthy();
  }
  current.qualified = false;
  delete current.inputDegradation;
  act(() => f.store.startGuide(1)); act(() => f.store.startGuide(0));
  expect(screen.queryByText(/Computed without/)).toBeNull();
  expect(screen.getByText(/computed without stress signals or depeg events\./)).toBeTruthy();
});

it("Home ends the watch from its own controls (D14)", () => {
  const home = vi.spyOn(f.store, "goHome");
  mountApp(); act(() => f.store.set({ watch: { symbol: "X", line: "current reason" } }));
  const next = screen.getByRole("button", { name: "Next" }); act(() => next.focus());
  fireEvent.keyDown(next, { key: "Home" });
  expect(home).toHaveBeenCalledOnce();
  expect(f.store.getSnapshot().watch).toBeNull();
});

it("each guide stop glides the camera to its subject (the Keeper's Log rises to the Atlas)", () => {
  const goals: number[] = [];
  for (let stop = 0; stop < 5; stop++) {
    f.rig.applyPreset({ target: [0, 0, 0], distance: 300, fovDeg: 25, pitchDeg: 26, yawDeg: 0 }, true);
    f.store.startGuide(stop);
    expect(f.store.getSnapshot().guideStop).toBe(stop);
    expect(f.rig.gliding).toBe(true);
    goals.push(f.rig.pendingDistance);
  }
  // the Atlas is the highest of the five vantages
  expect(goals[4]).toBe(Math.max(...goals));
  f.store.closeGuide();
});

it("leaves a subject the visitor is reading where it is", () => {
  f.store.select({ kind: "landmark", id: "shoals" }, { fly: false });
  f.rig.applyPreset({ target: [0, 0, 0], distance: 300, fovDeg: 25, pitchDeg: 26, yawDeg: 0 }, true);
  f.store.startGuide(2);
  expect(f.rig.gliding).toBe(false);
});
