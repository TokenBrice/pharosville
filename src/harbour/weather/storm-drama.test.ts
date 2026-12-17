import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { getBeamUniforms } from "../beam/uniforms";
import { isAlarmScarlet } from "../world/woodblock-palette";
import { MAX_STORM_STACKS, SpraySystem, STORM_FOAM_HEX, STORM_SPRAY_KEY, stormSprayOf, stormStackAnchors } from "../ocean/spray-system";
import { stormHeel, STORM_HEEL_ADD, STORM_HEEL_MAX } from "../fleet/fleet-system";
import { BACKLIGHT_REACH_DEG, backlitTh, Lightning, PHAROS_CLEAR_DEG, type LightningFrame } from "./lightning";
import { FALL_FRAG_WOODBLOCK, PRECIP_BUDGET, Precipitation, RAIN_NEEDLE_HEX, WOODBLOCK_RAIN, woodblockNeedleSlantDeg } from "./precip";
import { backlightBearing } from "./weather-system";

const SUN = new THREE.Color(1.0, 0.95, 0.85);
const AMB = new THREE.Color(0.35, 0.42, 0.52);

function precip(woodblock?: boolean) {
  const tex = new THREE.Texture();
  return new Precipitation({
    uAOTex: { value: tex }, uAOBounds: { value: new THREE.Vector4() }, uPoolTex: { value: tex }, uPoolBounds: { value: new THREE.Vector4() },
    uWindowGlow: { value: 0 }, beam: getBeamUniforms({ services: new Map() } as unknown as Parameters<typeof getBeamUniforms>[0]), noise: tex,
    ...(woodblock === undefined ? {} : { woodblock }),
  });
}
function rain(p: Precipitation, snow = 0) {
  const camera = new THREE.PerspectiveCamera(30, 1.6, 1, 5000);
  camera.position.set(0, 300, 600);
  p.update({ camera, distance: 650, target: new THREE.Vector3(), rain: 1, snow, wind: new THREE.Vector2(0.8, -0.4), spray: 0, flash: 0,
    ambient: new THREE.Color(0.3, 0.3, 0.35), time: 3, viewport: new THREE.Vector2(1600, 1000), budget: PRECIP_BUDGET.high });
  return (p.fall.material as THREE.ShaderMaterial).uniforms;
}

describe("v3 woodblock rain needles", () => {
  it("keeps the v2 fall program untouched and gives v3 its own needle fragment", () => {
    const v2 = precip(), off = precip(false), v3 = precip(true);
    const m2 = v2.fall.material as THREE.ShaderMaterial, m3 = v3.fall.material as THREE.ShaderMaterial;
    expect(m2.fragmentShader).not.toBe(FALL_FRAG_WOODBLOCK);
    expect((off.fall.material as THREE.ShaderMaterial).fragmentShader).toBe(m2.fragmentShader);
    expect(m2.name).toBe("hb_weather_fall");
    expect(m3.fragmentShader).toBe(FALL_FRAG_WOODBLOCK);
    expect(m3.vertexShader).toBe(m2.vertexShader);
    expect(m2.uniforms.uNeedleCol).toBeUndefined();
    expect(`#${(m3.uniforms.uNeedleCol!.value as THREE.Color).getHexString()}`).toBe(RAIN_NEEDLE_HEX);
    expect(isAlarmScarlet(RAIN_NEEDLE_HEX)).toBe(false);
    // `half` is reserved in GLSL ES: never an identifier in the needle program
    expect(FALL_FRAG_WOODBLOCK).not.toMatch(/\bhalf\b/);
    expect(FALL_FRAG_WOODBLOCK).toMatch(/uniform vec3 uNeedleCol;/);
    for (const p of [v2, off, v3]) p.dispose();
  });

  it("leans v3 needles at one near-vertical woodcut angle down the live wind and cuts them longer, leaving the splashes' wind and v2 alone", () => {
    const v2 = precip(), v3 = precip(true);
    const u2 = rain(v2), u3 = rain(v3);
    const ground3 = (v3.ground.material as THREE.ShaderMaterial).uniforms;
    expect(u2.uWindV!.value).toBe((v2.ground.material as THREE.ShaderMaterial).uniforms.uWindV!.value);
    const shared = ground3.uWindV!.value as THREE.Vector2, needle = u3.uWindV!.value as THREE.Vector2;
    // down the wind, at the Hiroshige lean (not the drift's ~50° sideways slash)
    expect(needle.clone().normalize().dot(shared.clone().normalize())).toBeCloseTo(1, 6);
    const lean = THREE.MathUtils.radToDeg(Math.atan(needle.length() / (u3.uFall!.value as THREE.Vector3).x));
    expect(lean).toBeCloseTo(woodblockNeedleSlantDeg(new THREE.Vector2(0.8, -0.4)), 6);
    expect(lean).toBeGreaterThanOrEqual(WOODBLOCK_RAIN.minSlantDeg);
    expect(lean).toBeLessThanOrEqual(WOODBLOCK_RAIN.maxSlantDeg);
    expect((u2.uWindV!.value as THREE.Vector2).x).toBeCloseTo(shared.x, 5);
    expect((u3.uFall!.value as THREE.Vector3).z).toBeCloseTo((u2.uFall!.value as THREE.Vector3).z * WOODBLOCK_RAIN.exposure, 6);
    // all snow: the flakes keep the common drift
    const snow = rain(v3, 1e6);
    expect((snow.uWindV!.value as THREE.Vector2).x).toBeCloseTo(shared.x, 3);
    v2.dispose(); v3.dispose();
  });
});

