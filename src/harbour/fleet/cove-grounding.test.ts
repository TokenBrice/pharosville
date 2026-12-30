import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { describe, expect, it } from "vitest";
import { bakeGltf, KIND_LAMP, KIND_WINDOW, wreckMetrics } from "./hull-kit";
import { FLEET_LIGHTING } from "./shaders/lighting";
import { waterDraft, wreathHeight } from "./fleet-cove-stage";
import { composeCove, overflowSlots, slotsClear, type CoveDead, type CoveSlot } from "./wreck-cove";

/** One box mesh per material, baked as the wreck kit bakes a cove building. */
function bakeCoveBuilding(...materials: string[]) {
  const scene = new THREE.Group();
  for (const name of materials) {
    const g = new THREE.BoxGeometry(1, 1, 1); g.clearGroups();
    const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ name }));
    mesh.name = `${name}_mesh`;
    scene.add(mesh);
  }
  const baked = bakeGltf({ scene } as unknown as GLTF, [], { wreck: true, loa: 4 });
  const meta = baked.getAttribute("aMeta");
  const kinds = new Set<number>();
  for (let i = 0; i < meta.count; i++) kinds.add(meta.getX(i));
  return kinds;
}

describe("cove building windows (hb_window on the warden's hut and the lifeboat station)", () => {
  it("bakes hb_window as KIND_WINDOW, the lantern glass as KIND_LAMP, the walls opaque", () => {
    expect(bakeCoveBuilding("hb_window")).toEqual(new Set([KIND_WINDOW]));
    expect(bakeCoveBuilding("hb_emissive")).toEqual(new Set([KIND_LAMP]));
    expect(bakeCoveBuilding("hb_opaque")).toEqual(new Set([0]));
  });

  it("routes a wreck-kit window to the window branch, lit on the 0.35 rung, never the lantern flicker", () => {
    const i = FLEET_LIGHTING.indexOf.bind(FLEET_LIGHTING);
    const lantern = i("if (vFleetMisc.z < 4.5 && wWreck)"), stern = i("else if (vFleetMisc.z < 4.5)"), window = i("float wGlow");
    expect(lantern).toBeGreaterThan(0);
    // the wreck lantern branch only takes kind 4; kind 5 falls through both lantern branches to the window branch
    expect(stern).toBeGreaterThan(lantern);
    expect(window).toBeGreaterThan(stern);
    expect(FLEET_LIGHTING).toContain("hbLampGlow(uWindowGlow, wWreck ? 0.35 : hbLampRank(vHbWorld, wJitter))");
    expect(FLEET_LIGHTING).not.toContain("if (vFleetBrand.a < -8.5) outgoingLight");
  });
});

