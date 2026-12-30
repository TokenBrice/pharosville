import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { HullClass } from "../layout/types";
import { inWarmHueGuard, isAlarmScarlet, NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { WB_SOLID_MRT_INK } from "../world/materials";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { inScarletGuard } from "./livery";
import { ITEM_LOA, KIT_PLAN } from "./wreck-forms";
import { COVE_REGISTER, COVE_SLOTS_MIN } from "../../../scripts/harbour/archipelago/cove";
import register from "virtual:pharosville-cemetery-narratives";
import kitManifest from "../../../public/harbour/kit/manifest.json";
import layout from "../data/layout.json";
import { causeFamily } from "../model/cemetery-classify";
import {
  buildWreath, composeCove, CoveService, drawEpitaph, FAMILY_KIT, drawSigil, EpitaphBoards, formatPeakMcap, formFor, freshDeath, HERO_CAP, heroCauseForm, heroFit, heroForm, heroSpread, isHero,
  PATINA_DAYS, PATINA_FRESH, PATINA_SEPIA, PATINA_VERDIGRIS, SIGIL_FAMILIES, WRECK_TINT, wreckPatina, MEMORIAL_N, MEMORIAL_SCALE, tierPlan, WREATH_RIBBON, type CoveDead, type CoveSlot,
} from "./wreck-cove";
import {
  isWreckAnniversary, TORO_GLOW, TORO_MAX, TORO_PER_COIN, TORO_EMISSIVE, TORO_INK_ANCHOR, TORO_INK_PAPERLESS, TORO_PIGMENTS, TORO_PREVIEW, TORO_REFLECT_CAP, TORO_REFLECT_FRAG, TORO_REFLECT_MIN_PX, TORO_REFLECT_PITCH, TORO_REFLECT_VERT,
  toroAt, toroCount, ToroNagashi, toroReleasedAt, toroSiteFrom,
} from "./toro-nagashi";

// peak caps under the $1B hero line (the hero rule has its own tests below)
const dead: CoveDead[] = Array.from({ length: 88 }, (_, i) => ({ id: `dead-${i}`, name: `Dead ${i}`, symbol: `D${i}`, deathDate: "2022-05", peakMcap: 10 ** (8.9 - i * 0.05) }));
const CLS: HullClass[] = ["large", "large", "large", "medium", "medium", "medium", "medium", "medium", ...Array<HullClass>(16).fill("small"), ...Array<HullClass>(26).fill("boat"), ...Array<HullClass>(38).fill("skiff")];
// a straight beach: the sea at z > 0, dry sand at z < 0, the slots strung along just above the tide line
const slots: CoveSlot[] = CLS.map((cls, i) => ({ id: `wreck-${i}`, cls, x: (i - 44) * 4, z: -3 - (i % 3), h: Math.PI / 2 }));
const env = { coast: (_x: number, z: number) => z, ground: (_x: number, z: number) => (z < 0 ? 1 : -1) };
const count = (items: string[]) => items.reduce<Record<string, number>>((m, k) => ({ ...m, [k]: (m[k] ?? 0) + 1 }), {});

describe("Wreck Cove v2 composition", () => {
  it("follows the kit author's guide, rank by rank", () => {
    const plan = tierPlan(88).map((p) => p.item);
    expect(plan.slice(0, 2)).toEqual(["wreck_great_hulk", "wreck_great_hulk"]);
    expect(plan.slice(2, 4)).toEqual(["wreck_merchant_sunk", "wreck_stern_section"]);
    expect(count(plan.slice(4, 10))).toEqual({ wreck_capsized: 2, wreck_burned: 2, wreck_rib_cage: 2 });
    expect(count(plan.slice(10, 22))).toEqual({ wreck_capsized: 3, wreck_burned: 3, wreck_rib_cage: 2, wreck_mast_stump: 4 });
    expect(count(plan.slice(22))).toEqual({ wreck_skiff: 30, wreck_dinghy: 24, wreck_mast_stump: 6, wreck_rib_cage: 6 });
  });

  it("gives every dead coin one wreck, the biggest on the biggest slots, sized by peak cap within a tier", () => {
    const pieces = composeCove(dead, slots, null);
    const wrecks = pieces.filter((p) => p.coin);
    expect(wrecks.length).toBe(88);
    expect(new Set(wrecks.map((p) => p.coin!.id)).size).toBe(88);
    const byRank = [...wrecks].sort((a, b) => a.rank - b.rank);
    expect(byRank[0].coin!.id).toBe("dead-0");
    expect(slots.find((s) => s.x === byRank[0].x)?.cls).toBe("large");
    expect(byRank[0].scale).toBeGreaterThan(byRank[1].scale);
    // the top 20 keep no post of their own (they stand on the memorial); the rest do
    expect(byRank.slice(0, MEMORIAL_N).every((p) => !p.board)).toBe(true);
    expect(byRank.slice(MEMORIAL_N).every((p) => p.board)).toBe(true);
    expect(byRank.slice(22).every((p) => p.scale >= 0.56 && p.scale <= 0.66)).toBe(true);
  });

  it("raises the memorial above the wrack line: 20 lit posts ~5 m apart facing the sea, the bell between, pennants at the ends", () => {
    const pieces = composeCove(dead, slots, env);
    const posts = pieces.filter((p) => p.item === "wreck_cove_epitaph");
    expect(posts.length).toBe(MEMORIAL_N);
    expect(posts.every((p) => p.lit && p.board && p.scale === MEMORIAL_SCALE)).toBe(true);
    expect(new Set(posts.map((p) => p.coin!.id))).toEqual(new Set(dead.slice(0, MEMORIAL_N).map((d) => d.id)));
    for (const p of posts) {
      expect(p.z).toBeLessThan(-9.5); // above the wrack line (stepped further up where a wreck lies)
      expect(p.z).toBeGreaterThan(-22);
      // the board (+z in the kit) faces the sea (+z here): heading h with -cos(h) ≈ 0 and sin(h) ≈ 1
      expect(Math.sin(p.h)).toBeGreaterThan(0.95);
    }
    const xs = posts.map((p) => p.x).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] < 9) expect(xs[i] - xs[i - 1]).toBeGreaterThan(4.5);
    expect(pieces.filter((p) => p.item === "wreck_cove_bell").length).toBe(1);
    expect(pieces.filter((p) => p.item === "wreck_cove_pennants").length).toBe(2);
    // the sunk merchantman lies in the water, not on the sand
    const sunk = pieces.find((p) => p.item === "wreck_merchant_sunk")!;
    expect(sunk.water).toBe(true);
    expect(sunk.z).toBeGreaterThan(5);
  });

  it("takes the island's authored cove as it is: rank r in its kit, tier scale × the log-cap spread, its memorial arc", () => {
    const plan = tierPlan(88);
    const authored: CoveSlot[] = slots.map((sl, i) => ({ ...sl, rank: 88 - i, kit: plan[87 - i].item, scale: 0.5, sits: i === 87 ? "water" : "sand" }));
    const arc = Array.from({ length: MEMORIAL_N }, (_, i) => ({ rank: i + 1, x: i * 5, z: -12, h: 1.9, scale: MEMORIAL_SCALE }));
    const pieces = composeCove(dead, authored, env, arc);
    const wrecks = pieces.filter((p) => p.item !== "wreck_cove_epitaph");
    expect(wrecks.length).toBe(88);
    const first = wrecks.find((p) => p.rank === 0)!;
    expect(first.item).toBe("wreck_great_hulk");
    expect(first.water).toBe(true); // the slot authored rank 1 (last in the list) sits on the water
    expect(first.scale).toBeCloseTo(0.5 * 1.15, 5);
    expect(wrecks.every((p) => p.scale >= 0.5 * 0.8 - 1e-9 && p.scale <= 0.5 * 1.15 + 1e-9)).toBe(true);
    const posts = pieces.filter((p) => p.item === "wreck_cove_epitaph");
    expect(posts.map((p) => p.coin!.id)).toEqual(dead.slice(0, MEMORIAL_N).map((d) => d.id));
    expect(posts.every((p) => p.lit && p.h === 1.9)).toBe(true);
    // no bell or pennants of ours: the island authors them (layout zones.wreckCove.props, staged by the fleet)
    expect(pieces.some((p) => p.item === "wreck_cove_bell" || p.item === "wreck_cove_pennants")).toBe(false);
  });
});

