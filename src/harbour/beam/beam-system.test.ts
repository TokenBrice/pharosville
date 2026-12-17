import type { Services } from "../engine/services";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import type { EngineContext } from "../engine/types";
import { TIERS, type QualityService, type QualitySettings } from "../engine/quality";
import { BEAM_FRAG, BeamSystem, beamPassActive, HELIO_BRONZE, HELIO_FRAG_WOODBLOCK, heliographPulse, SHIMMER_RANGE_M, shimmerAmount } from "./beam-system";
import { BEAM_FRAG_WOODBLOCK, SHAFT_BOUND_FADE, SHAFT_RUNG, SHAFT_SKY_BLEND } from "./shaders/shaft";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { woodblockSoftclipRgb } from "../engine/woodblock-post";
import { NIGHT_LUMINANCE_LADDER, WB_FINISHED_BEACON } from "../world/woodblock-palette";
import {
  emberStrength, EMBER_FRAG_WOODBLOCK, EMBER_VERT_WOODBLOCK, PharosFire, PLUME_FRAG, PLUME_FRAG_WOODBLOCK, PLUME_VERT, PLUME_VERT_WOODBLOCK, smokeCap, WB_EMBER,
  WB_EMBER_CAP, WB_EMBER_COUNT, WB_RIBBON_PHAROS, WB_RIBBON_STRANDS, WB_SMOKE, WB_SMOKE_CAP,
} from "./fire";
import { hexToHsl, inWarmHueGuard, isAlarmScarlet } from "../world/woodblock-palette";
import {
  INK_RIBBON_CACHE_KEY, INK_RIBBON_EDGE_INK_MAX, INK_RIBBON_FRAG, INK_RIBBON_NIGHT_RUNG, INK_RIBBON_TONES, INK_RIBBON_UNDER, INK_RIBBON_VERT, InkRibbonClock,
  ribbonCap,
} from "./shaders/ink-ribbon";
import { FLAME_FRAG, FLAME_FRAG_WOODBLOCK, FLAME_VERT } from "./shaders/flame";

interface BeamHarness { SH: { uShAmt: THREE.Uniform<number> }; U: { uIntensity: THREE.Uniform<number> }; pass: { enabled: boolean } }

const LANTERN = new THREE.Vector3(0, 90, 0);

/** A beam over a fake engine: no renderer, the shared noise texture pre-seeded, a lighthouse service and a motion flag. */
async function beamWorld(opts: { lit?: boolean; litLevel?: number; reduced?: boolean; night?: number; v3?: boolean; psiLit?: boolean | null } = {}) {
  const camera = new THREE.PerspectiveCamera(25, 1.6, 1, 5000);
  const uniforms = createWorldUniforms();
  uniforms.uNight.value = opts.night ?? 0;
  const lighthouse = {
    lanternPosition: LANTERN.clone(), sweepAngle: () => 0.4, period: 12, lit: opts.lit ?? true, flicker: 1,
    ...(opts.litLevel != null ? { litLevel: opts.litLevel } : {}),
  };
  // the readings' PSI (null: no readings service yet, the boot state); default a lit reading
  const readings = { psi: { lit: opts.psiLit ?? true } };
  const services = new Map<string, unknown>([
    ["fx:textures", { refs: 1, noise: new THREE.Texture(), release() {} }],
    ["lighthouse", lighthouse],
    ["motion", { reduced: opts.reduced ?? false }],
    ...(opts.v3 ? [["layout", { version: 3 }] as [string, unknown]] : []),
    ...(opts.psiLit === null ? [] : [["readings", readings] as [string, unknown]]),
  ]) as Services;
  const composer = { passes: [{}, {}, {}], addPass: vi.fn(), removePass: vi.fn() };
  const ctx = { camera, scene: new THREE.Scene(), uniforms, services, composer } as unknown as EngineContext;
  const beam = new BeamSystem();
  await beam.init(ctx); // fx textures are acquired asynchronously since B13
  const look = (from: [number, number, number], at: THREE.Vector3 = LANTERN) => {
    camera.position.set(...from);
    camera.lookAt(at);
    camera.updateMatrixWorld();
    beam.update({ elapsed: 1, delta: 1 / 60, nowMs: 0 }, ctx);
    const h = beam as unknown as BeamHarness;
    return { shimmer: h.SH.uShAmt.value, intensity: h.U.uIntensity.value, pass: h.pass.enabled };
  };
  return { look, ctx, beam, lighthouse, readings };
}
/** A camera `d` metres from the lantern, a little above it, facing it. */
const at = (d: number): [number, number, number] => [0, 90 + d * 0.3, d * Math.sqrt(1 - 0.09)];

