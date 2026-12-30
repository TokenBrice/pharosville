// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SoundController } from "../audio/controller";
import { shortestArc } from "../engine/camera-rig";
import { CameraInput } from "../engine/input";
import type { EngineContext } from "../engine/types";
import { accessFixture } from "./access-test-support";
import { HarbourUI } from "./App";
import * as moves from "./camera-moves";
import { KEY_ORBIT_NUDGE, stepKeyOrbit } from "./camera-moves";
import { preloadDetails } from "./details";
import { HelpSheet } from "./HelpSheet";
import { VISUAL_CUE_CLAUSES } from "../readings/visual-legend";
import { StoreContext } from "./hooks";
import { ACTIONS, performAction } from "./KeyList";
import { ensureMotionService } from "./services";
import { ShipChooser } from "./ShipChooser";
import { readShortcuts, saveShortcuts, SHORTCUTS_KEY } from "./shortcuts";
import type { HarbourUIStore } from "./store";

let f: ReturnType<typeof accessFixture>;
beforeEach(() => { localStorage.clear(); history.replaceState({}, "", "/?intro=0"); });
afterEach(() => { cleanup(); f?.dispose(); f = undefined!; vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function setup() { f = accessFixture(); return render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>); }
/**
 * Reveal the lazy detail layers inside an async act. Once an earlier test has resolved the shared preloadDetails()
 * promise, React 19 tags it fulfilled; a fresh mount's lazy() then replays forever inside a synchronous act() flush,
 * which never yields the microtask that settles it (cf. overlay-accessibility's openDetails).
 */
async function withDetails(fn: () => void) { await act(async () => { fn(); await preloadDetails(); }); }

describe("keyboard routing", () => {
  it("leaves consumed/composite/editable navigation alone, stops Escape inside the sound popover, and always releases held arrows", async () => {
    setup(); const pan = vi.spyOn(f.store, "keyPan"), home = vi.spyOn(f.store, "goHome");
    const consumed = new KeyboardEvent("keydown", { key: "Home", cancelable: true }); consumed.preventDefault(); window.dispatchEvent(consumed);
    expect(home).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "ArrowUp" }); expect(pan).toHaveBeenLastCalledWith("up", true);
    const input = document.createElement("input"); document.body.append(input); input.focus();
    fireEvent.keyDown(input, { key: "Home" }); expect(home).not.toHaveBeenCalled();
    fireEvent.keyUp(input, { key: "ArrowUp" }); expect(pan).toHaveBeenLastCalledWith("up", false); input.remove();
    const windowKey = vi.fn();
    window.addEventListener("keydown", windowKey);
    try {
      const caret = screen.getByRole("button", { name: "Sound options" });
      fireEvent.keyDown(caret, { key: "Escape" });
      expect(windowKey).toHaveBeenCalledTimes(1);
      fireEvent.click(caret);
      const offRadio = await screen.findByRole("radio", { name: "Off" }, { timeout: 3000 });
      pan.mockClear();
      fireEvent.keyDown(offRadio, { key: "ArrowDown" }); fireEvent.keyDown(offRadio, { key: "Home" }); fireEvent.keyDown(offRadio, { key: "End" });
      expect(pan).not.toHaveBeenCalled(); expect(home).not.toHaveBeenCalled();
      windowKey.mockClear();
      fireEvent.keyDown(offRadio, { key: "Escape" });
      expect(screen.queryByRole("dialog", { name: "Sound" })).toBeNull();
      expect(document.activeElement).toBe(caret);
      expect(windowKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", windowKey);
    }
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

  it("reloads the preference and falls back safely when storage is denied", () => {
    saveShortcuts(false); expect(readShortcuts()).toBe(false);
    setup(); fireEvent.keyDown(window, { key: "+" }); expect(f.store.ctx.rig.pendingDistance).toBe(300);
    const dialog = document.createElement("dialog"); document.body.append(dialog); dialog.showModal();
    const home = vi.spyOn(f.store, "goHome"); fireEvent.keyDown(window, { key: "Home" }); expect(home).not.toHaveBeenCalled(); dialog.remove();
    vi.stubGlobal("localStorage", { getItem() { throw Error("denied"); }, setItem() { throw Error("denied"); } });
    expect(readShortcuts()).toBe(true); expect(() => saveShortcuts(false)).not.toThrow();
    expect(readShortcuts()).toBe(false);
  });
});

describe("help sheet actions", () => {
  it("reuses actions for keys and touch controls, including 80px pans and contextual Follow", async () => {
    f = accessFixture();
    const home = vi.spyOn(f.store, "goHome").mockImplementation(() => {}), watch = vi.spyOn(f.store, "toggleWatch").mockImplementation(() => {});
    const step = vi.spyOn(f.store, "stepHull").mockImplementation(() => {}), follow = vi.spyOn(f.store, "toggleFollow").mockImplementation(() => {});
    const zoom = vi.spyOn(f.store, "keyZoom").mockImplementation(() => {}), pan = vi.spyOn(f.store.ctx.rig, "dragToWorld");
    const postcard = vi.spyOn(f.store, "requestPostcard").mockImplementation(() => {});
    render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>);
    const opener = screen.getByRole("button", { name: /Help and controls/ }); opener.focus(); fireEvent.click(opener);
    const sheet = screen.getByRole("dialog", { name: "Help and controls" });
    expect(document.activeElement).toBe(within(sheet).getByRole("heading"));
    expect(within(sheet).queryByRole("button", { name: /^Follow ship/ })).toBeNull();
    fireEvent.click(within(sheet).getByText("Explore further"));
    for (const name of ["Postcard", "Previous ship", "Next ship"]) fireEvent.click(within(sheet).getByRole("button", { name: new RegExp(`^${name}`) }));
    expect(postcard).toHaveBeenCalledOnce(); expect(step.mock.calls).toEqual([[-1], [1]]);
    fireEvent.click(within(sheet).getByText("View controls"));
    for (const dir of ["up", "down", "left", "right"] as const) fireEvent.click(within(sheet).getByRole("button", { name: new RegExp(`^${ACTIONS[dir].label}`) }));
    expect(pan.mock.calls.map(([x, y]) => [x, y])).toEqual([[0, 80], [0, -80], [80, 0], [-80, 0]]);
    fireEvent.click(within(sheet).getByRole("button", { name: /^Zoom in/ })); fireEvent.click(within(sheet).getByRole("button", { name: /^Zoom out/ }));
    expect(zoom.mock.calls).toEqual([[1], [-1]]);
    await withDetails(() => f.store.set({ selected: { kind: "boat", id: f.model.boats[0]!.id } }));
    fireEvent.click(within(sheet).getByRole("button", { name: /^Follow ship/ })); expect(follow).toHaveBeenCalledOnce();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" })); expect(document.activeElement).toBe(opener);
    fireEvent.keyDown(window, { key: "h" }); expect(home).toHaveBeenCalledOnce();
    performAction(f.store, "watch"); expect(watch).toHaveBeenCalledOnce();
    await act(async () => {});
  });

  it("starts the watch from the help sheet's essentials on touch, and the sheet steps aside for its first stop", async () => {
    f = accessFixture();
    const watch = vi.spyOn(f.store, "toggleWatch").mockImplementation(() => {});
    render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>);
    const opener = screen.getByRole("button", { name: /Help and controls/ }); opener.focus(); fireEvent.click(opener);
    const sheet = screen.getByRole("dialog", { name: "Help and controls" });
    // with the essentials, not behind "Explore further": one tap from the open strip on a touch screen
    const start = within(sheet).getByRole("button", { name: /^Start watch/ });
    expect(start.closest("details")).toBeNull();
    fireEvent.click(start);
    expect(watch).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog", { name: "Help and controls" })).toBeNull();
    expect(document.activeElement).toBe(opener);
    // while a watch runs the same button stops it, and the sheet stays
    act(() => f.store.set({ watch: { symbol: "USDC", line: "biggest supply change in 24 h (+$1.2B)" } }));
    fireEvent.click(opener);
    fireEvent.click(within(screen.getByRole("dialog", { name: "Help and controls" })).getByRole("button", { name: /^Stop watch/ }));
    expect(watch).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("dialog", { name: "Help and controls" })).toBeTruthy();
    await act(async () => {});
  });
});

