// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SoundMutePill, SoundToggle } from "./SoundToggle";
import { BY_EAR, DATA_CUE_CLAUSES } from "./legend";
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
  searchOpen?: boolean;
  model: {
    boats: TestBoat[];
    truth: { stablecoins: TestTruthState; pegSummary?: TestTruthState };
  } | null;
};
const fresh = (patch: Partial<SoundSnapshot> = {}): SoundSnapshot => ({
  mode: "off", status: "off", volume: 10, balance: "balanced", output: "speakers", soften: false, musicCues: false, ...patch,
});
const harness = vi.hoisted(() => {
  let snapshot: TestSnap = { hover: null, selected: null, ledgerOpen: false, searchOpen: false, model: null };
  const listeners = new Set<() => void>();
  const ctlListeners = new Set<() => void>();
  return {
    store: {
      motion: { reduced: false, still: false, subscribe: () => () => undefined, setStill: vi.fn() },
      ctx: {} as { services?: Map<string, unknown> },
      subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
      getSnapshot: () => snapshot,
      set: (next: TestSnap) => { snapshot = next; for (const fn of [...listeners]) fn(); },
      reset: () => { snapshot = { hover: null, selected: null, ledgerOpen: false, searchOpen: false, model: null }; },
    },
    ctl: {
      get playing() { return this.snapshot.status === "playing"; },
      snapshot: {
        mode: "off", status: "off", volume: 10, balance: "balanced", output: "speakers", soften: false, musicCues: false,
      } as SoundSnapshot,
      retry: vi.fn(),
      subscribe: (fn: () => void) => { ctlListeners.add(fn); return () => { ctlListeners.delete(fn); }; },
      emit: () => { for (const fn of [...ctlListeners]) fn(); },
      clear: () => { ctlListeners.clear(); },
      toggle: vi.fn(), setMode: vi.fn(), cue: vi.fn(), hover: vi.fn(),
      selectShip: vi.fn(), setVolume: vi.fn(), setBalance: vi.fn(), setOutput: vi.fn(), setSoften: vi.fn(), setMusicCues: vi.fn(),
    },
  };
});
vi.mock("../ui/hooks", () => ({ useStore: () => harness.store }));
vi.mock("./controller", () => ({ getSoundController: () => harness.ctl }));
vi.mock("../../error-reporter", () => ({ reportClientError: vi.fn() }));

afterEach(() => {
  cleanup();
  harness.ctl.snapshot = fresh();
  harness.ctl.clear();
  harness.store.reset();
  harness.store.ctx = {};
  harness.store.motion.reduced = false;
  vi.clearAllMocks();
});

const soundButton = () => screen.getByLabelText("Sound");
const caretButton = () => screen.getByLabelText("Sound options");
const queryDialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Sound"]');

async function openPopover() {
  fireEvent.click(caretButton());
  await screen.findByLabelText("Sound mode");
  return screen.getByRole("dialog", { name: "Sound" });
}

// The Suspense loading shell and lazy import failures live in SoundToggle-loading.test.tsx: here the shared
// lazy popover resolves on the first open, so a loading-shell test would depend on test order.

