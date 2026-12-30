// @vitest-environment jsdom
import { Profiler } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HoverTag } from "./HoverTag";
import { Ledger } from "./Ledger";
import { compareTable } from "./panel-actions/compare";
import { officeChain } from "./places";
import { SidePanel } from "./Panel";
import { StoreContext } from "./hooks";
import { panelFixture } from "./__fixtures__/store";
import { TRUTH_NOW } from "../__fixtures__/projection";
import { clearCoinFilters, matchesCoinFilters } from "./ledger-state";
import { installDeadRecords } from "../model/obituary";
import { installYardBook } from "./yard";
import type { DeadStablecoin } from "@shared/types/market";

vi.mock("./hooks", async (original) => ({ ...await original<typeof import("./hooks")>(), usePresence: (open: boolean) => [open, open] }));
let f: ReturnType<typeof panelFixture>;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(TRUTH_NOW); window.innerWidth = 1600; f = panelFixture(); f.store.set({ ledgerOpen: true }); });
afterEach(() => { cleanup(); f.dispose(); vi.useRealTimers(); vi.restoreAllMocks(); });
const mount = () => render(<StoreContext.Provider value={f.store}><Ledger onClose={() => f.store.set({ ledgerOpen: false })} /><SidePanel onClose={() => f.store.select(null)} /></StoreContext.Provider>);