describe("layer focus and skip path", () => {
  it("returns each layer to its opener and exposes a skip path", async () => {
    setup();
    const ledger = screen.getByRole("button", { name: "Ledger and legend" }); ledger.focus(); await withDetails(() => fireEvent.click(ledger));
    await screen.findByRole("heading", { name: "What you are looking at" });
    await waitFor(() => expect(document.activeElement?.id).toBe("hb-ledger-title"));
    fireEvent.keyDown(document.activeElement!, { key: "/" });
    const input = await screen.findByRole("combobox");
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.click(screen.getByRole("button", { name: "Close search" })); expect(document.activeElement?.id).toBe("hb-ledger-title");
    fireEvent.keyDown(window, { key: "Escape" }); expect(document.activeElement).toBe(ledger);
    fireEvent.click(screen.getByRole("link", { name: "Skip to harbour readings" }));
    expect(f.store.getSnapshot().ledgerOpen).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Back to harbour controls" }));
    await act(async () => { await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))); });
    expect(f.store.getSnapshot()).toMatchObject({ ledgerOpen: false, searchOpen: false, selected: null });
    expect(document.activeElement === screen.getByRole("button", { name: /PharosVille —/ })).toBe(true);
  });

  it("waits until an overlapping layer releases its inert opener before returning focus", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const width = this.matches(".hb-ledger") ? 700 : 100, height = this.matches(".hb-ledger") ? 550 : 32;
      return { left: 14, top: 14, width, height, right: 14 + width, bottom: 14 + height } as DOMRect;
    });
    setup();
    const opener = screen.getByRole("button", { name: "Ledger and legend" }); opener.focus(); await withDetails(() => fireEvent.click(opener));
    await screen.findByRole("heading", { name: "What you are looking at" });
    await waitFor(() => expect(opener.inert).toBe(true));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(opener.inert).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});

