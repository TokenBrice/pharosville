// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SoundToggle } from "./SoundToggle";
import { BY_EAR } from "./legend";
import type { SoundSnapshot } from "./controller";

type TestHit = { kind: string; id: string } | null;
type TestTruthState = { state: string };
type TestBoat = {
  id: string; hullClass?: string; supply?: number | null; activeDepeg?: boolean; nullPeg?: boolean;
  pegDeviationBps?: number | null; state?: string; listingClass?: string;
};
type TestSnap = {
  hover: TestHit;
  selected: TestHit;
  ledgerOpen: boolean;
  model: {
    boats: TestBoat[];
    truth: { stablecoins: TestTruthState; pegSummary?: TestTruthState };
  } | null;
};
const harness = vi.hoisted(() => {
  let snapshot: TestSnap = { hover: null, selected: null, ledgerOpen: false, model: null };
  const listeners = new Set<() => void>();
  return {
    store: {
      motion: { reduced: false, still: false, subscribe: () => () => undefined, setStill: vi.fn() }, ctx: {},
      subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
      getSnapshot: () => snapshot,
      set: (next: TestSnap) => { snapshot = next; for (const fn of [...listeners]) fn(); },
      reset: () => { snapshot = { hover: null, selected: null, ledgerOpen: false, model: null }; },
    },
    ctl: {
      snapshot: { mode: "off", status: "off" } as SoundSnapshot, retry: vi.fn(), subscribe: () => () => undefined,
      toggle: vi.fn(), setMode: vi.fn(), cue: vi.fn(), hover: vi.fn(), selectShip: vi.fn(),
    },
  };
});
vi.mock("../ui/hooks", () => ({ useStore: () => harness.store }));
vi.mock("./controller", () => ({ getSoundController: () => harness.ctl }));

afterEach(() => { cleanup(); harness.ctl.snapshot = { mode: "off", status: "off" }; harness.store.reset(); vi.clearAllMocks(); });

