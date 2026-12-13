// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAlarmScarlet } from "../world/woodblock-palette";
import { HarbourUI } from "./App";
import { StoreContext } from "./hooks";
import { accessFixture } from "./access-test-support";

/** Phase 4 print-press chrome: the one-row corner with its drawer, the indigo seal, the cartouches, the Hakkei title. */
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

  it("keeps the compact corner one row of 38 px, the secondary keys in its drawer", () => {
    const at = css.indexOf("@media (max-width: 960px) {"), compact = css.slice(at, css.indexOf("\n}", at));
    expect(compact).toMatch(/\.hb-mark \{ height: 38px; flex-wrap: nowrap; white-space: nowrap;/);
    expect(compact).toMatch(/\.hb-mark-more > div \{[^}]*flex-wrap: nowrap;/);
    expect(compact).toMatch(/\.hb-keys \{[^}]*flex-wrap: nowrap;/);
    expect(compact).toMatch(/\.hb-mark-drawer \{\s*display: none; position: absolute; top: calc\(100% \+ 6px\);/);
    // wide windows lay the drawer's keys straight into the strip and draw no More
    expect(css).toContain(".hb-mark-drawer { display: contents; }");
    expect(css).toContain(".hb-mark-toggle { display: none; }");
  });
});

describe("the corner mark's drawer and the watch's title", () => {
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

  it("keeps the strip's order, with More (aria-expanded) disclosing the drawer and closing on Escape, an action or a press away", async () => {
    const { container } = setup();
    const mark = container.querySelector<HTMLElement>(".hb-mark")!;
    const more = screen.getByRole("button", { name: "More controls" });
    const drawer = document.getElementById(more.getAttribute("aria-controls")!)!;
    expect(drawer.classList.contains("hb-mark-drawer")).toBe(true);
    const keys = [...mark.querySelectorAll(".hb-keys button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(keys).toEqual(["Search", "More controls", "Ledger and legend", "Names", "Home", "Waterline view", "Passage view", "Atlas view", "⋯ Help and controls"]);
    expect(within(drawer).queryByRole("button", { name: "Search" })).toBeNull();

    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(mark.dataset.drawer).toBe("true");
    const names = within(drawer).getByRole("button", { name: "Names" }); names.focus();
    fireEvent.keyDown(names, { key: "Escape" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(more);
    expect(f.store.getSnapshot().chartMode).toBe(false); // Escape closed the drawer and nothing else

    fireEvent.click(more);
    fireEvent.click(within(drawer).getByRole("button", { name: "Ledger and legend" }));
    expect(mark.dataset.drawer).toBe("false");
    expect(f.store.getSnapshot().ledgerOpen).toBe(true);

    act(() => f.store.set({ ledgerOpen: false }));
    fireEvent.click(more); expect(mark.dataset.drawer).toBe("true");
    fireEvent.pointerDown(document.body);
    expect(mark.dataset.drawer).toBe("false");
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
