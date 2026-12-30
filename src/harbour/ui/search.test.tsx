// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { StoreContext } from "./hooks";
import { Search } from "./Search";
import { accessFixture } from "./access-test-support";
import { parseSearch } from "./search";

let fixture: ReturnType<typeof accessFixture>;
afterEach(() => { cleanup(); fixture?.dispose(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function setup() {
  fixture = accessFixture();
  fixture.model = { ...fixture.model, boats: fixture.model.boats.map((boat) => ({ ...boat, symbol: "ACCESS", name: "Access test coin" })) };
  fixture.store.set({ searchOpen: true, model: fixture.model });
  const close = vi.fn(), select = vi.spyOn(fixture.store, "select").mockImplementation(() => {});
  render(<StoreContext.Provider value={fixture.store}><Search onClose={close} /></StoreContext.Provider>);
  return { input: screen.getByRole("combobox"), close, select };
}
it("keeps empty arrows valid, clamps replaced results, and selects on click or Enter only", () => {
  const { input, select } = setup();
  // an empty field browses the archipelago's destinations; a query that finds nothing leaves the arrows inert
  expect(screen.getByRole("status").textContent).toMatch(/^\d+ archipelago destinations\.$/);
  expect(screen.getByRole("listbox").getAttribute("aria-label")).toMatch(/destinations/i);
  fireEvent.change(input, { target: { value: "zzzzqx" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(input.hasAttribute("aria-activedescendant")).toBe(false);
  expect(screen.getByRole("status").textContent).toBe("No matches.");
  fireEvent.change(input, { target: { value: "access" } });
  expect(screen.getByRole("status").textContent).toBe("1 matches.");
  const option = screen.getByRole("option");
  fireEvent.mouseDown(option); fireEvent.mouseUp(document.body);
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(option); expect(select).toHaveBeenCalledOnce();
  fireEvent.keyDown(input, { key: "ArrowDown" }); fireEvent.keyDown(input, { key: "Enter" });
  expect(select).toHaveBeenCalledTimes(2);
  act(() => fixture.store.set({ model: { ...fixture.model, boats: [] } }));
  expect(input.hasAttribute("aria-activedescendant")).toBe(false);
  fireEvent.keyDown(input, { key: "ArrowUp" }); fireEvent.keyDown(input, { key: "Enter" });
  expect(select).toHaveBeenCalledTimes(2);
});
it("offers Close and Escape, and follows visual viewport offsets without changing admission", () => {
  const viewport = Object.assign(new EventTarget(), { offsetLeft: 20, offsetTop: 120, width: 600, height: 300 });
  vi.stubGlobal("visualViewport", viewport);
  const { input, close } = setup();
  const dialog = screen.getByRole("dialog");
  expect(dialog.style.left).toBe("320px"); expect(dialog.style.top).toBe("132px"); expect(dialog.style.maxHeight).toBe("276px");
  act(() => { viewport.height = 220; viewport.dispatchEvent(new Event("resize")); });
  expect(dialog.style.maxHeight).toBe("196px");
  // a visual viewport pushed below the bottom corners clamps maxHeight at 0 rather than a negative CSS length
  act(() => { viewport.offsetTop = 900; viewport.dispatchEvent(new Event("resize")); });
  expect(dialog.style.maxHeight).not.toContain("-");
  expect(Number.parseFloat(dialog.style.maxHeight)).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "Close search" }));
  fireEvent.keyDown(input, { key: "Escape" }); expect(close).toHaveBeenCalledTimes(2);
});

it("reads structured filter tokens and leaves everything else as free text", () => {
  const coin = { activeDepeg: true, dews: "WARNING", grade: "B+", pegType: "peggedEUR", rig: "eur", chainShares: [{ chain: "Solana", usd: 5 }, { chain: "Ethereum", usd: 0 }] };
  const ok = (q: string) => parseSearch(q).test?.(coin);
  expect(parseSearch("eur grade:b").text).toBe("eur");
  expect(parseSearch("grade:z offpeg").tokens).toEqual(["offpeg"]);
  expect(parseSearch("usdc").test).toBeNull();
  expect([ok("offpeg"), ok("alert"), ok("grade:b"), ok("peg:eur"), ok("chain:sol")]).toEqual([true, true, true, true, true]);
  expect([ok("grade:a"), ok("peg:usd"), ok("chain:eth"), ok("offpeg chain:eth")]).toEqual([false, false, false, false]);
  expect(parseSearch("chain:hyperliquid-l1").test?.({ ...coin, chainShares: [{ chain: "Hyperliquid L1", usd: 1 }] })).toBe(true);
  expect(ok("peg:gold")).toBe(false);
  expect(parseSearch("peg:gold").test?.({ ...coin, pegType: "peggedGOLD", rig: "gold" })).toBe(true);
  expect(parseSearch("peg:gold").test?.({ ...coin, pegType: "peggedSILVER", rig: "gold" })).toBe(false);
  expect(parseSearch("peg:usd:extra constructor toString:foo")).toEqual({ text: "peg:usd:extra constructor tostring:foo", tokens: [], sources: [], test: null });
  expect(parseSearch("offpeg alert").sources).toEqual(["stablecoins", "pegSummary", "stress"]);
});

it("narrows the live vessels by token and scrolls the active option into view", () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  const { input } = setup();
  const offPeg = fixture.model.boats.filter((b) => b.activeDepeg).length;
  fireEvent.change(input, { target: { value: "offpeg" } });
  expect(screen.getByRole("status").textContent).toBe(offPeg ? `${Math.min(offPeg, 12)} matches for offpeg.` : "No matches for offpeg.");
  fireEvent.change(input, { target: { value: "chain:zzz" } });
  expect(screen.getByRole("status").textContent).toBe("No matches for chain:zzz.");
  fireEvent.change(input, { target: { value: "access" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

it("leaves composition to the IME and ignores clicks during the closing fade", () => {
  const { input, select, close } = setup();
  const option = screen.getAllByRole("option")[0];
  for (const key of ["Enter", "Escape", "ArrowDown"]) fireEvent.keyDown(input, { key, isComposing: true });
  expect(select).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(option.getAttribute("aria-selected")).toBe("true");
  act(() => fixture.store.set({ searchOpen: false }));
  expect(option.closest("[inert]")).toBeTruthy();
  fireEvent.click(option);
  expect(select).not.toHaveBeenCalled();
});

it("anchors to the corner on initial render at compact widths before effects run", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(max-width: 960px)", addEventListener() {}, removeEventListener() {} }));
  fixture = accessFixture();
  fixture.store.set({ searchOpen: true, model: fixture.model });
  const html = renderToStaticMarkup(<StoreContext.Provider value={fixture.store}><Search onClose={() => {}} /></StoreContext.Provider>);
  expect(html).toContain('data-anchor="corner"');
  expect(html).toContain("left:12px");
});