describe("altitude presets", () => {
  it("1 / 2 / 3 and the strip's altitude buttons glide to the Waterline, Passage and Atlas; Home stays Home", async () => {
    setup();
    const move = vi.spyOn(moves, "moveToView"), home = vi.spyOn(f.store, "goHome");
    fireEvent.keyDown(window, { key: "1" }); fireEvent.keyDown(window, { key: "2" }); fireEvent.keyDown(window, { key: "3" });
    expect(move.mock.calls.map((c) => c[2])).toEqual(["waterline", "passage", "atlas"]);
    expect(move.mock.results.every((r) => r.value === true)).toBe(true);
    expect(f.store.ctx.rig.gliding).toBe(true);
    for (const name of ["Waterline view", "Passage view", "Atlas view"]) fireEvent.click(screen.getByRole("button", { name }));
    expect(move).toHaveBeenCalledTimes(6);
    // typing never moves the camera
    const input = document.createElement("input"); document.body.append(input); input.focus();
    fireEvent.keyDown(input, { key: "2" }); expect(move).toHaveBeenCalledTimes(6); input.remove();
    fireEvent.click(screen.getByRole("button", { name: "Home" })); expect(home).toHaveBeenCalledOnce();
    await act(async () => {});
  });

  it("reduced motion cuts straight to the pose", async () => {
    setup();
    act(() => f.store.set({ reducedMotion: true }));
    expect(f.store.goToView("atlas")).toBe(true);
    expect(f.store.ctx.rig.gliding).toBe(false);
    expect(f.store.ctx.rig.atlasMix).toBeGreaterThan(0.5);
    await act(async () => {});
  });

  it("mounts no DOM proscenium stickers: the woodblock world frames itself", async () => {
    const { container } = setup();
    act(() => f.frame());
    expect(container.querySelector(".hb-proscenium, [data-corner]")).toBeNull();
    // the skip link leads the overlay again: nothing decorative sits beneath the chrome
    expect(container.querySelector(".hb-ui")!.firstElementChild!.classList.contains("hb-skip")).toBe(true);
    await act(async () => {});
  });

  it("hands the hovered and selected ships to the hidden-line keylines each frame", async () => {
    setup();
    const targets = { selected: null as string | null, hovered: null as string | null };
    f.store.ctx.services.set("post", { keylineTargets: targets } as never);
    const id = f.model.boats[0]!.id;
    await withDetails(() => f.store.set({ selected: { kind: "boat", id }, hover: { kind: "landmark", id: "pharos" } }));
    act(() => f.frame());
    expect(targets).toEqual({ selected: id, hovered: null });
    await act(async () => {});
  });

  it("Shift+Arrows and Q / E orbit freely through 360° on v3 without the arrow also panning", async () => {
    f = accessFixture();
    f.store.ctx.rig.configure(f.store.ctx.services.get("layout")!.camera);
    const input = new CameraInput(f.canvas, f.store.ctx.rig);
    try {
      render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>);
      const pan = vi.spyOn(f.store, "keyPan"), rig = f.store.ctx.rig, start = rig.pendingYaw;
      fireEvent.keyDown(window, { key: "ArrowLeft", shiftKey: true });
      expect(rig.pendingYaw).toBeLessThan(start);
      expect(pan).not.toHaveBeenCalledWith("left", true);
      fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
      expect(rig.pendingYaw).toBeCloseTo(start);
      // the v3 rig orbits freely: holding E past south wraps cleanly via stepKeyOrbit with no ±40° wall
      expect(rig.freeOrbit).toBe(true);
      fireEvent.keyDown(window, { key: "e" });
      expect(shortestArc(start, rig.pendingYaw)).toBeCloseTo(KEY_ORBIT_NUDGE, 4);
      for (let i = 0; i < 40; i++) stepKeyOrbit(rig, 0.1);
      fireEvent.keyUp(window, { key: "e" });
      // > 180° turns past south, so the shortest arc from start is now negative (wrapped across +π)
      expect(shortestArc(start, rig.pendingYaw)).toBeLessThan(0);
      expect(Math.abs(shortestArc(start, rig.pendingYaw))).toBeGreaterThan(Math.PI / 2);
    } finally {
      input.dispose();
    }
    await act(async () => {});
  });
});