describe("Wreck Cove stories", () => {
  // the island's authored cove: rank, kit, scale per slot (layout zones.wreckCove)
  const authored: CoveSlot[] = [
    { id: "s1", cls: "flagship", x: 0, z: 0, h: 0, rank: 1, kit: "wreck_great_hulk", scale: 1, sits: "sand" },
    { id: "s2", cls: "large", x: 40, z: 0, h: 0, rank: 2, kit: "wreck_merchant_sunk", scale: 1, sits: "water" },
    ...Array.from({ length: 24 }, (_, i): CoveSlot => ({ id: `t${i}`, cls: "boat", x: 80 + i * 6, z: 0, h: 0, rank: 3 + i, kit: "wreck_skiff", scale: 0.45, sits: "sand" })),
  ];
  const fam = (family: string, i: number): CoveDead => ({ id: `${family}-${i}`, name: family, symbol: family, deathDate: "2023-01", peakMcap: 10 ** (8.9 - i * 0.1), family });

  it("gives each cause family its own form, keeping the slot's footprint", () => {
    expect(formFor("spiral", "wreck_rib_cage", 1, false)).toEqual(["wreck_capsized", 16 / 13]);
    expect(formFor("exploit", "wreck_capsized", 1, false)[0]).toBe("wreck_burned");
    expect(formFor("counterparty", "wreck_capsized", 1, false)[0]).toBe("wreck_stern_section");
    expect(formFor("run", "wreck_capsized", 1, false)[0]).toBe("wreck_mast_stump");
    expect(formFor("wind-down", "wreck_capsized", 1, false)[0]).toBe("wreck_rib_cage");
    expect(formFor("decree", "wreck_capsized", 1, false)[0]).toBe("wreck_great_hulk");
    // the long tail's small boats: turned over and left-to-rot keep small-boat models; the rest shrink to a floor
    expect(formFor("spiral", "wreck_skiff", 0.45, false)[0]).toBe("wreck_dinghy");
    expect(formFor("wind-down", "wreck_dinghy", 0.45, false)[0]).toBe("wreck_skiff");
    expect(formFor("exploit", "wreck_skiff", 0.45, false)[1]).toBeGreaterThanOrEqual(0.22);
    // drained, in the shallows: the merchantman gone down there; no family: the authored wreck
    expect(formFor("run", "wreck_merchant_sunk", 1, true)).toEqual(["wreck_merchant_sunk", 1]);
    expect(formFor(undefined, "wreck_skiff", 0.45, false)).toEqual(["wreck_skiff", 0.45]);
  });

  it("keeps peak-cap rank for place and gives the dead beyond the island's slots a wreck too", () => {
    const deadF = [fam("decree", 0), fam("spiral", 1), ...Array.from({ length: 30 }, (_, i) => fam("wind-down", 2 + i))];
    const pieces = composeCove(deadF, authored, null);
    const wrecks = pieces.filter((p) => p.coin);
    expect(wrecks.length).toBe(32);
    expect(new Set(wrecks.map((p) => `${Math.round(p.x)},${Math.round(p.z)}`)).size).toBe(32);
    const r = (id: string) => wrecks.find((p) => p.coin!.id === id)!;
    expect(r("decree-0")).toMatchObject({ item: "wreck_great_hulk", x: 0 });
    expect(r("spiral-1")).toMatchObject({ item: "wreck_capsized", x: 40, water: true });
    expect(r("wind-down-2").item).toBe("wreck_skiff");
  });

  it("P2-A: lays every $1B+ collapse monumental in her own cause's silhouette, sized by peak cap on one fixed log scale", () => {
    expect(HERO_CAP).toBe(1e9);
    expect(isHero(1e9)).toBe(true);
    expect(isHero(999e6)).toBe(false);
    expect(isHero(null)).toBe(false);
    expect(heroSpread(1e9)).toBeCloseTo(0.9, 9);
    expect(heroSpread(3e10)).toBeCloseTo(1.2, 9);
    expect(heroSpread(2.3e10)).toBeGreaterThan(heroSpread(1.9e10));
    const big = (family: string, peak: number, i: number): CoveDead => ({ id: `${family}-${i}`, name: family, symbol: family, deathDate: "2022-05", peakMcap: peak, family });
    const heroes = [big("decree", 2.3e10, 0), big("spiral", 1.9e10, 1), big("wind-down", 2.3e9, 2), big("spiral", 1.02e9, 3), big("spiral", 8e8, 4)];
    const pieces = composeCove(heroes, authored, null).filter((p) => p.coin);
    const of = (id: string) => pieces.find((p) => p.coin!.id === id)!;
    // killed by decree: the great hulk laid up whole; the rest their cause's own form, never shrunk to a small boat's
    expect(of("decree-0").item).toBe("wreck_great_hulk");
    expect(of("spiral-1").item).toBe("wreck_capsized");
    expect(of("wind-down-2").item).toBe("wreck_rib_cage");
    expect(of("spiral-3").item).toBe("wreck_capsized");
    // under the line: her cause's form at the slot's size (a spiral keel-up: the dinghy, on a small boat's slot)
    expect(of("spiral-4").item).toBe("wreck_dinghy");
    // a hero on a great hulk's slot: the slot's scale × her place on the fixed $1B-$30B log scale
    expect(of("decree-0").scale).toBeCloseTo(heroSpread(2.3e10), 9);
    // a cause hero is as large as the great hulk's reserved plan allows (the compiler keeps that plan clear)
    const [, hs] = heroForm("wreck_skiff", 0.45);
    expect(of("spiral-3").scale).toBeCloseTo(hs * heroFit("wreck_capsized") * heroSpread(1.02e9), 9);
  });

  it("stages the whole register on the island's cove: every dead coin a wreck, the five heroes great hulks", () => {
    const cove = (layout as unknown as { zones: { wreckCove: {
      slots: Array<{ id: string; class: HullClass; position: [number, number, number]; headingRad: number; rank: number; kit: string; scale: number; sits: "sand" | "water" }>;
      memorialArc: Array<{ rank: number; position: [number, number, number]; headingRad: number; scale?: number }>;
      props: Array<{ kind: string; position: [number, number, number]; headingRad: number; scale?: number; lit?: boolean }>;
    } } }).zones.wreckCove;
    const deadAll: CoveDead[] = register.map((d) => ({ id: d.id, name: d.name, symbol: d.symbol, deathDate: d.deathDate,
      peakMcap: d.peakMcap ?? null, family: causeFamily(d as Parameters<typeof causeFamily>[0]) }));
    expect(deadAll).toHaveLength(COVE_REGISTER.length);
    expect(cove.slots).toHaveLength(Math.max(COVE_SLOTS_MIN, COVE_REGISTER.length));
    expect(cove.slots.length).toBeGreaterThanOrEqual(deadAll.length);
    const slotsIn: CoveSlot[] = cove.slots.map((s) => ({ id: s.id, cls: s.class, x: s.position[0], z: s.position[2], h: s.headingRad, rank: s.rank, kit: s.kit, scale: s.scale, sits: s.sits }));
    const arc = cove.memorialArc.map((m) => ({ rank: m.rank, x: m.position[0], z: m.position[2], h: m.headingRad, scale: m.scale ?? MEMORIAL_SCALE }));
    const pieces = composeCove(deadAll, slotsIn, null, arc);
    const wrecks = pieces.filter((p) => p.coin && p.item !== "wreck_cove_epitaph");
    expect(wrecks.length).toBe(deadAll.length);
    expect(new Set(wrecks.map((p) => p.coin!.id)).size).toBe(deadAll.length);
    const heroes = deadAll.filter((d) => isHero(d.peakMcap)).map((d) => d.symbol).sort();
    expect(heroes).toEqual(["BUSD", "FEI", "MIM", "USDN", "UST"]);
    // P2-A hero restoration: every hero lies in her own cause's form; only a decree (or an unknown cause) is the great hulk
    for (const w of wrecks.filter((x) => isHero(x.coin!.peakMcap))) {
      const f = w.coin!.family;
      expect(w.item === "wreck_great_hulk", w.coin!.symbol).toBe(!f || !FAMILY_KIT[f] || f === "decree");
    }
    for (const w of wrecks.filter((x) => !isHero(x.coin!.peakMcap))) expect(w.item === "wreck_great_hulk", w.coin!.symbol).toBe(w.coin!.family === "decree");
    // the five heroes take the first five slots (the biggest), on the strand and in the shallows
    expect(wrecks.filter((w) => w.rank < 5).map((w) => w.coin!.symbol).sort()).toEqual(heroes);
    // no sand wreck below -1 m: authored resting heights (validate.ts proves them against the cove's mesh)
    for (const s of cove.slots.filter((s) => s.sits === "sand")) expect(s.position[1], s.id).toBeGreaterThanOrEqual(-1);
    // the memorial: 20 lit posts on the ridge for the top 20
    const posts = pieces.filter((p) => p.item === "wreck_cove_epitaph");
    expect(posts.length).toBe(MEMORIAL_N);
    expect(posts.every((p) => p.lit && p.board)).toBe(true);
    for (const m of cove.memorialArc) expect(m.position[1]).toBeGreaterThanOrEqual(1.2);
    // the props: every one a cove item of the wreck kit, the hut and the lifeboat station lit
    const kit = new Set(kitManifest.wreck_kit.items.map((it) => it.id));
    expect(cove.props.length).toBeGreaterThanOrEqual(10);
    for (const p of cove.props) expect(kit.has(p.kind) && p.kind.startsWith("wreck_cove_"), p.kind).toBe(true);
    expect(cove.props.filter((p) => p.lit).map((p) => p.kind).sort()).toEqual(["wreck_cove_lifeboat_station", "wreck_cove_warden_hut"]);
    expect(cove.props.filter((p) => p.kind === "wreck_cove_bell")).toHaveLength(1);
    expect(cove.props.filter((p) => p.kind === "wreck_cove_pennants")).toHaveLength(2);
  });

  it("P0-06: ties the wreath with a Bengara ribbon, never the alarm scarlet", () => {
    const mesh = buildWreath();
    const col = mesh.geometry.getAttribute("color");
    const c = new THREE.Color();
    const hexes = new Set<string>();
    for (let i = 0; i < col.count; i++) hexes.add(`#${c.setRGB(col.getX(i), col.getY(i), col.getZ(i)).getHexString(THREE.SRGBColorSpace)}`);
    expect(hexes).toContain(WREATH_RIBBON.bow);
    expect(hexes).toContain(WREATH_RIBBON.tails);
    for (const hex of hexes) expect(isAlarmScarlet(hex), hex).toBe(false);
    // both ribbon colours sit outside the buffered guard band too (the raw Bengara pair was S 0.443 / 0.447)
    expect(inScarletGuard("#8c4a36")).toBe(true);
    for (const hex of [WREATH_RIBBON.bow, WREATH_RIBBON.tails]) {
      expect(inScarletGuard(hex), hex).toBe(false);
      expect(isAlarmScarlet(hex), hex).toBe(false);
    }
    for (const hex of hexes) expect(inScarletGuard(hex), hex).toBe(false);
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
  });

  it("lays a fresh wreath only for a death within 90 days", () => {
    const now = Date.UTC(2026, 9, 14);
    expect(freshDeath([{ deathDate: "invalid" }, { deathDate: "2026-09-01" }, { deathDate: "2026-09" }], now)?.deathDate).toBe("2026-09");
    expect(freshDeath([{ deathDate: "2026-05" }, { deathDate: "2025-01" }], now)).toBeNull();
    expect(freshDeath([{ deathDate: "2026-08" }, { deathDate: "2025-01" }], now)?.deathDate).toBe("2026-08");
    expect(freshDeath([{ deathDate: "2026-10-01" }], now)?.deathDate).toBe("2026-10-01");
  });

  it("puts the UI's focus on every piece of the coin, and lights the selected one's lantern", () => {
    const writes: Array<[string, boolean, number]> = [];
    let lamp: unknown = "unset";
    const svc = new CoveService((m, hi) => writes.push([m.id, m.memorial, hi]), (l) => { lamp = l; });
    const mk = (id: string, memorial: boolean, l: [number, number, number] | null) => ({ id, inst: 0, item: "x", x: 0, y: 0, z: 0, h: 0, scale: 1, top: 2, len: 5, memorial, perch: null, lamp: l, lit: memorial, board: -1 });
    svc.set([mk("a", false, null), mk("a", true, [1, 2, 3]), mk("b", false, [4, 5, 6])]);
    expect(svc.mark("a")?.memorial).toBe(false);
    svc.focus("b", "a");
    expect(writes).toEqual(expect.arrayContaining([["a", false, 1], ["a", true, 1], ["b", false, 0.5]]));
    expect(lamp).toEqual([1, 2, 3]);
    svc.focus(null, null);
    expect(lamp).toBeNull();
    expect(writes.slice(-3).every((w) => w[2] === 0)).toBe(true);
  });
});

