import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  BEAM_DECK, SKY_DECORATIVE_HEXES, SKY_FRONT, TWILIGHT_ARCH, WOODBLOCK_SKY_FRAG, WoodblockSkyDome, type WoodblockSkyState,
} from "./woodblock-sky";
import { DAWN_HORIZON_ROSE, HORIZON_PAPER, inWarmHueGuard, isAlarmScarlet, NIGHT_LUMINANCE_LADDER, WOODBLOCK_MOODS } from "../world/woodblock-palette";

const state = (over: Partial<WoodblockSkyState> = {}): WoodblockSkyState => ({
  sunDir: new THREE.Vector3(0, 0.6, -1), sunVis: 1, moonDir: new THREE.Vector3(0.5, 0.4, -0.7), moonVis: 0, moonIllum: 1, waxing: true,
  night: 0, storm: 0, rain: 0, lightning: 0, flashAz: 0, stars: 0, time: 0,
  zenith: new THREE.Color(WOODBLOCK_MOODS.noon.skyZenith), horizon: new THREE.Color(WOODBLOCK_MOODS.noon.skyHorizon),
  haze: new THREE.Color(WOODBLOCK_MOODS.noon.skyHorizon).lerp(new THREE.Color(WOODBLOCK_MOODS.noon.paperHighlight), HORIZON_PAPER.haze),
  paper: new THREE.Color(WOODBLOCK_MOODS.noon.paperHighlight), sea: new THREE.Color(WOODBLOCK_MOODS.noon.seaDeep),
  ...over,
});
/** The main() body from a marker to the next. */
const between = (a: string, b: string) => {
  const i = WOODBLOCK_SKY_FRAG.indexOf(a), j = WOODBLOCK_SKY_FRAG.indexOf(b, i + 1);
  expect(i, a).toBeGreaterThanOrEqual(0);
  expect(j, b).toBeGreaterThan(i);
  return WOODBLOCK_SKY_FRAG.slice(i, j);
};

describe("W01 / W09 the front's storm shelf and the squall cross the dome", () => {
  it("carries each bearing's side of the front (world-locked, along the wind) and fades back to the global storm at the horizon", () => {
    expect(WOODBLOCK_SKY_FRAG).toContain(`float skyElK = smoothstep(0.0, ${SKY_FRONT.horizonEl.toFixed(4)}, el);`);
    expect(WOODBLOCK_SKY_FRAG).toContain("storm = mix(storm, frontS, uFront.w * skyElK);");
    expect(WOODBLOCK_SKY_FRAG).toContain("uSquall.w * exp(-dot(squallQ, squallQ)) * skyElK");
    expect(SKY_FRONT.horizonEl).toBeLessThanOrEqual(0.012);
    // the storm sky's derivative-taking branch stays uniform: this frame's bound, never the per-bearing share
    expect(WOODBLOCK_SKY_FRAG).toContain("float stormMax = max(uWeather.x, max(max(uFrontStorm.x, uFrontStorm.y) * step(0.001, uFront.w), uSquall.w));");
    expect(WOODBLOCK_SKY_FRAG).not.toContain("if (storm > 0.001");
  });

  it("publishes the front's line from the upwind to the downwind horizon, and nothing without a front", () => {
    const dome = new WoodblockSkyDome();
    const u = dome.material.uniforms;
    const reach = SKY_FRONT.lineK * SKY_FRONT.reachM;
    dome.update(state({ front: { dirX: 0, dirZ: 2, progress: 0, stormFrom: 0, stormTo: 1, k: 1 } }));
    const f = u.uFront!.value as THREE.Vector4;
    expect([f.x, f.y, f.z, f.w]).toEqual([0, 1, -reach, 1]);
    expect((u.uFrontStorm!.value as THREE.Vector2).toArray()).toEqual([0, 1]);
    dome.update(state({ front: { dirX: 0, dirZ: 1, progress: 1, stormFrom: 0, stormTo: 1, k: 1 } }));
    expect(f.z).toBeCloseTo(reach, 6);
    dome.update(state({ front: null, squall: null }));
    expect(f.w).toBe(0);
    expect((u.uSquall!.value as THREE.Vector4).w).toBe(0);
    dome.dispose();
  });

  it("never moves the horizon pigment (One Horizon): the CPU mirror at el 0 ignores the front, squall and twilight", () => {
    const dome = new WoodblockSkyDome();
    dome.update(state({ storm: 0.3 }));
    const base = dome.horizonHaze(new THREE.Color(), 0.2);
    dome.update(state({
      storm: 0.3, front: { dirX: 1, dirZ: 0, progress: 0.4, stormFrom: 0.1, stormTo: 1, k: 1 }, squall: { x: 0, z: -800, k: 1 },
      twilight: { k: 1, shadowTopDeg: 2, antiAz: 1 },
    }));
    const withWeather = dome.horizonHaze(new THREE.Color(), 0.2);
    expect(withWeather.equals(base)).toBe(true);
    dome.dispose();
  });
});

