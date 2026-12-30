import * as THREE from "three";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { compileGlslBatch, GLSL3_FRAG_PREFIX, GLSL3_VERT_PREFIX, GLSLANG } from "../test-support/glslang";
import { createWoodblockSurface } from "./shaders/woodblock-programs";
import { hexToHsl, inWarmHueGuard, isAlarmScarlet } from "./woodblock-palette";
import { NILOMETER_GAUGE, NILOMETER_GLSL, NILOMETER_INKS, NILOMETER_PROGRAM } from "./port-monuments";
import {
  TIDE_STONE_DAYS, TIDE_STONE_GLSL, TIDE_STONE_INKS, TIDE_STONE_PROGRAM, TIDE_STONE_READING_KEY, TIDE_STONE_STATE, TIDE_STONE_TEXELS,
  TideStone, WB_ARCH_ANCHORS, encodeTideStoneHistory, patchWoodblockArch, readWatchedDays, tideStoneCarved, tideStoneColumns,
  tideStoneSummary, utcDay,
} from "./tide-stone";

const DAY = 86_400;
/** 2026-12-20 00:00 UTC. */
const T0 = Date.UTC(2026, 11, 20) / 1000;
const day0 = utcDay(T0);
const obs = (daysAgo: number, score: number, methodologyVersion = "psi-1", offsetSec = 0) =>
  ({ date: T0 - daysAgo * DAY + offsetSec, score, methodologyVersion });
const FRESH = { fresh: true, atSec: null, methodologyVersion: null } as const;
const texel = (d: Uint8Array, i: number) => [d[i * 4], d[i * 4 + 1], d[i * 4 + 2], d[i * 4 + 3]];