describe("E07 heat shimmer over the beacon", () => {
  beforeEach(() => vi.stubGlobal("location", { search: "" }));
  afterEach(() => vi.unstubAllGlobals());

  it("is a close-range read: full near (<= 120 m), easing out by 290 m, gone at Heart distance (PB-09 / P0-04)", () => {
    expect(SHIMMER_RANGE_M).toEqual({ full: 120, gone: 290 });
    expect(shimmerAmount(100, true, true, 1, false)).toBe(1);
    expect(shimmerAmount(120, true, true, 1, false)).toBe(1);
    expect(shimmerAmount(205, true, true, 1, false)).toBeCloseTo(0.5, 6);
    expect(shimmerAmount(290, true, true, 1, false)).toBe(0);
    expect(shimmerAmount(410, true, true, 1, false)).toBe(0);
    expect(shimmerAmount(730, true, true, 1, false)).toBe(0);
    // it breathes with the fire (breath 0.7 + 0.3 × flicker)
    expect(shimmerAmount(100, true, true, 0.7, false)).toBeCloseTo(0.91, 6);
    // nothing to bend when the fire is out, the lantern off screen, or motion is reduced
    expect(shimmerAmount(100, false, true, 1, false)).toBe(0);
    expect(shimmerAmount(100, true, false, 1, false)).toBe(0);
    expect(shimmerAmount(100, true, true, 1, true)).toBe(0);
  });

  it("drives the pass by day near/mid, skips it at Heart/far/offscreen/unlit/reduced, and keeps the night shaft", async () => {
    const day = await beamWorld();
    const near = day.look(at(100)), mid = day.look(at(205)), heart = day.look(at(410)), far = day.look(at(730));
    expect(near.intensity).toBe(0);                       // no shaft by day
    expect(near.shimmer).toBeGreaterThan(0.99);
    expect(near.pass).toBe(true);                         // close-up keeps shimmer
    expect(mid.shimmer).toBeGreaterThan(0);
    expect(mid.shimmer).toBeLessThan(near.shimmer);
    expect(heart).toEqual({ shimmer: 0, intensity: 0, pass: false }); // Heart by day skips the fullscreen pass
    expect(far).toEqual({ shimmer: 0, intensity: 0, pass: false });
    const away = day.look(at(100), new THREE.Vector3(0, 90 + 30, 400));   // the lantern behind the camera
    expect(away.shimmer).toBe(0);
    expect(away.pass).toBe(false);

    expect((await beamWorld({ lit: false })).look(at(100))).toMatchObject({ shimmer: 0, pass: false });
    expect((await beamWorld({ reduced: true })).look(at(100))).toMatchObject({ shimmer: 0, pass: false });

    const night = (await beamWorld({ night: 1 })).look(at(730));
    expect(night.shimmer).toBe(0);
    expect(night.intensity).toBeGreaterThan(0.002);
    expect(night.pass).toBe(true);                        // the shaft alone keeps the pass on
  });

  it("keeps the shaft early-out and chord past tholosGlow's 10.2 m zero (even under DA-09 narrow = 0.55) and windows body/sheath smoothly (P0-11)", () => {
    for (const src of [BEAM_FRAG, BEAM_FRAG_WOODBLOCK]) {
      expect(src).toContain("float rWin = 1.0 - smoothstep(2.6, 3.5, r / Rn);");
      expect(src).toContain("float bodyP = exp(-x2 * 2.15) * 0.64 * rWin;");
      expect(src).toContain("float sheathP = exp(-x2 * mix(0.68, 0.50, rainMist)) * (0.14 + 0.14 * rainMist) * rWin;");
      expect(src).toContain("float boundR = max(Rn * 3.5, 11.0);");
      expect(src).toContain("if (dist > boundR) return vec2(0.0);");
      expect(src).toContain("float chord = min(boundR / max(sinT, 0.05), uL * 0.45);");
      expect(src).not.toContain("if (dist > Rn * 3.5)");
    }
    expect(BEAM_FRAG_WOODBLOCK).toContain("smoothstep(28.0, 104.0, tholosR2)");
    // tholosGlow zeroes at r = sqrt(104) ≈ 10.198 m < 11.0 m even when DA-09 shrinks R0 from 2.3 m to 1.265 m
    const tholosZeroR = Math.sqrt(104);
    expect(Math.max(2.3 * 0.55 * 3.5, 11.0)).toBeGreaterThan(tholosZeroR);
    expect(Math.max(2.3 * 1.0 * 3.5, 11.0)).toBeGreaterThan(tholosZeroR);
    // CPU check of rWin: 1 inside 2.6*Rn, smooth to exact 0 at 3.5*Rn
    const rWin = (u: number) => 1 - THREE.MathUtils.smoothstep(u, 2.6, 3.5);
    expect(rWin(2.6)).toBe(1);
    expect(rWin(3.05)).toBeCloseTo(0.5, 6);
    expect(rWin(3.5)).toBe(0);
  });

  it("enables the shared pass for either effect alone", () => {
    expect(beamPassActive(0, 0)).toBe(false);
    expect(beamPassActive(0.002, 0.001)).toBe(false);
    expect(beamPassActive(0.0021, 0)).toBe(true);
    expect(beamPassActive(0, 0.0011)).toBe(true);
  });
});

it("holds beam intensity and decorative clocks under reduction while still accepting analytical reach", async () => {
  vi.stubGlobal("location", { search: "" });
  try {
    const f = await beamWorld({ reduced: true, night: 1 });
    f.look(at(100));
    const h = f.beam as unknown as { U: { uTime: THREE.Uniform<number>; uIntensity: THREE.Uniform<number> }; SH: { uShT: THREE.Uniform<number>; uShAmt: THREE.Uniform<number> } };
    const level = h.U.uIntensity.value;
    const lighthouse = f.ctx.services.get("lighthouse") as { flicker: number };
    for (let i = 0; i < 240; i++) {
      lighthouse.flicker = (i % 10) / 10;
      f.beam.update({ elapsed: i + 10, delta: 1 / 30, nowMs: i * 1000 }, f.ctx);
      expect(h.U.uIntensity.value).toBe(level);
      expect(h.U.uTime.value).toBe(0); expect(h.SH.uShT.value).toBe(0); expect(h.SH.uShAmt.value).toBe(0);
    }
    (f.ctx.services.get("beam") as { setReach(v: number): void }).setReach(0);
    f.beam.update({ elapsed: 300, delta: 1, nowMs: 300_000 }, f.ctx);
    expect(h.U.uIntensity.value).toBeLessThan(level);
    f.beam.dispose(f.ctx);
  } finally { vi.unstubAllGlobals(); }
});