it("shows the exact By ear contract on demand without starting sound or changing its preference", async () => {
  expect(BY_EAR).toBe("Surf follows sea state: the share of supply off peg, easing to stillness when unavailable. Wind, rain, thunder and musical weight follow early-warning stress; storms soften and deepen the score instead of silencing it. A rising glass-bronze bloom marks stress easing, not depeg resolution. The sea veil, foghorn and a gentle single-pipe beating drift mean stale or unavailable data. The Pharos breath and lantern fire follow the beam’s reach and fall silent when its reading is unavailable or stale; calm bands only let phrase endings align with a passing sweep, never its tempo. Mint and Burn ripples follow their displayed activity and stop when banked. Selecting a vessel adds a soft buzz overtone only when an active depeg is shown with a current peg reading; hover brushes are unpitched and decorative. A distant temple bell marks a coin newly towed to Wreck Cove (at most once an hour, never for storm warnings); a soft high bell marks a wreck’s anniversary. Garden water, songbirds, crickets, passing ships, lamp waves, harbour ceremonies and the diurnal, seasonal score are decorative.");
  render(<SoundToggle />);
  expect(screen.queryByText(BY_EAR)).toBeNull();
  const dialog = await openPopover();
  const help = within(dialog).getByRole("button", { name: "How to read the sounds" });
  expect(help.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(help);
  const guide = document.getElementById("hb-sound-reading")!;
  expect(help.getAttribute("aria-controls")).toBe("hb-sound-reading");
  // every By ear clause, in order, as the field guide's headings
  expect([...guide.querySelectorAll("p")].map((p) => p.textContent).join(" ")).toBe(BY_EAR);
  expect(help.getAttribute("aria-expanded")).toBe("true");
  // sound off: every data cue row reads "sound off" and its audition waits
  const rows = within(guide).getAllByRole("listitem");
  expect(rows).toHaveLength(Object.keys(DATA_CUE_CLAUSES).length);
  expect(within(guide).getByText("Surf: sound off")).toBeTruthy();
  for (const b of within(guide).getAllByRole("button")) expect((b as HTMLButtonElement).disabled).toBe(true);
  expect(harness.ctl.toggle).not.toHaveBeenCalled();
  expect(harness.ctl.setMode).not.toHaveBeenCalled();
  fireEvent.click(help);
  expect(document.getElementById("hb-sound-reading")).toBeNull();
});

it("reads each data cue's live status and source age, auditions it, and arrows between the auditions", async () => {
  const previewCue = vi.fn();
  Object.assign(harness.ctl, { previewCue });
  harness.ctl.snapshot = fresh({
    mode: "harbour-music", status: "playing",
    activeCues: {
      surf: { status: "sounding", ageSec: 30 }, foghorn: { status: "quiet-calm", ageSec: 30 },
      mint: { status: "silent-unavailable", ageSec: null }, "pharos-breath": { status: "silent-stale", ageSec: 900 },
    },
  });
  render(<SoundToggle />);
  const dialog = await openPopover();
  fireEvent.click(within(dialog).getByRole("button", { name: "How to read the sounds" }));
  const guide = document.getElementById("hb-sound-reading")!;
  expect(within(guide).getByText("Surf: sounding, fresh")).toBeTruthy();
  expect(within(guide).getByText("Foghorn: quiet, calm, fresh")).toBeTruthy();
  expect(within(guide).getByText("Mint: silent, unavailable")).toBeTruthy();
  expect(within(guide).getByText("Pharos breath: silent, stale, 15 min old")).toBeTruthy();
  for (const list of within(guide).getAllByRole("list")) expect(list.getAttribute("aria-live")).toBeNull();
  const statusRegion = within(guide).getByRole("status");
  expect(statusRegion.getAttribute("aria-live")).toBe("polite");
  const surf = within(guide).getByRole("button", { name: "Audition Surf" });
  fireEvent.click(surf);
  expect(previewCue).toHaveBeenCalledWith("surf");
  expect(statusRegion.textContent).toBe("Auditioning Surf");
  surf.focus();
  fireEvent.keyDown(surf, { key: "ArrowDown" });
  expect(document.activeElement).toBe(within(guide).getByRole("button", { name: "Audition Shoals" }));
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  expect(document.activeElement).toBe(within(guide).getByRole("button", { name: "Audition Anniversary bell" }));
  delete (harness.ctl as { previewCue?: unknown }).previewCue;
});

it("opens on the checked mode, moves through all four modes live, and restores caret focus on Escape", async () => {
  render(<SoundToggle />);
  const caret = screen.getByRole("button", { name: "Sound options" });
  expect(screen.getByRole("button", { name: "Sound" }).getAttribute("title")).toContain("(M)");
  fireEvent.keyDown(caret, { key: "ArrowDown" });
  await screen.findByRole("radiogroup", { name: "Sound mode" });
  const dialog = screen.getByRole("dialog", { name: "Sound" });
  const modes = within(dialog).getByRole("radiogroup", { name: "Sound mode" });
  expect(within(modes).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Off", "Harbour & Music", "Music only", "Ambience only"]);
  const off = within(modes).getByRole("radio", { name: "Off" });
  expect(document.activeElement).toBe(off);
  expect(off.getAttribute("aria-checked")).toBe("true");
  expect(off.getAttribute("tabindex")).toBe("0");
  fireEvent.keyDown(off, { key: "ArrowDown" });
  expect(harness.ctl.setMode).toHaveBeenLastCalledWith("harbour-music");
  expect(document.activeElement).toBe(within(modes).getByRole("radio", { name: "Harbour & Music" }));
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  expect(harness.ctl.setMode).toHaveBeenLastCalledWith("ambience");
  expect(document.activeElement).toBe(within(modes).getByRole("radio", { name: "Ambience only" }));
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  expect(harness.ctl.setMode).toHaveBeenLastCalledWith("off");
  expect(document.activeElement).toBe(off);
  fireEvent.keyDown(off, { key: "ArrowUp" });
  expect(harness.ctl.setMode).toHaveBeenLastCalledWith("ambience");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(queryDialog()).toBeNull();
  expect(document.activeElement).toBe(caret);
});

it.each([["paused", "Resume sound"], ["unavailable", "Try sound again"]] as const)("keeps the preference selected while %s and exposes a keyboard retry", async (status, label) => {
  harness.ctl.snapshot = fresh({ mode: "music", status });
  render(<SoundToggle />);
  const sound = screen.getByRole("button", { name: "Sound", pressed: true });
  expect(sound.getAttribute("data-status")).toBe(status);
  expect(screen.getByRole("status").textContent).toBe(status === "paused" ? "Sound paused" : "Sound unavailable");
  const dialog = await openPopover();
  const selected = within(dialog).getByRole("radio", { name: "Music only" });
  expect(selected.getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(selected);
  const state = dialog.querySelector(".hb-sound-state")!;
  expect(state.textContent).toBe(status === "paused" ? "Sound paused" : "Sound unavailable");
  expect(state.getAttribute("aria-hidden")).toBe("true");
  expect(state.nextElementSibling).toBe(within(dialog).getByRole("button", { name: label }));
  fireEvent.click(within(dialog).getByRole("button", { name: label }));
  expect(harness.ctl.retry).toHaveBeenCalledOnce();
  expect(harness.ctl.toggle).not.toHaveBeenCalled();
  expect(harness.ctl.setMode).not.toHaveBeenCalled();
});

it("names no status while playing or off, and shows Now sounding only while music plays", async () => {
  for (const s of [
    fresh({ mode: "harbour-music", status: "playing", nowSounding: "Dawn Ink · a test" }),
    fresh(),
  ]) {
    harness.ctl.snapshot = s;
    const ui = render(<SoundToggle />);
    const dialog = await openPopover();
    expect(dialog.querySelector(".hb-sound-state")).toBeNull();
    const now = dialog.querySelector(".hb-sound-now");
    if (s.nowSounding && s.status === "playing") {
      expect(now?.textContent).toBe("Dawn Ink · a test");
      expect(now?.getAttribute("aria-live")).toBeNull();
    } else expect(now).toBeNull();
    ui.unmount();
  }
  harness.ctl.snapshot = fresh({ mode: "music", status: "paused", nowSounding: "Far Shore · hidden" });
  const ui = render(<SoundToggle />);
  const dialog = await openPopover();
  expect(dialog.querySelector(".hb-sound-now")).toBeNull();
  ui.unmount();
});

it("the paused speaker resumes in one click and keeps Sound off in the popover", async () => {
  harness.ctl.snapshot = fresh({ mode: "music", status: "paused" });
  render(<SoundToggle />);
  fireEvent.click(screen.getByRole("button", { name: "Sound" }));
  expect(harness.ctl.retry).toHaveBeenCalledOnce();
  expect(harness.ctl.toggle).not.toHaveBeenCalled();
  expect(harness.ctl.setMode).not.toHaveBeenCalled();
  const dialog = await openPopover();
  fireEvent.click(within(dialog).getByRole("radio", { name: "Off" }));
  expect(harness.ctl.setMode).toHaveBeenCalledWith("off");
});

it("the unavailable speaker retries the selected mode and the popover keeps Try sound again", async () => {
  harness.ctl.snapshot = fresh({ mode: "music", status: "unavailable" });
  render(<SoundToggle />);
  fireEvent.click(screen.getByRole("button", { name: "Sound" }));
  expect(harness.ctl.setMode).not.toHaveBeenCalled();
  expect(harness.ctl.retry).toHaveBeenCalledOnce();
  expect(harness.ctl.toggle).not.toHaveBeenCalled();
  const dialog = await openPopover();
  const retry = within(dialog).getByRole("button", { name: "Try sound again" });
  fireEvent.click(retry);
  expect(harness.ctl.retry).toHaveBeenCalledTimes(2);
  expect(harness.ctl.setMode).not.toHaveBeenCalled();
});

it.each(["music", "harbour-music"] as const)("only replaces the far wave with a note for audible %s", (mode) => {
  harness.ctl.snapshot = fresh({ mode, status: "playing" });
  render(<SoundToggle />);
  const speaker = soundButton();
  expect(speaker.querySelector(".hb-sound-note")).toBeTruthy();
  expect(speaker.querySelectorAll(".hb-sound-waves path")).toHaveLength(1);
  for (const patch of [{ musicFailed: true }, { volume: 0 }, { musicLoading: true }, { status: "paused" }] as const) {
    harness.ctl.snapshot = fresh({ mode, status: "playing", ...patch });
    act(() => harness.ctl.emit());
    expect(speaker.querySelector(".hb-sound-note")).toBeNull();
    expect(speaker.querySelectorAll(".hb-sound-waves path")).toHaveLength(2);
  }
});

it("reads the live controller status on speaker click instead of the rendered closure", () => {
  harness.ctl.snapshot = fresh({ mode: "harbour-music", status: "starting" });
  render(<SoundToggle />);
  const sound = soundButton();
  expect(sound.getAttribute("data-status")).toBe("starting");
  harness.ctl.snapshot = fresh({ mode: "harbour-music", status: "playing" });
  fireEvent.click(sound);
  expect(harness.ctl.setMode).toHaveBeenCalledExactlyOnceWith("off");
  expect(harness.ctl.retry).not.toHaveBeenCalled();
  expect(harness.ctl.toggle).not.toHaveBeenCalled();
});

it("closes on Escape from the caret and speaker without bubbling to a parent handler", async () => {
  const parentKeyDown = vi.fn();
  render(<div onKeyDown={parentKeyDown}><SoundToggle /></div>);
  const caret = caretButton();
  const sound = soundButton();
  await openPopover();
  caret.focus();
  fireEvent.keyDown(caret, { key: "Escape" });
  expect(queryDialog()).toBeNull();
  expect(document.activeElement).toBe(caret);
  expect(parentKeyDown).not.toHaveBeenCalled();
  await openPopover();
  fireEvent.keyDown(sound, { key: "Escape" });
  expect(queryDialog()).toBeNull();
  expect(document.activeElement).toBe(caret);
  expect(parentKeyDown).not.toHaveBeenCalled();
});

it("closes the ErrorBoundary fallback on Escape without bubbling and restores caret focus", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const parentKeyDown = vi.fn();
    const bad = fresh({ mode: "harbour-music", status: "playing" });
    Object.defineProperty(bad, "balance", { get() { throw new Error("snapshot exploded"); } });
    harness.ctl.snapshot = bad;
    render(<div onKeyDown={parentKeyDown}><SoundToggle /></div>);
    const caret = caretButton();
    fireEvent.click(caret);
    const note = await screen.findByText("Sound options could not load.");
    const shell = note.closest<HTMLElement>("#hb-sound-popover")!;
    expect(shell.getAttribute("tabindex")).toBe("-1");
    shell.focus();
    expect(document.activeElement).toBe(shell);
    fireEvent.keyDown(shell, { key: "Escape" });
    expect(queryDialog()).toBeNull();
    expect(document.activeElement).toBe(caret);
    expect(parentKeyDown).not.toHaveBeenCalled();
  } finally {
    quiet.mockRestore();
  }
});

it("keeps focus inside the popover on keyboard retry and returns to the caret on Escape", async () => {
  harness.ctl.snapshot = fresh({ mode: "music", status: "unavailable" });
  render(<SoundToggle />);
  const caret = caretButton();
  const dialog = await openPopover();
  const retry = within(dialog).getByRole("button", { name: "Try sound again" });
  retry.focus();
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  expect(harness.ctl.retry).toHaveBeenCalledOnce();
  const checked = within(dialog).getByRole("radio", { name: "Music only" });
  expect(document.activeElement).toBe(checked);
  expect(dialog.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(queryDialog()).toBeNull();
  expect(document.activeElement).toBe(caret);
});

it("restores focus to the checked mode when a state update removes the retry banner under focus", async () => {
  harness.ctl.snapshot = fresh({ mode: "music", status: "paused" });
  render(<SoundToggle />);
  const dialog = await openPopover();
  const retry = within(dialog).getByRole("button", { name: "Resume sound" });
  retry.focus();
  harness.ctl.snapshot = fresh({ mode: "music", status: "playing" });
  act(() => harness.ctl.emit());
  expect(within(dialog).queryByRole("button", { name: "Resume sound" })).toBeNull();
  expect(document.activeElement).toBe(within(dialog).getByRole("radio", { name: "Music only" }));
});

it("offers a music retry while reporting that ambience still plays", async () => {
  harness.ctl.snapshot = fresh({ mode: "harbour-music", status: "playing", musicFailed: true });
  render(<SoundToggle />);
  expect(screen.getByRole("status").textContent).toBe("Sound playing. Music unavailable");
  const dialog = await openPopover();
  expect(dialog.querySelector(".hb-sound-state")?.textContent).toBe("Music unavailable");
  fireEvent.click(within(dialog).getByRole("button", { name: "Try music again" }));
  expect(harness.ctl.retry).toHaveBeenCalledOnce();
  expect(harness.ctl.setMode).not.toHaveBeenCalled();
});

it("emergency-mutes from the speaker whenever sound is playing, even if only the music failed", async () => {
  for (const s of [fresh({ mode: "harbour-music", status: "playing" }), fresh({ mode: "music", status: "playing", musicFailed: true })]) {
    harness.ctl.snapshot = s;
    const ui = render(<SoundToggle />);
    const sound = soundButton();
    expect(sound.getAttribute("title")).toContain("(M)");
    await openPopover();
    fireEvent.click(sound);
    expect(harness.ctl.setMode).toHaveBeenCalledExactlyOnceWith("off");
    expect(harness.ctl.retry).not.toHaveBeenCalled();
    expect(harness.ctl.toggle).not.toHaveBeenCalled();
    expect(queryDialog()).toBeNull();
    ui.unmount();
    vi.clearAllMocks();
  }
});

it("renders volume, balance, More output and checkboxes, and reduced-motion copy, all live", async () => {
  harness.ctl.snapshot = fresh({ mode: "harbour-music", status: "playing", volume: 6, balance: "sea", output: "mono", soften: true, musicCues: true });
  harness.store.motion.reduced = true;
  render(<SoundToggle />);
  const dialog = await openPopover();
  const vol = within(dialog).getByRole("slider", { name: "Volume" });
  expect((vol as HTMLInputElement).value).toBe("6");
  fireEvent.change(vol, { target: { value: "2" } });
  expect(harness.ctl.setVolume).toHaveBeenCalledWith(2);
  expect(dialog.querySelector(".hb-sound-val")?.textContent).toBe("6");
  const balance = within(dialog).getByRole("radiogroup", { name: "Balance" });
  expect(within(balance).getByRole("radio", { name: "Sea" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(within(balance).getByRole("radio", { name: "Music" }));
  expect(harness.ctl.setBalance).toHaveBeenCalledWith("music");
  fireEvent.keyDown(within(balance).getByRole("radio", { name: "Sea" }), { key: "ArrowRight" });
  expect(harness.ctl.setBalance).toHaveBeenLastCalledWith("music");
  expect(document.activeElement).toBe(within(balance).getByRole("radio", { name: "Music" }));
  expect(dialog.querySelector("details.hb-sound-fold > summary")?.textContent).toBe("More");
  const output = within(dialog).getByRole("radiogroup", { name: "Output" });
  expect(within(output).getByRole("radio", { name: "Mono" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(within(output).getByRole("radio", { name: "Headphones" }));
  expect(harness.ctl.setOutput).toHaveBeenCalledWith("headphones");
  const soften = within(dialog).getByRole("checkbox", { name: "Soften sudden sounds" });
  expect((soften as HTMLInputElement).checked).toBe(true);
  fireEvent.click(soften);
  expect(harness.ctl.setSoften).toHaveBeenCalledWith(false);
  const cues = within(dialog).getByRole("checkbox", { name: "Harbour cues in Music only" });
  expect((cues as HTMLInputElement).checked).toBe(true);
  fireEvent.click(cues);
  expect(harness.ctl.setMusicCues).toHaveBeenCalledWith(false);
  expect(within(dialog).getByText(/^Motion is still\. Beam, ship, glide, and drift cues stay quiet while readings update; a lit Pharos holds a steady pure fifth/)).toBeTruthy();
});

it("closes on outside pointerdown/focusin and when a panel, ledger or search opens", async () => {
  render(<SoundToggle />);
  await openPopover();
  fireEvent.pointerDown(document.body);
  expect(queryDialog()).toBeNull();
  await openPopover();
  const outside = document.createElement("button");
  document.body.append(outside);
  act(() => { outside.focus(); });
  expect(queryDialog()).toBeNull();
  outside.remove();
  await openPopover();
  act(() => harness.store.set({ ...harness.store.getSnapshot(), selected: { kind: "landmark", id: "pharos" } }));
  expect(queryDialog()).toBeNull();
  await openPopover();
  act(() => harness.store.set({ ...harness.store.getSnapshot(), selected: null, ledgerOpen: true }));
  expect(queryDialog()).toBeNull();
  await openPopover();
  act(() => harness.store.set({ ...harness.store.getSnapshot(), ledgerOpen: false, searchOpen: true }));
  expect(queryDialog()).toBeNull();
});

it("renders the compact mute pill only when the engine has services and sound is playing", () => {
  harness.ctl.snapshot = fresh({ mode: "harbour-music", status: "playing" });
  harness.store.ctx = {};
  let ui = render(<SoundMutePill />);
  expect(screen.queryByRole("button", { name: "Mute sound" })).toBeNull();
  ui.unmount();
  harness.store.ctx = { services: new Map() };
  ui = render(<SoundMutePill />);
  const pill = screen.getByRole("button", { name: "Mute sound" });
  expect(pill.className).toBe("hb-sound-pill");
  expect(pill.getAttribute("title")).toBe("Mute sound (M)");
  fireEvent.click(pill);
  expect(harness.ctl.setMode).toHaveBeenCalledWith("off");
  ui.unmount();
  harness.ctl.snapshot = fresh({ mode: "off", status: "off" });
  ui = render(<SoundMutePill />);
  expect(screen.queryByRole("button", { name: "Mute sound" })).toBeNull();
  ui.unmount();
});

it("moves focus from the unmounting mute pill to the corner mark button on the next frame", () => {
  harness.ctl.snapshot = fresh({ mode: "harbour-music", status: "playing" });
  harness.store.ctx = { services: new Map() };
  const frames: FrameRequestCallback[] = [];
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { frames.push(cb); return frames.length; });
  const mark = document.createElement("button");
  mark.className = "hb-mark-btn";
  mark.textContent = "PharosVille";
  document.body.append(mark);
  try {
    render(<SoundMutePill />);
    const pill = screen.getByRole("button", { name: "Mute sound" });
    pill.focus();
    fireEvent.click(pill);
    expect(harness.ctl.setMode).toHaveBeenCalledExactlyOnceWith("off");
    expect(frames).toHaveLength(1);
    expect(document.activeElement).not.toBe(mark);
    act(() => { frames.shift()!(0); });
    expect(document.activeElement).toBe(mark);
  } finally {
    raf.mockRestore();
    mark.remove();
  }
});

it("pins the mute pill, mount-safe popover shell and summary disclosure CSS contracts", () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
  const toggleCss = read("src/harbour/audio/sound-toggle.css");
  const popoverCss = read("src/harbour/audio/sound-popover.css");
  const uiCss = read("src/harbour/ui/harbour-ui.css");
  expect(toggleCss).not.toMatch(/\.hb-mark-row\s*>\s*\.hb-sound-pill/);
  expect(toggleCss).toMatch(/\.hb-sound-pill\s*\{[^}]*display:\s*none/);
  expect(uiCss).toMatch(/@media \(max-width: 899\.98px\)[^\n]*\.hb-ui:has\(> \.hb-panel\) \.hb-sound-pill \{ display: inline-flex; \}/);
  expect(uiCss).toMatch(/@media \(max-width: 1099\.98px\)[^\n]*\.hb-ui:has\(> \.hb-ledger:not\(\[hidden\]\)\) \.hb-sound-pill \{ display: inline-flex; \}/);
  expect(uiCss).toMatch(/\.hb-instruments \.hb-sound-wrap > \.hb-sound-popover \{ top: auto; bottom: calc\(100% \+ 10px\);/);
  const shell = /\.hb-sound-wrap\s*>\s*\.hb-sound-popover\s*\{([^}]*)\}/.exec(toggleCss)?.[1] ?? "";
  expect(shell).toMatch(/position:\s*absolute/);
  expect(shell).toMatch(/top:\s*calc\(100% \+ 6px\)/);
  expect(shell).toMatch(/right:\s*0/);
  expect(shell).toMatch(/z-index:\s*3/);
  expect(shell).toMatch(/width:\s*252px/);
  expect(popoverCss).not.toMatch(/\.hb-instruments \.hb-sound-popover/);
  expect(popoverCss).not.toMatch(/(?:position:\s*absolute|width:\s*252px)/);
  expect(popoverCss).toMatch(/\.hb-sound-popover summary\s*\{[^}]*display:\s*list-item/);
  expect(popoverCss).toMatch(/\.hb-sound-popover summary\s*\{[^}]*cursor:\s*pointer/);
  expect(popoverCss).not.toMatch(/\.hb-sound-popover\s+:is\(button,summary\)\s*\{[^}]*display:\s*block/);
  expect(popoverCss).toMatch(/\.hb-sound-now\s*\{[^}]*padding:\s*0 7px/);
  expect(Buffer.byteLength(popoverCss)).toBeLessThanOrEqual(2048);
  expect(gzipSync(popoverCss).length).toBeLessThanOrEqual(800);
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

it.each(["together", "close first", "ship first"])("plays only the ship cue when a ledger pick closes the ledger (%s)", (order) => {
  vi.useFakeTimers();
  try {
    harness.ctl.snapshot = fresh({ mode: "harbour-music", status: "playing" });
    const { store, ctl } = harness;
    store.set({ ...store.getSnapshot(), ledgerOpen: true });
    render(<SoundToggle />);
    const selected = { kind: "boat", id: "ship" };
    if (order === "close first") store.set({ ...store.getSnapshot(), ledgerOpen: false });
    if (order === "ship first") store.set({ ...store.getSnapshot(), selected });
    store.set({ ...store.getSnapshot(), selected, ledgerOpen: false });
    vi.advanceTimersToNextFrame();
    expect(ctl.selectShip).toHaveBeenCalledOnce();
    expect(ctl.cue).not.toHaveBeenCalled();

    store.set({ ...store.getSnapshot(), ledgerOpen: true });
    ctl.cue.mockClear();
    store.set({ ...store.getSnapshot(), ledgerOpen: false });
    vi.advanceTimersToNextFrame();
    expect(ctl.cue).toHaveBeenCalledExactlyOnceWith("close");
  } finally {
    vi.useRealTimers();
  }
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
  const bare = { boats, truth: undefined } as unknown as TestSnap["model"];
  expect(select(bare).pegCurrent).toBe(false);
});