describe("Tide-Stone record (tideStoneColumns / encodeTideStoneHistory)", () => {
  it("carves 30 UTC day columns ending on the newest observation, oldest on the left", () => {
    const history = [obs(0, 80), obs(1, 60), obs(29, 40), obs(30, 99)];
    const cols = tideStoneColumns(history, null, null, FRESH)!;
    expect(cols).toHaveLength(TIDE_STONE_DAYS);
    expect(cols[29].day).toBe(day0);
    expect(cols[0].day).toBe(day0 - 29);
    expect(cols[0].score).toBe(40);          // 29 days ago: the leftmost column
    expect(cols[28].score).toBe(60);
    expect(cols[29].score).toBe(80);
    expect(cols.filter((c) => c.score != null)).toHaveLength(3);   // 30 days ago falls off the stone
    const d = encodeTideStoneHistory(history, null, null, FRESH);
    expect(d).toHaveLength(TIDE_STONE_TEXELS * 4);
    expect(texel(d, 29)).toEqual([Math.round(0.8 * 255), TIDE_STONE_STATE.valid, 0, 0]);
    expect(texel(d, 0)).toEqual([Math.round(0.4 * 255), TIDE_STONE_STATE.valid, 0, 0]);
    expect(texel(d, 5)).toEqual([0, TIDE_STONE_STATE.none, 0, 0]);
    expect(texel(d, 30)).toEqual([0, 0, 0, 0]);
    expect(texel(d, 31)).toEqual([0, 0, 0, 0]);
    expect(tideStoneCarved(d)).toBe(true);
  });

  it("keeps the latest observation of a UTC day, clamps scores and ignores malformed rows", () => {
    const history = [obs(2, 50, "psi-1", 100), obs(2, 70, "psi-1", 5000), obs(2, 10, "psi-1", 50),
      { date: Number.NaN, score: 90 }, { date: T0, score: Number.POSITIVE_INFINITY }, { date: -5, score: 20 }, obs(1, 140), obs(0, -3)];
    const cols = tideStoneColumns(history as never, null, null, FRESH)!;
    expect(cols[27].score).toBe(70);
    expect(cols[28].score).toBe(100);
    expect(cols[29].score).toBe(0);
  });

  it("places the live current score on its own day (rightmost, highlighted), overriding that day's history", () => {
    const history = [obs(1, 60), obs(0, 61)];
    const live = { fresh: true, atSec: T0 + 3600, methodologyVersion: "psi-1" };
    const cols = tideStoneColumns(history, 72.5, null, live)!;
    expect(cols[29]).toMatchObject({ day: day0, score: 72.5, live: true });
    expect(cols.filter((c) => c.live)).toHaveLength(1);
    const d = encodeTideStoneHistory(history, 72.5, null, live);
    expect(texel(d, 29)[3]).toBe(255);
    expect(texel(d, 28)[3]).toBe(0);
    // a live score a day newer than the record shifts the stone one column left
    const next = tideStoneColumns(history, 50, null, { ...live, atSec: T0 + DAY + 60 })!;
    expect(next[29]).toMatchObject({ day: day0 + 1, score: 50, live: true });
    expect(next[28].score).toBe(61);
    // without a computation time the live score is not placed
    expect(tideStoneColumns(history, 50, null, FRESH)![29]).toMatchObject({ score: 61, live: false });
  });

  it("marks methodology breaks (G 255) where an observation's version differs from the previous observed column", () => {
    const history = [obs(5, 50, "psi-1"), obs(4, 52, "psi-1"), obs(2, 55, "psi-2"), obs(1, 56, "psi-2"), obs(0, 57, "psi-3")];
    const cols = tideStoneColumns(history, null, null, FRESH)!;
    expect(cols.filter((c) => c.methodBreak).map((c) => c.day)).toEqual([day0 - 2, day0]);
    const d = encodeTideStoneHistory(history, null, null, FRESH);
    expect(texel(d, 27)[1]).toBe(TIDE_STONE_STATE.methodBreak);
    expect(texel(d, 29)[1]).toBe(TIDE_STONE_STATE.methodBreak);
    expect(texel(d, 28)[1]).toBe(TIDE_STONE_STATE.valid);
    expect(texel(d, 24)[1]).toBe(TIDE_STONE_STATE.valid);   // the first observed column never opens a break
  });

  it("gilds the days this browser watched (B 255), on carved and uncarved days alike", () => {
    const watched = new Set([day0, day0 - 3, day0 - 40]);
    const d = encodeTideStoneHistory([obs(0, 80), obs(1, 79)], null, watched, FRESH);
    expect(texel(d, 29)[2]).toBe(255);
    expect(texel(d, 26)).toEqual([0, TIDE_STONE_STATE.none, 255, 0]);
    expect(texel(d, 28)[2]).toBe(0);
  });

  it("carves nothing at all (every byte 0: the dry blank stone) for a stale, unknown or empty record", () => {
    const history = [obs(0, 80), obs(1, 79)];
    const out = new Uint8Array(TIDE_STONE_TEXELS * 4).fill(7);
    expect(encodeTideStoneHistory(history, 80, new Set([day0]), { fresh: false, atSec: T0 }, out)).toBe(out);
    expect(out.every((b) => b === 0)).toBe(true);
    expect(tideStoneCarved(out)).toBe(false);
    for (const h of [[], null, undefined, [{ date: T0, score: Number.NaN }]]) {
      expect(encodeTideStoneHistory(h as never, null, null, FRESH).every((b) => b === 0)).toBe(true);
      expect(tideStoneColumns(h as never, null, null, FRESH)).toBeNull();
    }
    expect(tideStoneColumns(history, null, null, null as never)).toBeNull();
  });
});

