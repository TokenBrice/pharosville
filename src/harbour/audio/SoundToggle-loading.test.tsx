// @vitest-environment jsdom
/**
 * The lazy SoundPopover's loading and import-failure paths. Each test resets the module registry and imports a
 * fresh SoundToggle against a SoundPopover mock it controls, so no other test can have resolved (or rejected) the
 * shared lazy popover first: the suite passes in any order.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SoundSnapshot } from "./controller";

const harness = vi.hoisted(() => ({
  store: {
    motion: { reduced: false, still: false, subscribe: () => () => undefined, setStill: () => undefined },
    ctx: {},
    subscribe: () => () => undefined,
    getSnapshot: () => ({ hover: null, selected: null, ledgerOpen: false, searchOpen: false, model: null }),
  },
  ctl: {
    playing: false,
    snapshot: { mode: "off", status: "off", volume: 10, balance: "balanced", output: "speakers", soften: false, musicCues: false } as SoundSnapshot,
    subscribe: () => () => undefined,
    retry: () => undefined, toggle: () => undefined, setMode: () => undefined, cue: () => undefined, hover: () => undefined, selectShip: () => undefined,
  },
}));
vi.mock("../ui/hooks", () => ({ useStore: () => harness.store }));
vi.mock("./controller", () => ({ getSoundController: () => harness.ctl }));
vi.mock("../../error-reporter", () => ({ reportClientError: vi.fn() }));

/** A stand-in popover: proves which import attempt rendered. */
const FakePopover = () => <div id="hb-sound-popover" role="dialog" aria-label="Sound"><p>Sound mode</p></div>;

let quiet: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.resetModules();
  quiet = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.doUnmock("./SoundPopover");
  vi.resetModules();
  quiet.mockRestore();
});

/** Mock SoundPopover with `load` (called once per import attempt), then import a fresh SoundToggle. */
async function freshToggle(load: (attempt: number) => Promise<{ default: typeof FakePopover }>) {
  let attempt = 0;
  vi.doMock("./SoundPopover", () => load(++attempt));
  const { SoundToggle } = await import("./SoundToggle");
  return { SoundToggle, attempts: () => attempt };
}

it("closes the Suspense loading shell on Escape without bubbling to a parent handler", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const { SoundToggle } = await freshToggle(async () => { await pending; return { default: FakePopover }; });
  const parentKeyDown = vi.fn();
  render(<div onKeyDown={parentKeyDown}><SoundToggle /></div>);
  const caret = screen.getByLabelText("Sound options");
  fireEvent.click(caret);
  const note = screen.getByText("Loading…");
  const shell = note.closest<HTMLElement>("#hb-sound-popover")!;
  expect(shell.getAttribute("role")).toBe("dialog");
  expect(shell.getAttribute("tabindex")).toBe("-1");
  shell.focus();
  expect(document.activeElement).toBe(shell);
  fireEvent.keyDown(shell, { key: "Escape" });
  expect(document.querySelector('[role="dialog"][aria-label="Sound"]')).toBeNull();
  expect(document.activeElement).toBe(caret);
  expect(parentKeyDown).not.toHaveBeenCalled();
  // the import was still pending throughout; let it settle inside act
  await act(async () => { release(); await pending; });
});

it("loads again on a new mount after a failed import was dismissed without Retry", async () => {
  const { SoundToggle, attempts } = await freshToggle(async (n) => {
    if (n === 1) throw new Error("chunk load failed");
    return { default: FakePopover };
  });
  const first = render(<SoundToggle />);
  fireEvent.click(screen.getByLabelText("Sound options"));
  await screen.findByText("Sound options could not load.");
  first.unmount();
  render(<SoundToggle />);
  fireEvent.click(screen.getByLabelText("Sound options"));
  expect(await screen.findByText("Sound mode")).toBeTruthy();
  expect(attempts()).toBe(2);
});

it("loads again on an explicit Retry after a failed import", async () => {
  const { SoundToggle, attempts } = await freshToggle(async (n) => {
    if (n === 1) throw new Error("chunk load failed");
    return { default: FakePopover };
  });
  render(<SoundToggle />);
  fireEvent.click(screen.getByLabelText("Sound options"));
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Sound mode")).toBeTruthy();
  expect(attempts()).toBe(2);
});
