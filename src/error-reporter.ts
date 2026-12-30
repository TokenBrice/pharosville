import { PHAROSVILLE_LATEST_VERSION } from "./content/pharosville-version";
import { projectDiagnostic, type ErrorCategory } from "./error-diagnostic";
export type { ErrorCategory } from "./error-diagnostic";

const MAX_REPORTS_PER_SESSION = 5;
const HISTORY_KEY = "pharosville:error-history";
const HISTORY_TTL_MS = 24 * 60 * 60 * 1_000;
type HistoryEntry = NonNullable<ReturnType<typeof projectDiagnostic>>;
let admitted = 0;
let installed = false;
let running = false;
let nextDelivery = 0;
const reportedKeys = new Set<string>();
const MAX_ATTEMPTS = 3;
/** A server-sent Retry-After never waits longer; an unbounded one overflows setTimeout's 32 bits and fires at once. */
const MAX_RETRY_AFTER_MS = 3_600_000;
/** Unsent reports; the head leaves only once it is delivered, refused or out of attempts. */
const queue: Array<{ entry: HistoryEntry; attempts: number }> = [];
/** A hidden page holds its queue until it is shown again; only pagehide drops it. */
let paused = false;
/** Ends the wait between deliveries. It never reaches a POST already sent: `keepalive` lets that one outlive the page. */
let halt = new AbortController();

export function readClientErrorHistory(): HistoryEntry[] {
  try {
    const stored = localStorage.getItem(HISTORY_KEY);
    if (stored === null) return [];
    const parsed: unknown = JSON.parse(stored);
    const history = Array.isArray(parsed) ? parsed.flatMap((entry: Record<string, unknown>) => {
      // Purge the legacy free-text schema rather than retaining sensitive old entries.
      if (!entry || typeof entry !== "object" || !("code" in entry) || typeof entry.ts !== "number" || entry.ts > Date.now() || Date.now() - entry.ts >= HISTORY_TTL_MS) return [];
      const projected = projectDiagnostic(entry);
      return projected ? [projected] : [];
    }).slice(-10) : [];
    const pruned = JSON.stringify(history);
    if (pruned !== stored) localStorage.setItem(HISTORY_KEY, pruned);
    return history;
  } catch {
    try { localStorage.removeItem(HISTORY_KEY); } catch { /* storage policy */ }
    return [];
  }
}

function wait(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, Math.max(0, delay));
    signal.addEventListener("abort", done, { once: true });
  });
}

async function deliver(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (queue.length && !paused) {
      const report = queue[0]!;
      await wait(nextDelivery - Date.now(), halt.signal);
      // Paused, dropped or cut short: look at the queue again.
      if (paused || queue[0] !== report || nextDelivery > Date.now()) continue;
      const done = await send(report.entry) || ++report.attempts >= MAX_ATTEMPTS;
      if (done && queue[0] === report) queue.shift();
    }
  } finally { running = false; }
}

/** One POST; true once the server accepted it or refused it for good. */
async function send(entry: HistoryEntry): Promise<boolean> {
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(), 10_000);
  nextDelivery = Date.now() + 10_000;
  try {
    const response = await fetch("/_log", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(entry), keepalive: true, signal: request.signal,
    });
    if (response.status === 429) {
      const retry = response.headers.get("retry-after");
      const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1_000 : Date.parse(retry ?? "") - Date.now();
      if (!Number.isNaN(delay)) nextDelivery = Math.max(nextDelivery, Date.now() + Math.min(MAX_RETRY_AFTER_MS, delay));
      return false;
    }
    return response.ok || (response.status >= 400 && response.status < 500);
  } catch { return false; /* best effort; the bounded sanitized local history survives */ }
  finally {
    nextDelivery = Math.max(nextDelivery, Date.now() + 10_000);
    clearTimeout(timeout);
  }
}

function resume(): void {
  if (halt.signal.aborted) halt = new AbortController();
  void deliver();
}

export function reportClientError(category: ErrorCategory, payload: Record<string, unknown>, dedupeKey?: string): void {
  if (admitted >= MAX_REPORTS_PER_SESSION || payload.name === "AbortError" || payload.code === "cancelled") return;
  const key = dedupeKey?.slice(0, 200);
  if (key && reportedKeys.has(key)) return;
  const entry = projectDiagnostic({ ...payload, category, release: PHAROSVILLE_LATEST_VERSION, ts: Date.now() });
  if (!entry || new TextEncoder().encode(JSON.stringify(entry)).byteLength >= 4_096) return;
  admitted++;
  if (key) reportedKeys.add(key);
  const history = readClientErrorHistory();
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify([...history, entry].slice(-10))); } catch { /* storage may be unavailable */ }
  queue.push({ entry, attempts: 0 });
  if (!paused) resume();
}

export function installClientErrorReporter(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  readClientErrorHistory();
  // Faults that carry no message share one key each, so a storm of them cannot spend every report of the session.
  window.addEventListener("error", (event) => {
    // A plain Event("error") reaches this listener without the ErrorEvent fields.
    const message = String((event as Partial<ErrorEvent>).message ?? "").trim();
    const opaque = !message || (!event.filename && /^script error\.?$/i.test(message));
    reportClientError("uncaught", { filename: event.filename, stack: event.error instanceof Error ? event.error.stack : undefined }, opaque ? "opaque-script-error" : message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason: unknown = event.reason;
    // By name, not instanceof: a DOMException, or an error from another realm, is an intentional abort too.
    if (typeof reason === "object" && reason !== null && (reason as { name?: unknown }).name === "AbortError") return;
    const error = reason instanceof Error ? reason : undefined;
    reportClientError("rejection", { stack: error?.stack }, error?.message || "non-error-rejection");
  });
  document.addEventListener("visibilitychange", () => {
    paused = document.visibilityState === "hidden";
    if (paused) halt.abort(); else resume();
  });
  window.addEventListener("pagehide", () => { queue.length = 0; halt.abort(); });
}