describe("Tide-Stone DOM twin (tideStoneSummary)", () => {
  it("says exactly what the stone carves: range, breaks, watched days and the live column", () => {
    const history = [obs(5, 50, "psi-1"), obs(2, 55.25, "psi-2"), obs(1, 56, "psi-2")];
    const text = tideStoneSummary(history, { fresh: true, atSec: T0 + 60, methodologyVersion: "psi-2", score: 58 }, new Set([day0 - 1]));
    expect(text).toBe("Tide-Stone: PSI 50.0 to 58.0 on 4 of 30 days, 2026-11-21 to 2026-12-20 UTC. "
      + "Gold line: methodology psi-1 to psi-2 on 2026-12-18, not comparable across it. 1 watched day gilded at the head. "
      + "Live reading 58.0 is the rightmost column.");
  });

  it("never describes water when the record is stale, unavailable or empty", () => {
    expect(tideStoneSummary([obs(0, 80)], { fresh: false })).toMatch(/stale or unavailable, so no tide is drawn/);
    expect(tideStoneSummary([], { fresh: true })).toMatch(/no dated PSI observations/);
    expect(tideStoneSummary(null, null as never)).toMatch(/stale or unavailable/);
  });
});

describe("readWatchedDays (pharosville.reading.v2, read-only)", () => {
  const store = (raw: unknown) => () => ({ getItem: (k: string) => (k === TIDE_STONE_READING_KEY ? (raw as string | null) : null) });
  const ring = (marks: unknown[]) => JSON.stringify({ v: 2, last: null, marks });

  it("reads the UTC days of the visit marks saved before this visit", () => {
    const now = T0 * 1000 + 5 * 3600_000;
    const days = readWatchedDays(store(ring([[(T0 - 2 * DAY) * 1000 + 1, [], [], "", []], [(T0 - DAY) * 1000 + 9, [], [], "", []],
      [now + 1, [], [], "", []]])), now);
    expect([...days].sort()).toEqual([day0 - 2, day0 - 1]);
  });

  it("never throws: no storage, a blocked store, corrupt JSON, a foreign version or junk marks read as none", () => {
    expect(readWatchedDays(null).size).toBe(0);
    expect(readWatchedDays(() => null).size).toBe(0);
    expect(readWatchedDays(() => { throw new DOMException("denied", "SecurityError"); }).size).toBe(0);
    expect(readWatchedDays(() => ({ getItem: () => { throw new Error("blocked"); } })).size).toBe(0);
    expect(readWatchedDays(store("{nope")).size).toBe(0);
    expect(readWatchedDays(store(JSON.stringify({ v: 1, marks: [[T0 * 1000]] }))).size).toBe(0);
    expect(readWatchedDays(store(JSON.stringify({ v: 2, marks: "x" }))).size).toBe(0);
    expect(readWatchedDays(store("x".repeat(70 * 1024))).size).toBe(0);
    expect(readWatchedDays(store(ring([null, "a", [Number.NaN], [-4], [{}]])), T0 * 1000).size).toBe(0);
    expect(() => readWatchedDays()).not.toThrow();
  });
});

describe("Tide-Stone and Nilometer pigments (One Scarlet firewall)", () => {
  it.each([...Object.entries(TIDE_STONE_INKS), ...Object.entries(NILOMETER_INKS)])("%s %s is no alarm scarlet and clears the warm-hue guard", (_k, hex) => {
    expect(isAlarmScarlet(hex)).toBe(false);
    expect(inWarmHueGuard(hex)).toBe(false);
    const { hDeg, s } = hexToHsl(hex);
    // a warm pigment (red-led) sits at H >= 36° or is desaturated (S <= 0.44)
    if (hDeg < 90 || hDeg >= 335) expect(hDeg >= 36 || s <= 0.44).toBe(true);
  });
});

