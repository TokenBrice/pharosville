// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HarbourUI } from "./App";
import { StoreContext } from "./hooks";
import { accessFixture } from "./access-test-support";
import { readShortcuts, saveShortcuts, SHORTCUTS_KEY } from "./shortcuts";
import type { SoundController } from "../audio/controller";

let f: ReturnType<typeof accessFixture>;
beforeEach(() => { localStorage.clear(); history.replaceState({}, "", "/?intro=0"); });
afterEach(() => { cleanup(); f?.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function setup() { f = accessFixture(); return render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>); }
it("leaves consumed/composite/editable navigation alone and always releases held arrows", async () => {
  setup(); const pan = vi.spyOn(f.store, "keyPan"), home = vi.spyOn(f.store, "goHome");
  const consumed = new KeyboardEvent("keydown", { key: "Home", cancelable: true }); consumed.preventDefault(); window.dispatchEvent(consumed);
  expect(home).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "ArrowUp" }); expect(pan).toHaveBeenLastCalledWith("up", true);
  const input = document.createElement("input"); document.body.append(input); input.focus();
  fireEvent.keyDown(input, { key: "Home" }); expect(home).not.toHaveBeenCalled();
  fireEvent.keyUp(input, { key: "ArrowUp" }); expect(pan).toHaveBeenLastCalledWith("up", false); input.remove();
  fireEvent.click(screen.getByRole("button", { name: "Sound options" }));
  const offRadio = await screen.findByRole("radio", { name: "Off" });
  pan.mockClear();
  fireEvent.keyDown(offRadio, { key: "ArrowDown" }); fireEvent.keyDown(offRadio, { key: "Home" }); fireEvent.keyDown(offRadio, { key: "End" });
  expect(pan).not.toHaveBeenCalled(); expect(home).not.toHaveBeenCalled();
  fireEvent.keyDown(offRadio, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Sound" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Sound options" }));
  fireEvent.keyDown(window, { key: "?" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Character shortcuts" }));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.keyDown(window, { key: "/" }); fireEvent.keyDown(window, { key: "h" }); fireEvent.keyDown(window, { key: "?" });
  expect(f.store.getSnapshot().searchOpen).toBe(false); expect(home).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: "Help and controls" })).toBeNull();
  expect(localStorage.getItem(SHORTCUTS_KEY)).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: /Help and controls/ }));
  expect(screen.getByRole("checkbox", { name: "Character shortcuts" }).getAttribute("checked")).toBeNull();
  await act(async () => {});
});
it("maps M to the sound toggle on range and checkbox controls but never in text fields or with character shortcuts off", async () => {
  setup();
  const sound = f.store.ctx.services.get("sound") as SoundController;
  const toggle = vi.spyOn(sound, "toggle").mockImplementation(() => {});
  fireEvent.keyDown(window, { key: "m" });
  expect(toggle).toHaveBeenCalledTimes(1);
  const range = document.createElement("input"); range.type = "range"; document.body.append(range); range.focus();
  fireEvent.keyDown(range, { key: "m" }); expect(toggle).toHaveBeenCalledTimes(2);
  const checkbox = document.createElement("input"); checkbox.type = "checkbox"; document.body.append(checkbox); checkbox.focus();
  fireEvent.keyDown(checkbox, { key: "M" }); expect(toggle).toHaveBeenCalledTimes(3);
  const text = document.createElement("input"); text.type = "text"; document.body.append(text); text.focus();
  fireEvent.keyDown(text, { key: "m" }); expect(toggle).toHaveBeenCalledTimes(3);
  range.remove(); checkbox.remove(); text.remove();
  fireEvent.keyDown(window, { key: "?" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Character shortcuts" }));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.keyDown(window, { key: "m" }); expect(toggle).toHaveBeenCalledTimes(3);
  expect(localStorage.getItem(SHORTCUTS_KEY)).toBe("false");
  await act(async () => {});
});
it("closes the sound popover on Escape from the caret without reaching the window handler, and leaves Escape alone while closed", async () => {
  setup();
  const windowKey = vi.fn();
  window.addEventListener("keydown", windowKey);
  try {
    const caret = screen.getByRole("button", { name: "Sound options" });
    fireEvent.keyDown(caret, { key: "Escape" });
    expect(windowKey).toHaveBeenCalledTimes(1);
    windowKey.mockClear();
    fireEvent.click(caret);
    await screen.findByRole("radio", { name: "Off" });
    fireEvent.keyDown(caret, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Sound" })).toBeNull();
    expect(document.activeElement).toBe(caret);
    expect(windowKey).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown", windowKey);
  }
  await act(async () => {});
});
it("reloads the preference and falls back safely when storage is denied", () => {
  saveShortcuts(false); expect(readShortcuts()).toBe(false);
  setup(); fireEvent.keyDown(window, { key: "+" }); expect(f.store.ctx.rig.pendingDistance).toBe(300);
  const dialog = document.createElement("dialog"); document.body.append(dialog); dialog.showModal();
  const home = vi.spyOn(f.store, "goHome"); fireEvent.keyDown(window, { key: "Home" }); expect(home).not.toHaveBeenCalled(); dialog.remove();
  vi.stubGlobal("localStorage", { getItem() { throw Error("denied"); }, setItem() { throw Error("denied"); } });
  expect(readShortcuts()).toBe(true); expect(() => saveShortcuts(false)).not.toThrow();
});
