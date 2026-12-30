// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isAlarmScarlet } from "../world/woodblock-palette";
import { StoreContext } from "./hooks";
import { panelFixture } from "./__fixtures__/store";
import VesselSpecimen, { PLIMSOLL_PX, specimen } from "./VesselSpecimen";
import TransparentAtlas, { atlasRows } from "./TransparentAtlas";
import type { Boat } from "../model/types";

const fixtures: ReturnType<typeof panelFixture>[] = [];
afterEach(() => { cleanup(); for (const f of fixtures.splice(0)) f.dispose(); vi.restoreAllMocks(); });
const setup = () => { const f = panelFixture(); fixtures.push(f); return { f, b: f.model.boats[0] }; };

describe("the Vessel Specimen", () => {
  it("draws this vessel's own signs: hull class, rig, reef for current DEWS Alert/Warning/Danger, Plimsoll for 7 d supply, a scarlet-safe crest", () => {
    const { f, b } = setup();
    const s0 = specimen(b, f.model);
    expect(s0).toMatchObject({ hullLen: 214, masts: 3, rig: "usd", reefed: false, draft: 0, change: 0, listing: false });
    for (const [dews, reefed] of [["ALERT", true], ["WARNING", true], ["DANGER", true], ["WATCH", false]] as const) {
      expect(specimen({ ...b, dews }, f.model).reefed).toBe(reefed);
    }
    expect(specimen({ ...b, dews: "DANGER" }, f.model).storm).toBe(true);
    f.model.truth.stress.state = "stale";
    const stale = specimen({ ...b, dews: "ALERT" }, f.model);
    expect(stale.reefed).toBe(false);
    expect(stale.signs.find((g) => g.id === "reef")).toMatchObject({ observed: false, reading: "Stress reading not current: the canvas is drawn neither reefed nor calm." });
    expect(specimen({ ...b, supplyPrevWeek: b.supply! / 1.05 }, f.model).draft).toBeCloseTo(PLIMSOLL_PX * 0.5);
    expect(specimen({ ...b, supplyPrevWeek: b.supply! * 2 }, f.model).draft).toBe(-PLIMSOLL_PX);
    expect(specimen({ ...b, supplyPrevWeek: null }, f.model)).toMatchObject({ draft: null, change: null });
    expect(specimen({ ...b, supply: 0, supplyPrevWeek: 100 }, f.model)).toMatchObject({ draft: null, change: null });
    const red = specimen({ ...b, brandColor: "#e0102a" }, f.model);
    expect(isAlarmScarlet(red.crest)).toBe(false);
    expect(red.signs.find((g) => g.id === "crest")!.reading).toContain("softened off the alarm scarlet");
    expect(specimen({ ...b, activeDepeg: true }, f.model).listing).toBe(true);
    // stale stablecoins withholds draft, reef, and peg claims
    f.model.truth.stress.state = "current";
    f.model.truth.stablecoins.state = "stale";
    const staleFleet = specimen({ ...b, dews: "DANGER", activeDepeg: true, supplyPrevWeek: b.supply! / 1.05 }, f.model);
    expect(staleFleet).toMatchObject({ reefed: false, storm: false, draft: null, listing: false });
  });

  it("pairs the plate with a live legend: each sign lights its part and reads its rule", () => {
    const { f, b } = setup();
    const ui = render(<StoreContext.Provider value={f.store}><VesselSpecimen b={{ ...b, dews: "WARNING" } as Boat} model={f.model} /></StoreContext.Provider>);
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("Reefed canvas, Reefed: DEWS Warning");
    const legend = screen.getByRole("list", { name: "USDC: the signs on this specimen" });
    const reef = within(legend).getByRole("button", { name: /Reefed canvas/ });
    reef.focus();
    fireEvent.click(reef);
    expect(reef.getAttribute("aria-pressed")).toBe("true");
    expect(within(legend).getByText("Reefed sails mean a current DEWS Alert, Warning or Danger, and nothing else.")).toBeTruthy();
    expect(ui.container.querySelectorAll("[data-sign='rig'] path[stroke-dasharray='1.5 2']").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Read every sign in the Legend" }));
    expect(f.store.getSnapshot()).toMatchObject({ ledgerOpen: true, selected: null });
    expect(f.store.getSnapshot().ledger?.tab).toBe("Legend");
  });
});

describe("the Transparent Atlas", () => {
  const boat = (patch: Partial<Boat>) => ({ symbol: "X", chainShares: [], circuit: [], ...patch }) as unknown as Boat;
  it("registers raw holdings, qualifying ports and simulated dwell row by row, folding small chains into the Far Ports", () => {
    const b = boat({
      chainShares: [{ chain: "Ethereum", share: 0.7, usd: 70 }, { chain: "Tron", share: 0.25, usd: 25 }, { chain: "Celo", share: 0.05, usd: 5 }],
      circuit: [{ chain: "Ethereum", where: "eth", share: 0.75, rawShare: 0.737 }, { chain: "Tron", where: "tron", share: 0.25, rawShare: 0.263 }],
    });
    expect(atlasRows(b)).toEqual([
      { label: "Ethereum", holdings: 0.7, holdingsUsd: 70, ports: 0.737, dwell: 0.75 },
      { label: "Tron", holdings: 0.25, holdingsUsd: 25, ports: 0.263, dwell: 0.25 },
      { label: "Celo", holdings: 0.05, holdingsUsd: 5, ports: null, dwell: null },
    ]);
  });

  it("keeps Far Ports on the graphic and every smaller chain in the table", () => {
    const b = boat({ chainShares: Array.from({ length: 12 }, (_, i) => ({ chain: "Port " + i, share: 1 / 12, usd: 1 })),
      circuit: [{ chain: null, where: "far", share: 1, rawShare: 1 }] });
    render(<TransparentAtlas b={b} />);
    expect(screen.getByRole("img").textContent).toContain("Far Ports");
    expect(screen.getByText(/Showing 10 of 13/)).toBeTruthy();
    expect(within(screen.getByRole("table")).getAllByRole("rowheader")).toHaveLength(13);
  });

  it("toggles each tracing sheet by keyboard-reachable checkbox and keeps the table twin whole", () => {
    const b = boat({ chainShares: [{ chain: "Ethereum", share: 1, usd: 9 }], circuit: [{ chain: null, where: "far", share: 1, rawShare: 1 }] });
    const ui = render(<TransparentAtlas b={b} />);
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes.map((el) => (el as HTMLInputElement).checked)).toEqual([true, true, true]);
    expect(ui.container.querySelectorAll("svg rect")).toHaveLength(3);
    fireEvent.click(screen.getByRole("checkbox", { name: /Raw chain holdings/ }));
    expect(ui.container.querySelectorAll("svg rect")).toHaveLength(2);
    expect(screen.getByRole("img").getAttribute("aria-label")).not.toContain("Raw chain holdings");
    const rows = within(screen.getByRole("table")).getAllByRole("row").map((r) => r.textContent);
    expect(rows).toEqual(["PlaceHoldingsPort weightDwell", "Ethereum100% $9foldedno stop", "Far Ports—100%≈100%"]);
    cleanup();
    render(<TransparentAtlas b={boat({})} />);
    expect(screen.getByText("No chain holdings reported: there is nothing to project.")).toBeTruthy();
  });
});

