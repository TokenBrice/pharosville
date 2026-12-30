/**
 * Self-contained for Playwright serialization. Captures follow elapsed time, scenarios
 * advance explicitly. Only the browser installation intercepts same-origin API calls.
 */
export function replaySnapshot(snapshot, { manual = false, install = true } = {}) {
  const steps = snapshot.steps ?? [{ atMs: 0, responses: snapshot.responses ?? (manual ? {} : undefined) }];
  if (manual) {
    if (!Number.isFinite(snapshot.epoch) || !steps.length || steps.length > 128 || steps[0].atMs !== 0) throw new Error("Invalid scenario epoch/steps");
    let previous = -1;
    for (const step of steps) {
      if (!Number.isFinite(step.atMs) || step.atMs <= previous || step.atMs > 86_400_000) throw new Error("Scenario steps must increase within one day");
      previous = step.atMs;
      for (const [path, row] of Object.entries(step.responses)) {
        if (!path.startsWith("/api/") || path.includes("#") || !row || (row.delayMs !== undefined && (!Number.isFinite(row.delayMs) || row.delayMs < 0 || row.delayMs > 5_000)) || (row.status !== undefined && (!Number.isInteger(row.status) || row.status < 200 || row.status > 599))) throw new Error("Invalid scenario response");
      }
    }
  } else if (!Array.isArray(steps) || steps[0]?.atMs !== 0 || steps.length > 128 || steps.some((step, i) =>
    !step.responses || !Number.isFinite(step.atMs) || step.atMs > 86_400_000 || (i && step.atMs <= steps[i - 1].atMs))) {
    throw new Error("Invalid API snapshot steps");
  }

  let atMs = 0;
  const timed = !manual && steps.length > 1;
  const start = timed ? performance.now() : 0;
  const resolveUrl = (input, base) => new URL(typeof input === "string" || input instanceof URL ? input : input.url, base);
  const realFetch = install ? window.fetch.bind(window) : null;
  const isLocalApi = (url) => url.origin === location.origin && url.pathname.startsWith("/api/");
  const replay = {
    now: () => snapshot.epoch + atMs,
    advanceTo(ms) {
      if (!Number.isFinite(ms) || ms < atMs || ms > 86_400_000) throw new Error("Scenario clock must advance within one day");
      atMs = ms;
      return snapshot.epoch + atMs;
    },
    async fetch(input, init) {
      const url = resolveUrl(input, manual ? "https://scenario.invalid" : location.href);
      if (!manual && !isLocalApi(url)) return realFetch(input, init);
      const elapsed = timed ? Math.floor(performance.now() - start) : atMs;
      let row;
      for (const step of steps) {
        if (step.atMs > elapsed) break;
        row = step.responses[url.pathname + url.search] ?? step.responses[url.pathname] ?? row;
      }
      if (!row) throw new Error(`${manual ? "Scenario" : "API snapshot"} missing ${url.pathname}${url.search}`);
      const signal = init?.signal ?? (manual && !(input instanceof Request) ? undefined : input.signal);
      if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      if (row.delayMs) await new Promise((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(new DOMException("Cancelled", "AbortError")); };
        const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, row.delayMs);
        signal?.addEventListener("abort", abort, { once: true });
      });
      if (row.failure) throw new TypeError("Scenario transport failure");
      const headers = new Headers(row.headers);
      headers.delete("content-encoding"); headers.delete("content-length");
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
      const status = row.status ?? 200;
      return new Response([204, 205, 304].includes(status) ? null : typeof row.body === "string" ? row.body : JSON.stringify(row.body), { status, headers });
    },
  };
  if (install) {
    // A manual replay is also callable directly in Node, independently of the page origin.
    window.fetch = manual
      ? (input, init) => isLocalApi(resolveUrl(input, location.href)) ? replay.fetch(input, init) : realFetch(input, init)
      : replay.fetch;
  }
  if (manual) return replay;
}

export function createReplay(scenario) {
  return replaySnapshot(scenario, { manual: true, install: false });
}

/** Also serialized. Leave performance/rAF real and optionally supply a manually advanced clock. */
export function pinCaptureClock({ epoch, seed = 20261019, now, random = true }) {
  if (random) {
    let state = seed >>> 0;
    Math.random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
  }
  if (!now) {
    const start = performance.now();
    now = () => epoch + Math.floor(performance.now() - start);
  }
  const NativeDate = Date;
  function PinnedDate(...args) {
    if (!new.target) return new NativeDate(now()).toString();
    return Reflect.construct(NativeDate, args.length ? args : [now()], new.target);
  }
  PinnedDate.prototype = NativeDate.prototype;
  Object.setPrototypeOf(PinnedDate, NativeDate);
  PinnedDate.now = now;
  window.Date = PinnedDate;
}

export function replayInitScript(scenario) {
  createReplay(scenario);
  return `window.__scenario = (${replaySnapshot.toString()})(${JSON.stringify(scenario)}, { manual: true });
(${pinCaptureClock.toString()})({ now: window.__scenario.now, random: false });`;
}