describe("v3 DEWS DANGER lightning back-lights the Pharos", () => {
  const frame = (over: Partial<LightningFrame> = {}): LightningFrame => ({
    dt: 1 / 60, rate: 60, strikeKm: [2, 18], suppressed: false, camera: new THREE.PerspectiveCamera(), horizon: 1500,
    halfFovDeg: 25, bandTopDeg: 5, fwdAz: 0, night: 0, avoidTh: -6, ...over,
  });

  it("stands every back-lit strike just beside the tower, clear of its ±4°, inside the view", () => {
    for (let i = 0; i <= 50; i++) for (const side of [-1, 1]) for (const behind of [-18, -6, 0, 9, 19]) {
      const th = backlitTh(i / 50, side, behind, 21);
      expect(Math.abs(th - behind)).toBeGreaterThanOrEqual(PHAROS_CLEAR_DEG);
      expect(Math.abs(th - behind)).toBeLessThanOrEqual(PHAROS_CLEAR_DEG + 0.5 + BACKLIGHT_REACH_DEG + 1e-9);
      expect(Math.abs(th)).toBeLessThanOrEqual(21 + 1e-9);
    }
  });

  it("breaks the flash right behind the tower on a back-lit strike, and dims it at night (Law 4)", () => {
    // Pin Date.now() so day and night draw the identical RNG seed instead of racing a 1 ms clock tick.
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    let day: Lightning | undefined, night: Lightning | undefined, plain: Lightning | undefined;
    try {
      day = new Lightning(); night = new Lightning();
      day.strikeNow(); day.update(frame({ backlightTh: -6 }));
      expect(day.backlit).toBe(true); expect(day.flashTh).toBe(-6);
      night.strikeNow(); night.update(frame({ backlightTh: -6, night: 1 }));
      expect(night.backlit).toBe(true);
      expect(night.flash).toBeLessThan(day.flash + 1e-9);
      plain = new Lightning();
      plain.strikeNow(); plain.update(frame());
      expect(plain.backlit).toBe(false);
      expect(Math.abs(plain.flashTh - -6)).toBeGreaterThanOrEqual(PHAROS_CLEAR_DEG - 1e-9);
    } finally {
      nowSpy.mockRestore();
      for (const l of [day, night, plain]) l?.dispose();
    }
  });

  it("is v3 DANGER only, and only with the tower in the strike span", () => {
    expect(backlightBearing(false, "DANGER", 3, 25)).toBeNull();
    expect(backlightBearing(true, "WARNING", 3, 25)).toBeNull();
    expect(backlightBearing(true, "DANGER", null, 25)).toBeNull();
    expect(backlightBearing(true, "DANGER", 3, 25)).toBe(3);
    expect(backlightBearing(true, "DANGER", 40, 25)).toBeNull();
  });
});

