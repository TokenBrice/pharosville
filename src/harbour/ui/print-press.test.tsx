// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAlarmScarlet } from "../world/woodblock-palette";
import { HarbourUI } from "./App";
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
  it("inks the seal in indigo, never scarlet, at 3:1 or more on the paper by day and by night", () => {
    for (const b of [block(".hb-ui"), block('.hb-ui[data-palette="night"]')]) {
      const seal = token(b, "--seal"), paper = token(b, "--paper");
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
