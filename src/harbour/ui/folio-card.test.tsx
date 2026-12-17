// @vitest-environment jsdom
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isCoreBoat } from "../model/types";
import { StoreContext } from "./hooks";
import { accessFixture } from "./access-test-support";
import { SidePanel } from "./Panel";
import { sourceTruth } from "./source-state";

/** Wave 1 gate: the Harbour folio's one sources footer, no repeated holders, the v3 Red Passage. */

let f: ReturnType<typeof accessFixture>;
beforeEach(() => { localStorage.clear(); history.replaceState({}, "", "/?intro=0"); });
afterEach(() => { cleanup(); f?.dispose(); vi.restoreAllMocks(); });
const open = (hit: Parameters<ReturnType<typeof accessFixture>["store"]["select"]>[0], ethereumHolders = 0) => {
  f = accessFixture();
  // the fixture's one vessel, copied into as many Ethereum holders as asked: distinct, descending holdings
  const [base] = f.model.boats;
  if (ethereumHolders) f.model.boats = Array.from({ length: ethereumHolders }, (_, i) => ({ ...base, id: `coin-${i}`, symbol: `C${i}`,
    chainShares: [{ chain: "Ethereum", usd: (20 - i) * 1e9, share: 1 }] }));
  act(() => f.store.select(hit, { fly: false }));
  render(<StoreContext.Provider value={f.store}><SidePanel onClose={() => {}} /></StoreContext.Provider>);
  return document.querySelector<HTMLElement>(".hb-panel")!;
};
const section = (panel: HTMLElement, title: string) => within(panel).queryByRole("heading", { name: title })?.closest("section") ?? null;

describe("the Harbour folio", () => {
  it("prints its supply and chain feet once, in the sources footer, flagging only a reading that is not current in place", () => {
    const panel = open({ kind: "harbour", id: "Ethereum" });
    const body = panel.querySelector<HTMLElement>(".hb-panel-body")!, footer = panel.querySelector<HTMLElement>("details.hb-sources")!;
    expect(footer).toBeTruthy();
    expect(footer.querySelectorAll(".hb-foot")).toHaveLength(2);
    const lagging = (["stablecoins", "chains"] as const).filter((k) => sourceTruth(f.model, k).state !== "current").length;
    expect(body.querySelectorAll(".hb-foot")).toHaveLength(lagging);
  });

  it("names the five largest holders once in the composition, and lists the sixth onward beneath, never repeating them", () => {
    const panel = open({ kind: "harbour", id: "Ethereum" }, 14);
    expect(section(panel, "Largest reported holdings")).toBeNull();
    const top = [...section(panel, "Fleet composition")!.querySelectorAll(".hb-split-legend button")].map((b) => b.textContent);
    expect(top.length).toBeGreaterThan(0);
    expect(top.length).toBeLessThanOrEqual(5);
    const visitors = f.model.boats.filter(isCoreBoat).map((b) => ({ b, usd: b.chainShares.find((c) => c.chain === "Ethereum")?.usd ?? 0 }))
      .filter((x) => x.usd > 0).sort((a, b) => b.usd - a.usd);
    expect(visitors.length).toBeGreaterThan(5); // the fixture's Ethereum holds more than the ribbon names
    expect(top).toEqual(visitors.slice(0, 5).map((v) => v.b.symbol));
    const rest = [...section(panel, "Other holdings")!.querySelectorAll(".hb-row b")].map((b) => b.textContent);
    expect(rest).toEqual(visitors.slice(5, 12).map((v) => v.b.symbol));
    expect(rest.filter((s) => top.includes(s))).toEqual([]);
    expect(section(panel, "Other holdings")!.textContent).toContain(`and ${visitors.length - 12} more.`);
  });

  it("describes the v3 roads as the Red Passage strait under the Heptastadion Arch, not Ethereum's mooring field", () => {
    const panel = open({ kind: "landmark", id: "the-roads" });
    expect(within(panel).getByRole("heading", { level: 2 }).textContent).toBe("The Red Passage");
    expect(panel.textContent).toContain("the central shipping strait beneath the Heptastadion Arch, linking Grand Harbour and the archipelago");
    expect(panel.textContent).toMatch(/In the Passage now · \d+/);
    expect(panel.textContent).not.toMatch(/mooring field|swing moorings/);
  });
});