it("shows the exact By ear contract on demand without starting sound or changing its preference", () => {
  expect(BY_EAR).toBe("Surf follows sea state: the share of supply off peg, easing to stillness when unavailable. Wind, rain, thunder and musical weight follow early-warning stress; storms soften and deepen the score instead of silencing it. A single bright glass-bronze harmonic marks stress easing, not depeg resolution. The sea veil, foghorn and a gentle single-pipe beating drift mean stale or unavailable data. The Pharos breath and lantern fire follow the beam’s reach and fall silent when its reading is unavailable or stale; calm bands only let phrase endings align with a passing sweep, never its tempo. Mint and Burn ripples follow their displayed activity and stop when banked. Selecting a vessel adds a soft buzz overtone only when an active depeg is shown with a current peg reading; hover brushes are unpitched and decorative. A distant temple bell marks a coin newly towed to Wreck Cove (at most once an hour, never for storm warnings); a soft high bell marks a wreck’s anniversary. Garden water, passing ships, lamp waves, harbour ceremonies and the diurnal, seasonal score are decorative.");
  render(<SoundToggle />);
  expect(screen.queryByText(BY_EAR)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Sound options" }));
  const help = screen.getByRole("menuitem", { name: "How to read the sounds" });
  expect(help.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(help);
  expect(screen.getByText(BY_EAR)).toBeTruthy();
  expect(help.getAttribute("aria-expanded")).toBe("true");
  expect(help.getAttribute("aria-describedby")).toBe(screen.getByText(BY_EAR).id);
  expect(harness.ctl.toggle).not.toHaveBeenCalled();
  expect(harness.ctl.setMode).not.toHaveBeenCalled();
  fireEvent.click(help);
  expect(screen.queryByText(BY_EAR)).toBeNull();
});

it("includes the reading entry in menu keyboard navigation and restores caret focus on Escape", () => {
  render(<SoundToggle />);
  const caret = screen.getByRole("button", { name: "Sound options" });
  fireEvent.keyDown(caret, { key: "ArrowDown" });
  const off = screen.getByRole("menuitemradio", { name: "Sound off" });
  const help = screen.getByRole("menuitem", { name: "How to read the sounds" });
  expect(document.activeElement).toBe(off);
  fireEvent.keyDown(off, { key: "ArrowUp" });
  expect(document.activeElement).toBe(help);
  fireEvent.keyDown(help, { key: "ArrowDown" });
  expect(document.activeElement).toBe(off);
  fireEvent.keyDown(off, { key: "End" });
  expect(document.activeElement).toBe(help);
  fireEvent.click(help);
  fireEvent.keyDown(help, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(caret);
});

it.each([["paused", "Resume sound"], ["unavailable", "Try sound again"]] as const)("keeps the preference selected while %s and exposes a keyboard retry", (status, label) => {
  harness.ctl.snapshot = { mode: "music", status };
  render(<SoundToggle />);
  const sound = screen.getByRole("button", { name: "Sound", pressed: true });
  expect(sound.getAttribute("data-status")).toBe(status);
  expect(screen.getByRole("status").textContent).toBe(status === "paused" ? "Sound paused" : "Sound unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Sound options" }));
  const selected = screen.getByRole("menuitemradio", { name: "Ambient sound and music" });
  expect(selected.getAttribute("aria-checked")).toBe("true");
  fireEvent.keyDown(selected, { key: "Home" });
  const retry = screen.getByRole("menuitem", { name: label });
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  expect(harness.ctl.retry).toHaveBeenCalledOnce();
  expect(harness.ctl.toggle).not.toHaveBeenCalled();
});

it.each([["paused", "Sound paused", "Resume sound"], ["unavailable", "Sound unavailable", "Try sound again"]] as const)("the %s menu opens on the status in words over its way back", (status, words, label) => {
  harness.ctl.snapshot = { mode: "ambient", status };
  render(<SoundToggle />);
  fireEvent.click(screen.getByRole("button", { name: "Sound options" }));
  const state = screen.getByRole("menu").querySelector(".hb-sound-state")!;
  expect(state.textContent).toBe(words);
  expect(state.getAttribute("aria-hidden")).toBe("true");
  expect(state.nextElementSibling).toBe(screen.getByRole("menuitem", { name: label }));
});

it("names no status in the menu while the sound plays or is off", () => {
  for (const snapshot of [{ mode: "ambient", status: "playing" }, { mode: "off", status: "off" }] as const) {
    harness.ctl.snapshot = snapshot;
    const ui = render(<SoundToggle />);
    fireEvent.click(screen.getByRole("button", { name: "Sound options" }));
    expect(screen.getByRole("menu").querySelector(".hb-sound-state")).toBeNull();
    ui.unmount();
  }
});

it.each(["paused", "unavailable"] as const)("the %s speaker retries in one click and keeps Sound off in the menu", (status) => {
  harness.ctl.snapshot = { mode: "music", status };
  render(<SoundToggle />);
  fireEvent.click(screen.getByRole("button", { name: "Sound" }));
  expect(harness.ctl.retry).toHaveBeenCalledOnce();
  expect(harness.ctl.toggle).not.toHaveBeenCalled();
  expect(harness.ctl.setMode).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sound options" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Sound off" }));
  expect(harness.ctl.setMode).toHaveBeenCalledWith("off");
});

it("offers a keyboard music retry while reporting that ambience still plays", () => {
  harness.ctl.snapshot = { mode: "music", status: "playing", musicFailed: true };
  render(<SoundToggle />);
  expect(screen.getByRole("status").textContent).toBe("Sound playing. Music unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Sound options" }));
  expect(screen.getByRole("menu").querySelector(".hb-sound-state")?.textContent).toBe("Music unavailable");
  fireEvent.keyDown(screen.getByRole("menuitemradio", { name: "Ambient sound and music" }), { key: "Home" });
  const retry = screen.getByRole("menuitem", { name: "Try again" });
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  expect(harness.ctl.retry).toHaveBeenCalledOnce();
  expect(harness.ctl.setMode).not.toHaveBeenCalled();
});

