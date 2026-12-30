/** Same-origin API replay only; preserves recorded status, source ages and bodies. */
export function replaySnapshot(snapshot) {
  // Serialized by Playwright. Keep the capture clock advancing while applying sparse scenario updates.
  const steps = snapshot.steps ?? [{ atMs: 0, responses: snapshot.responses }];
  if (!Array.isArray(steps) || steps[0]?.atMs !== 0 || steps.length > 128 || steps.some((step, i) =>
    !step.responses || !Number.isFinite(step.atMs) || step.atMs > 86_400_000 || (i && step.atMs <= steps[i - 1].atMs))) {
    throw new Error("Invalid API snapshot steps");
  }
  const start = steps.length > 1 ? performance.now() : 0;
  const fetchReal = window.fetch.bind(window);
  window.fetch = async (input, options) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return fetchReal(input, options);
    const elapsed = steps.length > 1 ? Math.floor(performance.now() - start) : 0;
    let row;
    for (const step of steps) {
      if (step.atMs > elapsed) break;
      row = step.responses[url.pathname + url.search] ?? step.responses[url.pathname] ?? row;
    }
    if (!row) throw new Error(`API snapshot missing ${url.pathname}${url.search}`);
    const signal = options?.signal ?? input.signal;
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
  };
}

/** Anchor simulation wall time and RNG while keeping rAF/performance timestamps real for frame/load timing. */
export function pinCaptureClock({ epoch, seed = 20261019 }) {
  let state = seed >>> 0;
  Math.random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
  const NativeDate = Date, start = performance.now();
  const now = () => epoch + Math.floor(performance.now() - start);
  function PinnedDate(...args) {
    if (!new.target) return new NativeDate(now()).toString();
    return Reflect.construct(NativeDate, args.length ? args : [now()], new.target);
  }
  PinnedDate.prototype = NativeDate.prototype;
  Object.setPrototypeOf(PinnedDate, NativeDate);
  PinnedDate.now = now;
  window.Date = PinnedDate;
}
