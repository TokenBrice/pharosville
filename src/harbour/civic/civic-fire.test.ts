import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import { hexToHsl, inWarmHueGuard, isAlarmScarlet } from "../world/woodblock-palette";
import { EMISSIVE_CAPS, EMISSIVE_ROLES, WB_FINISHED_BEACON, WB_LIVED_RUNG, woodblockGlobals } from "../world/shaders/woodblock";
import type { LoadedPlot } from "./assemble";
import { BURN_COAL_PULSE, BURN_GLOW_WB, BURN_GRATE_WB, BurnFurnace, burnPlumeShape, plumeLee, plumeWind } from "./burn";
import { HarbourMaterials } from "../world/materials";
import {
  CIVIC_FIRE_CAP, CIVIC_FIRE_WB, CIVIC_FLAME_VERT, civicFireLuma, EMBER_FRAG_WOODBLOCK, FLAME_FRAG_WOODBLOCK, GLINT_FRAG_WOODBLOCK, setWoodblockCivicFire,
} from "./fx";
import { MINT_GLOW_WB, MINT_SMOKE_GRAIN, MintWorks } from "./mint";
import { PharosFire, WB_RIBBON_PHAROS } from "../beam/fire";
import { INK_RIBBON_CACHE_KEY, INK_RIBBON_EDGE_INK_MAX, INK_RIBBON_FRAG, INK_RIBBON_UNDER, INK_RIBBON_VERT } from "../beam/shaders/ink-ribbon";
import { FLAME_STOPS_WOODBLOCK } from "../beam/shaders/flame";
import { compileGlslBatch, GLSLANG } from "../test-support/glslang";

/**
 * Law 4 on the v3 civic fires (P1-12 ratio ladder): against the finished beacon B (WB_FINISHED_BEACON), the composited
 * Burn and Mint fire (coal bed / furnace glow + flame cards + sparks / glints, stacked) never print above 0.428 B (the
 * old 0.28 linear Y against the 0.654 beacon, kept as a ratio).
 */
const LUMA = [0.2126, 0.7152, 0.0722] as const;
const lumaOf = (c: THREE.Color) => c.r * LUMA[0] + c.g * LUMA[1] + c.b * LUMA[2];
const LIMIT = (0.28 / 0.654) * WB_FINISHED_BEACON;
const EXPOSURES = [0.55, 1, 1.9];

function plot(kind: string, nodes: Array<{ name: string; origin: [number, number, number] }>): LoadedPlot {
  const root = new THREE.Group();
  root.updateMatrixWorld(true);
  const map = new Map<string, THREE.Object3D>();
  for (const n of nodes) {
    const o = n.name === "fire_core" ? new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)) : new THREE.Object3D();
    o.name = n.name;
    o.position.set(...n.origin);
    root.add(o);
    map.set(n.name, o);
  }
  return {
    plot: { id: kind, kind, position: [0, 0, 0], rotationY: 0, footprint: [30, 30] },
    spec: { file: `${kind}.glb`, footprint: null, nodes },
    root, nodes: map,
  };
}
const burnPlot = () => plot("burn", [
  { name: "fire_core", origin: [0, 5, 0] }, { name: "fire_emitter", origin: [0, 6, 0] }, { name: "smoke_emitter", origin: [0, 18, 0] },
  { name: "coin_chute", origin: [6, 8, 0] }, { name: "coin_chute_end", origin: [2, 7, 0] },
]);
const mintPlot = () => plot("mint", [
  { name: "chimney_0", origin: [4, 12, 0] }, { name: "chimney_1", origin: [-4, 12, 0] }, { name: "press_0", origin: [0, 3, 10] }, { name: "press_1", origin: [3, 3, 10] },
]);

/** Worst-case stack of bounded layers: each one an "over" blend (premultiplied c·a + dst·(1 − a)) of a capped colour. */
function composite(base: number, layers: readonly number[], alphas: readonly number[]): number {
  let dst = base;
  layers.forEach((y, i) => { const a = alphas[i % alphas.length]!; dst = y * a + dst * (1 - a); });
  return dst;
}

afterEach(() => { woodblockGlobals.uWbExposure.value = 1; setWoodblockCivicFire(false); });

