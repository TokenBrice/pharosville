// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import axe from "axe-core";
import { Postcard } from "./Postcard";
import { StoreContext } from "./hooks";
import { accessFixture } from "./access-test-support";
import { composePostcard, OBAN_MAX_PX, postcardCaption, postcardReceipt, type PostcardFrame } from "./postcard";
import { HarbourUI } from "./App";
import type { RenderedFleetState } from "../engine/types";
import type { HarbourFeed } from "../data/fetch";
import { TRUTH_NOW } from "../__fixtures__/projection";

vi.mock("./postcard", async (original) => ({ ...await original<typeof import("./postcard")>(), composePostcard: vi.fn() }));
let f: ReturnType<typeof accessFixture>;
beforeEach(() => {
  history.replaceState(null, "", "/?intro=0");
  vi.stubGlobal("URL", class extends URL { static createObjectURL = vi.fn(() => "blob:postcard"); static revokeObjectURL = vi.fn(); });
  vi.mocked(composePostcard).mockResolvedValue({ toBlob: (cb: BlobCallback) => cb(new Blob(["png"])) } as HTMLCanvasElement);
});
afterEach(() => { cleanup(); f?.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }); });
async function scanDialog() {
  const results = await axe.run(screen.getByRole("dialog"), { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] }, rules: { "color-contrast": { enabled: false } } });
  expect(results.violations).toEqual([]);
}
function captured(): PostcardFrame {
  return { frame: document.createElement("canvas"), receipt: postcardReceipt(f.model, 17, TRUTH_NOW,
    { status: "complete", revision: 7, displayed: 1, expected: 1 }, null, false) };
}
function setup() {
  f = accessFixture();
  const capture = vi.spyOn(f.store, "captureFrame").mockImplementation(async () => captured());
  render(<StoreContext.Provider value={f.store}><button onClick={() => f.store.requestPostcard()}>Take postcard</button><Postcard /></StoreContext.Provider>);
  const opener = screen.getByRole("button", { name: "Take postcard" }); opener.focus();
  return { opener, capture };
}
it("opens a native modal immediately, blocks duplicates, focuses Save and revokes URLs on close/unmount", async () => {
  const { opener, capture } = setup();
  let resolve!: (frame: PostcardFrame) => void;
  capture.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  fireEvent.click(opener);
  expect(screen.getByRole("status").textContent).toBe("Pulling a print…");
  expect(screen.getByRole("heading", { name: "Pull a Print" })).toBeTruthy();
  expect(screen.getByRole("dialog").className).toBe("hb-postcard hb-paper hb-neat"); // the neat sheet: double neatline, registration marks
  expect((screen.getByRole("dialog") as HTMLDialogElement).open).toBe(true); await scanDialog();
  act(() => f.store.requestPostcard()); expect(capture).toHaveBeenCalledOnce();
  await act(async () => resolve(captured()));
  const save = screen.getByRole("link", { name: "Save" }); expect(document.activeElement).toBe(save);
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull(); expect(document.activeElement).toBe(opener);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:postcard");
  fireEvent.click(opener); await screen.findByRole("link", { name: "Save" });
  cleanup(); expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
});
it("announces capture/encoding failure, supports Try again, and ignores closed or unmounted late results", async () => {
  const { opener, capture } = setup(); capture.mockRejectedValueOnce(new Error("capture failed"));
  fireEvent.click(opener); await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toBe("The postcard could not be created.");
  vi.mocked(composePostcard).mockResolvedValueOnce({ toBlob: (cb: BlobCallback) => cb(null) } as HTMLCanvasElement);
  fireEvent.click(screen.getByRole("button", { name: "Try again" })); await screen.findByRole("alert");
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  let resolve!: (frame: PostcardFrame) => void;
  capture.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await act(async () => resolve(captured()));
  expect(URL.createObjectURL).not.toHaveBeenCalled(); expect(screen.queryByRole("dialog")).toBeNull();
  capture.mockReturnValueOnce(new Promise((done) => { resolve = done; })); fireEvent.click(opener); cleanup();
  await act(async () => resolve(captured()));
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});