describe("v3 storm stacks in the one spray draw", () => {
  const crag: Array<[number, number]> = Array.from({ length: 24 }, (_, i) => [-118 + 28 * Math.cos((i / 24) * Math.PI * 2), -72 + 28 * Math.sin((i / 24) * Math.PI * 2)]);
  const shoals: Array<[number, number]> = [[200, 100], [320, 100], [320, 220], [200, 220]];

  it("lays the crag's ledges and the Shoals' stacks with outward normals, within the stack budget", () => {
    const a = stormStackAnchors(crag, shoals);
    expect(a.length).toBeGreaterThan(20); expect(a.length).toBeLessThanOrEqual(MAX_STORM_STACKS);
    for (const [x, z, nx, nz] of a) {
      expect(Math.hypot(nx, nz)).toBeCloseTo(1, 5);
      const c = x < 100 ? [-118, -72] : [260, 160];
      expect((x - c[0]) * nx + (z - c[1]) * nz).toBeGreaterThan(0);
    }
    expect(stormStackAnchors(null, null)).toEqual([]);
    expect(isAlarmScarlet(STORM_FOAM_HEX)).toBe(false);
  });

  it("does nothing at storm 0 (every v2 frame): no plumes, no tint", () => {
    const spray = new SpraySystem();
    spray.setStormOutlines(crag, shoals);
    for (let f = 0; f < 120; f++) spray.step(0.05, f * 0.05, 0.1, 0.9, -0.4, SUN, AMB, 0, false);
    expect(spray.activeCount).toBe(0);
    const u = spray.mesh.material.uniforms;
    expect((u.uAmbient!.value as THREE.Color).equals(AMB)).toBe(true);
    spray.dispose();
  });

  it("throws tall downwind plumes off the windward stacks in a v3 storm, tinted slate-foam, frozen under reduced motion", () => {
    const spray = new SpraySystem();
    spray.setStormOutlines(crag, shoals);
    spray.setStorm(1);
    let top = 0;
    for (let f = 0; f < 200; f++) {
      spray.step(0.05, f * 0.05, 0.1, 0.9, -0.4, SUN, AMB, 0, false);
      const buf = spray.mesh.geometry.getAttribute("aPosSize").array as Float32Array;
      for (let i = 0; i < spray.activeCount; i++) top = Math.max(top, buf[i * 4 + 1]!);
    }
    expect(spray.activeCount).toBeGreaterThan(0);
    expect(spray.activeCount).toBeLessThanOrEqual(spray.maxParticles);
    expect(top).toBeGreaterThan(3);
    expect(spray.mesh.geometry.getAttribute("aMeta").array[2]).toBe(1);
    const amb = spray.mesh.material.uniforms.uAmbient!.value as THREE.Color;
    expect(amb.r).toBeLessThan(AMB.r); expect(amb.b / amb.r).toBeGreaterThan(AMB.b / AMB.r);
    const n = spray.activeCount;
    for (let f = 0; f < 40; f++) spray.step(0.05, 10 + f * 0.05, 0.1, 0.9, -0.4, SUN, AMB, 0, true);
    expect(spray.activeCount).toBe(n);
    spray.setStorm(Number.NaN); expect(spray.stormLevel).toBe(0);
    spray.dispose();
  });

  it("hangs the storm hook on the spray mesh under the symbol the weather looks for, never cloned", () => {
    const spray = new SpraySystem(), scene = new THREE.Scene();
    scene.add(spray.mesh);
    expect(STORM_SPRAY_KEY).toBe(Symbol.for("hb.stormSpray"));
    expect(stormSprayOf(scene)?.target).toBe(spray);
    expect(Object.keys(spray.mesh)).not.toContain(String(STORM_SPRAY_KEY));
    expect(stormSprayOf(spray.mesh.clone())).toBeNull();
    expect(stormSprayOf(new THREE.Scene())).toBeNull();
    spray.dispose();
  });
});

describe("v3 storm heel", () => {
  it("adds heel only past the storm threshold under sail, on her own side, never past the clearance limit", () => {
    expect(stormHeel(0.1, 0.35, 1)).toBe(0);
    expect(stormHeel(0.1, 1, 0)).toBe(0);
    expect(stormHeel(0, 1, 1)).toBe(0);
    expect(stormHeel(0.1, 1, 1)).toBeCloseTo(STORM_HEEL_ADD, 6);
    expect(stormHeel(-0.1, 1, 1)).toBeCloseTo(-STORM_HEEL_ADD, 6);
    expect(stormHeel(0.2, 1, 1)).toBeCloseTo(STORM_HEEL_MAX - 0.2, 6);
    expect(stormHeel(0.3, 1, 1)).toBe(0);
    for (let base = -0.3; base <= 0.3; base += 0.01) for (const storm of [0.4, 0.6, 0.9, 1]) {
      const add = stormHeel(base, storm, 1);
      expect(Math.abs(base + add)).toBeLessThanOrEqual(Math.max(Math.abs(base), STORM_HEEL_MAX) + 1e-9);
      expect(add * base).toBeGreaterThanOrEqual(0);
    }
    expect(stormHeel(0.1, 0.6, 1)).toBeLessThan(stormHeel(0.1, 0.9, 1));
  });
});
