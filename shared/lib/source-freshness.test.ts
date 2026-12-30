import { describe, expect, it } from "vitest";
import type { ApiMeta } from "../types/api-meta";
import { sourceFreshness } from "./source-freshness";

const NOW = 1_800_000_000;
const STALE = '110 - "Response is stale"';
const meta = (change: Partial<ApiMeta> = {}): ApiMeta => ({ updatedAt: NOW - 5, ageSeconds: 5, status: "fresh", ...change });
const read = (value: ApiMeta | null, headers: HeadersInit = {}) => sourceFreshness(value, new Headers(headers), 900, NOW * 1000);

describe("sourceFreshness", () => {
  it.each([{ Warning: '214 - "Transformation applied"' }, { Warning: "" }, {}] as HeadersInit[])("sees a stale metadata warning behind headers %j", (headers) => {
    const result = read(meta({ warning: STALE }), headers);
    expect(result).toMatchObject({ staleFallback: true, degradedTransport: true, meta: { status: "stale", warning: STALE } });
  });

  it("sees a stale header warning in front of a benign metadata one", () => {
    expect(read(meta({ warning: '299 - "note"' }), { Warning: STALE })).toMatchObject({ staleFallback: true, meta: { status: "stale", warning: STALE } });
  });

  it("reads 110 as a code, not as quoted text", () => {
    expect(read(meta(), { Warning: '199 - "updated, 110 observations"' })).toMatchObject({ staleFallback: false, degradedTransport: false, meta: { status: "fresh" } });
  });

  it("distrusts a skewed publication time without losing the producer's own demotion", () => {
    const skewed = meta({ updatedAt: NOW + 1, ageSeconds: 0 });
    expect(read(skewed).meta).toBeNull();
    expect(read({ ...skewed, status: "stale" }, { "X-Data-Age": "0" })).toMatchObject({ staleFallback: false, meta: { status: "stale", updatedAt: NOW } });
    expect(read({ ...skewed, status: "degraded" }, { "X-Data-Age": "0" })).toMatchObject({ degradedTransport: true, meta: { status: "degraded" } });
    expect(read({ ...skewed, status: "stale", warning: STALE }, { "X-Data-Age": "0" })).toMatchObject({ staleFallback: true, meta: { status: "stale", warning: STALE } });
    expect(read({ ...skewed, warning: STALE })).toMatchObject({ meta: null, staleFallback: true, degradedTransport: true });
    expect(read({ ...skewed, status: "stale" })).toMatchObject({ meta: null, staleFallback: false, degradedTransport: true });
  });

  it("dates a reading by the oldest evidence and never by Age alone", () => {
    expect(read(meta(), { "X-Data-Age": "60", Age: "40" }).meta).toMatchObject({ ageSeconds: 100, updatedAt: NOW - 100 });
    expect(read(null, { Age: "40" }).meta).toBeNull();
  });
});