describe("ledger research context", () => {
  it("links each tab to the live panel and re-focuses the title on a rapid reopen", () => {
    mount();
    for (const tab of screen.getAllByRole("tab")) {
      expect(document.getElementById(tab.getAttribute("aria-controls")!)).toBe(screen.getByRole("tabpanel"));
    }
    screen.getAllByRole("tab")[0].focus();
    act(() => f.store.set({ ledgerOpen: false }));
    act(() => f.store.set({ ledgerOpen: true }));
    expect(document.activeElement?.id).toBe("hb-ledger-title");
  });

  it("keeps query, sort, scroll and row across Read, Locate, Return, tab switches and unmount", () => {
    const ui = mount(), fly = vi.spyOn(f.store, "flyTo");
    fireEvent.click(screen.getByRole("tab", { name: /Coins/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Filter coins" }), { target: { value: "USDC" } });
    fireEvent.click(screen.getByRole("button", { name: "Coin" }));
    fireEvent.scroll(screen.getByRole("tabpanel"), { target: { scrollTop: 120 } });
    const origin = screen.getByRole("button", { name: /USDC.*Read record/ }); origin.focus(); fireEvent.click(origin);
    expect(fly).not.toHaveBeenCalled(); expect(screen.getByRole("dialog", { name: /What you/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Return to ledger" })); expect(document.activeElement).toBe(origin);
    fireEvent.click(screen.getByRole("button", { name: "Locate USDC" })); expect(fly).toHaveBeenCalledOnce();
    expect(screen.queryByRole("tabpanel")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Return to ledger" }));
    expect(document.activeElement?.textContent).toContain("USDC");
    expect(screen.getByRole("tabpanel").scrollTop).toBe(120);
    fireEvent.click(screen.getByRole("tab", { name: /Chains/ })); fireEvent.click(screen.getByRole("tab", { name: /Coins/ }));
    expect((screen.getByRole("textbox", { name: "Filter coins" }) as HTMLInputElement).value).toBe("USDC");
    ui.unmount(); mount(); expect(f.store.getSnapshot().ledger!.views.Coins.sort).toEqual({ key: "symbol", dir: 1 });
  });
  it("hides and inerts compact reading panes, restores on Return, and lifts row hover", () => {
    mount(); fireEvent.click(screen.getByRole("tab", { name: /Coins/ }));
    const row = screen.getByRole("button", { name: /USDC.*Read record/ }).closest("tr")!;
    fireEvent.mouseEnter(row); expect(f.store.getSnapshot().hover?.id).toBe(f.model.boats[0].id);
    fireEvent.mouseLeave(row); expect(f.store.getSnapshot().hover).toBeNull();
    act(() => f.resize(1000, 800)); fireEvent.click(within(row).getByRole("button", { name: /Read record/ }));
    expect(screen.queryByRole("dialog", { name: /What you/ })).toBeNull(); expect(document.querySelector(".hb-ledger")?.hasAttribute("inert")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Return to ledger" })); expect(screen.getByRole("tabpanel")).toBeTruthy();
  });
  it("offers readable and locatable chains, admission records and live-payload wrecks", () => {
    const dead = { id: "dead", name: "Dead Coin", symbol: "DEAD", deathDate: "2020-01", causeOfDeath: "abandoned", peakMcap: 1e8, pegCurrency: "USD", obituary: "A closed coin.", sourceUrl: "", sourceLabel: "" } satisfies DeadStablecoin;
    installDeadRecords([dead]); installYardBook([{ id: "yard", name: "Yard Coin", symbol: "YARD", phase: "announced" }]);
    f.model.readings.wrecks = [{ id: "dead", name: "Dead Coin", symbol: "DEAD", deathDate: "2020-01", cause: "abandoned", family: "wind-down", peakMcap: 1e8 }] as typeof f.model.readings.wrecks;
    f.model.boats.push({ ...f.model.boats[0], id: "dead", symbol: "DEAD", state: "wrecked" }); mount();
    for (const [tab, label, kind, id] of [["Chains", "Ethereum", "harbour", "Ethereum"], ["Admission", "YARD", "yard", "yard"], ["Wrecks", "Dead Coin", "boat", "dead"]] as const) {
      fireEvent.click(screen.getByRole("tab", { name: new RegExp(tab) }));
      fireEvent.click(screen.getByRole("button", { name: new RegExp(`${label}.*Read record`) }));
      expect(f.store.getSnapshot().selected).toEqual({ kind, id });
      fireEvent.click(screen.getByRole("button", { name: "Return to ledger" }));
    }
  });
});

it("combines every coin predicate against reported supply, independently of berth and grade", () => {
  const base = f.model.boats[0], filters = { ...clearCoinFilters(), offPeg: true, warning: true, peg: base.pegType, chain: "Tron" };
  const coin = { ...base, activeDepeg: true, dews: "ALERT" as const, chainShares: [{ chain: "Tron", usd: 1, share: 0.01 }], grade: "NR" };
  expect(matchesCoinFilters(coin, filters)).toBe(true);
  expect(matchesCoinFilters({ ...coin, chainShares: [{ chain: "Tron", usd: 0, share: 0 }] }, filters)).toBe(false);
  expect(matchesCoinFilters({ ...coin, nullPeg: true }, { ...clearCoinFilters(), missingPeg: true })).toBe(true);
  expect(matchesCoinFilters({ ...coin, dews: "WATCH" }, filters)).toBe(false);
});

it("filters chain members, clears to every model ID, and exposes independent source states", () => {
  f.model.boats.push({ ...f.model.boats[0], id: "other", symbol: "OTHER", chainShares: [{ chain: "Tron", usd: 50, share: 1 }], nullPeg: true, grade: null });
  f.model.truth.stress.state = "stale"; mount(); act(() => f.store.coinsOnChain("Ethereum"));
  expect(screen.getByRole("heading", { name: "Coins with supply on Ethereum" })).toBeTruthy();
  expect([...document.querySelectorAll("[data-row]")].map((r) => (r as HTMLElement).dataset.row)).toEqual([f.model.boats[0].id]);
  expect(screen.getByText(/Stress readings: stale/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(new Set([...document.querySelectorAll("[data-row]")].map((r) => (r as HTMLElement).dataset.row))).toEqual(new Set(f.model.boats.map((b) => b.id)));
  fireEvent.click(screen.getByRole("checkbox", { name: "Missing peg reading" })); expect(document.querySelectorAll("[data-row]")).toHaveLength(1);
});

it("puts qualified facts and full caveats before scenery and source links", () => {
  mount(); act(() => f.store.select({ kind: "boat", id: f.model.boats[0].id }, { fly: false }));
  const record = screen.getByRole("complementary"), headings = within(record).getAllByRole("heading");
  expect(headings[1].textContent).toBe("Supply (USD)");
  const scenery = within(record).getByText("How this appears in the harbour"), sources = within(record).getByText("Sources & timestamps");
  expect(headings[1].compareDocumentPosition(scenery) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(scenery.compareDocumentPosition(sources) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  act(() => { f.model.boats[0].activeDepeg = true; f.store.set({ model: { ...f.model } }); });
  expect(within(record).getAllByRole("heading")[1].textContent).toBe("Peg");
  fireEvent.click(within(record).getByRole("button", { name: "How to read this" })); expect(f.store.getSnapshot().guideStop).toBe(1);
});

it("returns focus to the ledger title when the originating row is no longer reported", () => {
  f.store.updateLedger({ tab: "Coins", returning: true }); f.store.updateLedgerView("Coins", { row: "missing" });
  mount(); expect(document.activeElement).toBe(screen.getByRole("heading", { name: "What you are looking at" }));
});

it("keeps scroll in a ref, flushes only on tab switch/close, and gives rows content-visibility", () => {
  const update = vi.spyOn(f.store, "updateLedgerView");
  const ui = mount();
  fireEvent.click(screen.getByRole("tab", { name: /Coins/ }));
  const panel = screen.getByRole("tabpanel");
  for (const top of [40, 120, 180]) fireEvent.scroll(panel, { target: { scrollTop: top } });
  expect(update).not.toHaveBeenCalled();
  const row = document.querySelector("[data-row]") as HTMLElement;
  expect(row.getAttribute("style")).toContain("content-visibility: auto");
  expect(row.getAttribute("style")).toContain("contain-intrinsic-size: auto 36px");
  fireEvent.click(screen.getByRole("tab", { name: /Chains/ }));
  expect(update).toHaveBeenCalledWith("Coins", { scroll: 180 });
  expect(f.store.getSnapshot().ledger!.views.Coins.scroll).toBe(180);
  const chains = screen.getByRole("tabpanel");
  fireEvent.scroll(chains, { target: { scrollTop: 60 } });
  // Simulate a real browser zeroing scrollTop when hidden (display: none) before flush runs.
  chains.scrollTop = 0;
  update.mockClear();
  ui.unmount();
  expect(update).toHaveBeenCalledWith("Chains", { scroll: 60 });
});

describe("narrow overlay subscriptions", () => {
  beforeEach(() => { f.store.set({ ledgerOpen: false }); });

  it("does not re-render an open panel on unrelated store changes", () => {
    f.store.set({ selected: { kind: "landmark", id: "pharos" } });
    let commits = 0;
    render(
      <Profiler id="panel" onRender={() => { commits++; }}>
        <StoreContext.Provider value={f.store}><SidePanel onClose={() => {}} /></StoreContext.Provider>
      </Profiler>,
    );
    const initial = commits;
    act(() => f.store.set({ hover: { kind: "landmark", id: "shoals" } }));
    expect(commits).toBe(initial);
  });

  it("re-renders the hover tag on tick but not on unrelated store changes", () => {
    f.store.set({ hover: { kind: "landmark", id: "pharos" } });
    let commits = 0;
    render(
      <Profiler id="tag" onRender={() => { commits++; }}>
        <StoreContext.Provider value={f.store}><HoverTag /></StoreContext.Provider>
      </Profiler>,
    );
    const initial = commits;
    act(() => f.store.set({ ledgerOpen: true }));
    expect(commits).toBe(initial);
    act(() => f.store.set({ tick: (f.store.getSnapshot().tick ?? 0) + 1 }));
    expect(commits).toBeGreaterThan(initial);
  });
});

describe("two-way dependence and the Mortality Atlas (P1-D)", () => {
  const header = (name: string) => screen.getByRole("columnheader", { name });
  const cellOf = (row: HTMLElement, name: string) => row.children[[...header(name).parentElement!.children].indexOf(header(name))] as HTMLElement;

  it("adds sortable 7d %, 30d %, Health and Top Coin % to Chains, marking what is missing instead of a zero", () => {
    f.model.harbours = [{ ...f.model.harbours[0], healthScore: 81.6 }, { ...f.model.harbours[0], chain: "Solana", supplyUsd: 5e8, healthScore: null }];
    mount(); fireEvent.click(screen.getByRole("tab", { name: /Chains/ }));
    for (const name of ["7d %", "30d %", "Health", "Top Coin %"]) expect(within(header(name)).getByRole("button")).toBeTruthy();
    const rows = screen.getAllByRole("row").slice(1);
    expect(cellOf(rows[0], "Health").textContent).toBe("82");
    expect(rows.slice(1).every((r) => cellOf(r, "Health").textContent === "Unavailable")).toBe(true);
    expect(cellOf(rows[0], "Top Coin %").textContent).toBe("USDC 100%");
    expect(cellOf(rows[1], "Top Coin %").textContent).toBe("Unavailable"); // no core coin reports supply there
    fireEvent.click(within(header("Health")).getByRole("button"));
    expect(header("Health").getAttribute("aria-sort")).toBe("descending");
    expect(cellOf(screen.getAllByRole("row").at(-1)!, "Health").textContent).toBe("Unavailable");
  });

  it("adds 7d % and 24h Net to Coins with explicit unavailable markers", () => {
    f.model.boats = [{ ...f.model.boats[0], supplyPrevWeek: 1e9 / 1.1 }, { ...f.model.boats[0], id: "second", symbol: "SEC", supply: 5e8, supplyPrevWeek: null }];
    mount(); fireEvent.click(screen.getByRole("tab", { name: /Coins/ }));
    const rows = screen.getAllByRole("row").slice(1);
    expect(cellOf(rows[0], "7d %").textContent).toBe("+10.0%");
    expect(rows.slice(1).every((r) => cellOf(r, "7d %").textContent === "Unavailable")).toBe(true);
    expect(cellOf(rows[1], "24h Net").textContent).toBe("Unavailable"); // no flow reading for this coin, never a coerced $0
  });

  it("grids the dead by year and cause family, with an accessible twin and the recorded-peak caveat", () => {
    f.model.readings.wrecks = [
      { id: "a", name: "A", symbol: "A", deathDate: "2018-03", cause: "x", family: "spiral", peakMcap: 2e9 },
      { id: "b", name: "B", symbol: "B", deathDate: "2018-09", cause: "x", family: "spiral", peakMcap: null },
      { id: "c", name: "C", symbol: "C", deathDate: "2021-01", cause: "x", family: "exploit", peakMcap: 5e7 },
    ] as typeof f.model.readings.wrecks;
    mount(); fireEvent.click(screen.getByRole("tab", { name: /Wrecks/ }));
    const atlas = screen.getByRole("img", { name: /^Wrecks by year of death and cause: 3 from 2018 to 2021/ });
    expect(atlas.querySelectorAll("rect")).toHaveLength(6 * 4); // every year 2018–2021, empty years kept
    expect(screen.getByText("Peak market cap recorded for 2 of 3 wrecks; an unrecorded peak is not zero.")).toBeTruthy();
    const twin = screen.getByRole("table", { name: "Wrecks by cause and year of death" });
    const spiral = within(twin).getByRole("rowheader", { name: "Death spiral" }).closest("tr")!;
    expect(spiral.textContent).toContain("2018: 2");
    expect(spiral.textContent).toContain("(1 of 2 recorded)");
  });
});

describe("coin ↔ chain dependence in the folio (P1-D)", () => {
  it("matches padded pier names to the movers board and harbour office by slug", () => {
    const chain = "  Hyperliquid L1 ";
    f.model.harbours[0].chain = chain;
    const rows = f.ctx.services.get("feed")!.payloads.chains!.data!.chains;
    rows[0] = { ...rows[0], id: "hyperliquid-l1", name: chain.trim(), change24hPct: 0.2 };
    const layout = f.ctx.services.get("layout")!;
    const pier = { ...layout.piers[0], id: "unrelated-id", chain };
    expect(officeChain({ ...layout, piers: [pier] }, "harbour-office:hyperliquid-l1")).toBe(chain);
    render(<StoreContext.Provider value={f.store}><SidePanel onClose={() => f.store.select(null)} /></StoreContext.Provider>);
    act(() => f.store.select({ kind: "landmark", id: "harbourmaster" }));
    expect(screen.getByText("Largest 24 h gain · Hyperliquid L1 +20.0%")).toBeTruthy();
  });

  it("uses only live core coins for the leader, composition and comparison HHI", () => {
    const b = f.model.boats[0];
    f.model.harbours[0].supplyUsd = 4e9;
    f.model.boats.push(
      { ...b, id: "another", symbol: "LIVE", supply: 3e9, chainShares: [{ chain: "Ethereum", usd: 3e9, share: 1 }] },
      { ...b, id: "wreck", symbol: "DEAD", state: "wrecked", supply: 10e9, chainShares: [{ chain: "Ethereum", usd: 10e9, share: 1 }] },
      { ...b, id: "fund", listingClass: "tokenized-fund" },
    );
    render(<StoreContext.Provider value={f.store}><SidePanel onClose={() => f.store.select(null)} /></StoreContext.Provider>);
    act(() => f.store.select({ kind: "harbour", id: "Ethereum" }));
    expect(screen.getByText("Largest coin").nextSibling?.textContent).toBe("LIVE 75%");
    expect(screen.getByRole("img", { name: "Fleet composition: LIVE 75%, USDC 25%" })).toBeTruthy();
    const index = screen.getByText("Herfindahl index").nextSibling?.textContent;
    expect(index).toBe("6250 / 10,000");
    const [chain] = compareTable(f.model, [{ kind: "chain", id: "ethereum" }], TRUTH_NOW).columns;
    expect(chain.cells.spread.text).toBe(`2 coins · HHI ${index}`);
  });

  it("reads each chain both ways on the vessel and the chain's concentration on its harbour, naming the denominator", () => {
    const b = f.model.boats[0];
    f.model.harbours = [{ ...f.model.harbours[0], supplyUsd: 4e9 }];
    const ui = render(<StoreContext.Provider value={f.store}><SidePanel onClose={() => f.store.select(null)} /></StoreContext.Provider>);
    act(() => f.store.select({ kind: "boat", id: b.id }));
    const both = screen.getByRole("table", { name: /Dependence both ways/ });
    expect(within(both).getByRole("rowheader", { name: "Ethereum" }).closest("tr")!.textContent).toBe("Ethereum100%25%");
    act(() => f.store.select({ kind: "harbour", id: "Ethereum" }));
    expect(screen.getByText("Largest coin").nextSibling?.textContent).toBe(`${b.symbol} 25%`);
    expect(screen.getByText("Herfindahl index").nextSibling?.textContent).toBe("10000 / 10,000");
    expect(screen.getByText("Concentration covers only live core stablecoins reported on Ethereum.")).toBeTruthy();
    const peek = screen.getByRole("button", { name: "Peek harbour" });
    expect(peek.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(peek);
    expect(document.querySelector(".hb-panel")!.hasAttribute("data-peek")).toBe(true);
    ui.unmount();
  });
});
