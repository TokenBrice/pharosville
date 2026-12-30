// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_KEYFRAMES, LIGHT_PREVIEW_HOURS } from "../engine/time-of-day";
import { isAlarmScarlet } from "../world/woodblock-palette";
import { accessFixture } from "./access-test-support";
import { HarbourUI } from "./App";
import { StoreContext } from "./hooks";
import { LIGHT_STOPS } from "./NauticalInstruments";
import { PharosSeal } from "./PharosSeal";
import { CHAIN_COLOR } from "./places";
import { ARC_ORDER } from "./place-index";
import { crestInk, portCode, portLabel } from "./PortolanStrip";

/** Phase 4 print-press chrome (v2.1 three-point HUD): the colophon, the instruments, the ports drawer, the indigo seal, the cartouches, the Hakkei title. */

describe("the seal and the port register (P3-07)", () => {
  afterEach(cleanup);

  it("cuts the seal on whole units of its 14-unit grid, every cut a unit clear of the paper hairline", () => {
    const { container } = render(<PharosSeal />);
    const d = container.querySelector("path")!.getAttribute("d")!;
    const nums = d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    expect(nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 14)).toBe(true);
    // the cuts (every subpath after the rim, hairline and field) stay inside the field's 3..11 interior
    const cuts = d.split(/(?=M)/).slice(3).flatMap((p) => p.match(/\d+/g)!.map(Number));
    expect(cuts.length).toBeGreaterThan(0);
    expect(Math.min(...cuts)).toBeGreaterThanOrEqual(3);
    expect(Math.max(...cuts)).toBeLessThanOrEqual(11);
    expect(container.querySelector("svg")!.getAttribute("shape-rendering")).toBe("crispEdges");
  });

  it("prints each port's crest as a mineral pigment (never full-saturation, never alarm scarlet) with a three-letter code", () => {
    const sat = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255); const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2; return mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * l - 1)); };
    expect(ARC_ORDER.map(portCode)).toEqual(["POL", "ARB", "BAS", "ETH", "SOL", "BSC", "TRX", "HPL"]);
    expect(portCode("Avalanche C-Chain")).toBe("AVA");
    for (const chain of ARC_ORDER) {
      const ink = crestInk(chain);
      expect(ink).toMatch(/^#[0-9a-f]{6}$/);
      expect(isAlarmScarlet(ink), chain).toBe(false);
      expect(sat(ink), chain).toBeLessThan(sat(CHAIN_COLOR[chain]));
    }
    expect(crestInk("Nowhere")).toBe("var(--fill-chain)");
  });

  it("names the supply reading's freshness, and keeps the plain name where no freshness is given", () => {
    const p = { chain: "Ethereum", supplyUsd: 1.28e11, share: 0.5, visitors: 42 };
    expect(portLabel(p)).toBe("Ethereum harbour · $128.0B · 42 vessels");
    expect(portLabel(p, "current")).toBe("Ethereum harbour · $128.0B · 42 vessels · supply current");
    expect(portLabel({ ...p, visitors: 1 }, "stale")).toBe("Ethereum harbour · $128.0B · 1 vessel · supply stale");
  });
});

