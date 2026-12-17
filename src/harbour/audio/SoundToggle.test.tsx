// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SoundToggle } from "./SoundToggle";
import { BY_EAR } from "./legend";
import type { SoundSnapshot } from "./controller";

const harness = vi.hoisted(() => {
  const snapshot = { selected: null, ledgerOpen: false };
  return {
    store: { motion: { reduced: false, still: false, subscribe: () => () => undefined, setStill: vi.fn() }, ctx: {}, subscribe: () => () => undefined, getSnapshot: () => snapshot },
    ctl: { snapshot: { mode: "off", status: "off" } as SoundSnapshot, retry: vi.fn(), subscribe: () => () => undefined, toggle: vi.fn(), setMode: vi.fn(), cue: vi.fn() },
  };
});
vi.mock("../ui/hooks", () => ({ useStore: () => harness.store }));
vi.mock("./controller", () => ({ getSoundController: () => harness.ctl }));

afterEach(() => { cleanup(); harness.ctl.snapshot = { mode: "off", status: "off" }; vi.clearAllMocks(); });

it("shows the exact By ear contract on demand without starting sound or changing its preference", () => {
  expect(BY_EAR).toBe("Surf follows sea state: the share of supply off peg, easing to stillness when unavailable. Wind, rain, thunder and musical weight follow early-warning stress; storms soften and deepen the score instead of silencing it. The sea veil and foghorn mean stale data. The Pharos breath follows the beam’s reach and falls silent when its reading is unavailable or stale. Mint and Burn sounds follow their displayed activity and stop when banked. Garden water, passing ships, harbour ceremonies and the diurnal, seasonal score are decorative.");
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
