/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectDiagnostic } from "./error-diagnostic";

async function loadReporter() { vi.resetModules(); return import("./error-reporter"); }
describe("bounded diagnostic queue", () => {
  const fetchMock = vi.fn();
  const bodies = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body as string) as Record<string, unknown>);
  beforeEach(() => {
    vi.useFakeTimers(); localStorage.clear(); fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("serializes nearby failures across the server throttle", async () => {
    const { reportClientError } = await loadReporter();
    reportClientError("render", { code: "context-loss", message: "secret" }, "first");
    reportClientError("render", { code: "frame-failure" }, "second");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(bodies().map((body) => body.code)).toEqual(["context-loss", "frame-failure"]);
    expect(bodies()[0]).not.toHaveProperty("message");
  });

  it("spaces successful deliveries from completion even when the first request is slow", async () => {
    const { reportClientError } = await loadReporter();
    let finish: (response: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    reportClientError("render", {}); reportClientError("network", {});
    await vi.advanceTimersByTimeAsync(9_000);
    finish(new Response(null, { status: 204 })); await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(9_999); expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("bounds admission and deduplication before 10,000 unique faults", async () => {
    const { reportClientError, readClientErrorHistory } = await loadReporter();
    reportClientError("render", {}, "same");
    reportClientError("network", {}, "same");
    const added = vi.spyOn(Set.prototype, "add");
    for (let i = 0; i < 10_000; i++) reportClientError("network", {}, `qa-dedupe:${i}`);
    expect(added.mock.calls.filter(([key]) => typeof key === "string" && key.startsWith("qa-dedupe:")).length).toBe(4);
    added.mockRestore();
    await vi.runAllTimersAsync();
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(readClientErrorHistory()).toHaveLength(5);
  });

  it("honors Retry-After and stops permanent 4xx", async () => {
    const { reportClientError } = await loadReporter();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": "20" } }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
    reportClientError("render", {});
    await vi.advanceTimersByTimeAsync(19_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.runAllTimersAsync();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("caps transient attempts at three", async () => {
    const { reportClientError } = await loadReporter();
    fetchMock.mockRejectedValue(new TypeError("offline"));
    reportClientError("network", {});
    await vi.runAllTimersAsync();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("purges expired, future, corrupt and legacy local history", async () => {
    const { readClientErrorHistory } = await loadReporter();
    const fresh = { category: "render", code: "context-loss", ts: Date.now(), release: "v1.4.1" };
    localStorage.setItem("pharosville:error-history", JSON.stringify([
      { category: "render", message: "legacy secret", ts: Date.now() },
      { ...fresh, ts: Date.now() - 86_400_000 }, { ...fresh, ts: Date.now() + 1 },
      ...Array.from({ length: 12 }, () => fresh),
    ]));
    expect(readClientErrorHistory()).toHaveLength(10);
    expect(localStorage.getItem("pharosville:error-history")).not.toContain("secret");
  });

  it("cancels queued delivery on pagehide and ignores intentional cancellation", async () => {
    const { reportClientError, installClientErrorReporter } = await loadReporter();
    installClientErrorReporter();
    reportClientError("render", { code: "cancelled" });
    reportClientError("render", {});
    reportClientError("network", {});
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("pagehide"));
    await vi.runAllTimersAsync();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  const visibility = (state: DocumentVisibilityState) => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    document.dispatchEvent(new Event("visibilitychange"));
  };

  it.each(["pagehide", "hidden"])("lets a POST already in flight finish on %s", async (how) => {
    const { reportClientError, installClientErrorReporter } = await loadReporter();
    installClientErrorReporter();
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    reportClientError("render", { code: "boot-failure" });
    await vi.advanceTimersByTimeAsync(0);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.keepalive).toBe(true);
    if (how === "hidden") visibility("hidden"); else window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(init.signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000); // its own time limit still applies
    expect(init.signal!.aborted).toBe(true);
    visibility("visible");
  });

  it("holds unsent reports while the page is hidden and sends them when it is shown again (OD-13)", async () => {
    const { reportClientError, installClientErrorReporter } = await loadReporter();
    installClientErrorReporter();
    reportClientError("render", { code: "context-loss" });
    reportClientError("render", { code: "boot-failure" });
    await vi.advanceTimersByTimeAsync(0);
    visibility("hidden");
    reportClientError("network", { code: "asset-load" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    visibility("visible");
    await vi.runAllTimersAsync();
    expect(bodies().map((body) => body.code)).toEqual(["context-loss", "boot-failure", "asset-load"]);
  });

  it("keeps the throttle through a quick tab switch, and drops the held queue on pagehide", async () => {
    const { reportClientError, installClientErrorReporter } = await loadReporter();
    installClientErrorReporter();
    reportClientError("render", {}); reportClientError("network", {});
    await vi.advanceTimersByTimeAsync(1_000);
    visibility("hidden"); visibility("visible");
    await vi.advanceTimersByTimeAsync(8_999); expect(fetchMock).toHaveBeenCalledTimes(1);
    visibility("hidden"); window.dispatchEvent(new Event("pagehide")); visibility("visible");
    await vi.runAllTimersAsync(); expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("caps an oversized Retry-After instead of overflowing the timer into a retry storm", async () => {
    const { reportClientError } = await loadReporter();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": "999999999" } }));
    reportClientError("render", {});
    await vi.advanceTimersByTimeAsync(3_599_999); expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("spends one report on anonymous faults, ignores foreign aborts and leaves room for a boot failure", async () => {
    const listeners = new Map<string, (event: unknown) => void>();
    vi.spyOn(window, "addEventListener").mockImplementation((type, listener) => { listeners.set(type, listener as (event: unknown) => void); });
    const { reportClientError, installClientErrorReporter } = await loadReporter();
    installClientErrorReporter();
    vi.mocked(window.addEventListener).mockRestore();
    expect(() => listeners.get("error")!(new Event("error"))).not.toThrow();
    for (let i = 0; i < 5; i++) {
      listeners.get("error")!({ message: "Script error.", filename: "" });
      listeners.get("unhandledrejection")!({ reason: `text ${i}` });
      listeners.get("unhandledrejection")!({ reason: new DOMException("stop", "AbortError") });
    }
    reportClientError("render", { code: "boot-failure" });
    await vi.runAllTimersAsync();
    expect(bodies().map((body) => body.code)).toEqual(["uncaught", "rejection", "boot-failure"]);
  });

  it("writes no local history on a clean boot", async () => {
    const write = vi.spyOn(Storage.prototype, "setItem");
    const { installClientErrorReporter, readClientErrorHistory } = await loadReporter();
    installClientErrorReporter();
    expect(readClientErrorHistory()).toEqual([]);
    expect(write).not.toHaveBeenCalled();
  });
});

it("projects bounded UTF-8 diagnostics with only sanitized source locations", () => {
  const entry = projectDiagnostic({ category: "render", code: "shader-link", release: "v1.5.0", message: "秘密".repeat(10_000), reason: "secret", ua: "secret", url: "https://example.com/?secret", filename: "not a URL?secret", stack: "Error: secret\n at name (https://example.com/assets/main.js?token=secret#hash:12:4)" });
  expect(entry).toMatchObject({ code: "shader-link", stack: "https://example.com/assets/main.js" });
  expect(JSON.stringify(entry)).not.toMatch(/secret|秘密/);
  expect(new TextEncoder().encode(JSON.stringify(entry)).byteLength).toBeLessThan(4_096);
  expect(projectDiagnostic({ category: "invented" })).toBeNull();
  expect(projectDiagnostic({ category: "render", kind: "toString" })?.code).toBe("unknown");
});
