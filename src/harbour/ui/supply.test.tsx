// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TRUTH_NOW } from "../__fixtures__/projection";
import { reportFixture } from "../__fixtures__/report";
import { detectEvents, eventSnapshot } from "../model/events";
import { panelFixture } from "./__fixtures__/store";
import { allocationLine, landmarkFact, supplyTotalLine } from "./facts";
import { harbourReport } from "./harbour-report/report";
import { StoreContext } from "./hooks";
import { Ledger } from "./Ledger";
import { SidePanel } from "./Panel";
import { Search } from "./Search";
import { readingCoverage, readingSentence } from "./source-state";
import { modelWatch } from "./watch";

vi.mock("./hooks", async (original) => ({
  ...await original<typeof import("./hooks")>(),
  usePresence: (open: boolean) => [open, open],
  useFrame: () => {}, useFrameWrite: () => {},
}));

let ui: ReturnType<typeof panelFixture>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(TRUTH_NOW);
  ui = panelFixture();
});
afterEach(() => { cleanup(); ui.dispose(); vi.useRealTimers(); vi.restoreAllMocks(); });

function fixture(patch: Record<string, unknown>) {
  const f = reportFixture((u) => {
    Object.assign((u.stablecoins.peggedAssets as object[])[1], patch);
  });
  ui.ctx.services.set("model", f.model);
  ui.ctx.services.get("feed")!.payloads.stablecoins = f.payloads.stablecoins!;
  ui.store.set({ model: f.model });
  return f;
}
function panel(id = "tether", title = "Supply (USD)") {
  ui.store.select({ kind: "boat", id }, { fly: false });
  render(<StoreContext.Provider value={ui.store}><SidePanel onClose={() => {}} /></StoreContext.Provider>);
  return screen.getByRole("heading", { name: title }).closest("section")!;
}

it("keeps the $7M → null hull, suppresses the invented mover and leaves chain evidence separate", () => {
  const { model, payloads, nowMs } = fixture({ circulating: { peggedUSD: null }, chainCirculating: { Ethereum: { current: 3e6 } } });
  expect(model.boats).toHaveLength(2);
  expect(model.boats[1]).toMatchObject({ id: "tether", supply: null, supplyPrevDay: null, maiden: false });
  expect(model.supplyTotal).toBeNull();
  expect(supplyTotalLine(model)).toContain("partial");
  expect(modelWatch(model, nowMs).find((s) => s.reason === "mover")?.id).toBe("usdc-circle");
  expect(harbourReport(model, payloads, 1, nowMs).some((r) => r.text.startsWith("USDT:"))).toBe(false);
  expect(model.readings.seaState.offPegShare).toBeNull();
  expect(model.readings.weather.coverage).toBeNull();
  expect(readingCoverage(model, "pegSummary")).toBeNull();
  expect(readingSentence(model, "pegSummary")).toContain("Updated 2026-11-08 11:59:00 UTC. Supply coverage unavailable.");
  expect(allocationLine(model.boats)).toContain("Total supply unavailable");
  const section = panel();
  expect(section.textContent).toContain("Unavailable");
  expect(section.textContent).not.toMatch(/\$0|100%|100\.0%/);
  expect(screen.getByText("$3.00M")).toBeTruthy();
  expect(screen.getByText(/shares of reported chain-attributed holdings/)).toBeTruthy();
});

it("retains active peg and stress reports without claiming a weighted percentage", () => {
  const { model, nowMs } = reportFixture((u) => {
    Object.assign((u.stablecoins.peggedAssets as object[])[0], { circulating: { peggedUSD: null } });
    Object.assign((u.pegSummary.coins as object[])[0], { currentDeviationBps: -300, activeDepeg: true });
    u.stress.signals = { "usdc-circle": { score: 70, band: "ALERT" } };
  });
  expect(modelWatch(model, nowMs)).toContainEqual(expect.objectContaining({ id: "usdc-circle", reason: "depeg" }));
  expect(model.readings.stormCones?.count).toBe(1);
  expect(readingSentence(model, "stress")).toContain("Supply coverage unavailable.");
  expect(readingSentence(model, "pegSummary")).toContain("Peg readings: current.");
});

it("labels incomplete supply in search and the ledger without ranking the known bucket as the total", () => {
  fixture({ circulating: { peggedUSD: 70e6, peggedEUR: null } });
  ui.store.set({ ledgerOpen: true, searchOpen: true });
  render(<StoreContext.Provider value={ui.store}><Ledger onClose={() => {}} /><Search onClose={() => {}} /></StoreContext.Provider>);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "usdt" } });
  expect(screen.getByRole("option").textContent).toContain("Partial");
  fireEvent.click(screen.getByRole("tab", { name: /Coins/ }));
  const rows = document.querySelectorAll("[data-row]");
  expect(rows[1].textContent).toContain("Partial");
  expect(rows[1].textContent).not.toContain("$70");
});

it("keeps genuine zero as a valid value and a comparable decline", () => {
  const { model, nowMs } = fixture({ circulating: { peggedUSD: 0 } });
  expect(model.supplyTotal).toBe(10e6);
  expect(modelWatch(model, nowMs).find((s) => s.reason === "mover")?.line).toContain("−$7.00M");
  const section = panel();
  expect(section.textContent).toContain("$0");
  expect(section.textContent).toContain("−100.0%");
});

it("uses only installed, matching complete windows and never divides by a zero baseline", () => {
  const { model, payloads, nowMs } = fixture({
    circulatingPrevDay: { peggedUSD: 0 }, circulatingPrevWeek: { peggedEUR: 1e6 }, circulatingPrevMonth: { peggedUSD: 2e6 },
  });
  expect(modelWatch(model, nowMs).find((s) => s.reason === "mover")?.line).toContain("+$5.00M");
  payloads.stablecoins!.data!.peggedAssets[1].circulatingPrevMonth = { peggedUSD: 1 };
  const section = panel();
  expect([...section.querySelectorAll(".hb-changes b")].map((e) => e.textContent)).toEqual(["Comparison unavailable.", "Comparison unavailable.", "+150.0%"]);
});

it("withholds incomplete reserve AUM and keeps the core denominator intact", () => {
  const { model } = fixture({ id: "buidl-blackrock", circulating: { peggedUSD: 2e6, peggedEUR: null } });
  expect(model.reserveSupplyTotal).toBeNull();
  expect(model.supplyTotal).toBe(10e6);
  expect(readingCoverage(model, "pegSummary")).toBe(1);
  expect(landmarkFact("warehouse", model, null).fact).toContain("reserve AUM unavailable");
  const section = panel("buidl-blackrock", "Reserve AUM (USD)");
  expect(section.textContent).toContain("Partial reporting");
  expect(section.textContent).toContain("Comparison unavailable.");
  expect(section.textContent).not.toContain("$2.00M");
});

it("never confirms a hull change from fallback sizing", () => {
  const initial = reportFixture();
  const { state } = detectEvents(null, eventSnapshot(initial.model, initial.payloads, TRUTH_NOW));
  const missing = fixture({ circulating: {} });
  missing.payloads.stablecoins!.fetchedAtMs = TRUTH_NOW + 1;
  const snapshot = eventSnapshot(missing.model, missing.payloads, TRUTH_NOW + 1);
  expect(detectEvents(state, snapshot, { confirmPolls: 1 }).events).toEqual([]);
});