/** A composer-completed callback, without creating a renderer or a browser. */
function completedFrames() {
  let listener: ((state: RenderedFleetState) => void) | null = null;
  const unsubscribe = vi.fn(() => { listener = null; });
  f.store.engine.onRendered = vi.fn((callback) => { listener = callback; return unsubscribe; });
  Object.assign(f.store.ctx.timeOfDay, { clockHour: 17, hour: 19.85 });
  f.store.ctx.services.set("readiness", { revision: 7, boats: 1, prepared: true });
  return { unsubscribe, render: () => listener?.({ revision: 7, boats: 1, drawn: 1 }) };
}

it("rejects native canvas failures instead of leaving postcard creation pending", async () => {
  f = accessFixture(); vi.useFakeTimers();
  const frames = completedFrames();
  try {
    const failure = expect(f.store.captureFrame()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(320); frames.render(); await failure;
    expect(frames.unsubscribe).toHaveBeenCalledOnce();
    expect(f.store.getSnapshot().capturing).toBe(false);
  } finally { vi.useRealTimers(); }
});

it("copies pixels and immutable evidence from the completed revision, even with a newer feed and model during capture", async () => {
  f = accessFixture(); vi.useFakeTimers();
  const frames = completedFrames();
  const oldScore = f.model.readings.psi.score;
  f.payloads.stability!.data!.current!.inputDegradation = { dewsUnavailable: true, depegEventsUnavailable: true };
  f.store.ctx.services.set("feed", { payloads: f.payloads } as HarbourFeed);
  const selected = { kind: "boat", id: f.model.boats[0]!.id } as const;
  f.store.set({ selected });
  const drawImage = vi.fn(() => {
    f.model.truth.stablecoins.state = "unavailable";
    f.model.readings.psi.score = 2;
    f.store.ctx.timeOfDay.clockHour = 21;
    f.store.set({ selected: null });
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  try {
    const result = f.store.captureFrame();
    await vi.advanceTimersByTimeAsync(320);
    expect(drawImage).not.toHaveBeenCalled();
    frames.render();
    const { frame, receipt } = await result;
    expect(frame.width).toBe(f.canvas.width); expect(frame.height).toBe(f.canvas.height);
    expect(drawImage).toHaveBeenCalledWith(f.canvas, 0, 0);
    expect(receipt.fleetRevision).toBe(7); expect(receipt.modelBuiltAtMs).toBe(f.model.builtAtMs);
    expect(receipt.sources.stablecoins.state).toBe("current"); expect(receipt.psi?.score).toBe(oldScore);
    expect(receipt.psi?.inputDegradation).toEqual({ dewsUnavailable: false, depegEventsUnavailable: false });
    expect(postcardCaption(receipt).text).not.toContain("Computed without");
    expect(receipt.clockHour).toBe(17); expect(receipt.sourceUrl).toContain(`sel=ship.${selected.id}`);
    expect(frames.unsubscribe).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it.each(["timeout", "abort"])("releases the completed-render listener on %s", async (failure) => {
  f = accessFixture(); vi.useFakeTimers();
  const frames = completedFrames(), controller = new AbortController();
  Object.assign(f.store.ctx, { signal: controller.signal });
  try {
    const result = expect(f.store.captureFrame()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(320);
    if (failure === "abort") controller.abort();
    else await vi.advanceTimersByTimeAsync(5000);
    await result;
    expect(frames.unsubscribe).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
    expect(f.store.getSnapshot().capturing).toBe(false);
  } finally { vi.useRealTimers(); }
});

it("uses the captured receipt after feed changes during capture and composition, in both PNG and selectable DOM text", async () => {
  const { opener, capture } = setup();
  const result = captured(), cap = postcardCaption(result.receipt);
  let finishCapture!: (frame: PostcardFrame) => void, finishPrint!: (print: HTMLCanvasElement) => void;
  capture.mockReturnValueOnce(new Promise((resolve) => { finishCapture = resolve; }));
  vi.mocked(composePostcard).mockReturnValueOnce(new Promise((resolve) => { finishPrint = resolve; }));
  fireEvent.click(opener);
  f.model.readings.psi.score = 1; f.model.truth.stablecoins.state = "stale";
  Object.assign(f.store.ctx.timeOfDay, { clockHour: 3 }); f.store.set({ model: null });
  await act(async () => finishCapture(result));
  expect(composePostcard).toHaveBeenLastCalledWith(result.frame, cap);
  await act(async () => finishPrint({ toBlob: (cb: BlobCallback) => cb(new Blob(["png"])) } as HTMLCanvasElement));
  expect(screen.getByText((_, el) => el?.tagName === "P" && el.textContent === cap.text)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Save" }).getAttribute("download")).toBe(cap.file);
});

it("copies the exact printed caption and supplies a selected fallback when clipboard access is absent or rejected", async () => {
  const { opener } = setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  fireEvent.click(opener); await screen.findByRole("link", { name: "Save" });
  const cap = vi.mocked(composePostcard).mock.calls.at(-1)![1];
  fireEvent.click(screen.getByRole("button", { name: "Copy caption" }));
  await screen.findByText("Caption copied."); expect(writeText).toHaveBeenCalledWith(cap.text);
  writeText.mockRejectedValueOnce(new Error("denied"));
  fireEvent.click(screen.getByRole("button", { name: "Copy caption" }));
  let fallback = await screen.findByRole("textbox", { name: "Copy this caption:" }) as HTMLTextAreaElement;
  expect(fallback.value).toBe(cap.text); expect(document.activeElement).toBe(fallback);
  expect(fallback.selectionStart).toBe(0); expect(fallback.selectionEnd).toBe(cap.text.length); await scanDialog();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  fireEvent.click(opener); await screen.findByRole("link", { name: "Save" });
  fireEvent.click(screen.getByRole("button", { name: "Copy caption" }));
  fallback = await screen.findByRole("textbox", { name: "Copy this caption:" }) as HTMLTextAreaElement;
  expect(fallback.value).toBe(cap.text);
  expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
});

it("ignores late clipboard and composition results after close or teardown", async () => {
  const { opener } = setup();
  let finishCopy!: () => void;
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => new Promise<void>((resolve) => { finishCopy = resolve; }) } });
  fireEvent.click(opener); await screen.findByRole("link", { name: "Save" });
  fireEvent.click(screen.getByRole("button", { name: "Copy caption" }));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await act(async () => finishCopy()); expect(screen.queryByText("Caption copied.")).toBeNull();
  let finish!: (canvas: HTMLCanvasElement) => void;
  vi.mocked(composePostcard).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  fireEvent.click(opener); await act(async () => {}); cleanup();
  await act(async () => finish({ toBlob: (cb: BlobCallback) => cb(new Blob(["png"])) } as HTMLCanvasElement));
  expect(URL.createObjectURL).toHaveBeenCalledTimes(1); expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
});

it.each(["touch", "keyboard"])("returns focus to the Help launcher after opening a postcard by %s", async (input) => {
  f = accessFixture();
  vi.spyOn(f.store, "captureFrame").mockImplementation(async () => captured());
  render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>);
  fireEvent.click(screen.getByRole("button", { name: /Help and controls/ }));
  const sheet = screen.getByRole("dialog", { name: "Help and controls" });
  fireEvent.click(within(sheet).getByText("Explore further"));
  const launch = within(sheet).getByRole("button", { name: /^Postcard/ });
  if (input === "touch") {
    // Touch activation can leave focus on the heading until the dialog opens.
    expect(document.activeElement).toBe(within(sheet).getByRole("heading"));
    fireEvent.pointerUp(launch, { pointerType: "touch" });
  } else launch.focus();
  fireEvent.click(launch);
  await screen.findByRole("link", { name: "Save" });
  expect((screen.getByRole("dialog", { name: "Postcard" }) as HTMLDialogElement).open).toBe(true);
  fireEvent.click(within(screen.getByRole("dialog", { name: "Postcard" })).getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(launch);
  await act(async () => { await new Promise(requestAnimationFrame); });
  expect(document.activeElement).toBe(launch);
});

it("offers the low view on request, keeping the original pixels and caption until close", async () => {
  const { opener, capture } = setup();
  vi.mocked(URL.createObjectURL).mockReturnValueOnce("blob:original").mockReturnValueOnce("blob:low");
  fireEvent.click(opener);
  const view = await screen.findByRole("combobox", { name: "Postcard view" }) as HTMLSelectElement;
  expect(view.value).toBe("current");
  const original = screen.getByRole("link", { name: "Save" }).getAttribute("download");
  const low = captured();
  capture.mockResolvedValueOnce({ ...low, receipt: { ...low.receipt, clockHour: 18, capturedAtMs: TRUTH_NOW + 60000 } });
  fireEvent.change(view, { target: { value: "low" } });
  const save = await screen.findByRole("link", { name: "Save" });
  expect(capture).toHaveBeenLastCalledWith(true, expect.any(AbortSignal));
  expect(save.getAttribute("href")).toBe("blob:low"); expect(save.getAttribute("download")).not.toBe(original);
  expect(screen.getByRole("img").getAttribute("src")).toBe("blob:low");
  expect(screen.getByText(/18:00 local/)).toBeTruthy(); await scanDialog();
  fireEvent.change(view, { target: { value: "current" } });
  expect(save.getAttribute("href")).toBe("blob:original"); expect(save.getAttribute("download")).toBe(original);
  expect(screen.getByText(/17:00 local/)).toBeTruthy();
  fireEvent.change(view, { target: { value: "low" } });
  expect(capture).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:original");
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:low");
});

it("keeps the original after failure and cancels a second shot on Escape", async () => {
  const { opener, capture } = setup();
  fireEvent.click(opener);
  const view = await screen.findByRole("combobox", { name: "Postcard view" }) as HTMLSelectElement;
  capture.mockRejectedValueOnce(new Error("blocked"));
  fireEvent.change(view, { target: { value: "low" } });
  await screen.findByRole("alert");
  expect(view.value).toBe("current");
  expect(screen.getByRole("link", { name: "Save" }).getAttribute("href")).toBe("blob:postcard");
  capture.mockReturnValueOnce(new Promise(() => {}));
  fireEvent.change(view, { target: { value: "low" } });
  const signal = capture.mock.calls.at(-1)![1]!;
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(signal.aborted).toBe(true);
  expect(document.activeElement).toBe(opener);
});

it.each([[1600, 1000], [600, 720], [2400, 900]])("holds the last live image and resolves the low view at 16:10 for %i × %i", async (width, height) => {
  f = accessFixture();
  const frames = completedFrames(), restore = vi.fn(), drawImage = vi.fn();
  f.store.engine.printFrom = vi.fn(() => restore);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  const host = document.createElement("div"); host.append(f.canvas);
  f.canvas.width = width; f.canvas.height = height;
  const shot = f.store.captureFrame(true);
  frames.render();
  expect(host.children).toHaveLength(2);
  expect(f.store.engine.printFrom).toHaveBeenCalledWith({ target: [-163, 33, -108], distance: 127, pitchDeg: 1.7, yawDeg: 40, fovDeg: 56 }, 1.6);
  frames.render();
  const { frame, receipt } = await shot;
  expect(frame.width / frame.height).toBe(1.6);
  expect(frame.width).toBeLessThanOrEqual(width); expect(frame.height).toBeLessThanOrEqual(height);
  expect(drawImage).toHaveBeenLastCalledWith(f.canvas, 0, 0, frame.width, frame.height);
  expect(receipt.clockHour).toBe(17); expect(f.store.ctx.timeOfDay.hour).toBe(19.85);
  expect(restore).toHaveBeenCalledOnce();
  await new Promise(requestAnimationFrame);
  expect(host.children).toHaveLength(1);
});

it.each(["obstruction", "close"])("releases the low view on %s", async (why) => {
  f = accessFixture();
  const frames = completedFrames(), restore = vi.fn(), controller = new AbortController();
  f.store.engine.printFrom = vi.fn(() => restore);
  f.store.ctx.services.set("ground", { heightAt: () => 100 } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
  const shot = f.store.captureFrame(true, controller.signal);
  frames.render();
  if (why === "close") controller.abort(); else frames.render();
  await expect(shot).rejects.toThrow(why === "close" ? "cancelled" : "obstructed");
  expect(restore).toHaveBeenCalledOnce();
  expect(frames.unsubscribe).toHaveBeenCalledOnce();
  expect(f.store.getSnapshot().capturing).toBe(false);
});

it("pulls a print from the instrument pill's stamp, returning focus to it on close", async () => {
  f = accessFixture();
  vi.spyOn(f.store, "captureFrame").mockImplementation(async () => captured());
  render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>);
  const instruments = screen.getByRole("group", { name: "Chart instruments" });
  const stamp = within(instruments).getByRole("button", { name: "Pull a print" });
  expect(stamp.getAttribute("title")).toBe("Pull a print (P)");
  expect(stamp.querySelector(".hb-instr-word, kbd")).toBeNull(); // icon only: the compact pill never grows
  stamp.focus(); fireEvent.click(stamp);
  await screen.findByRole("link", { name: "Save" });
  const dialog = screen.getByRole("dialog", { name: "Postcard" });
  expect(within(dialog).getByRole("heading", { name: "Pull a Print" })).toBeTruthy();
  expect(within(dialog).getByRole("img").getAttribute("alt")).toBe("Woodblock print of the harbour");
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(stamp);
});

describe("the proof press: Suri, lenses, Ōban tiles, PNG copy and restrike", () => {
  function pressSetup(press: Record<string, unknown> | null) {
    const s = setup();
    f.store.ctx.services.set("post", { woodblock: press } as never);
    return s;
  }
  it("pulls the six-second Suri stepped under reduced motion, switches proof lenses, and restores Nishiki-e on close", async () => {
    const press = { setSuriProgress: vi.fn(), setProofLens: vi.fn(), setPrintTile: vi.fn() };
    const { opener } = pressSetup(press);
    fireEvent.click(opener); await screen.findByRole("link", { name: "Save" });
    const lenses = screen.getByRole("group", { name: "Press-proof lens" });
    expect(within(lenses).getByRole("button", { name: "Nishiki-e" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(lenses).getByRole("button", { name: "Aizuri-e" }));
    expect(press.setProofLens).toHaveBeenLastCalledWith("aizuri-e");
    expect(screen.getByRole("button", { name: "Pull again with this lens" })).toBeTruthy();
    vi.useFakeTimers();
    act(() => f.store.set({ reducedMotion: true }));
    fireEvent.click(within(lenses).getByRole("button", { name: "Pull block proof (Suri)" }));
    act(() => { vi.advanceTimersByTime(0); });
    expect(press.setSuriProgress).toHaveBeenLastCalledWith(0);
    expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toBe("Suri: Keyblock: sumi");
    act(() => { vi.advanceTimersByTime(1200 * 2); });
    expect(press.setSuriProgress).toHaveBeenLastCalledWith(0.5);
    expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toBe("Suri: Mineral colour");
    act(() => { vi.advanceTimersByTime(6000); });
    expect(press.setSuriProgress.mock.calls.map(([t]) => t)).toEqual([0, 0.25, 0.5, 0.75, 1, 1]);
    expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toBe("Proof pulled: the finished print.");
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(press.setProofLens).toHaveBeenLastCalledWith("nishiki-e");
  });

  it("keeps the previous card after a failed re-pull and can pull back to Nishiki-e", async () => {
    const { opener, capture } = pressSetup({ setProofLens: vi.fn() });
    fireEvent.click(opener);
    await screen.findByRole("link", { name: "Save" });
    fireEvent.click(screen.getByRole("button", { name: "Sumi-zuri" }));
    capture.mockRejectedValueOnce(new Error("lost frame"));
    fireEvent.click(screen.getByText("Pull again with this lens"));
    expect((await screen.findByRole("alert")).textContent).toContain("original postcard");
    expect(screen.getByRole("link", { name: "Save" }).getAttribute("href")).toBe("blob:postcard");
    fireEvent.click(screen.getByText("Pull again with this lens"));
    await screen.findByRole("link", { name: "Save" });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:postcard");
    expect(screen.queryByText("Pull again with this lens")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Nishiki-e" }));
    expect(screen.getByText("Pull again with this lens")).toBeTruthy();
  });

  it("inherits an active store proof lens, syncs changes through the store, and restores the opening lens on close", async () => {
    const press = { setSuriProgress: vi.fn(), setProofLens: vi.fn(), setPrintTile: vi.fn() };
    const { opener } = pressSetup(press);
    act(() => f.store.setProofLens("sumi"));
    expect(f.store.getSnapshot().proofLens).toBe("sumi");
    fireEvent.click(opener); await screen.findByRole("link", { name: "Save" });
    const lenses = screen.getByRole("group", { name: "Press-proof lens" });
    expect(within(lenses).getByRole("button", { name: "Sumi-zuri" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(lenses).getByRole("button", { name: "Aizuri-e" }));
    expect(f.store.getSnapshot().proofLens).toBe("aizuri");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(f.store.getSnapshot().proofLens).toBe("sumi");
    expect(press.setProofLens).toHaveBeenLastCalledWith("sumi-zuri");
  });

  it("scales Ōban tile offsets by 1/k so adjacent cropped edges meet seamlessly in woodblock grain space", async () => {
    const press = { setPrintTile: vi.fn() };
    const { opener } = pressSetup(press);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    fireEvent.click(opener); await screen.findByRole("link", { name: "Save" });
    fireEvent.change(screen.getByRole("combobox", { name: "Postcard view" }), { target: { value: "oban2" } });
    await waitFor(() => expect(vi.mocked(composePostcard).mock.calls.at(-1)?.[2]).toEqual({ maxPx: OBAN_MAX_PX }));
    const tileCalls = press.setPrintTile.mock.calls.filter((c) => c[2] !== 1) as Array<[number, number, number]>;
    expect(tileCalls).toHaveLength(4);
    const [t00, t10, t01] = tileCalls;
    const cw = f.canvas.width || 1600, ch = f.canvas.height || 1000;
    const crop = 0.02 / 0.54, keep = 0.5 / 0.54;
    const rightEdge00 = (Math.round(cw * crop) + Math.round(cw * keep)) * t00[2] + t00[0];
    const leftEdge10 = Math.round(cw * crop) * t10[2] + t10[0];
    expect(Math.abs(rightEdge00 - leftEdge10)).toBeLessThan(1);
    const bottomEdge00 = (ch - (Math.round(ch * crop) + Math.round(ch * keep))) * t00[2] + t00[1];
    const topEdge01 = (ch - Math.round(ch * crop)) * t01[2] + t01[1];
    expect(Math.abs(bottomEdge00 - topEdge01)).toBeLessThan(1);
  });

  it("says plainly when the press has no proof stages or tiles, and prints an Ōban request from a single frame", async () => {
    const { opener, capture } = pressSetup(null);
    fireEvent.click(opener); await screen.findByRole("link", { name: "Save" });
    expect((screen.getByRole("button", { name: "Pull block proof (Suri)" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Aizuri-e" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("This harbour’s press has no proof stages.")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Postcard view" }), { target: { value: "oban2" } });
    await screen.findByText("This harbour's press cannot tile: printed from a single frame.");
    expect(capture).toHaveBeenCalledTimes(2);
    expect(vi.mocked(composePostcard).mock.calls.at(-1)).toHaveLength(2);
  });

  it.each([2, 3])("pulls a %d-wide Ōban with the renderer’s chainable drawing buffer target", async (n) => {
    const press = { setPrintTile: vi.fn() };
    const { opener, capture } = pressSetup(press);
    f.store.ctx.renderer.getDrawingBufferSize = (target) => target.set(1600, 1000).floor();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    fireEvent.click(opener); await screen.findByRole("link", { name: "Save" });
    fireEvent.change(screen.getByRole("combobox", { name: "Postcard view" }), { target: { value: "oban" + n } });
    await waitFor(() => expect(vi.mocked(composePostcard).mock.calls.at(-1)?.[2]).toEqual({ maxPx: OBAN_MAX_PX }));
    expect(capture).toHaveBeenCalledTimes(1 + n * n);
    expect(press.setPrintTile).toHaveBeenLastCalledWith(0, 0, 1);
  });

  it("copies the PNG where the clipboard can hold images, says so truthfully where it cannot, and copies the restrike link", async () => {
    const { opener } = pressSetup(null);
    fireEvent.click(opener); await screen.findByRole("link", { name: "Save" });
    vi.stubGlobal("ClipboardItem", undefined);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy PNG" })); });
    expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toBe("This browser cannot copy images to the clipboard. Use Save instead.");
    const write = vi.fn().mockResolvedValue(undefined), writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("ClipboardItem", class { constructor(readonly items: Record<string, Blob>) {} });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write, writeText } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy PNG" })); });
    expect(write).toHaveBeenCalledOnce();
    expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toBe("Print copied as a PNG.");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy restrike link" })); });
    const link = new URL(writeText.mock.calls[0][0] as string);
    expect(link.origin).toBe("https://pharosville.pharos.watch");
    expect(link.searchParams.get("restrike")).toMatch(/^-?[\d.]+(,-?[\d.]+){6}$/);
    await scanDialog();
  });
});
