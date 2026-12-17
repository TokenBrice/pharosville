import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import layout from "../data/layout.json";
import type { QualityTier } from "../engine/quality";
import type { HarbourLayout } from "../layout/types";
import { hexToHsl, inWarmHueGuard, isAlarmScarlet, WB_FINISHED_BEACON } from "../world/woodblock-palette";
import {
  createKigoDriftMaterial, fireflyBreath, kasumiAlpha, kasumiNightCap, KIGO_BUDGET, KIGO_DRIFT_FRAG, KIGO_DRIFT_VERT, KIGO_FIREFLY,
  KIGO_KIND, KIGO_MIST, KIGO_PIGMENTS, kigoCalm, kigoCounts, KigoDrift, type KigoFrame, type KigoSeason, kigoSites, type KigoTruth,
  kigoWeights,
} from "./kigo-drift";

const world = layout as unknown as HarbourLayout;
const SPRING: KigoSeason = [1, 0, 0, 0], SUMMER: KigoSeason = [0, 1, 0, 0], AUTUMN: KigoSeason = [0, 0, 1, 0], WINTER: KigoSeason = [0, 0, 0, 1];
const luma = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const frameOf = (over: Partial<KigoFrame> = {}): KigoFrame => ({
  tier: "high", calm: true, moving: true, night: 0, wind: 0.1, windTo: [1, 0], season: SPRING, fog: 0, storm: 0, atlasMix: 0,
  heightAt: () => 4, ...over,
});
const run = (k: KigoDrift, seconds: number, f: KigoFrame, each?: () => void) => {
  for (let i = 0; i < seconds * 30; i++) { k.update(1 / 30, f); each?.(); }
};
const particles = (k: KigoDrift) => k.live.petal + k.live.firefly + k.live.leaf;

describe("P3-01 kigo drift: budgets, seasons and the one kasumi owner", () => {
  it("never draws past the tier budget (64 / 32 / 0), in any season, hour or wind", () => {
    expect(KIGO_BUDGET).toEqual({ high: 64, medium: 32, low: 0 });
    for (const tier of ["high", "medium", "low"] as const) {
      for (const season of [SPRING, SUMMER, AUTUMN, WINTER, [0.5, 0.5, 0.5, 0] as KigoSeason]) {
        for (const night of [0, 0.3, 0.6, 1]) for (const wind of [0, 0.2, 0.5]) for (const cards of [0, 3]) {
          const c = kigoCounts(tier, kigoWeights(season, night, wind), cards);
          expect(c.petal + c.firefly + c.leaf + Math.min(cards, KIGO_BUDGET[tier])).toBeLessThanOrEqual(KIGO_BUDGET[tier]);
        }
        // the whole weight forced to 1 still fits
        const all = kigoCounts(tier, { petal: 1, firefly: 1, leaf: 1 }, 3);
        expect(all.petal + all.firefly + all.leaf + Math.min(3, KIGO_BUDGET[tier])).toBeLessThanOrEqual(KIGO_BUDGET[tier]);
      }
    }
    for (const tier of ["high", "medium", "low"] as QualityTier[]) {
      for (const [season, night] of [[SPRING, 0], [SUMMER, 1], [AUTUMN, 0.2]] as const) {
        const k = new KigoDrift(kigoSites(world), 5);
        run(k, 12, frameOf({ tier, season, night }), () => {
          expect(k.mesh.geometry.instanceCount).toBeLessThanOrEqual(KIGO_BUDGET[tier]);
          expect(k.live.kasumi).toBeLessThanOrEqual(KIGO_MIST.cards);
        });
        if (tier === "low") { expect(k.mesh.visible).toBe(false); expect(k.mesh.geometry.instanceCount).toBe(0); }
        else expect(particles(k)).toBeGreaterThan(0);
        k.dispose();
      }
    }
  });

  it("draws nothing for winter: no kind, no weight, no particle (its snow is DEWS precipitation)", () => {
    expect(Object.keys(KIGO_KIND).sort()).toEqual(["firefly", "kasumi", "leaf", "petal"]);
    for (const night of [0, 0.25, 0.5, 0.75, 1]) for (const wind of [0, 0.1, 0.4]) {
      expect(kigoWeights(WINTER, night, wind)).toEqual({ petal: 0, firefly: 0, leaf: 0 });
    }
    expect(kigoWeights(null, 0, 0)).toEqual({ petal: 0, firefly: 0, leaf: 0 });
    for (const night of [0, 1]) {
      const k = new KigoDrift(kigoSites(world), 9);
      run(k, 20, frameOf({ season: WINTER, night }), () => expect(particles(k)).toBe(0));
      k.dispose();
    }
  });

  it("owns at most 3 kasumi cards a frame: under the Heptastadion arch and at each waterfall foot", () => {
    const sites = kigoSites(world);
    expect(sites.mist.length).toBe(KIGO_MIST.cards);
    expect(sites.blossom.length).toBe(2);
    expect(sites.leaves.length).toBe(2);
    expect(sites.lagoon).not.toBeNull();
    // the arch card hangs under the 5.5 m frame top, the fall cards over their feet
    expect(sites.mist[0]!.y + sites.mist[0]!.hh).toBeLessThanOrEqual((world.seaLevel ?? 0) + KIGO_MIST.topM);
    world.waterfalls!.forEach((f, i) => {
      const c = sites.mist[i + 1]!;
      expect([c.x, c.z]).toEqual([f.mistOrigin[0], f.mistOrigin[2]]);
    });
    // more falls never mean more cards
    const many = { ...world, waterfalls: [...world.waterfalls!, ...world.waterfalls!, ...world.waterfalls!] };
    expect(kigoSites(many).mist.length).toBe(KIGO_MIST.cards);
    const k = new KigoDrift(kigoSites(many), 3);
    run(k, 4, frameOf({ calm: false }), () => expect(k.live.kasumi).toBeLessThanOrEqual(KIGO_MIST.cards));
    expect(k.live.kasumi).toBe(KIGO_MIST.cards);
    k.dispose();
  });
});