describe("carved woodblock programs (patchWoodblockArch)", () => {
  it("inlines the record's geometry and the gauge datum as the GLSL literals", () => {
    expect(TIDE_STONE_GLSL.decl).toContain(`/${TIDE_STONE_TEXELS}.0`);
    expect(TIDE_STONE_GLSL.decl).toContain(`t.x*${TIDE_STONE_DAYS}.0`);
    expect(TIDE_STONE_GLSL.decl.match(new RegExp(`${TIDE_STONE_DAYS - 1}\\.0\\)`, "g"))).toHaveLength(2);
    expect(NILOMETER_GLSL.decl).toContain(`D=${NILOMETER_GAUGE.datum.toFixed(1)};`);
  });

  it("patches hb_wb_arch once (idempotent by name) at its three anchors and refuses a program without them", () => {
    const m = createWoodblockSurface({ kind: "arch", shared: {}, patternAttr: true });
    const src = m.fragmentShader;
    for (const a of Object.values(WB_ARCH_ANCHORS)) expect(src.split(a)).toHaveLength(2);
    patchWoodblockArch(m, { name: TIDE_STONE_PROGRAM, ...TIDE_STONE_GLSL });
    expect(m.name).toBe(TIDE_STONE_PROGRAM);
    const once = m.fragmentShader;
    expect(once).toContain("uniform sampler2D uTideTex;");
    expect(once).toContain("albedo = hbTideStone(albedo, vWbUv, tideGroove);");
    expect(once).toContain("step(0.5, tideGroove)");
    // the carving runs right after the pigment read, the RT1 ink flip right after the object id
    expect(once.indexOf("hbTideStone(albedo, vWbUv")).toBeGreaterThan(once.indexOf(WB_ARCH_ANCHORS.albedo));
    expect(once.indexOf("step(0.5, tideGroove)")).toBeGreaterThan(once.indexOf(WB_ARCH_ANCHORS.ink));
    patchWoodblockArch(m, { name: TIDE_STONE_PROGRAM, ...TIDE_STONE_GLSL });
    expect(m.fragmentShader).toBe(once);
    m.dispose();
    const bare = new THREE.ShaderMaterial({ fragmentShader: "void main() {}" });
    expect(() => patchWoodblockArch(bare, { name: "x", ...TIDE_STONE_GLSL })).toThrow(/anchors missing/);
  });

  it("TideStone binds its 32×1 record, re-encodes only on a changed input, eases in and disposes texture + program", () => {
    const ts = new TideStone();
    expect(ts.texture.image.width).toBe(TIDE_STONE_TEXELS);
    expect(ts.texture.image.height).toBe(1);
    expect(ts.texture.magFilter).toBe(THREE.NearestFilter);
    expect(ts.texture.colorSpace).toBe(THREE.NoColorSpace);
    const m = createWoodblockSurface({ kind: "arch", shared: {} });
    ts.bind(m);
    expect(ts.program).toBe(m);
    expect(m.uniforms.uTideTex.value).toBe(ts.texture);
    expect(m.uniforms.uTideOn).toBe(ts.uniforms.uTideOn);
    const history = [obs(0, 80)];
    const v0 = ts.texture.version;
    expect(ts.set(history, null, null, FRESH)).toBe(true);
    expect(ts.texture.version).toBeGreaterThan(v0);
    expect(ts.set(history, null, null, { fresh: true, atSec: null, methodologyVersion: null })).toBe(false);
    expect(ts.carved).toBe(true);
    ts.step(0.1, false);
    const u = ts.uniforms.uTideOn.value;
    expect(u).toBeGreaterThan(0);
    expect(u).toBeLessThan(1);
    for (let i = 0; i < 200; i++) ts.step(0.1, false);
    expect(ts.uniforms.uTideOn.value).toBe(1);
    // the record goes stale: the stone dries (reduced motion: at once)
    expect(ts.set(history, null, null, { fresh: false })).toBe(true);
    expect(ts.carved).toBe(false);
    ts.step(0.016, true);
    expect(ts.uniforms.uTideOn.value).toBe(0);
    expect(ts.data.every((b) => b === 0)).toBe(true);
    const texDispose = vi.fn(), matDispose = vi.fn();
    ts.texture.addEventListener("dispose", texDispose);
    m.addEventListener("dispose", matDispose);
    ts.dispose();
    expect(texDispose).toHaveBeenCalledOnce();
    expect(matDispose).toHaveBeenCalledOnce();
    expect(ts.program).toBeNull();
  });
});