it("scales volumetric shaft raymarch steps with quality tier and unsubscribes on dispose", async () => {
  vi.stubGlobal("location", { search: "" });
  try {
    let listener: ((s: QualitySettings, dpr: number) => void) | undefined;
    const unsubscribe = vi.fn();
    const quality = { settings: TIERS.high, onChange: (fn: typeof listener) => { listener = fn; return unsubscribe; } };
    const f = await beamWorld({ night: 1 });
    f.beam.dispose(f.ctx);
    f.ctx.services.set("quality", quality as unknown as QualityService);
    const beam = new BeamSystem();
    await beam.init(f.ctx);
    const uSteps = (beam as unknown as { U: { uSteps: THREE.Uniform<number> } }).U.uSteps;
    expect(uSteps.value).toBe(28);
    // D2=A: Medium marches 16 steps (was 20); High and Low unchanged
    listener?.(TIERS.medium, 1.5);
    expect(uSteps.value).toBe(16);
    listener?.(TIERS.low, 1);
    expect(uSteps.value).toBe(14);
    beam.dispose(f.ctx);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  } finally { vi.unstubAllGlobals(); }
});

it("wires uPrecip rain/snow moisture scatter into the Pharos beam shaft while preserving B07/C04 & optical depth cap", async () => {
  vi.stubGlobal("location", { search: "" });
  try {
    const f = await beamWorld({ night: 1 });
    const h = f.beam as unknown as { U: { uPrecip: THREE.Uniform<number> } };
    expect(h.U.uPrecip.value).toBe(0);

    f.ctx.uniforms.uPrecip.value.set(0.62, 0.18);
    f.look(at(330));
    expect(h.U.uPrecip.value).toBeCloseTo(0.8, 5);

    expect(BEAM_FRAG).toContain("uPrecip");
    expect(BEAM_FRAG).toContain("smoothstep(0.25, 0.90, uPrecip)");
    expect(BEAM_FRAG).toContain("1.0 - exp(-acc.x * 0.74)");

    // B07 / C04 checks on BEAM_FRAG: ascending literal smoothstep only, zero pow(..., 2.0)
    const smoothRe = /(?<![\w.])smoothstep\s*\(([^,]+),([^,]+),/g;
    for (let m = smoothRe.exec(BEAM_FRAG); m; m = smoothRe.exec(BEAM_FRAG)) {
      const e0 = Number(m[1]!.trim());
      const e1 = Number(m[2]!.trim());
      if (Number.isFinite(e0) && Number.isFinite(e1)) {
        expect(e0 < e1, `smoothstep(${m[1]}, ${m[2]})`).toBe(true);
      }
    }
    expect(BEAM_FRAG).not.toMatch(/\bpow\s*\([^)]*,\s*2(?:\.0*)?\s*\)/);

    f.beam.dispose(f.ctx);
  } finally { vi.unstubAllGlobals(); }
});

