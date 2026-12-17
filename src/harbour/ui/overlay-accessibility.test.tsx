// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HarbourUI } from "./App";
import { DetailFallback } from "./DetailFallback";
import { preloadDetails } from "./details";
import { OverlayFailure } from "./OverlayFailure";
import { StoreContext } from "./hooks";
import { accessFixture } from "./access-test-support";
import { publishPresentation } from "./presentation";

let f: ReturnType<typeof accessFixture>;
beforeEach(() => { localStorage.clear(); history.replaceState({}, "", "/?intro=0"); });
afterEach(() => { cleanup(); f?.dispose(); vi.restoreAllMocks(); });
async function scan() {
  // jsdom cannot calculate rendered contrast; the browser DOM lane owns that rule and native Tab.
  const results = await axe.run(document.body, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] }, rules: { "color-contrast": { enabled: false } } });
  expect(results.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
}
function mountChart() {
  f = accessFixture();
  render(<main><StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider></main>);
}

async function openDetails(name: string) {
  // Flush the lazy boundary before querying the controls, including on a warm import.
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await preloadDetails();
  });
}

function addFundAndVariant() {
  f.model.boats.push({
    ...f.model.boats[0], id: "buidl-blackrock", symbol: "BUIDL", name: "BlackRock USD Fund",
    supply: 2.1e9, state: "reserve", listingClass: "tokenized-fund", grade: null, ratingStatus: "not-rated",
    gradeReason: "tokenized-fund-not-graded", nullPeg: true, pegDeviationBps: null, dews: null, dewsScore: null,
    fundMeta: { navToken: false, pegCurrency: "USD", archetype: "tbill", backedIds: [f.model.boats[0].id] },
  });
  f.model.reserveCount = 1; f.model.reserveSupplyTotal = 2.1e9;
  f.model.variantsByParent = { [f.model.boats[0].id]: [{ id: "susdc-test", symbol: "sUSDC", name: "Savings USDC", kind: "savings-passthrough", supply: 120e6 }] };
  f.model.reviewHold = [{ id: "rcusd-r25", symbol: "rcUSD", name: "R25 USD", supply: 18.3e6 }];
  act(() => f.store.set({ model: { ...f.model } }));
}

// Isolate each set of interactions to keep axe runs within the per-test deadline.
it("scans every ledger tab with reserve funds, variants and review holds", async () => {
  mountChart();
  addFundAndVariant();
  await openDetails("Ledger and legend");
  await screen.findByRole("heading", { name: "What you are looking at" });
  // The loading sheet already has the ledger heading. Wait for the interactive tabs.
  for (const tab of await screen.findAllByRole("tab")) { fireEvent.click(tab); await scan(); }
  act(() => f.store.set({ ledgerOpen: false }));
});

it("scans search, core and reserve vessels and landmark panels", async () => {
  mountChart();
  await openDetails("Search");
  const input = await screen.findByRole("combobox"); fireEvent.change(input, { target: { value: "usdc" } }); await scan();
  fireEvent.keyDown(input, { key: "Enter" }); await screen.findByRole("heading", { name: "USDC" }); await scan();
  act(() => f.store.select({ kind: "landmark", id: "pharos" }, { fly: false }));
  await screen.findByRole("heading", { name: "The Pharos" }); await scan();
  addFundAndVariant();
  act(() => f.store.select({ kind: "boat", id: f.model.boats[0].id }, { fly: false }));
  await screen.findByRole("heading", { name: "Reserve fund backing" }); await scan();
  act(() => f.store.select({ kind: "boat", id: "buidl-blackrock" }, { fly: false }));
  await screen.findByRole("heading", { name: "BUIDL" }); await scan();
  act(() => f.store.select({ kind: "landmark", id: "warehouse" }, { fly: false }));
  await screen.findByRole("heading", { name: "Bonded Warehouse" }); await scan();
  act(() => f.store.select({ kind: "landmark", id: "registry" }, { fly: false }));
  await screen.findByRole("heading", { name: "The Registry" }); await scan();
  act(() => { f.store.select(null); f.store.set({ searchOpen: true }); });
  const searchInput = await screen.findByRole("combobox");
  fireEvent.change(searchInput, { target: { value: "buidl" } }); await scan();
  fireEvent.change(searchInput, { target: { value: "susdc" } }); await scan();
});

it("scans the sound and help controls", async () => {
  mountChart();
  fireEvent.click(screen.getByRole("button", { name: "Sound options" }));
  await screen.findByRole("dialog", { name: "Sound" });
  await screen.findByRole("radio", { name: "Off" });
  await scan();
  fireEvent.keyDown(screen.getByRole("radio", { name: "Off" }), { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: /Help and controls/ })); await scan();
  fireEvent.click(screen.getByText("Explore further")); fireEvent.click(screen.getByText("View controls")); await scan();
});
it("scans pending, unavailable and partial recovery copy plus inspectable loading/failure controls", async () => {
  f = accessFixture();
  const ui = render(<main><StoreContext.Provider value={f.store}><HarbourUI /></StoreContext.Provider></main>);
  for (const status of ["pending", "failed", "partial", "complete"] as const) {
    act(() => publishPresentation(f.store.ctx, { status, revision: 1, displayed: status === "partial" ? 0 : 1, expected: 1 })); await scan();
  }
  ui.unmount();
  act(() => f.store.set({ selected: { kind: "landmark", id: "pharos" }, searchOpen: true, ledgerOpen: true }));
  const loading = render(<main><StoreContext.Provider value={f.store}><DetailFallback closeLedger={() => {}} closeSearch={() => {}} closePanel={() => {}} /></StoreContext.Provider></main>);
  await scan(); loading.unmount();
  for (const scope of ["details", "controls"] as const) {
    const failure = render(<main><OverlayFailure scope={scope} attempts={1} retry={() => {}} close={() => {}} /></main>);
    await scan(); expect(screen.getByRole("button", { name: "Reload page" })).toBeTruthy(); failure.unmount();
  }
});