describe("Wreck Cove's Unplayed Names", () => {
  it("is offered in the cove and plays only on click, captioned from the recorded wrecks", async () => {
    // The click loads the player and the memorial score lazily. Load both now: from a cold transform cache under parallel
    // workers they outlast findByText's one second.
    const [{ SidePanel }] = await Promise.all([import("./Panel"), import("./harbour-report/AudioRitePlayer"), import("../audio/unplayed-names")]);
    const [{ installDeadRecords }, { default: dead }] = await Promise.all([import("../model/obituary"), import("@shared/data/dead-stablecoins.json")]);
    installDeadRecords(dead as never);
    const { act } = await import("@testing-library/react");
    const osc = vi.fn(() => ({ frequency: { value: 0 }, detune: { value: 0 }, connect: (n: unknown) => n, start() {}, stop() {} }));
    const param = { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, cancelScheduledValues() {} };
    vi.stubGlobal("AudioContext", class { currentTime = 0; destination = {}; resume = async () => {}; close = async () => {}; createOscillator = osc; createGain = () => ({ gain: { ...param }, connect: (n: unknown) => n, disconnect() {} }); });
    const { f } = setup();
    f.store.select({ kind: "landmark", id: "wreck-cove" }, { fly: false });
    render(<StoreContext.Provider value={f.store}><SidePanel onClose={() => {}} /></StoreContext.Provider>);
    expect(osc).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hear the Unplayed Names" })); });
    expect(await screen.findByText(`${f.model.readings.wrecks.length} stablecoins rest in Wreck Cove. One bronze bowl for each stratum of their recorded peak.`)).toBeTruthy();
    expect(osc).toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });
    vi.unstubAllGlobals();
  });
});