describe("P3-01 kigo drift: honesty (missing / stale data never reads as calm)", () => {
  const base: KigoTruth = { level: 0.4, band: "CALM", stress: "current", fog: 0, reduced: false };
  it("needs a DEWS level, the CALM band, current stress truth, no fog and motion", () => {
    expect(kigoCalm(base)).toBe(true);
    const closed: Array<Partial<KigoTruth>> = [
      { level: null }, { level: undefined }, { band: "WATCH" }, { band: "ALERT" }, { band: null },
      { stress: "stale" }, { stress: "unknown" }, { stress: "unavailable" }, { stress: null }, { stress: undefined },
      { fog: 0.01 }, { fog: 1 }, { fog: null }, { fog: undefined }, { reduced: true },
    ];
    for (const c of closed) expect(kigoCalm({ ...base, ...c }), JSON.stringify(c)).toBe(false);
  });

  it("cuts petals, hotaru and leaves at once when the gate closes; the kasumi stays (neutral air), held under reduced motion", () => {
    const k = new KigoDrift(kigoSites(world), 11);
    run(k, 10, frameOf({ season: SPRING }));
    expect(k.live.petal).toBeGreaterThan(0);
    k.update(1 / 30, frameOf({ season: SPRING, calm: false }));
    expect(particles(k)).toBe(0);
    expect(k.live.kasumi).toBe(KIGO_MIST.cards);
    // reduced motion: no drift clock, every card held where it is
    const t = k.material.uniforms.uTime!.value as number;
    const P = Float32Array.from(k.mesh.geometry.getAttribute("aP").array as Float32Array);
    run(k, 3, frameOf({ season: SPRING, calm: false, moving: false }));
    expect(k.material.uniforms.uTime!.value).toBe(t);
    expect(Array.from(k.mesh.geometry.getAttribute("aP").array as Float32Array).slice(0, 12)).toEqual(Array.from(P).slice(0, 12));
    // the kasumi thins away under fog and the storm deck, and by the Atlas
    for (const over of [{ fog: 0.3 }, { storm: 1 }, { atlasMix: KIGO_MIST.atlasOff }]) {
      k.update(1 / 30, frameOf({ calm: false, ...over }));
      expect(k.live.kasumi, JSON.stringify(over)).toBe(0);
    }
    k.dispose();
  });
});