describe("v3 civic fire (Law 4)", () => {
  it("breathes with the live flow and the flicker, above the window rung, never above the civic cap", () => {
    expect(CIVIC_FIRE_CAP).toBeCloseTo(WB_LIVED_RUNG.civic * WB_FINISHED_BEACON, 12);
    expect(CIVIC_FIRE_CAP / WB_FINISHED_BEACON).toBeLessThanOrEqual(0.42 + 1e-12);
    let prev = 0;
    for (let flow = 0; flow <= 1.0001; flow += 0.1) {
      for (let f = -1; f <= 1.0001; f += 0.25) {
        const y = civicFireLuma(flow, f, false);
        expect(y).toBeLessThanOrEqual(CIVIC_FIRE_CAP);
        expect(y).toBeGreaterThan(EMISSIVE_CAPS[EMISSIVE_ROLES.window] * WB_FINISHED_BEACON);   // the fire leads the windows
      }
      const mid = civicFireLuma(flow, 0, false);
      expect(mid).toBeGreaterThan(prev);                                      // the live flow still reads in it
      prev = mid;
    }
    expect(civicFireLuma(1, 1, true)).toBeLessThan(EMISSIVE_CAPS[EMISSIVE_ROLES.lantern] * WB_FINISHED_BEACON);   // banked: a dull bed
    for (const hex of [...Object.values(CIVIC_FIRE_WB), BURN_GLOW_WB, BURN_GRATE_WB, MINT_GLOW_WB]) {
      const { hDeg, s } = hexToHsl(hex);
      expect(isAlarmScarlet(hex), hex).toBe(false);
      // P2-10 the One Warm-Hue rule (H >= 36° or S <= 0.44) on every civic fire pigment
      expect(inWarmHueGuard(hex), `${hex} (H ${hDeg.toFixed(1)}°, S ${s.toFixed(2)})`).toBe(false);
    }
    // the verified coal and flame stops (Master Plan §3): honey coal #f0b860 (H 36.7°), amber flame #c9933f
    expect(BURN_GLOW_WB).toBe(FLAME_STOPS_WOODBLOCK.orange);
    expect(BURN_GRATE_WB).toBe(FLAME_STOPS_WOODBLOCK.crimson);
    expect(CIVIC_FIRE_WB.body).toBe(FLAME_STOPS_WOODBLOCK.orange);
    expect(CIVIC_FIRE_WB.tip).toBe(FLAME_STOPS_WOODBLOCK.crimson);
  });

  it("caps every v3 fire fragment in the shader under 0.42 × uWbLadderRef and blends it bounded (CPU twin of the hono bands)", () => {
    for (const src of [FLAME_FRAG_WOODBLOCK, EMBER_FRAG_WOODBLOCK, GLINT_FRAG_WOODBLOCK]) {
      expect(src).toContain("uCap");
      expect(src).toContain("/ max(uWbExposure, 1e-3)");
      expect(src).toContain(`min(uCap, ${WB_LIVED_RUNG.civic.toFixed(4)} * uWbLadderRef)`);
    }
    expect(FLAME_FRAG_WOODBLOCK).toContain("col *= min(1.0, cap / max(dot(col, vec3(0.2126, 0.7152, 0.0722)), 1e-4));");
    // P2-10 sculpted hono: the tongues and stepped bands, the derivatives before the discard, no muddying heat ramp
    for (const token of ["honoTongues", "honoBands"]) expect(FLAME_FRAG_WOODBLOCK).toContain(token);
    expect(FLAME_FRAG_WOODBLOCK).not.toContain("(0.5 + 0.5 * heat)");
    const main = FLAME_FRAG_WOODBLOCK.slice(FLAME_FRAG_WOODBLOCK.indexOf("void main()"));
    expect(main.slice(main.indexOf("discard"))).not.toMatch(/fwidth|dFdx|dFdy|honoBands/);
    // the bands at the cap: the white-hot heart prints on the cap, the gold, honey and amber steps under it
    const c = (hex: string) => new THREE.Color(hex);
    const bands = [CIVIC_FIRE_WB.soot, CIVIC_FIRE_WB.tip, CIVIC_FIRE_WB.body, CIVIC_FIRE_WB.gold, CIVIC_FIRE_WB.white].map(c);
    const white = lumaOf(bands[4]!);
    for (const cap of [CIVIC_FIRE_CAP, 0.5 * CIVIC_FIRE_CAP, 2 * CIVIC_FIRE_CAP]) {
      const capY = Math.min(cap, WB_LIVED_RUNG.civic * WB_FINISHED_BEACON);
      const ys = bands.map((b) => Math.min(lumaOf(b.clone().multiplyScalar(capY / white)), capY));
      for (const y of ys) expect(y).toBeLessThanOrEqual(CIVIC_FIRE_CAP + 1e-9);
      expect(ys[4]).toBeCloseTo(capY, 6);
      for (let i = 1; i < ys.length; i++) expect(ys[i]!).toBeGreaterThan(ys[i - 1]!);   // border < amber < honey < gold < heart
    }
  });

  it("keeps the composited v3 Burn (coal bed + flame cards + sparks + smoke belly) <= 0.428 B linear Y", () => {
    const burn = new BurnFurnace(burnPlot(), new THREE.Texture(), { woodblock: true });
    const u = createWorldUniforms(), cam = new THREE.PerspectiveCamera(30, 1.6, 1, 4000);
    const coalHex = new THREE.Color(BURN_GLOW_WB);
    const burnMat = (burn as unknown as { glowMat: THREE.MeshBasicMaterial }).glowMat;
    expect(burnMat.name).toBe("hb_civic_glow_wb");
    expect(isAlarmScarlet(`#${burnMat.color.getHexString()}`)).toBe(false);
    const flames = burn.flames.mesh.material as THREE.ShaderMaterial, embers = burn.embers.points.material as THREE.ShaderMaterial;
    expect(flames.fragmentShader).toBe(FLAME_FRAG_WOODBLOCK);
    expect([flames.blendSrc, flames.blendDst]).toEqual([THREE.OneFactor, THREE.OneMinusSrcAlphaFactor]);
    expect(embers.fragmentShader).toBe(EMBER_FRAG_WOODBLOCK);
    expect(embers.blendDst).toBe(THREE.OneMinusSrcAlphaFactor);   // bounded, never additive on v3
    const burnAlphas = [[1], [0.9, 0.4], [0.3]];
    let peakNight = 0, maxCap = -Infinity, maxCapAt = "", maxComposite = -Infinity, maxCompositeAt = "";
    for (const exposure of EXPOSURES) {
      woodblockGlobals.uWbExposure.value = exposure;
      for (const night of [0, 0.5, 1]) {
        u.uNight.value = night;
        for (const [level, banked] of [[0, true], [0.2, false], [0.8, false], [1.4, false], [3, false]] as const) {
          for (let i = 0; i < 90; i++) {
            burn.update(1 / 30, level, -1, banked, true, [1, 0], 0.4, u, cam, 900);
            const coal = lumaOf(coalHex) * burn.glow.value * exposure;
            const flame = burn.flames.u.uCap.value, spark = burn.embers.u.uCap.value;
            const belly = lumaOf(burn.smoke.ribbon!.uRibbonUnder.value) * exposure;
            const cap = Math.max(coal, flame, spark, belly);
            if (!Number.isNaN(maxCap) && !(cap <= maxCap)) { maxCap = cap; maxCapAt = `exp=${exposure} night=${night} level=${level} banked=${banked} i=${i}`; }
            for (const alphas of burnAlphas) {
              const y = composite(coal, [flame, flame, spark, flame], alphas);
              if (!Number.isNaN(maxComposite) && !(y <= maxComposite)) { maxComposite = y; maxCompositeAt = `exp=${exposure} night=${night} level=${level} banked=${banked} i=${i} a=${alphas.join(",")}`; }
              if (night === 1 && !banked && !Number.isNaN(peakNight) && !(y <= peakNight)) peakNight = y;
            }
          }
        }
      }
    }
    expect(maxCap, maxCapAt).toBeLessThanOrEqual(CIVIC_FIRE_CAP + 1e-9);
    expect(maxComposite, maxCompositeAt).toBeLessThanOrEqual(LIMIT);
    // a working fire still out-burns the inhabited windows at night
    expect(peakNight).toBeGreaterThan(WB_LIVED_RUNG.window * WB_FINISHED_BEACON);
    burn.dispose();
  });

  it("keeps the composited v3 Mint (furnace glow + struck glints + smoke belly) <= 0.428 B linear Y", () => {
    setWoodblockCivicFire(true);                     // the archipelago's live press mode picks the v3 programs
    const mint = new MintWorks(mintPlot(), new THREE.Texture());
    expect(mint.woodblock).toBe(true);
    const glints = mint.glints.mesh.material as THREE.ShaderMaterial;
    expect(glints.fragmentShader).toBe(GLINT_FRAG_WOODBLOCK);
    expect(glints.blendDst).toBe(THREE.OneMinusSrcAlphaFactor);
    const u = createWorldUniforms(), furnace = new THREE.Color(MINT_GLOW_WB);
    const mintMat = (mint as unknown as { glowMat: THREE.MeshBasicMaterial }).glowMat;
    expect(mintMat.name).toBe("hb_civic_glow_wb");
    expect(isAlarmScarlet(`#${mintMat.color.getHexString()}`)).toBe(false);
    const mintAlphas = [[1], [0.6]];
    let maxCap = -Infinity, maxCapAt = "", maxMintGlow = -Infinity, maxGlowAt = "", maxComposite = -Infinity, maxCompositeAt = "";
    for (const exposure of EXPOSURES) {
      woodblockGlobals.uWbExposure.value = exposure;
      for (const night of [0, 1]) {
        u.uNight.value = night;
        for (const [level, banked] of [[0, true], [0.3, false], [1.4, false], [4, false]] as const) {
          for (let i = 0; i < 60; i++) {
            mint.update(1 / 30, level, banked, true, [1, 0], 0.4, u);
            const glow = lumaOf(furnace) * mint.glow.value * exposure, glint = mint.glints.u.uCap.value;
            const belly = lumaOf(mint.smoke.ribbon!.uRibbonUnder.value) * exposure;
            const cap = Math.max(glow, glint, belly);
            if (!Number.isNaN(maxCap) && !(cap <= maxCap)) { maxCap = cap; maxCapAt = `exp=${exposure} night=${night} level=${level} banked=${banked} i=${i}`; }
            if (!Number.isNaN(maxMintGlow) && !(glow <= maxMintGlow)) { maxMintGlow = glow; maxGlowAt = `exp=${exposure} night=${night} level=${level} banked=${banked} i=${i}`; }
            for (const alphas of mintAlphas) {
              const y = composite(glow, [glint, glint], alphas);
              if (!Number.isNaN(maxComposite) && !(y <= maxComposite)) { maxComposite = y; maxCompositeAt = `exp=${exposure} night=${night} level=${level} banked=${banked} i=${i} a=${alphas.join(",")}`; }
            }
          }
        }
      }
    }
    expect(maxCap, maxCapAt).toBeLessThanOrEqual(CIVIC_FIRE_CAP + 1e-9);
    // Unlit v3 glow + <=0.055 overlapping furnace light sprite stays cleanly <= 0.428 B (Law 4)
    expect(maxMintGlow + 0.055, maxGlowAt).toBeLessThanOrEqual(LIMIT);
    expect(maxComposite, maxCompositeAt).toBeLessThanOrEqual(LIMIT);
    mint.dispose();
  });

  it("leaves the v2 civic fire exactly as it was", () => {
    const burn = new BurnFurnace(burnPlot(), new THREE.Texture());
    expect(burn.woodblock).toBe(false);
    const flames = burn.flames.mesh.material as THREE.ShaderMaterial, embers = burn.embers.points.material as THREE.ShaderMaterial;
    expect(flames.name).toBe("hb_civic_flames");
    expect(flames.fragmentShader).not.toContain("uCap");
    expect(embers.name).toBe("hb_civic_embers");
    expect(embers.blendDst).toBe(THREE.OneFactor);
    const u = createWorldUniforms();
    u.uNight.value = 1;
    burn.update(1 / 30, 1, 0, false, false, [1, 0], 0.4, u, new THREE.PerspectiveCamera(), 900);
    burn.update(1 / 30, 1, 0, false, false, [1, 0], 0.4, u, new THREE.PerspectiveCamera(), 900);
    expect(burn.glow.value).toBeCloseTo((0.8 + 2.2 * 1) * (0.7 + 1.1), 6);   // the v2 formula, unclamped
    const mint = new MintWorks(mintPlot(), new THREE.Texture());
    expect((mint.glints.mesh.material as THREE.ShaderMaterial).name).toBe("hb_civic_glints");
    // the v2 puffs keep their own program (no ink ribbon on v2)
    for (const smoke of [burn.smoke, mint.smoke]) {
      const m = smoke.mesh.material as THREE.ShaderMaterial;
      expect(smoke.ribbon).toBeNull();
      expect(m.name).toBe("hb_civic_smoke");
      expect(m.vertexShader).not.toBe(INK_RIBBON_VERT);
      expect(m.fragmentShader).toContain("uRim");
    }
    burn.dispose(); mint.dispose();
  });
});

