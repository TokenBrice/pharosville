// @vitest-environment jsdom
import { useSyncExternalStore } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectedPayloads, TRUTH_COIN_ID, TRUTH_NOW, upstreamFixtures, type UpstreamFixtures } from "../__fixtures__/projection";
import { buildHarbourModel } from "../model/build";
import type { EndpointKey, HarbourModel } from "../model/types";
import { inWarmHueGuard, isAlarmScarlet } from "../world/woodblock-palette";
import type { UIState } from "./store";
import PanelExplainers, { PENNANT } from "./PanelExplainers";

const { state, store } = vi.hoisted(() => {
  const state = { model: null as HarbourModel | null, reducedMotion: true, prismOff: false };
  const listeners = new Set<() => void>();
  return { state, store: {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    getSnapshot: () => state, select: vi.fn(),
    set: vi.fn((patch: Partial<typeof state>) => { Object.assign(state, patch); for (const fn of listeners) fn(); }),
  } };
});
vi.mock("./hooks", () => ({
  useStore: () => store,
  useUISlice: (select: (s: UIState) => unknown) => useSyncExternalStore(store.subscribe, () => select(state as unknown as UIState)),
}));

function model(mutate: (u: UpstreamFixtures) => void = () => {}, stale: EndpointKey[] = []): HarbourModel {
  const u = upstreamFixtures(); mutate(u);
  const m = buildHarbourModel(projectedPayloads(u), TRUTH_NOW, { dead: [] });
  for (const k of stale) m.truth[k] = { ...m.truth[k], state: "stale" };
  return (state.model = m);
}
afterEach(() => { cleanup(); state.prismOff = false; });