describe("P3-01 kigo drift: Law 4 night and the One Warm-Hue", () => {
  it("caps the hotaru at 0.07 B and lets them breathe under 0.25 Hz, on summer nights and dusk only", () => {
    expect(KIGO_FIREFLY.rung).toBeLessThanOrEqual(0.07);
    expect(1 / KIGO_FIREFLY.periodS[0]).toBeLessThan(0.25);
    expect(KIGO_DRIFT_FRAG).toContain(`col = KIGO_HOTARU * (${KIGO_FIREFLY.rung} * uWbLadderRef / kLuma(KIGO_HOTARU));`);
    // the shader's own arithmetic: the hotaru's display Y at full coverage is rung × ladder, under any exposure
    const hotaru = new THREE.Color(KIGO_PIGMENTS.firefly);
    for (const ref of [0.7, WB_FINISHED_BEACON, 1, 1.5]) for (const exposure of [0.5, 1, 1.6]) {
      const out = hotaru.clone().multiplyScalar(KIGO_FIREFLY.rung * ref / luma(hotaru) / exposure);
      expect(luma(out) * exposure).toBeLessThanOrEqual(0.07 * ref + 1e-12);
    }
    // a breath rises at most once per 4.6 s, however short a period is asked for
    for (const period of [1, 4.6, 6.2]) {
      let rises = 0, was = 0;
      for (let t = 0; t < 60; t += 1 / 60) { const b = fireflyBreath(t, period, 0.3); if (was < 0.5 && b >= 0.5) rises++; was = b; }
      expect(rises, `period ${period}`).toBeLessThanOrEqual(Math.ceil(60 / KIGO_FIREFLY.periodS[0]));
    }
    expect(kigoWeights(SUMMER, 0, 0).firefly).toBe(0);
    expect(kigoWeights(SUMMER, 1, 0).firefly).toBe(1);
    expect(kigoWeights(SUMMER, 1, KIGO_FIREFLY.wind).firefly).toBe(0);
    const k = new KigoDrift(kigoSites(world), 13);
    run(k, 12, frameOf({ season: SUMMER, night: 1 }));
    expect(k.live.firefly).toBeGreaterThan(0);
    expect(k.live.firefly).toBeLessThanOrEqual(16);
    run(k, 2, frameOf({ season: SUMMER, night: 0 }));
    expect(k.live.firefly).toBe(0);
    k.dispose();
  });

  it("holds the kasumi at alpha <= 0.10 and paper <= 0.15 B at night (<= 0.24 alpha by day), fading with the Atlas", () => {
    expect(KIGO_MIST.nightAlpha).toBeLessThanOrEqual(0.1);
    expect(KIGO_MIST.dayAlpha).toBeLessThanOrEqual(0.24);
    expect(kasumiAlpha(1, 0)).toBeLessThanOrEqual(0.1 + 1e-12);
    for (let n = 0; n <= 1.0001; n += 0.02) {
      expect(kasumiAlpha(n, 0)).toBeLessThanOrEqual(KIGO_MIST.dayAlpha + 1e-12);
      expect(kasumiAlpha(n, KIGO_MIST.atlasOff)).toBe(0);
    }
    for (const ref of [0.7, WB_FINISHED_BEACON, 1]) expect(kasumiNightCap(1, ref)).toBeCloseTo(0.15 * ref, 12);
    expect(KIGO_DRIFT_FRAG).toContain(`col = uMist * min(1.0, ${KIGO_MIST.nightRung} * uWbLadderRef / max(uNight * uNight, 1e-3) / max(kLuma(uMist), 1e-4));`);
    // the live cards carry the night alpha
    const k = new KigoDrift(kigoSites(world), 17);
    k.update(1 / 30, frameOf({ calm: false, night: 1 }));
    const K = k.mesh.geometry.getAttribute("aK").array as Float32Array;
    for (let c = 0; c < k.live.kasumi; c++) {
      expect(K[c * 4]).toBe(KIGO_KIND.kasumi);
      expect(K[c * 4 + 2]).toBeLessThanOrEqual(0.1 + 1e-6);
    }
    k.dispose();
  });

  it("prints every pigment outside the One Warm-Hue guard: no neon sakura, no scarlet, no red maple", () => {
    const all = [...KIGO_PIGMENTS.petal, ...KIGO_PIGMENTS.leaf, KIGO_PIGMENTS.firefly, KIGO_PIGMENTS.mistDay, KIGO_PIGMENTS.mistDusk, KIGO_PIGMENTS.mistNight];
    for (const hex of all) {
      expect(inWarmHueGuard(hex), hex).toBe(false);
      expect(isAlarmScarlet(hex), hex).toBe(false);
    }
    // autumn is ginkgo gold and ochre (H >= 36°), never a maple red; the petals are pale almond (S <= 0.44)
    for (const hex of KIGO_PIGMENTS.leaf) expect(hexToHsl(hex).hDeg, hex).toBeGreaterThanOrEqual(36);
    for (const hex of KIGO_PIGMENTS.petal) { const { hDeg, s } = hexToHsl(hex); expect(hDeg >= 36 || s <= 0.44, hex).toBe(true); }
    // every pigment mix the shader draws (two per kind, darkened by the night light) stays outside it too
    for (const [a, b] of [KIGO_PIGMENTS.petal, KIGO_PIGMENTS.leaf]) for (let t = 0; t <= 1; t += 0.1) for (const light of [1, 0.6, 0.34]) {
      const c = new THREE.Color(a).lerp(new THREE.Color(b), t).multiplyScalar(light);
      expect(inWarmHueGuard(`#${c.getHexString()}`), `${a}→${b}@${t}×${light}`).toBe(false);
    }
    expect(KIGO_DRIFT_FRAG).toContain("col = wbScarletGuard(col * uLight);");
  });
});