describe("P2-09 one ink-ribbon program for the Pharos, the Burn and the Mint (v3: −1 WebGLProgram)", () => {
  it("builds the three v3 smokes on the same source, cache key and program parameters; karakusa on the Pharos only", () => {
    const pharos = new PharosFire(new THREE.Vector3(0, 87, 0), new THREE.Vector3(0, 96, 0), new THREE.Vector3(0, 90, 0), new THREE.Texture(), new THREE.PointLight(), { woodblock: true });
    const burn = new BurnFurnace(burnPlot(), new THREE.Texture(), { woodblock: true });
    const mint = new MintWorks(mintPlot(), new THREE.Texture(), { woodblock: true });
    const plume = pharos.group.children.find((o) => ((o as THREE.Mesh).material as THREE.Material | undefined)?.name === "hb_pharos_plume_wb") as THREE.Mesh;
    const mats = [plume.material, burn.smoke.mesh.material, mint.smoke.mesh.material] as THREE.ShaderMaterial[];
    for (const m of mats) {
      expect(m.vertexShader).toBe(INK_RIBBON_VERT);
      expect(m.fragmentShader).toBe(INK_RIBBON_FRAG);
      expect(m.customProgramCacheKey()).toBe(INK_RIBBON_CACHE_KEY);
      expect(m.uniforms.uEdgeInk!.value).toBeLessThanOrEqual(INK_RIBBON_EDGE_INK_MAX);
      // the program key parameters three derives from the material all agree (one WebGLProgram)
      expect([m.side, m.transparent, m.fog, m.defines ?? {}, m.glslVersion, m.toneMapped]).toEqual([mats[0]!.side, mats[0]!.transparent, mats[0]!.fog, mats[0]!.defines ?? {}, mats[0]!.glslVersion, mats[0]!.toneMapped]);
    }
    expect(mats[0]!.uniforms.uKarakusa!.value).toBeGreaterThan(0);
    expect(mats[1]!.uniforms.uKarakusa!.value).toBe(0);
    expect(mats[2]!.uniforms.uKarakusa!.value).toBe(0);
    expect(burn.smoke.mesh.name).toBe("burn-smoke");
    expect((burn.smoke.mesh.material as THREE.Material).name).toBe("hb_civic_smoke_wb");
    // one stroke per Mint flue, the Burn's lead and its companion
    expect((mint.smoke.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(2);
    expect((burn.smoke.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(2);
    pharos.dispose(); burn.dispose(); mint.dispose();
  });

  it("keeps the Burn plume turned into the lee off the Customs House stairs (P0-09) and its belly the coal amber", () => {
    const burn = new BurnFurnace(burnPlot(), new THREE.Texture(), { woodblock: true });
    const u = createWorldUniforms(), cam = new THREE.PerspectiveCamera();
    u.uNight.value = 1;
    const lee = plumeLee([10, 0], [0, 0], 0);
    for (const windTo of [[1, 0], [-1, 0], [0, -1]] as const) {
      burn.update(1 / 30, 1, -0.5, false, true, windTo, 0.3, u, cam, 900, lee);
      const want = plumeWind(windTo, 0.3, lee);
      const w = burn.smoke.ribbon!.uWind.value;
      expect(w.x).toBeCloseTo(want.to[0], 9);
      expect(w.y).toBeCloseTo(want.to[1], 9);
      expect(w.z).toBeCloseTo(want.k, 9);
      expect(w.x * lee[0] + w.y * lee[1]).toBeGreaterThan(0);      // never back toward the stairs and the tower
    }
    expect(burn.smoke.ribbon!.uRibbonShape.value.z).toBeGreaterThan(0);   // the lean from the start
    const under = burn.smoke.ribbon!.uRibbonUnder.value, coal = new THREE.Color(INK_RIBBON_UNDER);
    expect(under.g / under.r).toBeCloseTo(coal.g / coal.r, 6);
    burn.dispose();
  });

  it("Phase 2 remediation: the civic smoke is a steady tapered wisp (no tone ladder, no end-on fan, the companion fades out)", () => {
    // the civic stroke (uKarakusa < 0.5) lights one edge for the whole strip, never a sign that flips with the local slope
    expect(INK_RIBBON_VERT).toContain("float civ = 1.0 - step(0.5, uKarakusa);");
    expect(INK_RIBBON_VERT).toContain("vLit = position.x * mix(lit, edge * (0.6 + 0.3 * abs(lit)), civ);");
    // the periodic terminator swing is gentler on the civic smoke (0.07) than on the Pharos (0.2, unchanged)
    expect(INK_RIBBON_FRAG).toContain("mix(0.07, 0.2, step(0.5, uKarakusa)) * sin(");
    // the strip tapers where it turns end-on to the eye; the companion fades on its own strip (position.y), placed by s
    expect(INK_RIBBON_VERT).toContain("hw *= 1.0 - 0.85 * smoothstep(0.72, 0.96, endOn);");
    expect(INK_RIBBON_VERT).toContain("vUv = vec2(position.x, position.y);");
    expect(INK_RIBBON_VERT).toContain("float s = position.y * mix(0.66 + 0.22 * aSeed.z, 1.0, lead);");
    // the Mint's lobes sit about as far apart (lobes per stroke) as the Pharos's, not a 47-lobe caterpillar
    expect(MINT_SMOKE_GRAIN).toBeGreaterThanOrEqual(3.5);
    const pharosLobes = (WB_RIBBON_PHAROS.rise + 0.5 * WB_RIBBON_PHAROS.drift) / WB_RIBBON_PHAROS.grain;
    const mint = new MintWorks(mintPlot(), new THREE.Texture(), { woodblock: true });
    const u = createWorldUniforms();
    mint.update(1 / 30, 0.7, false, true, [1, 0], 0.3, u);
    const R = mint.smoke.ribbon!, mintLobes = (R.uRibbonShape.value.x + 0.5 * R.uRibbonShape.value.y) / R.uRibbonGrain.value;
    expect(R.uRibbonGrain.value).toBe(MINT_SMOKE_GRAIN);
    expect(mintLobes).toBeLessThan(1.3 * pharosLobes);
    expect(mintLobes).toBeGreaterThan(0.6 * pharosLobes);
    expect(R.uKarakusa.value).toBe(0);
    mint.dispose();
    // the Burn: a slim crown and a short downwind run under a tall climb, at every level and dominance
    for (const s of [0, 0.7, 1.4]) for (const dom of [0, 1]) {
      const b = burnPlumeShape(s, dom);
      expect(b.drift / b.rise, `s ${s} dom ${dom}`).toBeLessThan(0.55);
      expect(0.5 * b.size1, `crown s ${s} dom ${dom}`).toBeLessThan(7);   // (was up to 10.2 m)
    }
    const burn = new BurnFurnace(burnPlot(), new THREE.Texture(), { woodblock: true });
    burn.update(1 / 30, 1, -1, false, true, [1, 0], 0.3, u, new THREE.PerspectiveCamera(), 900, plumeLee([10, 0], [0, 0], 0));
    const W = burn.smoke.ribbon!.uRibbonWidth.value, S = burn.smoke.ribbon!.uRibbonShape.value;
    expect(W.y).toBeLessThan(6.5);                                   // crown half-width (was up to ~9 m)
    expect(W.z).toBeLessThan(0.7 * W.y);                             // the companion stays close
    expect(S.y).toBeLessThan(0.55 * S.x);                            // drift under the climb
    expect(S.z).toBeGreaterThan(0);                                  // P0-09's lean from the start, kept
    burn.dispose();
  });

  it("breathes the coal bed on a slow pulse under 0.25 Hz, still under reduced motion, never above the civic cap", () => {
    expect(BURN_COAL_PULSE.hz).toBeLessThan(0.25);
    expect(BURN_COAL_PULSE.depth).toBeLessThanOrEqual(0.15);
    const burn = new BurnFurnace(burnPlot(), new THREE.Texture(), { woodblock: true });
    const u = createWorldUniforms(), cam = new THREE.PerspectiveCamera(), coal = new THREE.Color(BURN_GLOW_WB);
    u.uNight.value = 1;
    const ys: number[] = [];
    for (let i = 0; i < 30 * 14; i++) {
      burn.update(1 / 30, 1, 0, false, true, [1, 0], 0.3, u, cam, 900);
      if (i > 30 * 6) ys.push(lumaOf(coal) * burn.glow.value);
    }
    const lo = Math.min(...ys), hi = Math.max(...ys);
    expect(hi).toBeLessThanOrEqual(CIVIC_FIRE_CAP);
    expect(hi - lo).toBeGreaterThan(0);                              // it breathes
    expect(lo / hi).toBeGreaterThanOrEqual(1 - BURN_COAL_PULSE.depth - 1e-6);   // subtly
    // no faster than the pulse: under 0.25 Hz the bed turns at most ~4 times in 8 s
    let turns = 0;
    for (let i = 2; i < ys.length; i++) if ((ys[i - 1]! - ys[i - 2]!) * (ys[i]! - ys[i - 1]!) < 0) turns++;
    expect(turns).toBeLessThanOrEqual(4);
    const held = burn.glow.value;
    for (let i = 0; i < 30; i++) burn.update(1 / 30, 1, 0, false, false, [1, 0], 0.3, u, cam, 900);
    expect(burn.glow.value).toBeCloseTo(held, 9);                   // reduced motion: the bed holds still
    burn.dispose();
  });
});

describe.skipIf(!GLSLANG)("the v3 civic fire programs compile under glslangValidator (GLSL ES 3.00, three's prefix)", () => {
  const VERT = "#version 300 es\n#define attribute in\n#define varying out\n#define texture2D texture\nprecision highp float;\nprecision highp int;\n"
    + "uniform mat4 modelMatrix;\nuniform mat4 modelViewMatrix;\nuniform mat4 projectionMatrix;\nuniform mat4 viewMatrix;\nuniform mat3 normalMatrix;\nuniform vec3 cameraPosition;\nin vec3 position;\n";
  const FRAG = "#version 300 es\n#define varying in\nlayout(location = 0) out highp vec4 pc_fragColor;\n#define gl_FragColor pc_fragColor\n#define texture2D texture\n"
    + "precision highp float;\nprecision highp int;\nuniform mat4 viewMatrix;\nuniform vec3 cameraPosition;\nuniform bool isOrthographic;\n";
  it("the hono civic flame (vertex + fragment), embers and glints", () => {
    expect(compileGlslBatch([
      { name: "flame.vert", src: VERT + CIVIC_FLAME_VERT },
      { name: "flame.frag", src: FRAG + FLAME_FRAG_WOODBLOCK },
      { name: "ember.frag", src: FRAG + EMBER_FRAG_WOODBLOCK },
      { name: "glint.frag", src: FRAG + GLINT_FRAG_WOODBLOCK },
    ])).toEqual(["", "", "", ""]);
  });
});

describe("burn coins on the woodblock press (Decision #5)", () => {
  it("uploads the last retired coin once and releases its instance buffer", () => {
    const burn = new BurnFurnace(burnPlot(), new THREE.Texture());
    const u = createWorldUniforms(), cam = new THREE.PerspectiveCamera();
    const coins = burn["coins"], disposed = vi.fn();
    coins.addEventListener("dispose", disposed);
    const step = (dt: number, banked: boolean) => burn.update(dt, 1, 0, banked, true, [1, 0], 0, u, cam, 720);
    step(0.1, true);
    expect(coins.instanceMatrix.version).toBe(0);
    step(0.5, false);
    expect(coins.instanceMatrix.version).toBe(1);
    step(2, true);
    expect(coins.instanceMatrix.version).toBe(2);
    step(1, true);
    expect(coins.instanceMatrix.version).toBe(2);
    burn.dispose();
    expect(disposed).toHaveBeenCalledOnce();
  });

  it("prints the coins as MRT solids and keeps the fire, embers, smoke and glow as Pass-B overlays", () => {
    const burn = new BurnFurnace(burnPlot(), new THREE.Texture(), { woodblock: true });
    const mats = new HarbourMaterials(createWorldUniforms());
    mats.setWoodblockMrt(true);
    const coin = burn.group.getObjectByName("burn-coins") as THREE.InstancedMesh;
    expect((coin.material as THREE.Material).userData.wbMrt).toBe(true);
    const glow = (burn as unknown as { glowMat: THREE.Material }).glowMat;
    for (const fx of [burn.flames.mesh.material, burn.embers.points.material, burn.smoke.mesh.material, glow] as THREE.Material[]) {
      expect(fx.userData.wbMrt).toBeUndefined();
    }
    mats.dispose();
    expect((coin.material as THREE.Material).userData.wbMrt).toBeUndefined();
    burn.dispose();
  });
});
