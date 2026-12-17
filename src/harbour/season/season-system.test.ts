import type { Services } from "../engine/services";
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineContext } from "../engine/types";
import { createWorldUniforms } from "../engine/uniforms";
import { TimeOfDay } from "../engine/time-of-day";
import { getHarbourMaterials } from "../world/materials";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { FRESH_SNOW_MELT, freshSnowMelt, SeasonSystem } from "./season-system";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("complete calendar shader signature", () => {
  it.each([[5, 15, 5, 24], [4, 1, 4, 20]])("prepares crop/stook changes in both directions (%s/%s)", async (am, ad, bm, bd) => {
    vi.useFakeTimers(); vi.stubGlobal("location", { search: "", hash: "" });
    const a = new Date(2026, am, ad, 12), b = new Date(2026, bm, bd, 12);
    vi.setSystemTime(a);
    const prepareSeason = vi.fn(async (scope: () => () => void, commit: () => void) => {
      const live = mats.kitKey(), restore = scope();
      expect(mats.kitKey()).not.toBe(live); restore();
      expect(mats.kitKey()).toBe(live); commit();
    });
    const ctx = { uniforms: createWorldUniforms(), scene: new THREE.Scene(), services: new Map([ ["preparation", { prepareSeason }] ]) as unknown as Services, timeOfDay: new TimeOfDay(), renderer: { shadowMap: {} } } as unknown as EngineContext;
    const mats = getHarbourMaterials(ctx), system = new SeasonSystem();
    system.init(ctx);
    const material = mats.kit(), version = material.version;
    const initial = mats.kitKey(), bare = mats.featureIdentity().bare;
    for (const [index, date] of [b, a].entries()) {
      system.update({ elapsed: 0, delta: 61, nowMs: date.getTime() }, ctx);
      await Promise.resolve();
      expect(mats.featureIdentity().bare).toBe(bare);
      expect(prepareSeason).toHaveBeenCalledTimes(index + 1);
      expect(material.version).toBe(version + index + 1);
    }
    expect(mats.kitKey()).toBe(initial);
    system.update({ elapsed: 1, delta: 1, nowMs: a.getTime() }, ctx);
    expect(prepareSeason).toHaveBeenCalledTimes(2);
    system.dispose(ctx); mats.dispose();
  });
});

describe("P2-05 yukigesho snow cover", () => {
  const ctxWith = (weather?: { band: string }) => ({
    uniforms: createWorldUniforms(), scene: new THREE.Scene(),
    services: new Map<string, unknown>(weather ? [["weather", weather]] : []) as unknown as Services,
    timeOfDay: new TimeOfDay(), renderer: { shadowMap: {} },
  }) as unknown as EngineContext;

  it("melts fresh snow slowly through a winter storm and at 1/200 s once it has passed", () => {
    expect(FRESH_SNOW_MELT.postStorm).toBeCloseTo(1 / 200, 12);
    expect(freshSnowMelt(1, "ALERT", 0)).toBe(FRESH_SNOW_MELT.winterStorm);
    expect(freshSnowMelt(1, "WARNING", 0)).toBe(FRESH_SNOW_MELT.winterStorm);
    expect(freshSnowMelt(1, "CALM", 0.4)).toBe(FRESH_SNOW_MELT.winterStorm);   // still snowing
    expect(freshSnowMelt(1, "WATCH", 0)).toBe(FRESH_SNOW_MELT.postStorm);
    expect(freshSnowMelt(1, undefined, 0)).toBe(FRESH_SNOW_MELT.postStorm);
    expect(freshSnowMelt(0.2, "ALERT", 0)).toBe(FRESH_SNOW_MELT.postStorm);    // no winter: never lingers
  });

  it("seeds ?season=winter&dews=ALERT over half a mantle and drives woodblockGlobals.uSnowCover live; dispose clears it", () => {
    vi.stubGlobal("location", { search: "?season=winter&dews=ALERT", hash: "" });
    const ctx = ctxWith({ band: "ALERT" }), mats = getHarbourMaterials(ctx), system = new SeasonSystem();
    system.init(ctx);
    const svc = ctx.services.get("season") as { snowCover: number };
    expect(svc.snowCover).toBeGreaterThan(0.5);
    expect(woodblockGlobals.uSnowCover.value).toBe(svc.snowCover);
    expect(ctx.uniforms.uSnowCover.value).toBe(svc.snowCover);
    system.update({ elapsed: 0, delta: 1 / 60, nowMs: Date.now() }, ctx);
    expect(woodblockGlobals.uSnowCover.value).toBeGreaterThan(0.5);
    expect(woodblockGlobals.uSnowCover.value).toBe(svc.snowCover);
    system.dispose(ctx); mats.dispose();
    expect(woodblockGlobals.uSnowCover.value).toBe(0);
  });

  it("lets a storm's fresh snow fall back to the calendar base within minutes once the band recovers", () => {
    vi.stubGlobal("location", { search: "?season=winter", hash: "" });
    const weather = { band: "ALERT" }, ctx = ctxWith(weather), mats = getHarbourMaterials(ctx), system = new SeasonSystem();
    system.init(ctx);
    const svc = ctx.services.get("season") as { snowCover: number }, base = svc.snowCover;
    ctx.uniforms.uPrecip.value.y = 1;
    for (let i = 0; i < 300; i++) system.update({ elapsed: i, delta: 1, nowMs: Date.now() }, ctx);
    const stormPeak = svc.snowCover;
    expect(stormPeak).toBeGreaterThan(base + 0.05);
    ctx.uniforms.uPrecip.value.y = 0;
    weather.band = "CALM";
    for (let i = 0; i < 600; i++) system.update({ elapsed: 300 + i, delta: 1, nowMs: Date.now() }, ctx);
    expect(svc.snowCover).toBeLessThan(base + 0.02);
    expect(svc.snowCover).toBeGreaterThanOrEqual(base - 1e-6);   // the calendar's own mantle never melts
    system.dispose(ctx); mats.dispose();
  });
});
