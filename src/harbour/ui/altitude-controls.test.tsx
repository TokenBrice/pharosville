// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HarbourUI } from "./App";
import { StoreContext } from "./hooks";
import { accessFixture } from "./access-test-support";
import * as moves from "./camera-moves";
import { CameraInput } from "../engine/input";

let f: ReturnType<typeof accessFixture>;
beforeEach(() => { localStorage.clear(); history.replaceState({}, "", "/?intro=0"); });
afterEach(() => { cleanup(); f?.dispose(); vi.restoreAllMocks(); });
const setup = () => { f = accessFixture(); return render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>); };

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

it("mounts the v3 proscenium beneath the chrome: decorative, inert, never in the way", async () => {
  const { container } = setup();
  const layer = container.querySelector<HTMLElement>(".hb-proscenium")!;
  expect(layer).toBeTruthy();
  expect(layer.parentElement!.firstElementChild).toBe(layer);
  expect(layer.getAttribute("aria-hidden")).toBe("true");
  expect(layer.inert).toBe(true);
  expect(layer.style.pointerEvents).toBe("none");
  expect(layer.querySelectorAll("[data-corner] svg")).toHaveLength(4);
  expect(layer.querySelector("button, a, [tabindex]")).toBeNull();
  // the frame hook lays the corners, inherits parent visibility (so capture hides it), and respects the Atlas parting
  act(() => f.frame());
  expect(layer.style.visibility).toMatch(/^$|hidden/);
  expect(Number(layer.style.opacity)).toBeGreaterThan(0);
  await act(async () => {});
});

it("hands the hovered and selected ships to the hidden-line keylines each frame", async () => {
  setup();
  const targets = { selected: null as string | null, hovered: null as string | null };
  f.store.ctx.services.set("post", { keylineTargets: targets } as never);
  const id = f.model.boats[0]!.id;
  act(() => f.store.set({ selected: { kind: "boat", id }, hover: { kind: "landmark", id: "pharos" } }));
  act(() => f.frame());
  expect(targets).toEqual({ selected: id, hovered: null });
  await act(async () => {});
});

it("Shift+Arrows and Q / E orbit within ±40° on v3 without the arrow also panning", async () => {
  f = accessFixture();
  f.store.ctx.rig.configure(f.store.ctx.services.get("layout")!.camera);
  const input = new CameraInput(f.canvas, f.store.ctx.rig);
  render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>);
  const pan = vi.spyOn(f.store, "keyPan"), rig = f.store.ctx.rig, start = rig.pendingYaw;
  fireEvent.keyDown(window, { key: "ArrowLeft", shiftKey: true });
  expect(rig.pendingYaw).toBeLessThan(start);
  expect(pan).not.toHaveBeenCalledWith("left", true);
  fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
  expect(rig.pendingYaw).toBeCloseTo(start);
  for (let i = 0; i < 40; i++) fireEvent.keyDown(window, { key: "e" });
  expect(rig.pendingYaw - start).toBeLessThanOrEqual(rig.yawRange + 1e-9);
  expect(rig.pendingYaw - start).toBeGreaterThan(rig.yawRange * 0.9);
  input.dispose();
  await act(async () => {});
});
