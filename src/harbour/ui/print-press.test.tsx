// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAlarmScarlet } from "../world/woodblock-palette";
import { HarbourUI } from "./App";
import { PharosSeal } from "./PharosSeal";
import { crestInk, portCode, portLabel, PORTOLAN_ORDER } from "./PortolanStrip";
import { CHAIN_COLOR } from "./places";
import { StoreContext } from "./hooks";
import { accessFixture } from "./access-test-support";

/** Phase 4 print-press chrome (v2.1 three-point HUD): the colophon, the instruments, the ports drawer, the indigo seal, the cartouches, the Hakkei title. */
const css = readFileSync(resolve(process.cwd(), "src/harbour/ui/harbour-ui.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const block = (selector: string) => { const at = css.indexOf(`${selector} {`); return css.slice(at, css.indexOf("\n}", at) + 2); };
const token = (b: string, name: string) => new RegExp(`${name}:\\s*([^;]+);`).exec(b)?.[1].trim() ?? "";
const lum = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((y, c, i) => y + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

describe("the print-press tokens and sheet", () => {
  it("inks the seal in indigo, never scarlet, at 3:1 or more on the paper by day, at dusk and by night", () => {
    for (const b of [block(".hb-ui"), block('.hb-ui[data-palette="dusk"]'), block('.hb-ui[data-palette="night"]')]) {
      const seal = token(b, "--seal") || token(block(".hb-ui"), "--seal"), paper = token(b, "--paper");
      expect(isAlarmScarlet(seal), seal).toBe(false);
      expect(contrast(seal, paper)).toBeGreaterThanOrEqual(3);
    }
    expect(token(block(".hb-ui"), "--ink")).toBe("#1d2a36");
    expect(token(block('.hb-ui[data-palette="night"]'), "--paper")).toBe("#141c2a");
    expect(css).toMatch(/\.hb-seal \{[^}]*color: var\(--seal\);/);
  });

  it("prints names on cartouches, never a text-shadow glow", () => {
    expect(css).not.toMatch(/text-shadow\s*:/);
    expect(block(".hb-label")).toMatch(/background-color: var\(--paper\);[^}]*border: 1px solid var\(--edge\);/);
  });

  it("keeps each compact corner one unwrapped row, the words aside and the ports folded into one drawer", () => {
    const at = css.indexOf("@media (max-width: 960px) {"), compact = css.slice(at, css.indexOf("\n}", at));
    expect(css).toMatch(/\.hb-mark-row \{ display: flex; align-items: center; height: 38px;[^}]*white-space: nowrap;/);
    expect(compact).toMatch(/\.hb-mark-row \{ height: 36px; \}/);
    expect(compact).toContain(".hb-key-word, .hb-instr-word { display: none; }");
    expect(compact).toMatch(/\.hb-portolan-toggle \{ display: inline-flex;[^}]*white-space: nowrap;/);
    expect(compact).toContain('.hb-portolan[data-open="true"] .hb-portolan-ports { display: flex; }');
    // wide windows print the 30 px rail itself and draw no drawer toggle
    expect(css).toContain(".hb-portolan-toggle { display: none; }");
    // the sound menu opens upward from the instruments
    expect(css).toMatch(/\.hb-instruments \.hb-sound-wrap > \.hb-sound-popover \{ top: auto; bottom: calc\(100% \+ 10px\);/);
  });
});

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
    expect(PORTOLAN_ORDER.map(portCode)).toEqual(["POL", "ARB", "BAS", "ETH", "SOL", "BSC", "TRX", "HPL"]);
    expect(portCode("Avalanche C-Chain")).toBe("AVA");
    for (const chain of PORTOLAN_ORDER) {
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
});