describe("P3-01 kigo drift: one Pass-B program", () => {
  it("is one instanced, transparent, depth-read-only draw with no defines that keeps the scene's alpha", () => {
    const m = createKigoDriftMaterial();
    expect(m.name).toBe("hb_wb_kigo_drift");
    expect(m.glslVersion).toBe(THREE.GLSL3);
    expect(m.transparent).toBe(true);
    expect(m.depthWrite).toBe(false);
    expect(m.depthTest).toBe(true);
    expect(Object.keys(m.defines ?? {})).toHaveLength(0);
    expect(m.userData.wbMrt).toBeUndefined();
    expect(m.blending).toBe(THREE.CustomBlending);
    expect([m.blendSrc, m.blendDst]).toEqual([THREE.OneFactor, THREE.OneMinusSrcAlphaFactor]);
    expect([m.blendSrcAlpha, m.blendDstAlpha]).toEqual([THREE.ZeroFactor, THREE.OneFactor]);
    expect(KIGO_DRIFT_FRAG).toContain("layout(location = 0) out vec4 kColor;");
    expect(KIGO_DRIFT_FRAG).not.toContain("gInk");
    expect(KIGO_DRIFT_FRAG).not.toMatch(/fwidth|dFdx|dFdy|texture/);
    expect(KIGO_DRIFT_VERT + KIGO_DRIFT_FRAG).not.toMatch(/#define|#ifdef|#if /);
    m.dispose();
    const k = new KigoDrift(kigoSites(world));
    expect(k.mesh).toBeInstanceOf(THREE.Mesh);
    expect(k.mesh.geometry).toBeInstanceOf(THREE.InstancedBufferGeometry);
    expect(k.mesh.name).toBe("life-kigo-drift");
    expect(k.material.name).toBe("hb_wb_kigo_drift");
    const prep = k.preparationEntries();
    expect(prep).toHaveLength(1);
    expect(prep[0]!.root).toBe(k.mesh);
    // nothing out = nothing drawn
    k.update(1 / 30, frameOf({ calm: false, atlasMix: 1 }));
    expect(k.mesh.visible).toBe(false);
    expect(k.mesh.geometry.instanceCount).toBe(0);
    k.dispose();
  });
});

const GLSLANG = (() => {
  try { return execFileSync("glslangValidator", ["--version"], { stdio: "pipe" }).length > 0; } catch { return false; }
})();
describe.skipIf(!GLSLANG)("the kigo drift compiles under glslangValidator (GLSL ES 3.00)", () => {
  const VERT_PREFIX = `
precision highp float;
precision highp int;
uniform mat4 modelMatrix; uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix; uniform mat4 viewMatrix;
uniform mat3 normalMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;
in vec3 position; in vec3 normal; in vec2 uv;
`;
  const FRAG_PREFIX = `
precision highp float;
precision highp int;
uniform mat4 viewMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;
`;
  it("vertex and fragment", () => {
    const dir = mkdtempSync(join(tmpdir(), "kigo-glsl-"));
    const compile = (name: string, src: string) => {
      const file = join(dir, name);
      writeFileSync(file, src);
      try { execFileSync("glslangValidator", [file], { stdio: "pipe" }); return ""; } catch (err) { return String((err as { stdout?: Buffer }).stdout ?? err); }
    };
    try {
      expect(compile("kigo.vert", `#version 300 es\n${VERT_PREFIX}${KIGO_DRIFT_VERT}`)).toBe("");
      expect(compile("kigo.frag", `#version 300 es\n${FRAG_PREFIX}${KIGO_DRIFT_FRAG}`)).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