describe("E22 the anti-solar Earth's shadow and Belt of Venus (never meteors)", () => {
  const arch = between("if (uTwilight.x > 0.001) {", "// the bokashi star band");

  it("paints a restrained two-band bokashi at the sky's own value (never brighter), pinned to the horizon at el 0", () => {
    expect(arch).toContain(`smoothstep(0.0, ${TWILIGHT_ARCH.pinEl.toFixed(4)}, el)`);
    expect(arch).toContain(`twY * ${TWILIGHT_ARCH.shadowValue.toFixed(4)} / wbLuma(WB_EARTH_SHADOW)`);
    expect(arch).toContain("WB_BELT_ROSE * (twY / wbLuma(WB_BELT_ROSE))");
    expect(TWILIGHT_ARCH.shadowValue).toBeLessThanOrEqual(1);
    expect(arch).not.toMatch(/fwidth|dFdx|dFdy/);
    expect(arch).toContain("cos(az - uTwilight.z)");
  });

  it("uses only warm-hue-safe, non-scarlet pigments (the Belt is dawn's rose-pearl)", () => {
    expect(TWILIGHT_ARCH.rose).toBe(DAWN_HORIZON_ROSE);
    for (const hex of [TWILIGHT_ARCH.earthShadow, TWILIGHT_ARCH.rose, BEAM_DECK.tint]) {
      expect(isAlarmScarlet(hex), hex).toBe(false);
      expect(inWarmHueGuard(hex), hex).toBe(false);
      expect(SKY_DECORATIVE_HEXES).toContain(hex);
    }
  });

  it("never draws meteors or constellation lines", () => {
    expect(WOODBLOCK_SKY_FRAG).not.toMatch(/meteor|constellation/i);
  });

  it("converts the twilight window's band degrees into the arch's top (rad)", () => {
    const dome = new WoodblockSkyDome();
    dome.update(state({ twilight: { k: 0.8, shadowTopDeg: 2, antiAz: 0.5 } }));
    const t = dome.material.uniforms.uTwilight!.value as THREE.Vector4;
    expect(t.x).toBeCloseTo(0.8, 9);
    expect(t.y).toBeCloseTo(THREE.MathUtils.degToRad(2 * TWILIGHT_ARCH.scale), 9);
    expect(t.z).toBeCloseTo(0.5, 9);
    dome.update(state());
    expect(t.x).toBe(0);
    dome.dispose();
  });
});

describe("the PSI beam on the storm deck (Alert+ nights)", () => {
  const deck = between("// ---- the PSI beam on the storm deck", "// P1-07 four receding craggy shakkei ranges");

  it("lifts the deck's underside in two carved flat tones, the lamp's value never its hue, under the lantern rung", () => {
    expect(deck).toContain(`smoothstep(${BEAM_DECK.storm[0].toFixed(4)}, ${BEAM_DECK.storm[1].toFixed(4)}, storm) * smoothstep(0.35, 0.8, night)`);
    expect(deck).toContain("min(wbLuma(uBeamCol), 1.0)");
    expect(deck).not.toMatch(/uBeamCol\s*\*/);
    expect(deck).toContain("0.5 * smoothstep(0.18, 0.24, field) + 0.5 * smoothstep(0.5, 0.56, field)");
    expect(deck).toContain(`max(${BEAM_DECK.rung.toFixed(4)} * uWbLadderRef - wbLuma(col), 0.0)`);
    expect(BEAM_DECK.rung).toBeLessThan(NIGHT_LUMINANCE_LADDER.moonLit);
    expect(deck).not.toMatch(/fwidth|dFdx|dFdy|uTime/);   // turns with the beam alone (held under reduced motion)
  });

  it("reads the beam's own uniforms by reference once bound", () => {
    const dome = new WoodblockSkyDome();
    const beam = {
      uBeamPos: { value: new THREE.Vector3(-108, 88, -86) }, uBeamAngle: { value: 1 },
      uBeamCol: { value: new THREE.Color(1, 0.9, 0.7) }, uBeamShape: { value: new THREE.Vector4(500, 0.07, 0.03, 0) },
    };
    dome.bindBeam(beam);
    for (const k of ["uBeamPos", "uBeamAngle", "uBeamCol", "uBeamShape"] as const) expect(dome.material.uniforms[k]).toBe(beam[k]);
    dome.dispose();
  });
});