it("watches hover and selection in the existing effect: hover brushes and boat selectShip, places keep foley cues", () => {
  render(<SoundToggle />);
  harness.store.set({ hover: { kind: "boat", id: "a" }, selected: null, ledgerOpen: false, model: null });
  expect(harness.ctl.hover).toHaveBeenCalledTimes(1);
  harness.store.set({ hover: { kind: "boat", id: "b" }, selected: null, ledgerOpen: false, model: null });
  expect(harness.ctl.hover).toHaveBeenCalledTimes(2);
  harness.store.set({ hover: { kind: "boat", id: "b" }, selected: null, ledgerOpen: false, model: null });
  expect(harness.ctl.hover).toHaveBeenCalledTimes(2);
  const model = {
    boats: [{ id: "b", hullClass: "flagship", supply: 2e10, activeDepeg: true, pegDeviationBps: -42, nullPeg: false }],
    truth: { stablecoins: { state: "current" }, pegSummary: { state: "current" } },
  };
  harness.store.set({ hover: null, selected: { kind: "boat", id: "b" }, ledgerOpen: false, model });
  expect(harness.ctl.selectShip).toHaveBeenCalledWith({ sizeClass: "flagship", activeDepeg: true, pegCurrent: true });
  expect(harness.ctl.cue).not.toHaveBeenCalled();
  harness.store.set({ hover: null, selected: null, ledgerOpen: false, model });
  expect(harness.ctl.cue).toHaveBeenCalledWith("close");
  harness.store.set({ hover: null, selected: { kind: "landmark", id: "pharos" }, ledgerOpen: false, model });
  expect(harness.ctl.cue).toHaveBeenLastCalledWith("open");
  harness.store.set({ hover: null, selected: { kind: "landmark", id: "shoals" }, ledgerOpen: false, model });
  expect(harness.ctl.cue).toHaveBeenLastCalledWith("page");
  harness.store.set({ hover: null, selected: { kind: "landmark", id: "shoals" }, ledgerOpen: true, model });
  expect(harness.ctl.cue).toHaveBeenLastCalledWith("page");
});

it("gates the ship sawari inputs: stale peg reading, missing hull class fallback and depeg flag", () => {
  render(<SoundToggle />);
  const stale = {
    boats: [{ id: "x", hullClass: "boat", supply: 5e6, activeDepeg: true, pegDeviationBps: -42, nullPeg: false }],
    truth: { stablecoins: { state: "stale" }, pegSummary: { state: "current" } },
  };
  harness.store.set({ hover: null, selected: { kind: "boat", id: "x" }, ledgerOpen: false, model: stale });
  expect(harness.ctl.selectShip).toHaveBeenLastCalledWith({ sizeClass: "skiff", activeDepeg: true, pegCurrent: false });
  const fallback = {
    boats: [{ id: "y", supply: 2e9, pegDeviationBps: -8, nullPeg: false }],
    truth: { stablecoins: { state: "current" }, pegSummary: { state: "current" } },
  };
  harness.store.set({ hover: null, selected: { kind: "boat", id: "y" }, ledgerOpen: false, model: fallback });
  expect(harness.ctl.selectShip).toHaveBeenLastCalledWith({ sizeClass: "large", activeDepeg: false, pegCurrent: true });
});

it("gates pegCurrent on current pegSummary + stablecoins + observations and a non-null peg", () => {
  render(<SoundToggle />);
  const select = (model: TestSnap["model"]) => {
    harness.store.set({ hover: null, selected: { kind: "boat", id: "c" }, ledgerOpen: false, model });
    return (harness.ctl.selectShip as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as { pegCurrent: boolean };
  };
  const boats: TestBoat[] = [{ id: "c", supply: 2e9, activeDepeg: true, pegDeviationBps: -42, nullPeg: false }];
  expect(select({ boats, truth: { stablecoins: { state: "current" }, pegSummary: { state: "stale" } } }).pegCurrent).toBe(false);
  expect(select({ boats: [{ ...boats[0]!, nullPeg: true }], truth: { stablecoins: { state: "current" }, pegSummary: { state: "current" } } }).pegCurrent).toBe(false);
  expect(select({ boats: [{ ...boats[0]!, pegDeviationBps: null }], truth: { stablecoins: { state: "current" }, pegSummary: { state: "current" } } }).pegCurrent).toBe(false);
  expect(select({ boats, truth: { stablecoins: { state: "current" }, pegSummary: { state: "current" } } }).pegCurrent).toBe(true);
  // minimal store mocks missing truth must not throw
  const bare = { boats, truth: undefined } as unknown as TestSnap["model"];
  expect(select(bare).pegCurrent).toBe(false);
});