describe("pre-reveal gate", () => {
  let input: CameraInput | null = null;
  let arrival: HTMLElement | null = null;

  beforeEach(() => { document.documentElement.removeAttribute("data-pv-live"); });
  afterEach(() => {
    input?.dispose(); input = null;
    arrival?.remove(); arrival = null;
    document.documentElement.removeAttribute("data-pv-live");
  });

  it("holds the Ledger, HUD actions and camera input behind the arrival plaque until data-pv-live", async () => {
    arrival = document.createElement("section");
    arrival.className = "pv-arrival";
    document.body.append(arrival);
    f = accessFixture();
    input = new CameraInput(f.canvas, f.store.ctx.rig, f.store.motion);
    const ui = render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>);
    const rig = f.store.ctx.rig;
    const distance = rig.pendingDistance, yaw = rig.pendingYaw, pitch = rig.pendingPitch, epoch = rig.inputEpoch;
    const mark = ui.container.querySelector<HTMLButtonElement>(".hb-mark-btn")!;
    expect(mark).toBeTruthy();
    // the reveal handoff needs the wordmark focusable even while the plaque still stands
    mark.focus({ preventScroll: true });
    expect(document.activeElement).toBe(mark);

    // keyboard shortcuts, mark activation and the HUD's skip link
    for (const key of ["l", "/", "h", "ArrowUp"]) fireEvent.keyDown(window, { key });
    for (const key of ["Enter", " "]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      mark.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    fireEvent.click(mark);
    fireEvent.click(ui.container.querySelector(".hb-skip")!);

    // pointer, wheel and camera keys on the canvas/poster
    f.canvas.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerId: 1, pointerType: "mouse", button: 0, clientX: 10, clientY: 10 }));
    f.canvas.dispatchEvent(Object.assign(new Event("pointermove"), { pointerId: 1, pointerType: "mouse", button: 0, clientX: 80, clientY: 60 }));
    f.canvas.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId: 1, pointerType: "mouse", button: 0, clientX: 80, clientY: 60 }));
    f.canvas.dispatchEvent(Object.assign(new Event("wheel", { cancelable: true }), { deltaY: 100, deltaMode: 0, clientX: 800, clientY: 500 }));
    fireEvent.keyDown(window, { key: "PageDown" });
    fireEvent.keyDown(window, { key: "q" });

    expect(f.store.getSnapshot()).toMatchObject({
      ledgerOpen: false, searchOpen: false, selected: null, hover: null, chartMode: false, watch: null,
    });
    expect(rig.pendingDistance).toBe(distance);
    expect(rig.pendingYaw).toBe(yaw);
    expect(rig.pendingPitch).toBe(pitch);
    expect(rig.inputEpoch).toBe(epoch);

    // once revealed, the wordmark opens the Ledger and the camera input resumes
    document.documentElement.setAttribute("data-pv-live", "");
    arrival.remove(); arrival = null;
    await withDetails(() => fireEvent.click(mark));
    expect(f.store.getSnapshot().ledgerOpen).toBe(true);
    f.canvas.dispatchEvent(Object.assign(new Event("wheel", { cancelable: true }), { deltaY: 100, deltaMode: 0, clientX: 800, clientY: 500 }));
    expect(rig.pendingDistance).not.toBe(distance);
    await act(async () => {});
  });
});

