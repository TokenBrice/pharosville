// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CameraInput } from "../engine/input";
import { accessFixture } from "./access-test-support";
import { HarbourUI } from "./App";
import { StoreContext } from "./hooks";

let fixture: ReturnType<typeof accessFixture>;
let input: CameraInput | null = null;
let arrival: HTMLElement | null = null;

beforeEach(() => {
  localStorage.clear();
  history.replaceState({}, "", "/?intro=0");
  document.documentElement.removeAttribute("data-pv-live");
});

afterEach(() => {
  cleanup();
  input?.dispose(); input = null;
  fixture?.dispose();
  arrival?.remove(); arrival = null;
  document.documentElement.removeAttribute("data-pv-live");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("pre-reveal input gating", () => {
  it("holds the Ledger, HUD actions and camera input behind the arrival plaque until data-pv-live", async () => {
    arrival = document.createElement("section");
    arrival.className = "pv-arrival";
    document.body.append(arrival);
    fixture = accessFixture();
    input = new CameraInput(fixture.canvas, fixture.store.ctx.rig, fixture.store.motion);
    const ui = render(<StoreContext.Provider value={fixture.store}><HarbourUI /></StoreContext.Provider>);
    const rig = fixture.store.ctx.rig;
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
    fixture.canvas.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerId: 1, pointerType: "mouse", button: 0, clientX: 10, clientY: 10 }));
    fixture.canvas.dispatchEvent(Object.assign(new Event("pointermove"), { pointerId: 1, pointerType: "mouse", button: 0, clientX: 80, clientY: 60 }));
    fixture.canvas.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId: 1, pointerType: "mouse", button: 0, clientX: 80, clientY: 60 }));
    fixture.canvas.dispatchEvent(Object.assign(new Event("wheel", { cancelable: true }), { deltaY: 100, deltaMode: 0, clientX: 800, clientY: 500 }));
    fireEvent.keyDown(window, { key: "PageDown" });
    fireEvent.keyDown(window, { key: "q" });

    expect(fixture.store.getSnapshot()).toMatchObject({
      ledgerOpen: false, searchOpen: false, selected: null, hover: null, chartMode: false, watch: null,
    });
    expect(rig.pendingDistance).toBe(distance);
    expect(rig.pendingYaw).toBe(yaw);
    expect(rig.pendingPitch).toBe(pitch);
    expect(rig.inputEpoch).toBe(epoch);

    // once revealed, the wordmark opens the Ledger and the camera input resumes
    document.documentElement.setAttribute("data-pv-live", "");
    arrival.remove(); arrival = null;
    fireEvent.click(mark);
    expect(fixture.store.getSnapshot().ledgerOpen).toBe(true);
    fixture.canvas.dispatchEvent(Object.assign(new Event("wheel", { cancelable: true }), { deltaY: 100, deltaMode: 0, clientX: 800, clientY: 500 }));
    expect(rig.pendingDistance).not.toBe(distance);
    await act(async () => {});
  });
});