describe("P3-A pv5 explainers", () => {
  it("the Pharos: components, contributors, the Prism toggle and both archive instruments", async () => {
    model();
    render(<PanelExplainers k="pharos" />);
    expect(screen.getByRole("heading", { name: "Points off 100" })).toBeTruthy();
    expect(screen.getByText("USDC")).toBeTruthy();
    expect(screen.getByText("×0.50")).toBeTruthy();
    const prism = screen.getByRole("button", { name: "Prism of the Pharos" });
    expect(prism.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(prism);
    expect(store.set).toHaveBeenCalledWith({ prismOff: true });
    expect(prism.getAttribute("aria-pressed")).toBe("false");
  });

  it("a stale PSI lowers the Prism and withholds live components/contributors, while keeping the archive", () => {
    model(() => {}, ["stability"]);
    render(<PanelExplainers k="pharos" />);
    expect((screen.getByRole("button", { name: "Prism of the Pharos" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("heading", { name: "Points off 100" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Largest contributors" })).toBeNull();
    expect(screen.getByText(/Live PSI components and contributors are withheld/)).toBeTruthy();
    expect(screen.getByText(/The Prism stands only over a current, lit PSI/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "30-Day Emakimono Sounding Roll" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("the Emakimono roll: stamped archive, keyboard slider, band not recorded, table twin", async () => {
    model();
    render(<PanelExplainers k="pharos" />);
    fireEvent.click(screen.getByRole("button", { name: "30-Day Emakimono Sounding Roll" }));
    const slider = await screen.findByRole("slider", { hidden: true });
    const asOf = TRUTH_NOW / 1000 - 60;
    const day = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
    expect(screen.getByText(`ARCHIVE · ${day(asOf)} UTC`)).toBeTruthy();
    fireEvent.keyDown(slider, { key: "Home" });
    expect(screen.getByText(`ARCHIVE · ${day(asOf - 86400)} UTC`)).toBeTruthy();
    expect(screen.getByRole("list", { hidden: true, name: /Components on/ })).toBeTruthy();
    fireEvent.keyDown(slider, { key: "End" });
    expect(screen.getByText("Components not recorded for this day.")).toBeTruthy();
    expect(screen.getByRole("table", { hidden: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { hidden: true, name: "Close the roll" }));
    expect(screen.queryByRole("slider", { hidden: true })).toBeNull();
  });

  it("One Revolution composes only on request and stamps the composite colophon", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    model();
    render(<PanelExplainers k="pharos" />);
    fireEvent.click(screen.getByRole("button", { name: "One Revolution of the Middle Sea" }));
    const compose = await screen.findByRole("button", { hidden: true, name: "Compose the panorama" });
    expect(document.querySelector("canvas")).toBeNull();
    await act(async () => { fireEvent.click(compose); });
    expect(screen.getByText("ARCHIVE / COMPOSITE — NOT A SINGLE LIVE FRAME")).toBeTruthy();
    expect(screen.getByText(/PSI source: current/)).toBeTruthy();
    expect((screen.getByRole("button", { hidden: true, name: "Save PNG" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("the chain: health band, five factors and the dominant coin, withheld when chains are stale", () => {
    model();
    render(<PanelExplainers k="chain" id="Ethereum" />);
    expect(screen.getByText("Healthy")).toBeTruthy();
    expect(screen.getByText("Peg stability")).toBeTruthy();
    expect(screen.getByText("97")).toBeTruthy();
    expect(screen.getByText(/USDC 100/)).toBeTruthy();
    cleanup();
    model(() => {}, ["chains"]);
    render(<PanelExplainers k="chain" id="Ethereum" />);
    expect(screen.queryByText("Healthy")).toBeNull();
    expect(screen.getByText(/Chain health factors are withheld/)).toBeTruthy();
  });

  it("a coin's DEWS detail shows only at WATCH and worse, and only while stress is current", () => {
    const alert = (u: UpstreamFixtures) => { (u.stress.signals as Record<string, unknown>)[TRUTH_COIN_ID] = { score: 40, band: "ALERT", signals: { supplyShock: { value: 0.3, available: true }, pool: { value: 0, available: false } }, amplifiers: { psi: 1.2, contagion: 1 } }; };
    model(alert);
    const view = render(<PanelExplainers k="dews" id={TRUTH_COIN_ID} />);
    expect(screen.getByText("Supply shock")).toBeTruthy();
    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(screen.getByText(/1 of 2 sub-signals available\. Amplifiers: PSI ×1\.20, contagion ×1\.00\./)).toBeTruthy();
    view.unmount();
    model(alert, ["stress"]);
    expect(render(<PanelExplainers k="dews" id={TRUTH_COIN_ID} />).container.textContent).toBe("");
    cleanup();
    model(); // CALM: lean wire, nothing to show
    expect(render(<PanelExplainers k="dews" id={TRUTH_COIN_ID} />).container.textContent).toBe("");
  });

  it("a coin's pressure shift shows only while mint/burn is current and 24 h coverage/valuation are complete", () => {
    model();
    render(<PanelExplainers k="flow" id={TRUTH_COIN_ID} />);
    expect(screen.getByText("Stable")).toBeTruthy();
    expect(screen.getByText("Flat")).toBeTruthy();
    cleanup();
    model((u) => {
      const c = (u.mintBurn.coins as Array<Record<string, unknown>>)[0];
      c.coverage = { status: "disabled", has24hWindow: false, isPartial: true };
    });
    expect(render(<PanelExplainers k="flow" id={TRUTH_COIN_ID} />).container.textContent).toBe("");
    cleanup();
    model(() => {}, ["mintBurn"]);
    expect(render(<PanelExplainers k="flow" id={TRUTH_COIN_ID} />).container.textContent).toBe("");
  });

  it("the Customs House flies the flight-to-quality pennant only on a current, true gauge, in non-scarlet pigment", () => {
    for (const hex of Object.values(PENNANT)) { expect(isAlarmScarlet(hex)).toBe(false); expect(inWarmHueGuard(hex)).toBe(false); }
    model();
    render(<PanelExplainers k="customs" />);
    expect(screen.getByText("No flight to quality in the current gauge.")).toBeTruthy();
    cleanup();
    const flight = (u: UpstreamFixtures) => { (u.mintBurn as Record<string, unknown>).gauge = { score: 30, band: "INFLOW", flightToQuality: true, flightIntensity: 42, trackedCoins: 9, trackedMcapUsd: 1e9 }; };
    model(flight);
    render(<PanelExplainers k="customs" />);
    expect(screen.getByRole("group", { name: "Flight-to-quality pennant" })).toBeTruthy();
    expect(screen.getByText("Gauge band Inflow · intensity 42 · 9 coins tracked")).toBeTruthy();
    cleanup();
    model(flight, ["mintBurn"]);
    expect(render(<PanelExplainers k="customs" />).container.textContent).toBe("");
  });
});
