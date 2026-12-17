import { readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { describe, expect, it } from "vitest";
import manifestJson from "../../../public/harbour/kit/manifest.json";
import airDrafts from "../sim/hull-air-drafts.json";
import { assertRigAirDrafts, type AirDraftRow } from "../../../scripts/harbour/rig-air-draft.mjs";
import { HULL_PROPORTION_VARIANCE, hullProportions } from "./proportions";
import { approach, indexVariants, MOORED_LIT, pegLampsLive, pickInBucket, pickVariant, sternLampLit, targetSwing, wreckScale } from "./variants";

const HULLS = [
  { id: "usd_fisher_skiff", family: "usd", class: "skiff" },
  { id: "usd_coaster_boat", family: "usd", class: "boat" },
  { id: "usd_grain_flagship", family: "usd", class: "flagship" },
  { id: "eur_greek_boat", family: "eur", class: "boat" },
  { id: "eur_greek_large", family: "eur", class: "large" },
  { id: "gold_bireme_medium", family: "gold", class: "medium" },
  { id: "other_sprit_skiff", family: "other", class: "skiff" },
];

describe("pickVariant", () => {
  const idx = indexVariants(HULLS);
  it("uses the family's own class when present", () => {
    expect(pickVariant(idx, "eur", "boat")).toBe("eur_greek_boat");
    expect(pickVariant(idx, "usd", "flagship")).toBe("usd_grain_flagship");
  });
  it("keeps the family silhouette at the nearest class", () => {
    expect(pickVariant(idx, "eur", "flagship")).toBe("eur_greek_large");
    expect(pickVariant(idx, "eur", "skiff")).toBe("eur_greek_boat");
    expect(pickVariant(idx, "gold", "skiff")).toBe("gold_bireme_medium");
  });
  it("unknown families fall back to the workboat", () => {
    expect(pickVariant(idx, "martian", "skiff")).toBe("other_sprit_skiff");
  });
});

describe("targetSwing", () => {
  it("is negative (starboard tack, boom to port) with the wind on the starboard side", () => {
    // heading 0 = bow +z; starboard = (-1, 0) i.e. west; wind FROM west = heading -π/2
    expect(targetSwing(0, -Math.PI / 2, 1)).toBeLessThan(0);
    expect(targetSwing(0, Math.PI / 2, 1)).toBeGreaterThan(0);
  });
  it("grows from close-hauled to running and vanishes when furled", () => {
    const close = Math.abs(targetSwing(0, 0.7, 1)), run = Math.abs(targetSwing(0, Math.PI - 0.05, 1));
    expect(close).toBeLessThan(run);
    expect(run).toBeLessThanOrEqual(0.9 + 1e-9);
    expect(targetSwing(0, 1, 0)).toBeCloseTo(0);
  });
  it("approach is rate limited", () => {
    expect(approach(0, 1, 0.1)).toBeCloseTo(0.1);
    expect(approach(0.95, 1, 0.1)).toBe(1);
  });
  it("wreck scale grows with peak cap", () => {
    expect(wreckScale(1e7)).toBeLessThan(wreckScale(1e10));
    expect(wreckScale(null)).toBeGreaterThan(0);
  });
});

describe("sternLampLit", () => {
  const ids = Array.from({ length: 2000 }, (_, i) => `coin-${i}`);
  it("never lights a lamp for a coin without a peg reading", () => {
    for (const id of ids) for (const at of ["under-way", "anchored", "moored"] as const) expect(sternLampLit({ id, nullPeg: true }, at)).toBe(false);
  });
  it("lights every hull with a reading under way and at anchor", () => {
    for (const id of ids) {
      expect(sternLampLit({ id, nullPeg: false }, "under-way")).toBe(true);
      expect(sternLampLit({ id, nullPeg: false }, "anchored")).toBe(true);
    }
  });
  it("lights only a deterministic minority of moored hulls with a reading", () => {
    const lit = ids.filter((id) => sternLampLit({ id, nullPeg: false }, "moored")).length / ids.length;
    expect(lit).toBeGreaterThan(MOORED_LIT - 0.05);
    expect(lit).toBeLessThan(MOORED_LIT + 0.05);
    expect(sternLampLit({ id: "x", nullPeg: false }, "moored")).toBe(sternLampLit({ id: "x", nullPeg: false }, "moored"));
  });
  it("never lights a stern or anchor lamp for tokenized funds regardless of nullPeg", () => {
    for (const at of ["under-way", "anchored", "moored"] as const) {
      for (const id of ids.slice(0, 40)) {
        expect(sternLampLit({ id, nullPeg: false, listingClass: "tokenized-fund", state: "moored" }, at)).toBe(false);
        expect(sternLampLit({ id, nullPeg: false, listingClass: "core-stablecoin", state: "reserve" }, at)).toBe(false);
        expect(sternLampLit({ id, nullPeg: false, state: "reserve" }, at)).toBe(false);
      }
    }
  });
});

describe("pegLampsLive (D11 neutral pose)", () => {
  it("lights the analytical stern/anchor lamps only while the fleet and peg sources are current", () => {
    const at = (stablecoins: string, pegSummary: string) => pegLampsLive({ stablecoins: { state: stablecoins }, pegSummary: { state: pegSummary } });
    expect(at("current", "current")).toBe(true);
    for (const state of ["stale", "unknown", "unavailable"]) {
      expect(at("current", state), `peg ${state}`).toBe(false);
      expect(at(state, "current"), `fleet ${state}`).toBe(false);
    }
    expect(pegLampsLive(undefined)).toBe(false);
    expect(pegLampsLive({ stablecoins: { state: "current" } })).toBe(false);
  });
});

describe("hullProportions (v3 per-coin mast / beam variance)", () => {
  const ids = Array.from({ length: 600 }, (_, i) => `coin-${i}`);
  it("only ever trims (≤ 5 %), so the planned air draft and beam envelopes hold", () => {
    expect(HULL_PROPORTION_VARIANCE).toBe(0.05);
    for (const id of ids) {
      const p = hullProportions(id);
      for (const k of [p.mast, p.beam]) {
        expect(k).toBeLessThanOrEqual(1);
        expect(k).toBeGreaterThanOrEqual(1 - HULL_PROPORTION_VARIANCE);
      }
      expect(hullProportions(id)).toEqual(p);
    }
    // spread over the whole band, mast and beam independent
    const masts = ids.map((id) => hullProportions(id).mast), beams = ids.map((id) => hullProportions(id).beam);
    expect(Math.max(...masts) - Math.min(...masts)).toBeGreaterThan(0.04);
    expect(Math.max(...beams) - Math.min(...beams)).toBeGreaterThan(0.04);
    expect(masts.filter((m, i) => Math.abs(m - beams[i]) < 1e-9).length).toBeLessThan(ids.length / 10);
  });

  it("keeps the size ladder: a trimmed mast still out-tops the full mast of the class below, family by family", () => {
    const order = ["skiff", "boat", "small", "medium", "large", "flagship"];
    const byFamily = new Map<string, Array<{ cls: number; mast: number }>>();
    for (const h of airDrafts as Array<{ id: string; class: string; masthead_m: number }>) {
      if (h.id.startsWith("titan_")) continue;   // titans keep their own proportions
      const fam = h.id.split("_")[0];
      (byFamily.get(fam) ?? byFamily.set(fam, []).get(fam)!).push({ cls: order.indexOf(h.class), mast: h.masthead_m });
    }
    // a class can hold several hulls (Wave 4A alternates): its LOWEST mast, trimmed, out-tops the class below's TALLEST
    for (const [fam, hulls] of byFamily) {
      const classes = [...new Set(hulls.map((h) => h.cls))].sort((a, b) => a - b);
      for (let i = 1; i < classes.length; i++) {
        const lowest = Math.min(...hulls.filter((h) => h.cls === classes[i]).map((h) => h.mast));
        const tallestBelow = Math.max(...hulls.filter((h) => h.cls === classes[i - 1]).map((h) => h.mast));
        expect(lowest * (1 - HULL_PROPORTION_VARIANCE), `${fam} ${order[classes[i]]}`).toBeGreaterThan(tallestBelow);
      }
    }
  });
});

/** Wave 4A: the Mediterranean USD alternates and the per-coin pick among a class's hulls. */
const WAVE_4A: Readonly<Record<string, string>> = {
  usd_akatos_boat: "boat", usd_lembos_small: "small", usd_ponto_small: "small",
  usd_myoparo_medium: "medium", usd_gaulos_medium: "medium", usd_artemon_large: "large",
};
interface KitHull { id: string; file: string; family: string; class: string; loa_m: number; beam_m: number; lod?: string; nodes: Array<{ name: string; origin: number[] }> }
const KIT = (manifestJson as unknown as { hulls: KitHull[] }).hulls;

describe("per-coin hull pick (Wave 4A)", () => {
  const idx = indexVariants(KIT);
  const ids = Array.from({ length: 3000 }, (_, i) => `coin-${i}`);
  it("lists every crowded USD class's original first, then its alternates", () => {
    expect(idx.usd?.boat).toEqual(["usd_coaster_boat", "usd_akatos_boat"]);
    expect(idx.usd?.small).toEqual(["usd_coaster_small", "usd_lembos_small", "usd_ponto_small"]);
    expect(idx.usd?.medium).toEqual(["usd_corbita_medium", "usd_myoparo_medium", "usd_gaulos_medium"]);
    expect(idx.usd?.large).toEqual(["usd_merchant_large", "usd_artemon_large"]);
    expect(idx.usd?.skiff).toEqual(["usd_fisher_skiff"]);
    expect(idx.usd?.flagship).toEqual(["usd_grain_flagship"]);
  });
  it("spreads coins evenly and deterministically over every variant of a multi-variant USD class", () => {
    for (const cls of ["boat", "small", "medium", "large"] as const) {
      const bucket = idx.usd![cls]!;
      const counts = new Map<string, number>();
      for (const id of ids) {
        const v = pickVariant(idx, "usd", cls, id)!;
        expect(pickVariant(idx, "usd", cls, id)).toBe(v);
        counts.set(v, (counts.get(v) ?? 0) + 1);
      }
      expect([...counts.keys()].sort()).toEqual([...bucket].sort());
      for (const n of counts.values()) expect(Math.abs(n / ids.length - 1 / bucket.length), cls).toBeLessThan(0.04);
    }
  });
  it("falls back to the original without an id, and leaves single-hull families and titans untouched", () => {
    for (const cls of ["boat", "small", "medium", "large"] as const) expect(pickVariant(idx, "usd", cls)).toBe(idx.usd![cls]![0]);
    expect(pickVariant(idx, "usd", "small", "")).toBe("usd_coaster_small");
    expect(pickInBucket(["only"], "coin-1")).toBe("only");
    for (const id of ids.slice(0, 200)) {
      expect(pickVariant(idx, "eur", "medium", id)).toBe("eur_greek_medium");
      expect(pickVariant(idx, "gold", "skiff", id)).toBe("gold_bireme_medium");
      expect(pickVariant(idx, "other", "small", id)).toBe("other_sprit_small");
      expect(pickVariant(idx, "usd", "skiff", id)).toBe("usd_fisher_skiff");
      expect(pickVariant(idx, "usd", "flagship", id)).toBe("usd_grain_flagship");
    }
    for (const bucket of Object.values(idx.usd ?? {})) for (const v of bucket ?? []) expect(v.startsWith("titan_")).toBe(false);
  });
});

describe("Wave 4A hulls stay inside their class envelopes", () => {
  const originals = (cls: string) => KIT.filter((h) => h.class === cls && h.family !== "titan" && !(h.id in WAVE_4A));
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const boundsCache = new Map<string, Promise<THREE.Box3>>();
  /** Hull-frame bounds of a kit GLB over its set AND furled shapes (boom groups unswung), memoized per file. */
  const bounds = (file: string): Promise<THREE.Box3> => {
    let hit = boundsCache.get(file);
    if (!hit) {
      hit = (async () => {
        const data = readFileSync(`public/harbour/kit/${file}`);
        const gltf = await loader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), "");
        gltf.scene.updateMatrixWorld(true);
        const bb = new THREE.Box3(), v = new THREE.Vector3(), d = new THREE.Vector3();
        gltf.scene.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          const pos = m.geometry.attributes.position, furl = m.morphTargetDictionary?.furl;
          const mp = furl != null ? m.geometry.morphAttributes.position?.[furl] : undefined;
          for (let i = 0; i < pos.count; i++) {
            bb.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
            if (mp) {
              d.fromBufferAttribute(mp, i);
              if (!m.geometry.morphTargetsRelative) d.sub(v.fromBufferAttribute(pos, i));
              bb.expandByPoint(v.fromBufferAttribute(pos, i).add(d).applyMatrix4(m.matrixWorld));
            }
          }
          m.geometry.dispose();
        });
        return bb;
      })();
      boundsCache.set(file, hit);
    }
    return hit;
  };
  const masthead = (id: string) => (airDrafts as Array<{ id: string; masthead_m: number }>).find((h) => h.id === id)!.masthead_m;

  it("ships all six, each with its LOD, in the crowded USD classes", () => {
    for (const [id, cls] of Object.entries(WAVE_4A)) {
      const h = KIT.find((k) => k.id === id)!;
      expect(h, id).toBeTruthy();
      expect([h.family, h.class, h.file, h.lod]).toEqual(["usd", cls, `hull_${id}.glb`, `hull_${id}_lod.glb`]);
      for (const n of ["sail_main", "sail_cover", "bow_cleat", "stern_cleat", "masthead_light", "stern_lantern", "_heel", "flag"]) {
        expect(h.nodes.some((x) => x.name === n), `${id} ${n}`).toBe(true);
      }
    }
  });

  it("keeps the class LOA, the class's published beam and air draft, and the class's overhangs", async () => {
    for (const [id, cls] of Object.entries(WAVE_4A)) {
      const h = KIT.find((k) => k.id === id)!, ref = originals(cls);
      expect(ref.length, cls).toBeGreaterThan(0);
      expect(h.loa_m, id).toBe(ref[0].loa_m);
      expect(h.beam_m, id).toBeLessThanOrEqual(Math.max(...ref.map((r) => r.beam_m)));
      // the bridge planner's air draft for the class is its tallest measured masthead (sim/bridges.ts hullProfile)
      const airDraft = Math.max(...ref.map((r) => masthead(r.id)));
      expect(masthead(id), id).toBeLessThanOrEqual(airDraft);
      const own = await bounds(h.file);
      expect(own.max.y, `${id} rig top`).toBeLessThanOrEqual(airDraft);
      const env = new THREE.Box3();
      for (const r of ref) env.union(await bounds(r.file));
      expect(own.min.x, `${id} stern overhang`).toBeGreaterThanOrEqual(env.min.x - 1e-3);
      expect(own.max.x, `${id} bow overhang`).toBeLessThanOrEqual(env.max.x + 1e-3);
      const lod = await bounds(h.lod!);
      expect(lod.max.y, `${id} LOD top`).toBeLessThanOrEqual(airDraft);
    }
  }, 60_000);
});

describe("rig air-draft guard (Gate 4 #9, build-asset-registry.mjs)", () => {
  it("passes the shipped kit: every hull's real rigged peak is under her class's bridge air draft", async () => {
    const rows = await assertRigAirDrafts(".");
    expect(rows).toHaveLength(KIT.length);
    // the lateens' yard peaks stand above their own recorded masthead, covered by a taller class peer
    for (const id of ["usd_akatos_boat", "usd_lembos_small", "usd_myoparo_medium"]) {
      const r = rows.find((x) => x.id === id)!;
      expect(r.peak, id).toBeGreaterThan((airDrafts as AirDraftRow[]).find((h) => h.id === id)!.masthead_m);
    }
  }, 60_000);

  it("fails the build when a peer edit lowers a class's clearance below a lateen yard peak", async () => {
    const lowered = (airDrafts as AirDraftRow[]).map((h) => h.class === "boat" ? { ...h, masthead_m: Math.min(h.masthead_m, 7.4) } : h);
    await expect(assertRigAirDrafts(".", lowered)).rejects.toThrow(/usd_akatos_boat peak 7\.\d+ m > 7\.400 m/);
  }, 60_000);
});
