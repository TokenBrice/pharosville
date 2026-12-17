// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_KEYFRAMES, LIGHT_PREVIEW_HOURS } from "../engine/time-of-day";
import { HarbourUI } from "./App";
import { StoreContext } from "./hooks";
import { accessFixture } from "./access-test-support";
import { LIGHT_STOPS } from "./NauticalInstruments";

/** Wave 1 gate: the dial card (vernier over rose, nothing protruding), Follow-preserving steering, and noon parity. */
const css = readFileSync(resolve(process.cwd(), "src/harbour/ui/harbour-ui.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at + 1, css.indexOf("}", at) + 1);
};

describe("the dial card", () => {
  it("stacks the vernier above the rose, centred in one column", () => {
    expect(rule(".hb-instruments-dial")).toMatch(/flex-direction: column; align-items: center; gap: 8px;/);
    // the vernier is the rose's own 36 px column, so the notches and the needle share its axis
    expect(rule(".hb-vernier")).toMatch(/width: 36px;/);
    expect(rule(".hb-compass")).toMatch(/width: 36px;/);
  });

  it("keeps every notch and the needle inside the card at rest; the names hang outside only on hover or keyboard focus", () => {
    const stop = rule(".hb-vernier-stop");
    expect(stop).toMatch(/left: 0; right: 0;/);
    expect(stop).not.toMatch(/right: 18px/);
    const needle = rule(".hb-vernier-needle");
    expect(needle).toMatch(/left: 7px; right: 7px;/);
    // the needle's brass diamond (6 px, rotated, at right: -3px) stays inside the 36 px column
    expect(rule(".hb-vernier-needle::after")).toMatch(/right: -3px;/);
    const tag = rule(".hb-vernier-tag");
    expect(tag).toMatch(/display: none;/);
    expect(tag).toMatch(/position: absolute; right: calc\(100% \+ 14px\);/);
    expect(css).toContain(".hb-instruments-dial:hover .hb-vernier-tag, .hb-instruments-dial:has(:focus-visible) .hb-vernier-tag { display: inline-flex; }");
    // the old rest-state word reveal (on :focus-within, inside the stop) is gone
    expect(css).not.toMatch(/\.hb-vernier-stop > :not\(i\)/);
  });
});

describe("steering from the instruments", () => {
  let f: ReturnType<typeof accessFixture>;
  beforeEach(() => { localStorage.clear(); history.replaceState({}, "", "/?intro=0"); });
  afterEach(() => { cleanup(); f?.dispose(); vi.restoreAllMocks(); });
  const setup = () => {
    f = accessFixture();
    const ui = render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>);
    return { ui, instruments: screen.getByRole("group", { name: "Chart instruments" }) };
  };

  it("prints each stop's name in its tag beside the notch", async () => {
    const { instruments } = setup();
    const stop = within(instruments).getByRole("button", { name: "Atlas view" });
    expect(stop.querySelector(":scope > i")).toBeTruthy();
    expect(stop.querySelector(":scope > .hb-vernier-tag > .hb-vernier-word")!.textContent).toBe("Atlas");
    await act(async () => {});
  });

  it("engraves the rose's degree steps and the astrolabe's hours as hairlines inside aria-hidden art", async () => {
    const { instruments } = setup();
    const rose = within(instruments).getByRole("button", { name: "Compass: return to North" });
    expect(rose.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    const [fine, cardinal] = Array.from(rose.querySelectorAll<SVGPathElement>(".hb-compass-card > path.hb-compass-ticks"));
    // 10° hairlines, longer every 30°, the cardinals (and intercardinals) keeping their own heavier ticks
    expect(fine.getAttribute("d")!.match(/M/g)).toHaveLength(32);
    expect(fine.style.strokeWidth).toBe("0.35");
    expect(cardinal.getAttribute("d")).toContain("M0-16.5v2.6");
    const astro = within(instruments).getByRole("button", { name: "Light preview" });
    const hours = astro.querySelector<SVGPathElement>("path.hb-astro-ring")!;
    expect(hours.getAttribute("d")!.match(/M/g)).toHaveLength(24);
    expect(hours.style.strokeWidth).toBe("0.35");
    await act(async () => {});
  });

  it("dragging the vernier ends the Watch tour but keeps the Follow", async () => {
    const { instruments } = setup();
    act(() => f.store.set({ follow: "usdt" }));
    const stopWatch = vi.spyOn(f.store, "stopWatch"), stopAutomation = vi.spyOn(f.store, "stopAutomation");
    const track = within(instruments).getByRole("slider", { name: "Altitude" });
    fireEvent.pointerDown(track, { button: 0, pointerId: 1, clientY: 40 });
    fireEvent.pointerMove(track, { pointerId: 1, clientY: 60 });
    fireEvent.pointerUp(track, { pointerId: 1 });
    expect(stopWatch).toHaveBeenCalledWith(false);
    expect(stopAutomation).not.toHaveBeenCalled();
    expect(f.store.getSnapshot().follow).toBe("usdt");
    await act(async () => {});
  });

  it("orbiting the rose, or its North press without a store turn, keeps the Follow too", async () => {
    const { instruments } = setup();
    Object.defineProperty(f.store.ctx.rig, "hasAltitudeCurve", { get: () => true, configurable: true });
    act(() => f.store.set({ follow: "usdt" }));
    const stopWatch = vi.spyOn(f.store, "stopWatch"), stopAutomation = vi.spyOn(f.store, "stopAutomation");
    const orbit = vi.spyOn(f.store.ctx.rig, "orbit");
    const rose = within(instruments).getByRole("button", { name: "Compass: return to North" });
    fireEvent.pointerDown(rose, { button: 0, pointerId: 2, clientX: 100 });
    fireEvent.pointerMove(rose, { pointerId: 2, clientX: 120 });
    fireEvent.pointerUp(rose, { pointerId: 2 });
    expect(orbit).toHaveBeenCalled();
    expect(stopWatch).toHaveBeenCalledWith(false);
    // the drag's click does not also snap North
    fireEvent.click(rose);
    (f.store as unknown as { faceNorth?: unknown }).faceNorth = undefined;
    stopWatch.mockClear();
    fireEvent.click(rose);
    expect(stopWatch).toHaveBeenCalledWith(false);
    expect(stopAutomation).not.toHaveBeenCalled();
    expect(f.store.getSnapshot().follow).toBe("usdt");
    await act(async () => {});
  });
});

describe("the Sun–Moon Astrolabe", () => {
  it("previews the engine's own light hours, High Sun at the 12:00 keyframe", () => {
    expect(LIGHT_PREVIEW_HOURS.noon).toBe(12);
    expect(DEFAULT_KEYFRAMES.some((k) => k.hour === LIGHT_PREVIEW_HOURS.noon)).toBe(true);
    const noon = LIGHT_STOPS.find((s) => s.id === "noon")!;
    expect(noon).toMatchObject({ label: "High Sun", time: "12:00", hour: 12 });
    const dusk = LIGHT_STOPS.find((s) => s.id === "dusk")!;
    expect(dusk.time).toBe("18:48");
    expect(`${String(Math.floor(LIGHT_PREVIEW_HOURS.dusk)).padStart(2, "0")}:${String(Math.round((LIGHT_PREVIEW_HOURS.dusk % 1) * 60)).padStart(2, "0")}`).toBe("18:48");
    for (const s of LIGHT_STOPS) if (s.id !== "live") expect(s.hour).toBe(LIGHT_PREVIEW_HOURS[s.id]);
  });
});