describe.skipIf(!GLSLANG)("hb_wb_tidestone / hb_wb_nilometer compile under glslangValidator (GLSL ES 3.00)", () => {
  const defs = (d: Record<string, string>) => Object.entries(d).map(([k, v]) => `#define ${k} ${v}`).join("\n");
  const VERT_PREFIX = `
#define attribute in
#define varying out
#define texture2D texture${GLSL3_VERT_PREFIX}precision highp sampler2DShadow;
attribute vec4 color;
`;
  const FRAG_PREFIX = `
#define varying in
#define texture2D texture${GLSL3_FRAG_PREFIX}precision highp sampler2DShadow;
`;
  const programs = [
    [TIDE_STONE_PROGRAM, TIDE_STONE_GLSL],
    [NILOMETER_PROGRAM, NILOMETER_GLSL],
  ] as const;
  const variants = programs.flatMap(([name, glsl]) => [false, true].flatMap((lite) => [true, false].map((patternAttr) => ({ name, glsl, lite, patternAttr }))));
  // every variant's vertex and fragment shader, in order, through one compiler process
  let logs: string[] = [];
  beforeAll(() => {
    logs = compileGlslBatch(variants.flatMap(({ name, glsl, lite, patternAttr }) => {
      const m = patchWoodblockArch(createWoodblockSurface({ kind: "arch", shared: {}, patternAttr, lite }), { name, ...glsl });
      const d = defs({ USE_COLOR_ALPHA: "", ...(m.defines as Record<string, string>) });
      m.dispose();
      return [
        { name: `${name}.vert`, src: `#version 300 es\n${d}${VERT_PREFIX}${m.vertexShader}` },
        { name: `${name}.frag`, src: `#version 300 es\n${d}${FRAG_PREFIX}${m.fragmentShader}` },
      ];
    }));
  }, 30_000);
  it.each(variants.map((v, i) => [`${v.name}${v.lite ? " (HB_LITE)" : ""}${v.patternAttr ? " + pattern ids" : ""}`, i] as const))("%s", (_, i) => {
    expect(logs.slice(i * 2, i * 2 + 2)).toEqual(["", ""]);
  });
});

describe("the shipped Tide-Stone (public/harbour/lighthouse.glb)", () => {
  it("is a <= 60-triangle hb_opaque tablet facing the sea, its TEXCOORD_0 u = day (left -> right), v = PSI (foot -> head)", async () => {
    const { readFileSync } = await import("node:fs");
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    const { MeshoptDecoder } = await import("three/examples/jsm/libs/meshopt_decoder.module.js");
    const buf = readFileSync("public/harbour/lighthouse.glb");
    const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "");
    gltf.scene.updateMatrixWorld(true);
    const ts = gltf.scene.getObjectByName("tide_stone") as THREE.Mesh;
    expect(ts?.isMesh).toBe(true);
    expect((ts.material as THREE.Material).name).toBe("hb_opaque");
    expect((ts.geometry.index?.count ?? ts.geometry.getAttribute("position").count) / 3).toBeLessThanOrEqual(60);
    const pos = ts.geometry.getAttribute("position"), uv = ts.geometry.getAttribute("uv");
    const w = Array.from({ length: pos.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(ts.matrixWorld));
    const x0 = Math.min(...w.map((p) => p.x)), x1 = Math.max(...w.map((p) => p.x));
    const y0 = Math.min(...w.map((p) => p.y)), y1 = Math.max(...w.map((p) => p.y));
    expect(y0).toBeCloseTo(2.2, 2);
    expect(y1).toBeCloseTo(5.4, 2);
    for (let i = 0; i < pos.count; i++) {
      expect(uv.getX(i)).toBeCloseTo((w[i].x - x0) / (x1 - x0), 3);   // seen from the sea (+z), +x is the right
      expect(uv.getY(i)).toBeCloseTo((w[i].y - y0) / (y1 - y0), 3);
    }
    ts.geometry.computeVertexNormals();
    const n = ts.geometry.getAttribute("normal");
    for (let i = 0; i < n.count; i++) expect(n.getZ(i)).toBeGreaterThan(0.9);   // glTF +z = Blender -y: seaward
  });
});