describe("the colophon, the instruments and the watch's title", () => {
  let f: ReturnType<typeof accessFixture>;
  beforeEach(() => { localStorage.clear(); history.replaceState({}, "", "/?intro=0"); });
  afterEach(() => { cleanup(); f?.dispose(); vi.restoreAllMocks(); });
  const setup = () => { f = accessFixture(); return render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>); };

  it("stamps the indigo seal beside the wordmark, decorative", async () => {
    const { container } = setup();
    const seal = container.querySelector(".hb-mark-btn > svg.hb-seal")!;
    expect(seal).toBeTruthy();
    expect(seal.getAttribute("aria-hidden")).toBe("true");
    expect(seal.nextElementSibling?.className).toBe("hb-mark-word");
    expect(seal.querySelector("path")!.getAttribute("fill")).toBe("currentColor");
    await act(async () => {});
  });

  it("keeps the colophon and the instruments in order, with the ports drawer closing on Escape, a port or a press away", async () => {
    const { container } = setup();
    const mark = container.querySelector<HTMLElement>(".hb-mark")!;
    const keys = [...mark.querySelectorAll(".hb-keys button")].map((b) => b.getAttribute("aria-label"));
    expect(keys).toEqual(["Search", "Ledger and legend", "Help and controls"]);
    const instruments = screen.getByRole("group", { name: "Chart instruments" });
    const names = within(instruments).getByRole("button", { name: "Names" });
    expect(names.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(names);
    expect(f.store.getSnapshot().chartMode).toBe(true);
    expect(names.getAttribute("aria-pressed")).toBe("true");
    for (const name of ["Eight Views", "Home", "Light preview", "Compass: return to North"]) expect(within(instruments).getByRole("button", { name })).toBeTruthy();
    for (const name of ["Waterline view", "Passage view", "Atlas view"]) expect(within(instruments).getByRole("button", { name }).getAttribute("aria-pressed")).toMatch(/true|false/);
    expect(within(instruments).getByRole("slider", { name: "Altitude" })).toBeTruthy();

    const ports = screen.getByRole("navigation", { name: "Archipelago ports" });
    const rail = ports.querySelector(".hb-portolan-rail")!;
    expect(rail.classList.contains("hb-paper")).toBe(true);
    expect(rail.classList.contains("hb-neat")).toBe(false);
    const toggle = within(ports).getByRole("button", { name: /Ports/ });
    const list = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    const order = [...list.querySelectorAll<HTMLElement>(".hb-port:not(.hb-port-place) .hb-port-name")].map((n) => n.textContent);
    expect(order.length).toBeGreaterThan(0);
    expect(order).toEqual(["Polygon", "Arbitrum", "Base", "Ethereum", "Solana", "BSC", "Tron", "Hyperliquid"].filter((c) => order.includes(c)));
    expect([...list.querySelectorAll<HTMLElement>(".hb-port-place")].map((n) => n.dataset.place)).toEqual(["pharos", "shoals", "wreck-cove"]);
    // the register: a code beside each mineral pip, a freshness-bearing name, a plain tick while the supply is current
    const harbours = [...list.querySelectorAll<HTMLElement>(".hb-port:not(.hb-port-place)")];
    for (const b of harbours) {
      expect(b.querySelector(".hb-port-code")!.textContent).toMatch(/^[A-Z]{3}$/);
      expect(b.querySelector(".hb-port-code")!.getAttribute("aria-hidden")).toBe("true");
      expect(b.getAttribute("aria-label")).toMatch(/ · supply current$/);
      expect(b.querySelector(".hb-port-tick")!.classList.contains("hb-port-stale")).toBe(false);
    }

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(ports.dataset.open).toBe("true");
    const first = list.querySelector<HTMLElement>(".hb-port")!; first.focus();
    fireEvent.keyDown(first, { key: "Escape" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);

    fireEvent.click(toggle);
    fireEvent.click(first);
    expect(ports.dataset.open).toBe("false");
    expect(f.store.getSnapshot().selected?.kind).toBe("harbour");

    fireEvent.click(toggle); expect(ports.dataset.open).toBe("true");
    fireEvent.pointerDown(document.body);
    expect(ports.dataset.open).toBe("false");
    await act(async () => {});
  });

  it("dashes every port's supply tick and names it stale while the supply reading is not current", async () => {
    f = accessFixture();
    f.model.truth.stablecoins = { ...f.model.truth.stablecoins, state: "stale" };
    render(<StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider>);
    const ports = screen.getByRole("navigation", { name: "Archipelago ports" });
    const harbours = [...ports.querySelectorAll<HTMLElement>(".hb-port:not(.hb-port-place)")];
    expect(harbours.length).toBeGreaterThan(0);
    for (const b of harbours) {
      expect(b.getAttribute("aria-label")).toMatch(/ · supply stale$/);
      expect(b.title).toBe(b.getAttribute("aria-label"));
      expect(b.querySelector(".hb-port-tick")!.classList.contains("hb-port-stale")).toBe(true);
    }
    await act(async () => {});
  });

  it("prints the stop's Eight Views title in a cartouche only while the stop has one", async () => {
    setup();
    act(() => f.store.set({ watch: { symbol: "USDC", line: "biggest supply change in 24 h (+$1.2B)" }, watchTitle: "Returning Sails at The Red Passage" }));
    const watch = document.querySelector<HTMLElement>(".hb-watch")!;
    expect(watch.querySelector(".hb-watch-title .hb-cartouche")!.textContent).toBe("Returning Sails at The Red Passage");
    expect(watch.textContent).toContain("USDC biggest supply change in 24 h (+$1.2B)");
    act(() => f.store.set({ watchTitle: null }));
    expect(watch.querySelector(".hb-watch-title")).toBeNull();
    await act(async () => {});
  });

  describe("steering from the instruments", () => {
    const setupInstruments = () => {
      const ui = setup();
      return { ui, instruments: screen.getByRole("group", { name: "Chart instruments" }) };
    };

    it("prints each stop's name in its tag beside the notch", async () => {
      const { instruments } = setupInstruments();
      const stop = within(instruments).getByRole("button", { name: "Atlas view" });
      expect(stop.querySelector(":scope > i")).toBeTruthy();
      expect(stop.querySelector(":scope > .hb-vernier-tag > .hb-vernier-word")!.textContent).toBe("Atlas");
      await act(async () => {});
    });

    it("engraves the rose's degree steps and the astrolabe's hours as hairlines inside aria-hidden art", async () => {
      const { instruments } = setupInstruments();
      const rose = within(instruments).getByRole("button", { name: "Compass: return to North" });
      expect(rose.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
      const ticks = Array.from(rose.querySelectorAll<SVGPathElement>(".hb-compass-card > path.hb-compass-ticks"));
      expect(ticks).toHaveLength(2);
      const [fine, cardinal] = ticks;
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
      const { instruments } = setupInstruments();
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
      const { instruments } = setupInstruments();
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
  });
});