describe("v3 bronze-mirror heliograph", () => {
  beforeEach(() => vi.stubGlobal("location", { search: "" }));
  afterEach(() => vi.unstubAllGlobals());

  it("pulses only by day, facing the viewer, and is dark whenever the PSI lamp is unlit", () => {
    expect(heliographPulse(1, 1, true, 0)).toBeCloseTo(1, 6);
    expect(heliographPulse(0.9, 1, true, 0)).toBeLessThan(0.1);         // a crisp pulse, not a lingering glow
    expect(heliographPulse(0.8, 1, true, 0)).toBeLessThan(0.01);
    expect(heliographPulse(0.97, 1, true, 0)).toBeGreaterThan(0.45);     // a lobe wide enough to catch on a live sweep
    expect(heliographPulse(-1, 1, true, 0)).toBe(0);
    expect(heliographPulse(1, 0, true, 0)).toBe(0);                     // night: the shaft carries the rhythm
    expect(heliographPulse(1, 1, false, 0)).toBe(0);                    // banked / unknown PSI: dark
    expect(heliographPulse(1, 1, true, 1)).toBeGreaterThan(0.3);        // overcast dims, never erases the reading
    expect(isAlarmScarlet(HELIO_BRONZE)).toBe(false);
    expect(HELIO_FRAG_WOODBLOCK).toContain("fwidth");
  });

  it("mounts the heliograph glint on v3 only, in lockstep with the sweep", async () => {
    const v2 = await beamWorld();
    expect(v2.ctx.scene.getObjectByName("beam-heliograph")).toBeUndefined();
    v2.beam.dispose(v2.ctx);
    const v3 = await beamWorld({ v3: true });
    const helio = v3.ctx.scene.getObjectByName("beam-heliograph")!;
    expect(helio).toBeTruthy();
    // sweepAngle 0.4 (layout heading): the mirror faces along (sin h, 0, cos h)
    const face: [number, number, number] = [Math.sin(0.4) * 400, 90, Math.cos(0.4) * 400];
    v3.look(face);
    expect(helio.visible).toBe(true);
    v3.look([-face[0], 90, -face[2]]);
    expect(helio.visible).toBe(false);
    v3.beam.dispose(v3.ctx);
    expect(v3.ctx.scene.getObjectByName("beam-heliograph")).toBeUndefined();
    const dark = await beamWorld({ v3: true, lit: false });
    dark.look(face);
    expect(dark.ctx.scene.getObjectByName("beam-heliograph")!.visible).toBe(false);
    const night = await beamWorld({ v3: true, night: 1 });
    night.look(face);
    expect(night.ctx.scene.getObjectByName("beam-heliograph")!.visible).toBe(false);
  });

  it("never flashes or lights the sea heliograph on an unknown startup PSI or on the first stale frame (honest PSI gating)", async () => {
    const face: [number, number, number] = [Math.sin(0.4) * 400, 90, Math.cos(0.4) * 400];
    const beamSun = (w: Awaited<ReturnType<typeof beamWorld>>) =>
      (w.beam as unknown as { bu: { uBeamSun: THREE.IUniform<THREE.Vector4> } }).bu.uBeamSun.value;
    // boot: the lantern's level still eases down from lit, but no reading has said lit: neither star nor sea glint fires
    for (const psiLit of [null, false] as const) {
      const boot = await beamWorld({ v3: true, lit: true, psiLit });
      boot.look(face);
      expect(boot.ctx.scene.getObjectByName("beam-heliograph")!.visible, String(psiLit)).toBe(false);
      const sun = beamSun(boot);
      expect(sun.x + sun.y + sun.z, `uBeamSun when psiLit=${String(psiLit)}`).toBe(0);
      boot.beam.dispose(boot.ctx);
    }
    // a live reading glints; the very first frame its PSI goes stale (lit: false) both star and uBeamSun drop to zero
    const live = await beamWorld({ v3: true, psiLit: true });
    const helio = live.ctx.scene.getObjectByName("beam-heliograph")!;
    live.look(face);
    expect(helio.visible).toBe(true);
    expect(beamSun(live).x).toBeGreaterThan(0);
    live.readings.psi.lit = false;
    live.look(face);
    expect(live.lighthouse.lit).toBe(true);
    expect(helio.visible).toBe(false);
    const sunOff = beamSun(live);
    expect(sunOff.x + sunOff.y + sunOff.z).toBe(0);
    live.beam.dispose(live.ctx);
  });
});

describe("continuous lantern level", () => {
  beforeEach(() => vi.stubGlobal("location", { search: "" }));
  afterEach(() => vi.unstubAllGlobals());

  it("multiplies shaft, halo and sea swath visibility by litLevel instead of snapping at lit > 0.5", async () => {
    const full = await beamWorld({ night: 1, lit: true, litLevel: 1 });
    const half = await beamWorld({ night: 1, lit: false, litLevel: 0.5 });
    const off = await beamWorld({ night: 1, lit: false, litLevel: 0 });
    const a = full.look(at(730)), b = half.look(at(730)), c = off.look(at(730));
    expect(a.intensity).toBeGreaterThan(0.002);
    expect(b.intensity).toBeGreaterThan(0);
    expect(b.intensity).toBeCloseTo(a.intensity * 0.5, 5);
    expect(c.intensity).toBe(0);
    const halo = (w: typeof full) => w.ctx.scene.getObjectByName("beam-halo") as THREE.Mesh;
    expect(halo(full).visible).toBe(true);
    expect(halo(half).visible).toBe(true);
    expect(halo(off).visible).toBe(false);
    const hu = (halo(half).material as THREE.ShaderMaterial).uniforms;
    const hf = (halo(full).material as THREE.ShaderMaterial).uniforms;
    expect(hu.uCore.value).toBeCloseTo(hf.uCore.value * 0.5, 5);
    expect(hu.uGlow.value).toBeCloseTo(hf.uGlow.value * 0.5, 5);
    const bu = (w: typeof full) => (w.beam as unknown as {
      bu: { uBeamCol: THREE.IUniform<THREE.Color>; uBeamLight: THREE.IUniform<THREE.Color>; uBeamSun: THREE.IUniform<THREE.Vector4> };
    }).bu;
    expect(bu(half).uBeamCol.value.r).toBeCloseTo(bu(full).uBeamCol.value.r * 0.5, 5);
    expect(bu(off).uBeamCol.value.r).toBe(0);
    expect(bu(off).uBeamLight.value.r).toBe(0);
    expect(bu(off).uBeamSun.value.x).toBe(0);
    for (const w of [full, half, off]) w.beam.dispose(w.ctx);
  });
});

