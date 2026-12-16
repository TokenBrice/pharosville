// @vitest-environment jsdom
import { Profiler } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreContext } from "./hooks";
import { SidePanel } from "./Panel";
import { HoverTag } from "./HoverTag";
import { panelFixture } from "./__fixtures__/store";

vi.mock("./hooks", async (original) => ({
  ...await original<typeof import("./hooks")>(),
  usePresence: (open: boolean) => [open, open],
}));

let f: ReturnType<typeof panelFixture>;
beforeEach(() => { f = panelFixture(); });
afterEach(() => { cleanup(); f.dispose(); });

describe("narrow overlay subscriptions", () => {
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