describe("ship chooser and help motion control", () => {
  it("can replay chooser effects without showing an already open dialog", () => {
    f = accessFixture();
    render(<StrictMode><StoreContext.Provider value={f.store}><ShipChooser choices={[]} /></StoreContext.Provider></StrictMode>);
    expect(document.querySelector("dialog[open]")).toBeTruthy();
  });

  it("shows at most five named ships and offers selection, Cancel and native Escape", () => {
    const set = vi.fn(), select = vi.fn();
    const store = { set, select, ctx: { services: new Map() }, boat: (id: string) => id === "1"
      ? { id: "rlusd-ripple", symbol: "RLUSD", name: "Ripple USD" }
      : { id, symbol: id.toUpperCase(), name: `Coin ${id}` } } as unknown as HarbourUIStore;
    render(<StoreContext.Provider value={store}><ShipChooser choices={Array.from({ length: 8 }, (_, i) => ({ kind: "boat", id: `${i}` }))} /></StoreContext.Provider>);
    const dialog = screen.getByRole("dialog", { name: "Choose a ship" });
    expect(screen.getAllByRole("button")).toHaveLength(6);
    expect(screen.getByRole("button", { name: "RLUSD · Ripple USD · courier trireme" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "0 · Coin 0" }));
    expect(select).toHaveBeenCalledWith({ kind: "boat", id: "0" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" })); expect(set).toHaveBeenLastCalledWith({ shipChoices: [] });
    fireEvent(dialog, new Event("cancel", { cancelable: true })); expect(set).toHaveBeenLastCalledWith({ shipChoices: [] });
  });

  it("offers Still world in Help and controls with the exact continued-readings copy, respecting OS reduction", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const ctx = { services: new Map() } as unknown as EngineContext, motion = ensureMotionService(ctx);
    const store = { ctx, motion, getSnapshot: () => ({ selected: null, ledgerOpen: false }), subscribe: () => () => {} } as unknown as HarbourUIStore;
    render(<StoreContext.Provider value={store}><HelpSheet onClose={() => {}} shortcuts={true} setShortcuts={() => {}} /></StoreContext.Provider>);
    const checkbox = screen.getByRole("checkbox", { name: "Still world" });
    expect(screen.getByText("Motion is still. Readings continue to update.")).toBeTruthy();
    fireEvent.click(checkbox); expect(motion.still).toBe(true);
    fireEvent.click(checkbox); expect(motion.still).toBe(false); expect(motion.reduced).toBe(true);
    motion.dispose();
  });

  it("folds the By eye key into Help and controls: one keyboard-reachable disclosure listing every visual cue", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const ctx = { services: new Map() } as unknown as EngineContext, motion = ensureMotionService(ctx);
    const store = { ctx, motion, getSnapshot: () => ({ selected: null, ledgerOpen: false }), subscribe: () => () => {} } as unknown as HarbourUIStore;
    const { container } = render(<StoreContext.Provider value={store}><HelpSheet onClose={() => {}} shortcuts={true} setShortcuts={() => {}} /></StoreContext.Provider>);
    const summary = screen.getByText("By eye");
    expect(summary.tagName).toBe("SUMMARY");
    const details = summary.closest("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelectorAll("li")).toHaveLength(VISUAL_CUE_CLAUSES.length);
    for (const c of VISUAL_CUE_CLAUSES) expect(within(details).getByText(c.signal, { exact: false })).toBeTruthy();
    expect(container.querySelectorAll("details > summary").length).toBeGreaterThan(1);
    motion.dispose();
  });
});

describe("spatial hover stepping (P1-D)", () => {
  it("steps the hover across on-screen objects in reading order with . and , and announces the tag's own fact", () => {
    expect(Object.values(ACTIONS).flatMap((a) => a.keys as readonly string[]).filter((k) => k === "." || k === ",")).toEqual([]);
    setup();
    const boat = f.model.boats[0]!.id, chain = f.model.harbours[0]!.chain;
    vi.spyOn(f.store, "hullsInView").mockReturnValue([boat]);
    vi.spyOn(f.store.picking, "screenPosition").mockImplementation((hit) => hit.kind === "boat" ? { x: 300, y: 200, visible: true }
      : hit.kind === "harbour" && hit.id === chain ? { x: 100, y: 200, visible: true } : { x: -5, y: 0, visible: true });
    fireEvent.keyDown(window, { key: "." });
    expect(f.store.getSnapshot().hover).toEqual({ kind: "harbour", id: chain });
    expect(f.store.getSnapshot().announce).toMatch(new RegExp(`Harbour: .+\\.$`));
    fireEvent.keyDown(window, { key: "." });
    expect(f.store.getSnapshot().hover).toEqual({ kind: "boat", id: boat });
    expect(f.store.getSnapshot().announce.startsWith(`${f.model.boats[0]!.symbol}: `)).toBe(true);
    fireEvent.keyDown(window, { key: "," });
    expect(f.store.getSnapshot().hover).toEqual({ kind: "harbour", id: chain });
    // the pointer takes the hover back on its next move
    fireEvent.pointerMove(window);
    expect(f.store.getSnapshot().hover).toBeNull();
  });
});

it("allows Backspace from a mounted panel heading and keeps the narrow skip target visible", async () => {
  vi.stubGlobal("innerWidth", 840);
  setup();
  const select = () => f.store.select({ kind: "landmark", id: "pharos" }, { fly: false });
  await withDetails(select);
  const heading = await screen.findByRole("heading", { name: "The Pharos" });
  expect(document.activeElement).toBe(heading);
  fireEvent.keyDown(heading, { key: "Backspace" });
  expect(f.store.getSnapshot().selected).toBeNull();
  await withDetails(select);
  fireEvent.click(screen.getByText("Skip to harbour readings"));
  expect(f.store.getSnapshot().selected).toBeNull();
  expect(await screen.findByRole("heading", { name: "What you are looking at" })).toBeTruthy();
});