describe("v3 curling smoke and night embers", () => {
  it("prints the ink ribbon and embers in non-scarlet pigments, the embers under the civic-fire rung", () => {
    // warm ivory over pale sumi by day, never a heavy dark ribbed column
    expect(WB_SMOKE).toBe(INK_RIBBON_TONES);
    expect(WB_SMOKE.day.lit).toBe("#f2ead6");
    expect(WB_SMOKE.day.shade).toBe("#aebcc4");
    expect(WB_SMOKE.day.ink).toBe("#6c7e8c");
    expect(WB_RIBBON_STRANDS).toBeLessThanOrEqual(3);
    // P2-09: the Pharos plume IS the shared ink ribbon (one program with the Burn and the Mint smoke)
    expect(PLUME_VERT_WOODBLOCK).toBe(INK_RIBBON_VERT);
    expect(PLUME_FRAG_WOODBLOCK).toBe(INK_RIBBON_FRAG);
    expect(WB_RIBBON_PHAROS.east).toBe(0.6);                      // the eastward crosswind arc
    expect(INK_RIBBON_VERT).toContain("normalize(uWind.xy + vec2(uRibbonWidth.w, 0.0)");
    // the One Warm-Hue rule on every decorative warm pigment (H >= 36° or S <= 0.44), never the alarm scarlet
    for (const hex of [...Object.values(WB_SMOKE).flatMap((t) => Object.values(t)), ...Object.values(WB_EMBER), INK_RIBBON_UNDER]) {
      const { hDeg, s } = hexToHsl(hex);
      expect(isAlarmScarlet(hex), hex).toBe(false);
      expect(inWarmHueGuard(hex), `${hex} (H ${hDeg.toFixed(1)}°, S ${s.toFixed(2)})`).toBe(false);
    }
    // Law 4: the Pharos sparks under the 0.294 civic-fire allowance (~40 % of the ~0.654 finished beacon)
    expect(WB_EMBER_CAP).toBeLessThanOrEqual(0.26);
    expect(WB_EMBER_COUNT).toBeGreaterThanOrEqual(18);
    expect(WB_EMBER_COUNT).toBeLessThanOrEqual(28);
    expect(EMBER_FRAG_WOODBLOCK).toContain("uEmberCap / max(dot(c, vec3(0.2126, 0.7152, 0.0722))");
    expect(EMBER_VERT_WOODBLOCK).toContain("uEmberK");
  });

  it("lights the embers at dusk and night only, never by day, banked or under reduced motion", () => {
    expect(emberStrength(1, 0, false)).toBe(0);
    expect(emberStrength(1, 0.4, false)).toBeGreaterThan(0);
    expect(emberStrength(1, 1, false)).toBe(1);
    expect(emberStrength(0, 1, false)).toBe(0);
    expect(emberStrength(1, 1, true)).toBe(0);
  });

  it("adds the ember stream to the v3 fire only", () => {
    const make = (woodblock: boolean) => new PharosFire(new THREE.Vector3(0, 87, 0), new THREE.Vector3(0, 96, 0), new THREE.Vector3(0, 90, 0),
      new THREE.Texture(), new THREE.PointLight(), { woodblock });
    const v2 = make(false), v3 = make(true);
    expect(v2.group.getObjectByName("pharos-embers-wb")).toBeUndefined();
    const embers = v3.group.getObjectByName("pharos-embers-wb") as THREE.Points;
    expect(embers).toBeTruthy();
    expect((embers.geometry.getAttribute("aSeed") as THREE.BufferAttribute).count).toBe(WB_EMBER_COUNT);
    const u = createWorldUniforms(), cam = new THREE.PerspectiveCamera();
    const state = { level: 1, lamp: new THREE.Color(1, 0.86, 0.62), windTo: [1, 0] as const, wind: 0.3, reduced: false, psiLit: true };
    u.uNight.value = 0; v3.update(1 / 60, state, u, cam, 900);
    expect(embers.visible).toBe(false);
    u.uNight.value = 1; v3.update(1 / 60, state, u, cam, 900);
    expect(embers.visible).toBe(true);
    v3.update(1 / 60, { ...state, level: 0, banked: 1 }, u, cam, 900);
    expect(embers.visible).toBe(false);
    // honest PSI: the boot level (1, easing down) with an unknown or stale reading never sparks
    v3.update(1 / 60, { ...state, psiLit: false }, u, cam, 900);
    expect(embers.visible).toBe(false);
    const { psiLit: _unknown, ...boot } = state;
    v3.update(1 / 60, boot, u, cam, 900);
    expect(embers.visible).toBe(false);
    // the banked smoke still rises without a lit reading
    v3.update(1 / 60, { ...state, level: 0, banked: 1, psiLit: false }, u, cam, 900);
    expect(v3.group.children.find((o) => (o as THREE.Mesh).material && ((o as THREE.Mesh).material as THREE.Material).name === "hb_pharos_plume_wb")!.visible).toBe(true);
    // v3 banked: the lead stroke alone; lit, the lead and its companion; v2 keeps its 40-puff column
    const plume = (f: PharosFire) => f.group.children.find((o) => ((o as THREE.Mesh).material as THREE.Material | undefined)?.name?.startsWith("hb_pharos_plume")) as THREE.Mesh;
    expect((plume(v3).geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(1);
    v3.update(1 / 60, state, u, cam, 900);
    expect((plume(v3).geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(WB_RIBBON_STRANDS);
    expect((plume(v2).geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(40);
    v2.dispose(); v3.dispose();
  });
});

describe("P2-09 the unified ink ribbon (v3 smoke)", () => {
  const make = (woodblock: boolean) => new PharosFire(new THREE.Vector3(0, 87, 0), new THREE.Vector3(0, 96, 0), new THREE.Vector3(0, 90, 0),
    new THREE.Texture(), new THREE.PointLight(), { woodblock });
  const plumeOf = (f: PharosFire) => f.group.children.find((o) => ((o as THREE.Mesh).material as THREE.Material | undefined)?.name?.startsWith("hb_pharos_plume")) as THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;

  it("caps the dry-brush edge at 0.35, carves the karakusa on a uniform (no #define), holds the night on 0.16 × uWbLadderRef", () => {
    expect(INK_RIBBON_EDGE_INK_MAX).toBe(0.35);
    expect(INK_RIBBON_FRAG).toContain("clamp(uEdgeInk, 0.0, 0.35)");
    expect(INK_RIBBON_FRAG).toContain("clamp(uKarakusa, 0.0, 1.0) * 0.3");
    expect(INK_RIBBON_FRAG).toContain(`float cap = mix(uRibbonCap.x, ${INK_RIBBON_NIGHT_RUNG.toFixed(2)} * uWbLadderRef, uRibbonCap.y);`);
    for (const src of [INK_RIBBON_VERT, INK_RIBBON_FRAG]) expect(src).not.toMatch(/#(define|ifdef|if)\b/);
    // uniform control flow: every derivative before the one discard, none after it
    const discardAt = INK_RIBBON_FRAG.indexOf("discard");
    expect(discardAt).toBeGreaterThan(0);
    expect(INK_RIBBON_FRAG.slice(discardAt)).not.toMatch(/fwidth|dFdx|dFdy/);
    expect(INK_RIBBON_FRAG.slice(0, discardAt).match(/fwidth/g)!.length).toBeGreaterThanOrEqual(5);
    // Law 4 by night: 0.16 B (<= 0.136 finished Y), the CPU twin agrees, and the woodblock-renderer bound (<= 0.2) holds
    expect(WB_SMOKE_CAP.night).toBeCloseTo(INK_RIBBON_NIGHT_RUNG * WB_FINISHED_BEACON, 12);
    expect(smokeCap(1)).toBeCloseTo(INK_RIBBON_NIGHT_RUNG * WB_FINISHED_BEACON, 12);
    expect(ribbonCap(1)).toBeLessThanOrEqual(0.16 * WB_FINISHED_BEACON + 1e-12);
    expect(smokeCap(0)).toBe(WB_SMOKE_CAP.day);
    // the night tones are a quiet cool sumi (under the night ceiling before any light), never a pale grey puff
    const Y = (hex: string) => { const c = new THREE.Color(hex); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; };
    for (const hex of Object.values(INK_RIBBON_TONES.night)) {
      expect(Y(hex)).toBeLessThan(INK_RIBBON_NIGHT_RUNG * WB_FINISHED_BEACON);
      const c = new THREE.Color(hex);
      expect(c.b).toBeGreaterThan(c.r);                            // cool
    }
  });

  it("keeps the Pharos stroke's own treatment: civic-only lighting, arc and terminator terms switch off at uKarakusa > 0.5", () => {
    expect(WB_RIBBON_PHAROS.karakusa).toBeGreaterThan(0.5);
    // every civic-only term is a uniform mix by civ (0 on the Pharos), never a #define or a second program
    expect(INK_RIBBON_VERT).toContain("float civ = 1.0 - step(0.5, uKarakusa);");
    expect(INK_RIBBON_VERT).toContain("mix(ease, s, 0.45 * civ)");
    expect(INK_RIBBON_VERT).toContain("float yaw = civ * 0.24 * (aSeed.y - 0.5);");
    expect(INK_RIBBON_VERT).toContain("vLit = position.x * mix(lit, edge * (0.6 + 0.3 * abs(lit)), civ);");
    expect(INK_RIBBON_FRAG).toContain("mix(0.07, 0.2, step(0.5, uKarakusa))");
  });

  it("compiles the Pharos plume as the ONE shared program (cache key, source), karakusa on the Pharos only, v2 untouched", () => {
    const v2 = make(false), v3 = make(true);
    const m3 = plumeOf(v3).material, m2 = plumeOf(v2).material;
    expect(m3.vertexShader).toBe(INK_RIBBON_VERT);
    expect(m3.fragmentShader).toBe(INK_RIBBON_FRAG);
    expect(m3.customProgramCacheKey()).toBe(INK_RIBBON_CACHE_KEY);
    expect(m3.uniforms.uKarakusa!.value).toBeGreaterThan(0);
    expect(m3.uniforms.uEdgeInk!.value).toBeLessThanOrEqual(INK_RIBBON_EDGE_INK_MAX);
    expect(m3.uniforms.uWbLadderRef).toBe(woodblockGlobals.uWbLadderRef);
    expect(m3.uniforms.uWbExposure).toBe(woodblockGlobals.uWbExposure);
    expect(m3.depthWrite).toBe(false);
    // v2 keeps its cotton-ball column, its own program
    expect(m2.vertexShader).toBe(PLUME_VERT);
    expect(m2.fragmentShader).toBe(PLUME_FRAG);
    expect(m2.name).toBe("hb_pharos_plume");
    // the beam binding reaches the ribbon
    const beam = { uBeamPos: { value: new THREE.Vector3(1, 2, 3) }, uBeamAngle: { value: 0.5 }, uBeamLight: { value: new THREE.Color(1, 1, 1) } };
    v3.bindBeam(beam);
    expect(m3.uniforms.uBeamPos).toBe(beam.uBeamPos);
    expect(m3.uniforms.uBeamLight).toBe(beam.uBeamLight);
    v2.dispose(); v3.dispose();
  });

  it("keeps the night ribbon a quiet sumi: tones, cap and the coal-amber belly (an alarm PSI still reddens it)", () => {
    const v3 = make(true), u = createWorldUniforms(), cam = new THREE.PerspectiveCamera();
    const m = plumeOf(v3).material;
    const state = { level: 1, lamp: new THREE.Color(1, 0.86, 0.62), windTo: [1, 0] as const, wind: 0.3, reduced: false, psiLit: true };
    u.uNight.value = 1; v3.update(1 / 60, state, u, cam, 900);
    expect((m.uniforms.uRibbonCap!.value as THREE.Vector2).y).toBe(1);
    const under = m.uniforms.uRibbonUnder!.value as THREE.Color;
    expect(under.r).toBeGreaterThan(under.g);
    const coal = new THREE.Color(INK_RIBBON_UNDER);
    expect(under.g / under.r).toBeCloseTo(coal.g / coal.r, 6);      // the steady lamp: the coal amber itself
    v3.update(1 / 60, { ...state, lamp: new THREE.Color(1, 0.3, 0.2) }, u, cam, 900);
    expect(under.g / under.r).toBeLessThan(coal.g / coal.r);        // the red PSI tint reaches the belly
    u.uNight.value = 0; v3.update(1 / 60, state, u, cam, 900);
    expect((m.uniforms.uRibbonCap!.value as THREE.Vector2).y).toBe(0);
    expect((m.uniforms.uRibbonLit!.value as THREE.Color).getHexString()).toBe(new THREE.Color(WB_SMOKE.day.lit).getHexString());
    v3.dispose();
  });

  it("eases the flow to a halt under reduced motion (still from the first frame) and never jumps when the rate changes", () => {
    const still = new InkRibbonClock();
    for (let i = 0; i < 30; i++) still.advance(1 / 60, false, 0.05, 40);
    expect(still.flow.x).toBe(0);
    expect(still.flow.y).toBe(0);
    const c = new InkRibbonClock();
    for (let i = 0; i < 60; i++) c.advance(1 / 60, true, 0.05, 40);
    const x0 = c.flow.x;
    expect(x0).toBeCloseTo(0.05, 6);
    expect(c.flow.y).toBeCloseTo(0.05 * 40, 6);
    // reduced motion: a smooth deceleration (each step smaller than the last), then frozen
    let prev = c.flow.x, last = Infinity;
    for (let i = 0; i < 120; i++) {
      c.advance(1 / 60, false, 0.05, 40);
      const step = c.flow.x - prev; prev = c.flow.x;
      expect(step).toBeLessThanOrEqual(last + 1e-12);
      last = step;
    }
    expect(c.motion).toBeLessThan(0.02);
    for (let i = 0; i < 200; i++) c.advance(1 / 60, false, 0.05, 40);
    const frozen = c.flow.x;
    c.advance(1 / 60, false, 0.5, 400);
    expect(c.flow.x).toBe(frozen);
    // a rate / length change moves the stroke by at most one step's worth
    const d = new InkRibbonClock();
    d.advance(1 / 60, true, 0.05, 40);
    for (let i = 0; i < 600; i++) d.advance(1 / 60, true, 0.05, 40);
    const y0 = d.flow.y;
    d.advance(1 / 60, true, 0.15, 80);
    expect(d.flow.y - y0).toBeLessThanOrEqual(0.15 * 80 / 60 + 1e-9);
  });

  it("freezes the Pharos ribbon's flow under reduced motion", () => {
    const v3 = make(true), u = createWorldUniforms(), cam = new THREE.PerspectiveCamera();
    const m = plumeOf(v3).material, flow = m.uniforms.uRibbonFlow!.value as THREE.Vector2;
    const state = { level: 1, lamp: new THREE.Color(1, 0.86, 0.62), windTo: [1, 0] as const, wind: 0.3, reduced: true, psiLit: true };
    for (let i = 0; i < 20; i++) v3.update(1 / 60, state, u, cam, 900);
    expect(flow.x).toBe(0);
    for (let i = 0; i < 20; i++) v3.update(1 / 60, { ...state, reduced: false }, u, cam, 900);
    expect(flow.x).toBeGreaterThan(0);
    v3.dispose();
  });
});

describe("P2-10 the sculpted hono Pharos flame", () => {
  it("carves three tongues in stepped bands inside a sumi border, the dry-brush tip, derivatives before the discard", () => {
    for (const token of ["honoTongues", "honoBands", "col *= uTint;", "fwidth"]) expect(FLAME_FRAG_WOODBLOCK).toContain(token);
    expect(FLAME_FRAG_WOODBLOCK.match(/honoBlade\(/g)!.length).toBeGreaterThanOrEqual(4);   // one definition + three tongues
    const main = FLAME_FRAG_WOODBLOCK.slice(FLAME_FRAG_WOODBLOCK.indexOf("void main()"));
    expect(main.indexOf("honoBands(")).toBeLessThan(main.indexOf("discard"));
    expect(main.slice(main.indexOf("discard"))).not.toMatch(/fwidth|dFdx|dFdy|honoBands/);
    expect(FLAME_FRAG).not.toContain("hono");                       // v2 untouched
  });
});

const GLSLANG = (() => {
  try { return execFileSync("glslangValidator", ["--version"], { stdio: "pipe" }).length > 0; } catch { return false; }
})();
describe.skipIf(!GLSLANG)("the v3 smoke ribbon and hono flame compile under glslangValidator (GLSL ES 3.00, three's prefix)", () => {
  const VERT = "#version 300 es\n#define attribute in\n#define varying out\n#define texture2D texture\nprecision highp float;\nprecision highp int;\n"
    + "uniform mat4 modelMatrix;\nuniform mat4 modelViewMatrix;\nuniform mat4 projectionMatrix;\nuniform mat4 viewMatrix;\nuniform mat3 normalMatrix;\nuniform vec3 cameraPosition;\nin vec3 position;\n";
  const FRAG = "#version 300 es\n#define varying in\nlayout(location = 0) out highp vec4 pc_fragColor;\n#define gl_FragColor pc_fragColor\n#define texture2D texture\n"
    + "precision highp float;\nprecision highp int;\nuniform mat4 viewMatrix;\nuniform vec3 cameraPosition;\nuniform bool isOrthographic;\n";
  const compile = (name: string, src: string) => {
    const dir = mkdtempSync(join(tmpdir(), "wb-ribbon-glsl-"));
    try {
      const file = join(dir, name);
      writeFileSync(file, src);
      execFileSync("glslangValidator", [file], { stdio: "pipe" });
      return "";
    } catch (err) {
      return String((err as { stdout?: Buffer }).stdout ?? err);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  it("INK_RIBBON_VERT / INK_RIBBON_FRAG", () => {
    expect(compile("ribbon.vert", VERT + INK_RIBBON_VERT)).toBe("");
    expect(compile("ribbon.frag", FRAG + INK_RIBBON_FRAG)).toBe("");
  });
  it("FLAME_VERT + FLAME_FRAG_WOODBLOCK", () => {
    expect(compile("flame.vert", VERT + FLAME_VERT)).toBe("");
    expect(compile("flame.frag", FRAG + FLAME_FRAG_WOODBLOCK)).toBe("");
  });
});

describe("v3 shaft: soft bound edge, one-horizon sky blend and the 0.92 B rung (Phase 1 remediation)", () => {
  it("fades the accumulated shaft to zero over [0.8, 1] × boundR (early-out kept) on v3; v2 is untouched", () => {
    expect(SHAFT_BOUND_FADE).toBe(0.8);
    expect(BEAM_FRAG_WOODBLOCK).toContain("return acc * viewK * (1.0 - smoothstep(0.80 * boundR, boundR, dist));");
    expect(BEAM_FRAG_WOODBLOCK).toContain("if (dist > boundR) return vec2(0.0);");
    expect(BEAM_FRAG).toContain("  return acc * viewK;");
    // continuous at the early-out: the fade reaches exactly 0 at dist = boundR
    const fade = (u: number) => 1 - THREE.MathUtils.smoothstep(u, SHAFT_BOUND_FADE, 1);
    expect(fade(1)).toBe(0);
    expect(fade(SHAFT_BOUND_FADE)).toBe(1);
  });

  it("thins the shaft over the sky against the woodblock horizon pigment (÷ exposure), eased in over the far sea", () => {
    expect(BEAM_FRAG_WOODBLOCK).toContain("float sky = max(dot(uWbHorizonHaze, vec3(0.2126, 0.7152, 0.0722)) / max(uWbExposure, 1e-3), 1e-3);");
    expect(BEAM_FRAG_WOODBLOCK).toContain(`smoothstep(${SHAFT_SKY_BLEND.toFixed(2)} * uSkyT, uSkyT, tMax)`);
    expect(BEAM_FRAG_WOODBLOCK).not.toContain("if (tMax > uSkyT)");
    expect(BEAM_FRAG).toContain("if (tMax > uSkyT)");
    expect(BEAM_FRAG).not.toContain("uWbHorizonHaze");
  });

  it("caps the finished shaft on its 0.92 B rung (<= 0.78 Y, under the bloom threshold) and never adds over a brighter pixel", () => {
    expect(SHAFT_RUNG).toBe(NIGHT_LUMINANCE_LADDER.beamShaft);
    expect(BEAM_FRAG_WOODBLOCK).toContain("float shaftRoom = max(0.92 * uWbLadderRef / max(uWbExposure, 1e-3) - dot(inputColor.rgb, vec3(0.2126, 0.7152, 0.0722)), 0.0);");
    expect(BEAM_FRAG).not.toContain("shaftRoom");
    // CPU twin of the cap through the composite's exposure and the woodblock softclip
    const Y = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    const cap = SHAFT_RUNG * WB_FINISHED_BEACON;
    expect(cap).toBeLessThanOrEqual(0.782);
    for (const E of [0.7, 1, 1.34, 2]) {
      for (const bg of [[0, 0, 0], [0.05, 0.04, 0.03], [0.3, 0.2, 0.1], [2, 1.5, 0.8]]) {
        for (const shaft of [[0.2, 0.12, 0.04], [1.5, 1.2, 0.8], [6, 4.5, 3]]) {
          const room = Math.max(cap / E - Y(bg), 0);
          const k = Math.min(1, room / Math.max(Y(shaft), 1e-6));
          const out = bg.map((v, i) => (v + shaft[i]! * k) * E) as [number, number, number];
          const finished = Y(woodblockSoftclipRgb(out));
          expect(finished).toBeLessThanOrEqual(Math.max(cap, Y(bg.map((v) => v * E))) + 1e-9);
          if (Y(bg) * E >= cap) expect(k).toBe(0);
        }
      }
    }
  });

  it("binds the woodblock exposure, ladder and horizon globals to the v3 shaft only", async () => {
    vi.stubGlobal("location", { search: "" });
    try {
      for (const v3 of [false, true]) {
        const f = await beamWorld({ night: 1, v3 });
        const effect = (f.beam as unknown as { effect: { uniforms: Map<string, THREE.IUniform> } }).effect;
        for (const k of ["uWbExposure", "uWbLadderRef", "uWbHorizonHaze"] as const) {
          if (v3) expect(effect.uniforms.get(k)).toBe(woodblockGlobals[k]);
          else expect(effect.uniforms.has(k)).toBe(false);
        }
        f.beam.dispose(f.ctx);
      }
    } finally { vi.unstubAllGlobals(); }
  });
});