describe("water wrecks stay readable above the sea", () => {
  it("caps a small hull's draft at a third of her height; the big hulks still settle 0.8 m × scale", () => {
    // a skiff and a dinghy (~1.1 m and ~0.8 m above their origins) at their tail scales
    for (const [top, scale] of [[1.1, 0.6], [0.8, 0.56], [1.1, 1]]) {
      const draft = waterDraft(top, scale);
      expect(draft).toBeLessThanOrEqual(top * scale * 0.32 + 1e-9);
      // two thirds of her stands proud of the water: an unmistakable broken hull
      expect(top * scale - draft).toBeGreaterThanOrEqual(top * scale * 0.68 - 1e-9);
    }
    expect(waterDraft(9, 1)).toBeCloseTo(0.8, 9);
    expect(waterDraft(9, 1.2)).toBeCloseTo(0.96, 9);
    expect(waterDraft(-1, 1)).toBe(0);
  });

  it("drafts a #bare skiff or dinghy by her hull, never by the ~2.15 m epitaph post in the full mesh", () => {
    const box = (h: number) => { const g = new THREE.BoxGeometry(1, h, 1); g.translate(0, h / 2, 0); return g; };
    // hull top ~1.1 m (skiff) / ~0.8 m (dinghy), full mesh with the 2.15 m epitaph post above it
    for (const [hullTop, fullTop, scale] of [[1.1, 3.25, 0.58], [0.8, 2.95, 0.58]]) {
      const full = box(fullTop), bare = box(hullTop);
      try {
        const bareTop = wreckMetrics({ full, bare }).hullTop;
        expect(bareTop).toBeCloseTo(hullTop, 6);
        const draft = waterDraft(bareTop, scale);
        const postDraft = waterDraft(wreckMetrics({ full, bare: null }).hullTop, scale);
        expect(draft).toBeLessThan(postDraft);
        // two thirds of her hull stands proud of the waterline (the post's capped draft is far deeper)
        expect(bareTop * scale - draft).toBeGreaterThanOrEqual(bareTop * scale * 0.68 - 1e-6);
        expect(bareTop * scale - draft).toBeGreaterThan(0.15);
        expect(postDraft).toBeGreaterThanOrEqual(0.8 * scale - 1e-9);
      } finally { full.dispose(); bare.dispose(); }
    }
    // no #bare mesh: the full mesh is the hull
    const full = box(4);
    try { expect(wreckMetrics({ full, bare: null }).hullTop).toBeCloseTo(4, 6); } finally { full.dispose(); }
  });

  it("hangs a water slot's wreath above the sea, never on the seabed, and never above its lantern", () => {
    const sea = 0;
    // a water slot: the seabed 3 m down, the lantern 2 m up
    expect(wreathHeight(-3, sea, 1, 2)).toBeGreaterThanOrEqual(sea + 0.35);
    // on the sand: half its size above the footing, as before
    expect(wreathHeight(1.5, sea, 1, 4)).toBeCloseTo(2, 9);
    expect(wreathHeight(1.5, sea, 1, 1.8)).toBeLessThanOrEqual(1.8);
  });
});

describe("Wreck Cove overflow (more dead than authored slots)", () => {
  // a strand of 135 authored slots: sand at z < 0, the sea beyond; the long tail of small boats 9 m apart
  const slots: CoveSlot[] = Array.from({ length: 135 }, (_, i) => ({
    id: `s${i}`, cls: i < 22 ? "medium" : "skiff", x: (i % 22) * 9, z: -6 - Math.floor(i / 22) * 9, h: Math.PI / 2,
    rank: i + 1, kit: i < 22 ? "wreck_capsized" : "wreck_skiff", scale: i < 22 ? 0.6 : 0.6, sits: "sand",
  }) as CoveSlot);
  const env = { coast: (_x: number, z: number) => z, ground: (_x: number, z: number) => (z < 0 ? 1 : -2), inside: (x: number) => x > -60 && x < 260 };
  const dead = (n: number): CoveDead[] => Array.from({ length: n }, (_, i) => ({ id: `d${i}`, name: `D${i}`, symbol: `D${i}`, deathDate: "2022-05", peakMcap: 10 ** (8.9 - i * 0.02) }));

  it.each([135, 136, 137])("stages %s dead without laying one across a neighbour or under the sea", (n) => {
    const pieces = composeCove(dead(n), slots, env).filter((p) => p.coin && p.item !== "wreck_cove_epitaph");
    expect(pieces.length).toBe(n);
    expect(new Set(pieces.map((p) => p.coin!.id)).size).toBe(n);
    const extra = pieces.filter((p) => p.rank >= 135);
    expect(extra).toHaveLength(n - 135);
    for (const p of extra) {
      expect(p.water).toBe(false);
      expect(env.ground(p.x, p.z)).toBeGreaterThanOrEqual(0.2);
      const me: CoveSlot = { id: "x", cls: "skiff", x: p.x, z: p.z, h: p.h, kit: "wreck_skiff", scale: 0.6 };
      for (const s of slots) expect(slotsClear(me, s), `${p.coin!.id} vs ${s.id}`).toBe(true);
    }
  });

  it("leaves a coin off the strand (the Ledger still lists her) rather than overlapping when no spot clears", () => {
    // a strand with no dry ground left beside its tail
    const wet = { ...env, ground: () => -2, coast: () => 5 };
    expect(overflowSlots(slots, 2, wet)).toEqual([]);
    const pieces = composeCove(dead(137), slots, wet).filter((p) => p.coin && p.item !== "wreck_cove_epitaph");
    expect(pieces.length).toBe(135);
  });
});
