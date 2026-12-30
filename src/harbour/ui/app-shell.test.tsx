// @vitest-environment jsdom
import { Suspense, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { optionalLazy } from "./OptionalLazy";
import { compareTray } from "./panel-actions/compare-state";
import { HarbourUI } from "./App";
import type { UIState } from "./store";

type DetailModule = { default: () => ReactNode };

const harness = vi.hoisted(() => {
  const defaults = (): Partial<UIState> => ({
    model: null, hover: null, shipChoices: [], selected: null, searchOpen: false, ledgerOpen: false,
    chartMode: false, reducedMotion: false, tick: 0, follow: null, announce: "", capturing: false, watch: null,
  });
  const state = defaults();
  const preload = vi.fn<() => Promise<DetailModule>>(() => new Promise<DetailModule>(() => {}));
  const store = {
    motion: { subscribe: () => () => {}, still: false, reduced: false, setStill: vi.fn() },
    subscribe: () => () => {}, getSnapshot: () => state, noteInput: vi.fn(),
    set: vi.fn(), select: vi.fn(), dismissHover: vi.fn(), stopAutomation: vi.fn(), stopWatch: vi.fn(),
  };
  return { defaults, state, preload, store };
});

vi.mock("./hooks", () => ({
  useStore: () => harness.store,
  useUISlice: (select: (s: UIState) => unknown) => select(harness.state as UIState),
}));
vi.mock("./ChartLabels", () => ({ ChartLabels: () => null }));
vi.mock("./HoverTag", () => ({ HoverTag: () => null }));
vi.mock("./Postcard", () => ({ Postcard: () => null }));
vi.mock("./CornerMark", () => ({ CornerMark: () => <button className="hb-mark-btn">PharosVille</button> }));
vi.mock("./Slip", () => ({ Slip: () => null, Whisper: () => null }));
vi.mock("./NauticalInstruments", () => ({ NauticalInstruments: () => null }));
vi.mock("./Guide", () => ({ Guide: () => null }));
vi.mock("./PortolanStrip", () => ({ PortolanStrip: () => null }));
vi.mock("./WatchControls", () => ({ WatchControls: () => null }));
vi.mock("./HelpSheet", () => ({ HelpSheet: () => null }));
vi.mock("./details", () => ({ preloadDetails: harness.preload }));
vi.mock("../../error-reporter", () => ({ reportClientError: vi.fn() }));

beforeEach(() => {
  Object.assign(harness.state, harness.defaults());
  vi.clearAllMocks();
  harness.preload.mockReset();
  harness.preload.mockImplementation(() => new Promise<DetailModule>(() => {}));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("escape layer order", () => {
  it("closes the comparison tray before the selected panel on global Escape", () => {
    harness.state.selected = { kind: "boat", id: "coin" };
    compareTray.add({ kind: "ship", id: "coin" });
    render(<HarbourUI />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(compareTray.get().open).toBe(false);
    expect(harness.store.select).not.toHaveBeenCalled();
    compareTray.reset();
  });

  it("Escape closes the top layer, then hover, then automation, and respects consumed events", () => {
    render(<HarbourUI />);
    Object.assign(harness.state, { searchOpen: true, selected: { kind: "boat", id: "coin" }, ledgerOpen: true, watch: { symbol: "X", line: "test" } });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(harness.store.set).toHaveBeenLastCalledWith({ searchOpen: false });
    expect(harness.store.stopWatch).not.toHaveBeenCalled(); expect(harness.store.select).not.toHaveBeenCalled();
    harness.state.searchOpen = false; fireEvent.keyDown(window, { key: "Escape" });
    expect(harness.store.select).toHaveBeenCalledWith(null);
    harness.state.selected = null; fireEvent.keyDown(window, { key: "Escape" });
    expect(harness.store.set).toHaveBeenLastCalledWith({ ledgerOpen: false });
    harness.state.ledgerOpen = false;
    fireEvent.keyDown(window, { key: "Escape" }); expect(harness.store.stopWatch).toHaveBeenCalledOnce();
    expect(harness.store.dismissHover).not.toHaveBeenCalled();
    harness.state.watch = null; harness.store.dismissHover.mockReturnValueOnce(true);
    fireEvent.keyDown(window, { key: "Escape" }); expect(harness.store.stopAutomation).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" }); expect(harness.store.stopAutomation).toHaveBeenCalledTimes(1);
    const consumed = new KeyboardEvent("keydown", { key: "Escape", cancelable: true }); consumed.preventDefault(); window.dispatchEvent(consumed);
    expect(harness.store.stopAutomation).toHaveBeenCalledTimes(1);
  });
});

describe("deferred detail chrome", () => {
  it("shows immediately closable, matching chrome for every early detail action while the chunk is pending", async () => {
    let resolve!: (value: DetailModule) => void;
    const pending = new Promise<DetailModule>((done) => { resolve = done; });
    harness.preload.mockImplementation(() => pending);
    const ui = render(<HarbourUI />);
    expect(harness.preload).not.toHaveBeenCalled();
    harness.state.ledgerOpen = true; ui.rerender(<HarbourUI />);
    expect(screen.getByRole("status").textContent).toBe("Loading the harbour ledger…");
    expect(screen.getByRole("dialog").className).toContain("hb-ledger hb-paper hb-neat");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "What you are looking at" }));
    fireEvent.click(screen.getByRole("button", { name: "Close ledger (Esc)" }));
    expect(harness.store.set).toHaveBeenCalledWith({ ledgerOpen: false });

    harness.state.ledgerOpen = false; harness.state.selected = { kind: "landmark", id: "pharos" }; ui.rerender(<HarbourUI />);
    expect(screen.getByRole("status").textContent).toBe("Loading these harbour details…");
    expect(screen.getByRole("complementary").className).toContain("hb-panel hb-paper hb-neat");
    fireEvent.click(screen.getByRole("button", { name: "Close panel (Esc)" }));
    expect(harness.store.select).toHaveBeenCalledWith(null);

    harness.state.selected = null; harness.state.searchOpen = true; ui.rerender(<HarbourUI />);
    expect(screen.getByRole("dialog", { name: "Find a coin" }).className).toContain("hb-search hb-paper");
    expect(screen.getByRole("status").textContent).toContain("Loading coins, chains and landmarks…");
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Search is loading" }));
    fireEvent.click(screen.getByRole("button", { name: "Close search" }));
    expect(harness.store.set).toHaveBeenCalledWith({ searchOpen: false });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(harness.store.set).toHaveBeenLastCalledWith({ searchOpen: false });

    harness.state.searchOpen = false; ui.rerender(<HarbourUI />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.preload).toHaveBeenCalledOnce();
    await act(async () => { resolve({ default: () => <div>Loaded details</div> }); });
    expect(screen.getByText("Loaded details")).toBeTruthy();
    expect(screen.queryByText(/Loading the harbour ledger/)).toBeNull();
  });
});

describe("detail error boundaries", () => {
  beforeEach(() => { harness.state.ledgerOpen = true; vi.spyOn(console, "error").mockImplementation(() => {}); });

  it("retries just the failed nested section while its coin record remains available", async () => {
    const load = vi.fn<() => Promise<{ default: () => ReactNode }>>()
      .mockRejectedValueOnce(new Error("Optional chunk offline"))
      .mockResolvedValueOnce({ default: () => <p>Explanation restored</p> });
    const Explain = optionalLazy<object>(load);
    render(<section><h2>Coin record</h2><Suspense fallback={null}><Explain /></Suspense></section>);
    const record = screen.getByRole("heading");
    fireEvent.click(await screen.findByRole("button", { name: "Retry details" }));
    expect(await screen.findByText("Explanation restored")).toBeTruthy();
    expect(screen.getByRole("heading")).toBe(record);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("recovers a rejected detail import by retrying with a fresh lazy identity", async () => {
    harness.preload.mockRejectedValueOnce(new Error("chunk unavailable")).mockResolvedValueOnce({ default: () => <div>Recovered details</div> });
    render(<HarbourUI />);
    await screen.findByRole("heading", { name: "These details could not load. The harbour is still available." });
    expect(screen.getByRole("button", { name: "PharosVille" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading"));
    expect(screen.getByRole("button", { name: "Reload page" })).toBeTruthy();
    expect(harness.preload).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Retry details" }));
    await screen.findByText("Recovered details");
    expect(harness.preload).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("heading", { name: "These details could not load. The harbour is still available." })).toBeNull();
  });

  it("contains render errors and returns focus when details close", async () => {
    const Broken = () => { throw new Error("detail render"); };
    harness.preload.mockResolvedValue({ default: Broken });
    const ui = render(<HarbourUI />);
    await screen.findByRole("button", { name: "Reload page" });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(harness.store.set).toHaveBeenCalledWith({ ledgerOpen: false });
    harness.state.ledgerOpen = false; ui.rerender(<HarbourUI />);
    await act(async () => { await new Promise((resolve) => requestAnimationFrame(resolve)); });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "PharosVille" }));
  });
});
