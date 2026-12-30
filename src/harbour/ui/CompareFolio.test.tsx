// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StoreContext } from "./hooks";
import { panelFixture } from "./__fixtures__/store";
import CompareFolio, { CompareHost } from "./CompareFolio";
import { CompareAction, compareQueue } from "./panel-actions/CompareAction";
import { compareTray } from "./panel-actions/compare-state";

const fixtures: ReturnType<typeof panelFixture>[] = [];
afterEach(() => { cleanup(); compareTray.reset(); for (const f of fixtures.splice(0)) f.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("offers Compare on a coin or a chain folio, queues it for the lazy folio host and holds it in ?cmp=", () => {
  const f = panelFixture(); fixtures.push(f);
  f.store.select({ kind: "boat", id: "usdc-circle" }, { fly: false });
  const ui = render(<StoreContext.Provider value={f.store}><CompareAction /></StoreContext.Provider>);
  const signal = vi.fn();
  addEventListener("pharosville:compare", signal);
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  expect(signal).toHaveBeenCalledOnce();
  expect(compareQueue).toEqual([{ kind: "ship", id: "usdc-circle" }]);
  ui.rerender(<StoreContext.Provider value={f.store}><CompareAction /><CompareHost /></StoreContext.Provider>);
  expect(compareQueue).toEqual([]);
  expect(compareTray.get()).toMatchObject({ open: true, subjects: [{ kind: "ship", id: "usdc-circle" }] });
  expect(new URLSearchParams(location.search).get("cmp")).toBe("ship.usdc-circle");
  expect(screen.getByRole("region", { name: "Comparison folio" })).toBeTruthy();
  act(() => f.store.select({ kind: "harbour", id: "Ethereum" }, { fly: false }));
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  expect(compareTray.get().subjects).toEqual([{ kind: "ship", id: "usdc-circle" }, { kind: "chain", id: "ethereum" }]);
  act(() => f.store.select({ kind: "landmark", id: "pharos" }, { fly: false }));
  expect(screen.queryByRole("button", { name: "Compare" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close folio" }));
  expect(screen.queryByRole("region", { name: "Comparison folio" })).toBeNull();
  expect(location.search).not.toContain("cmp=");
  removeEventListener("pharosville:compare", signal);
});

it("opens a shared ?cmp= link once the host mounts", () => {
  const f = panelFixture(); fixtures.push(f);
  history.replaceState(null, "", "/?cmp=usdc-circle,chain.ethereum");
  render(<StoreContext.Provider value={f.store}><CompareHost /></StoreContext.Provider>);
  expect(within(screen.getByRole("region", { name: "Comparison folio" })).getAllByRole("columnheader")).toHaveLength(3);
});

it("renders the aligned table, names what is missing, and copies or falls back to a selectable Markdown citation", async () => {
  const f = panelFixture(); fixtures.push(f);
  f.model.truth.stress.state = "stale";
  render(<StoreContext.Provider value={f.store}><CompareFolio subjects={[{ kind: "ship", id: "usdc-circle" }, { kind: "chain", id: "ethereum" }, { kind: "ship", id: "ghost" }]} /></StoreContext.Provider>);
  const region = screen.getByRole("region", { name: "Comparison folio" });
  expect(document.activeElement).toBe(within(region).getByRole("heading", { name: "Comparison folio" }));
  const rows = within(region).getAllByRole("row").map((r) => r.querySelector("th")?.textContent);
  expect(rows).toEqual(["Reading", "Supply (USD)", "7 d supply change", "Peg deviation", "DEWS band", "Safety grade", "Chain spread · HHI", "Source freshness"]);
  expect(within(region).getByText("Calm 10 (stale reading)")).toBeTruthy();
  expect(within(region).getAllByText("Not found in the current register.")).toHaveLength(7);
  expect(within(region).getAllByText("Does not apply to a chain.")).toHaveLength(2);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await act(async () => { fireEvent.click(within(region).getByRole("button", { name: "Copy Markdown" })); });
  expect(writeText.mock.calls[0][0]).toContain("| Reading | USDC | Ethereum | ghost |");
  expect(within(region).getByRole("status").textContent).toBe("Markdown citation copied.");
  vi.stubGlobal("navigator", {});
  await act(async () => { fireEvent.click(within(region).getByRole("button", { name: "Copy Markdown" })); });
  expect((within(region).getByRole("textbox") as HTMLTextAreaElement).value).toContain("Sources:");
  const create = vi.fn(() => "blob:csv"), revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL { static createObjectURL = create; static revokeObjectURL = revoke; });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  fireEvent.click(within(region).getByRole("button", { name: "Download CSV" }));
  expect(click).toHaveBeenCalledOnce();
  expect(within(region).getByRole("status").textContent).toMatch(/^CSV saved as pharosville-compare-\d{8}T\d{6}Z\.csv\.$/);
  fireEvent.click(within(region).getByRole("button", { name: "Remove Ethereum from the comparison" }));
});

it("deduplicates resolved identities, moves focus on removal and syncs Back without rewriting history", () => {
  const f = panelFixture(); fixtures.push(f);
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  history.replaceState(null, "", "/?cmp=usdc-circle,ship.usdc-circle,chain.ethereum");
  render(<StoreContext.Provider value={f.store}><CompareHost /></StoreContext.Provider>);
  const remove = screen.getByRole("button", { name: "Remove USDC from the comparison" });
  remove.focus(); fireEvent.click(remove);
  expect(screen.queryByText("USDC")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove Ethereum from the comparison" }));
  history.replaceState(null, "", "/");
  const replace = vi.spyOn(history, "replaceState");
  act(() => { dispatchEvent(new PopStateEvent("popstate")); });
  expect(replace).not.toHaveBeenCalled();
  expect(screen.queryByRole("region")).toBeNull();
  expect(document.activeElement).toBe(opener);
  opener.remove();
});