describe("tōrō-nagashi: the anniversary lanterns on Wreck Cove's water", () => {
  const now = new Date(2026, 11, 13, 12);
  const site = toroSiteFrom([[-560, -151], [-380, -151], [-380, 61], [-560, 61]])!;

  it("holds an anniversary only for a full death date from an earlier year, on its month and day", () => {
    expect(isWreckAnniversary("2022-12-13", now)).toBe(true);
    expect(isWreckAnniversary("2026-12-13", now)).toBe(false);
    expect(isWreckAnniversary("2022-12", now)).toBe(false);
    expect(isWreckAnniversary("2022-12-14", now)).toBe(false);
    expect(isWreckAnniversary(null, now)).toBe(false);
  });

  it("drifts three per remembered coin (capped), none without an anniversary, a few on the dev preview", () => {
    expect(toroCount([{ deathDate: "2022-05" }, { deathDate: "2021-01-02" }], now)).toBe(0);
    expect(toroCount([{ deathDate: "2022-12-13" }], now)).toBe(TORO_PER_COIN);
    expect(toroCount(Array.from({ length: 20 }, () => ({ deathDate: "2020-12-13" })), now)).toBe(TORO_MAX);
    expect(toroCount([], now, true)).toBe(TORO_PREVIEW);
    expect(toroCount([{ deathDate: "2022-12-13" }], now, true)).toBe(Math.max(TORO_PER_COIN, TORO_PREVIEW));
  });

  it("costs no draw with no lanterns out, and glows no brighter than a decorative lantern (Law 4)", () => {
    const toro = new ToroNagashi(site);
    expect(toro.mesh.count).toBe(0);
    expect(toro.mesh.visible).toBe(false);
    toro.update(1, true, 1);
    expect(toro.mesh.visible).toBe(false);
    toro.setCount(6);
    expect(toro.mesh.count).toBe(6);
    expect(toro.mesh.visible).toBe(true);
    for (const night of [0, 0.5, 1, 4]) {
      toro.update(1 / 60, true, night);
      expect(toro.uniforms.uToroGlow.value).toBeLessThanOrEqual(TORO_GLOW);
    }
    expect(TORO_GLOW).toBeLessThanOrEqual(0.25);
    expect(toro.uniforms.uToroGlow.value).toBe(TORO_GLOW);
    toro.update(1 / 60, true, 0);
    expect(toro.uniforms.uToroGlow.value).toBe(0);
    toro.setCount(0);
    expect(toro.mesh.visible).toBe(false);
    toro.dispose();
  });

  it("drifts inside the cove, clear of its hulks, and holds still under reduced motion", () => {
    for (let i = 0; i < 9; i++) for (let t = 0; t < 2000; t += 13) {
      const [x, z, fade] = toroAt(site, i, 9, t);
      expect(x).toBeGreaterThan(-560); expect(x).toBeLessThan(-380);
      expect(z).toBeGreaterThan(-151); expect(z).toBeLessThan(61);
      expect(fade).toBeGreaterThanOrEqual(0); expect(fade).toBeLessThanOrEqual(1);
    }
    const toro = new ToroNagashi(site);
    toro.setCount(9);
    const hulk: [number, number, number] = [site.x, site.z, 6];
    toro.update(40, true, 1, undefined, [hulk]);
    const e = Float32Array.from(toro.mesh.instanceMatrix.array as Float32Array);
    for (let i = 0; i < 9; i++) expect(Math.hypot(e[i * 16 + 12] - hulk[0], e[i * 16 + 14] - hulk[1])).toBeGreaterThanOrEqual(hulk[2]);
    toro.update(30, false, 1, undefined, [hulk]);
    const held = toro.mesh.instanceMatrix.array as Float32Array;
    for (let i = 0; i < 9; i++) { expect(held[i * 16 + 12]).toBeCloseTo(e[i * 16 + 12], 5); expect(held[i * 16 + 14]).toBeCloseTo(e[i * 16 + 14], 5); }
    toro.dispose();
  });

  it("is cedar and kinari washi: never the alarm scarlet", () => {
    for (const hex of Object.values(TORO_PIGMENTS)) expect(isAlarmScarlet(hex)).toBe(false);
  });

  it("P2-11: glows honey on the tōrō rung, ÷ the press exposure, its paper un-inked, drawn large enough to read", () => {
    expect(TORO_GLOW).toBe(NIGHT_LUMINANCE_LADDER.toro);
    expect(TORO_GLOW).toBeCloseTo(0.205, 6);
    expect(inWarmHueGuard(TORO_PIGMENTS.glow)).toBe(false);
    expect(TORO_EMISSIVE).toContain("max(uToroExposure, 1e-3)");
    expect(TORO_EMISSIVE).toContain("uToroLadder");
    expect(TORO_EMISSIVE).toContain("step(0.5, vToroPaper)");
    // the solid-MRT ink write the lantern rewrites is still the one the kit emits
    expect(WB_SOLID_MRT_INK).toContain(TORO_INK_ANCHOR);
    expect(TORO_INK_PAPERLESS).toContain("uHbWbInk.y * (1.0 - step(0.5, vToroPaper))");
    // a chained material's own hook runs, then the paper faces drop the keyline weight
    const toro = new ToroNagashi(site, () => {
      const m = new THREE.MeshStandardMaterial();
      m.onBeforeCompile = (sh) => { sh.fragmentShader += `\n${WB_SOLID_MRT_INK}`; };
      return m;
    });
    const shader = { fragmentShader: "", vertexShader: "", uniforms: {} } as unknown as THREE.WebGLProgramParametersWithUniforms;
    (toro.mesh.material as THREE.Material).onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    expect(shader.fragmentShader).toContain(TORO_INK_PAPERLESS);
    expect(shader.fragmentShader).not.toContain(TORO_INK_ANCHOR);
    toro.dispose();
  });

  it("P2-11 split pass: one instanced draw of sibling reflection strokes stays drawn when lanterns hide, capped, High + Medium only, disposed with them", () => {
    const detail = woodblockGlobals.uWbDetail.value;
    try {
      woodblockGlobals.uWbDetail.value = 1;
      const toro = new ToroNagashi(site), group = new THREE.Group();
      // the strokes are a sibling of the lanterns, never their child: Pass B hides every MRT solid (the lanterns)
      expect(toro.reflectMesh.parent).not.toBe(toro.mesh);
      expect(toro.mesh.children).not.toContain(toro.reflectMesh);
      expect(toro.reflectMesh.material).toBeInstanceOf(THREE.RawShaderMaterial);
      expect((toro.reflectMesh.material as THREE.RawShaderMaterial).glslVersion).toBe(THREE.GLSL3);
      group.add(toro.mesh, toro.reflectMesh);
      toro.setCount(4);
      toro.update(1 / 60, true, 1);
      expect(toro.reflectMesh.parent).not.toBe(toro.mesh);
      const drawn = () => { const seen: THREE.Object3D[] = []; group.traverseVisible((o) => seen.push(o)); return seen; };
      expect(drawn()).toContain(toro.reflectMesh);
      toro.mesh.visible = false;
      const passB = drawn();
      expect(passB).not.toContain(toro.mesh);
      expect(passB).toContain(toro.reflectMesh);
      toro.mesh.visible = true;
      // no lanterns today: the strokes hide with them
      toro.setCount(0);
      expect(toro.reflectMesh.visible).toBe(false);
      toro.setCount(6);
      expect(toro.reflectMesh.count).toBe(6);
      toro.update(1 / 60, true, 1);
      expect(toro.reflectMesh.visible).toBe(true);
      toro.update(1 / 60, true, 0); // by day the strokes are not drawn
      expect(toro.reflectMesh.visible).toBe(false);
      woodblockGlobals.uWbDetail.value = 0.5;
      toro.update(1 / 60, true, 1);
      expect(toro.reflectMesh.visible).toBe(true);
      woodblockGlobals.uWbDetail.value = 0; // Low: hidden
      toro.update(1 / 60, true, 1);
      expect(toro.reflectMesh.visible).toBe(false);
      toro.dispose();
      expect(toro.reflectMesh.parent).toBeNull();
    } finally {
      woodblockGlobals.uWbDetail.value = detail;
    }
    expect(TORO_REFLECT_CAP).toBeLessThanOrEqual(0.14);
    // the phase is the lantern's own instance (steady as it drifts), never a hash of its drifting position
    expect(TORO_REFLECT_VERT).toContain("float(gl_InstanceID)");
    expect(TORO_REFLECT_VERT).not.toMatch(/dot\(c\.xz/);
    // each bar holds a projected pixel floor and the stack a clear pitch
    expect(TORO_REFLECT_VERT).toContain("uToroViewH");
    expect(TORO_REFLECT_MIN_PX).toBeGreaterThanOrEqual(1.5);
    expect(TORO_REFLECT_MIN_PX).toBeLessThanOrEqual(2);
    expect(TORO_REFLECT_PITCH).toBeGreaterThanOrEqual(2);
    expect(TORO_REFLECT_CAP).toBeLessThan(TORO_GLOW);
    expect(TORO_REFLECT_FRAG).toContain(`${TORO_REFLECT_CAP.toFixed(2)} * uToroLadder`);
    expect(TORO_REFLECT_FRAG).toContain("max(uToroExposure, 1e-3)");
    expect(TORO_REFLECT_VERT).toContain("step(0.25, uWbDetail)");
    // no derivatives anywhere in the strokes (uniform control flow is trivially kept)
    expect(TORO_REFLECT_FRAG).not.toMatch(/fwidth|dFd[xy]|discard/);
  });

  it("P2-11: exposes deterministic release times (the audio rin hook) that hold under reduced motion", () => {
    const toro = new ToroNagashi(site);
    toro.setCount(9);
    expect(toro.releasedAtSec).toHaveLength(9);
    for (let i = 0; i < 9; i++) expect(toro.releasedAtSec[i]).toBeLessThanOrEqual(toro.clock);
    // one full crossing later, every lantern has been set adrift again, inside the elapsed window
    const crossing = (2 * site.rz) / 0.35;
    for (let k = 0; k < 40; k++) toro.update(crossing / 40, true, 1);
    for (let i = 0; i < 9; i++) {
      expect(toro.releasedAtSec[i]).toBeGreaterThanOrEqual(0);
      expect(toro.releasedAtSec[i]).toBeLessThanOrEqual(toro.clock + 1e-6);
      expect(toro.releasedAtSec[i]).toBeCloseTo(toroReleasedAt(site, i, toro.clock), 6);
    }
    const held = [...toro.releasedAtSec], clock = toro.clock;
    toro.update(30, false, 1);
    expect(toro.clock).toBe(clock);
    expect([...toro.releasedAtSec]).toEqual(held);
    // the release instant is where the lantern's fade starts from zero
    const i = 2, t0 = toroReleasedAt(site, i, 500);
    expect(toroAt(site, i, 9, t0 + 1e-3)[2]).toBeLessThan(0.01);
    toro.setCount(0);
    expect(toro.releasedAtSec).toHaveLength(0);
    toro.dispose();
  });
});

describe("P2-A Wreck Cove dignity: hero restoration, age patina, epitaph sigils", () => {
  const within = (inner: readonly number[], outer: readonly number[]) =>
    inner[0] >= outer[0] - 1e-9 && inner[1] <= outer[1] + 1e-9 && inner[2] >= outer[2] - 1e-9 && inner[3] <= outer[3] + 1e-9;
  const plan = (item: string, k: number) => KIT_PLAN[item].map((v) => v * k);

  it("caps upright hero forms without applying the ordinary slot limit to other heroes", () => {
    expect(heroCauseForm("counterparty", "wreck_great_hulk", 3, false)).toEqual(["wreck_stern_section", 1.3]);
    expect(heroCauseForm("run", "wreck_great_hulk", 3, false)).toEqual(["wreck_mast_stump", 1.4]);
    expect(heroCauseForm("run", "wreck_great_hulk", 3, true)[1]).toBe(3 * heroFit("wreck_merchant_sunk"));
    expect(heroCauseForm("spiral", "wreck_great_hulk", 3, false)[1]).toBe(3 * heroFit("wreck_capsized"));
  });

  it("restores each cause's silhouette inside the great hulk's reserved plan, at every slot the compiler reserves", () => {
    for (const kit of Object.keys(ITEM_LOA)) for (const scale of [0.45, 0.8, 1, 1.4]) for (const water of [false, true]) {
      const [, hs] = heroForm(kit, scale);
      for (const family of [...SIGIL_FAMILIES, undefined, "unheard-of"]) {
        const [item, s] = heroCauseForm(family, kit, scale, water);
        expect(within(plan(item, s), plan("wreck_great_hulk", hs)), `${family} on ${kit}×${scale}${water ? " (water)" : ""}: ${item}`).toBe(true);
      }
    }
    // each family its own form; a decree or an unknown cause keeps the great hulk; a drained hero in the shallows sank there
    expect(SIGIL_FAMILIES.map((f) => heroCauseForm(f, "wreck_great_hulk", 1, false)[0])).toEqual(SIGIL_FAMILIES.map((f) => FAMILY_KIT[f]));
    expect(heroCauseForm(undefined, "wreck_great_hulk", 1, false)[0]).toBe("wreck_great_hulk");
    expect(heroCauseForm("run", "wreck_merchant_sunk", 1, true)[0]).toBe("wreck_merchant_sunk");
    // monumental: never smaller than the cause form on the same slot under the hero line
    expect(heroCauseForm("spiral", "wreck_skiff", 0.45, false)[1]).toBeGreaterThan(formFor("spiral", "wreck_capsized", 0.45, false)[1]);
    expect(heroFit("wreck_great_hulk")).toBe(1);
  });

  it("ages a wreck's timber on a log clock: fresh, sepia by three years, verdigris grey by ten; unknown age claims none", () => {
    expect(wreckPatina(null)).toEqual([...PATINA_FRESH]);
    expect(wreckPatina(undefined)).toEqual([...PATINA_FRESH]);
    expect(wreckPatina(Number.NaN)).toEqual([...PATINA_FRESH]);
    expect(wreckPatina(0)).toEqual([...PATINA_FRESH]);
    for (const [k, v] of wreckPatina(PATINA_DAYS.sepia).entries()) expect(v).toBeCloseTo(PATINA_SEPIA[k], 9);
    for (const [k, v] of wreckPatina(PATINA_DAYS.verdigris).entries()) expect(v).toBeCloseTo(PATINA_VERDIGRIS[k], 9);
    expect(wreckPatina(PATINA_DAYS.verdigris * 3)).toEqual(wreckPatina(PATINA_DAYS.verdigris));
    // monotone (only ever darker with the years: Law 4) and never warm-red
    let prev = 1;
    for (const days of [1, 30, 90, 365, 700, 1095, 2000, 3650]) {
      const w = wreckPatina(days), y = 0.2126 * w[0] + 0.7152 * w[1] + 0.0722 * w[2];
      expect(Math.max(...w)).toBeLessThanOrEqual(1);
      expect(y, String(days)).toBeLessThanOrEqual(prev + 1e-12);
      prev = y;
      const hex = `#${new THREE.Color().setRGB(w[0] * WRECK_TINT, w[1] * WRECK_TINT, w[2] * WRECK_TINT, THREE.SRGBColorSpace).getHexString(THREE.SRGBColorSpace)}`;
      expect(isAlarmScarlet(hex), hex).toBe(false);
    }
  });

  it("carves the recorded peak, never $0 for an unrecorded one", () => {
    expect(formatPeakMcap(1.87e10)).toBe("peak $18.7B");
    expect(formatPeakMcap(2e9)).toBe("peak $2B");
    expect(formatPeakMcap(340e6)).toBe("peak $340M");
    expect(formatPeakMcap(12_500)).toBe("peak $12.5K");
    expect(formatPeakMcap(1.2e12)).toBe("peak $1.2T");
    for (const v of [null, undefined, 0, -5, Number.NaN, Infinity]) expect(formatPeakMcap(v as number | null), String(v)).toBe("peak unrecorded");
  });

  // a recording 2D context: enough of the canvas API for the boards (node has no canvas)
  const recorder = () => {
    const calls: string[] = [], texts: string[] = [];
    const g = new Proxy({ font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, lineCap: "", lineJoin: "", textAlign: "", textBaseline: "" } as Record<string, unknown>, {
      get(t, k: string) {
        if (k in t) return t[k];
        return (...args: unknown[]) => {
          calls.push(k);
          if (k === "fillText") texts.push(String(args[0]));
          return k === "measureText" ? { width: String(args[0]).length * 10 } : undefined;
        };
      },
      set(t, k: string, v) { t[k] = v; return true; },
    });
    return { g: g as unknown as CanvasRenderingContext2D, calls, texts };
  };

  it("carves one of six cause sigils (none for an unknown cause), balanced save / restore", () => {
    expect(SIGIL_FAMILIES).toHaveLength(6);
    const shapes = new Set<string>();
    for (const family of SIGIL_FAMILIES) {
      const r = recorder();
      expect(drawSigil(r.g, family, 20, 20, 10), family).toBe(true);
      expect(r.calls.filter((c) => c === "save").length).toBe(r.calls.filter((c) => c === "restore").length);
      expect(r.calls.some((c) => c === "stroke" || c === "fill"), family).toBe(true);
      shapes.add(r.calls.join(","));
    }
    expect(shapes.size).toBe(6);
    for (const family of [undefined, "unheard-of"]) {
      const r = recorder();
      expect(drawSigil(r.g, family, 20, 20, 10)).toBe(false);
      expect(r.calls).toEqual([]);
    }
  });

  it("lays out an epitaph board: sigil, symbol, then name, year and recorded peak", () => {
    const r = recorder();
    drawEpitaph(r.g, 0, 0, { id: "ust", name: "TerraUSD", symbol: "UST", deathDate: "2022-05-12", peakMcap: 1.87e10, family: "spiral" });
    expect(r.texts).toEqual(["UST", "TerraUSD  ·  † 2022  ·  peak $18.7B"]);
    expect(r.calls).toContain("stroke");
    const bare = recorder();
    drawEpitaph(bare.g, 0, 0, { id: "x", name: "X", symbol: "X", deathDate: "", peakMcap: null });
    expect(bare.texts).toEqual(["X", "peak unrecorded"]);
    expect(bare.calls).not.toContain("stroke");
    expect(EpitaphBoards.CELL_W).toBeGreaterThan(0);
  });
});
