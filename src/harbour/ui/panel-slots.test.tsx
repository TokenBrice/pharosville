// @vitest-environment jsdom
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as coin from "./coin-readings/CoinReadings";
import * as reports from "./harbour-report/HarbourReports";
import * as actions from "./panel-actions/PanelActions";
import { StoreContext } from "./hooks";
import { SidePanel } from "./Panel";
import { panelFixture } from "./__fixtures__/store";

vi.mock("./harbour-report/HarbourReports", () => ({ HarbourReports: vi.fn(() => null) }));
vi.mock("./panel-actions/PanelActions", () => ({ PanelActions: vi.fn(() => null), PanelOutbound: vi.fn(() => null) }));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it.each(["boat", "harbourmaster"])("mounts %s slots in panel order", (kind) => {
  const f = panelFixture();
  const slots = [vi.spyOn(coin, "CoinReadings"), vi.spyOn(reports, "HarbourReports"), vi.spyOn(actions, "PanelActions").mockReturnValue(null), vi.spyOn(actions, "PanelOutbound").mockReturnValue(null)];
  f.store.select(kind === "boat" ? { kind: "boat", id: f.model.boats[0].id } : { kind: "landmark", id: "harbourmaster" }, { fly: false });
  const ui = render(<StoreContext.Provider value={f.store}><SidePanel onClose={() => {}} /></StoreContext.Provider>);
  try {
    for (const slot of [slots[kind === "boat" ? 0 : 1], ...slots.slice(2)]) {
      expect(slot).toHaveBeenCalled();
    }
    if (kind === "boat") {
      expect(slots[0].mock.calls[0][0]).toEqual({ id: f.model.boats[0].id, model: f.model, boat: f.model.boats[0] });
      const details = Array.from(ui.container.querySelectorAll<HTMLDetailsElement>(".hb-panel-body > details"));
      expect(details.map((el) => el.querySelector("summary")?.textContent)).toEqual(["Depeg history", "Backing", "Liquidity", "Specimen plate", "Transparent atlas", "How this appears in the harbour"]);
      expect(details.every((el) => !el.open)).toBe(true);
    }
    const aside = within(ui.container).getByRole("complementary");
    expect(within(aside).getByRole("button", { name: "Close panel (Esc)" })).toBeTruthy();
    const record = aside.querySelector<HTMLElement>(".hb-panel-record")!;
    const heading = within(record).getByRole("heading", { level: 2 });
    const body = record.querySelector<HTMLElement>(".hb-panel-body")!;
    expect(heading.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    if (kind === "boat") {
      const how = within(record).getByRole("button", { name: "How to read this" });
      const sources = within(record).getByText("Sources & timestamps");
      expect(body.compareDocumentPosition(how) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(how.compareDocumentPosition(sources) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } else {
      expect(within(record).queryByRole("button", { name: "How to read this" })).toBeNull();
      expect(within(record).queryByText("Sources & timestamps")).toBeNull();
    }
  } finally { ui.unmount(); f.dispose(); }
});
