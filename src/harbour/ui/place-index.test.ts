import { describe, expect, it } from "vitest";
import layoutJson from "../data/layout.json";
import { altitudeAt } from "../engine/camera-rig";
import type { HarbourLayout } from "../layout/types";
import { makeArchipelagoLayout } from "../sim/archipelago-fixture";
import * as THREE from "three";
import { CameraRig } from "../engine/camera-rig";
import { acropolisSide, ARC_ORDER, boundsCenter, buildPlaceIndex, COVE_FOCUS_RANGE, cycleEntry, HARBOUR_FOCUS_RANGE, hasDeepLink, parseSubjectAliases, placeById, placeFor } from "./place-index";

const L = layoutJson as unknown as HarbourLayout;
const index = buildPlaceIndex(L);
const deg = (r: number) => r * 180 / Math.PI;
const wrap = (d: number) => ((d + 540) % 360) - 180;

describe("the place index over the production layout", () => {
  it("lists every destination in true arc order, then the set pieces and the named waters", () => {
    expect(index.map((e) => e.label).slice(0, 8)).toEqual([...ARC_ORDER]);
    expect(index.map((e) => e.id).slice(8)).toEqual([
      "pharos", "civic-acropolis", "stroll-garden", "heptastadion-arch", "shoals", "far-ports", "wreck-cove", "reserve-anchorage", "the-roads",
    ]);
    expect(index.map((e) => e.order)).toEqual(index.map((_, i) => i));
    expect(buildPlaceIndex(L)).toBe(index); // cached and deterministic
  });

  it("resolves all eight chain harbours with valid coordinates, names and harbour-facing headings", () => {
    const harbours = index.filter((e) => e.kind === "harbour");
    expect(harbours).toHaveLength(8);
    const expected: Record<string, number> = { Base: 177, Solana: -135, Arbitrum: 139, Polygon: 82, Ethereum: 47, Tron: -41, "Hyperliquid L1": 52.5, BSC: -140 };
    for (const h of harbours) {
      expect(h.label.length).toBeGreaterThan(0);
      expect(h.subtitle).toBe(`${h.chain} Harbour`);
      expect(h.subject).toEqual({ kind: "harbour", id: h.chain });
      for (const v of [...h.anchor, h.bounds.minX, h.bounds.maxX, h.bounds.minZ, h.bounds.maxZ, h.bounds.radius, h.focusDistance, h.focusPitchRad]) expect(Number.isFinite(v)).toBe(true);
      expect(Math.abs(wrap(deg(h.harbourFacingYawRad) - expected[h.chain!]))).toBeLessThan(1.5);
      // the island and its marina both fit in the landing: the pier gate lies inside the bounds
      const pier = L.piers.find((p) => p.chain === h.chain)!;
      expect(pier.gate[0]).toBeGreaterThanOrEqual(h.bounds.minX); expect(pier.gate[0]).toBeLessThanOrEqual(h.bounds.maxX);
      expect(pier.gate[1]).toBeGreaterThanOrEqual(h.bounds.minZ); expect(pier.gate[1]).toBeLessThanOrEqual(h.bounds.maxZ);
    }
  });

  it("lands every place on the altitude curve within the rig's distance range", () => {
    for (const e of index) {
      expect(e.focusDistance).toBeGreaterThanOrEqual(L.camera.minDistance!);
      expect(e.focusDistance).toBeLessThanOrEqual(L.camera.maxDistance!);
      expect(deg(e.focusPitchRad)).toBeCloseTo(altitudeAt(L.camera.altitudeKnots!, e.focusDistance).pitchDeg, 6);
    }
  });

  it("frames a whole chain island, not just its pier", () => {
    const base = placeById(index, "Base")!, island = L.islands!.find((i) => i.id === "island-base")!;
    expect(base.bounds.minX).toBeLessThanOrEqual(island.bounds.min[0] + 1);
    expect(base.bounds.maxZ).toBeGreaterThanOrEqual(island.bounds.max[2] - 1);
    expect(base.anchor).toEqual([island.center[0], island.maxElevation, island.center[1]]);
  });

  it("gives Ethereum Harbour and the Civic Acropolis distinct landings on their shared island", () => {
    const eth = placeById(index, "harbour-ethereum")!, acro = placeById(index, "civic-acropolis")!;
    expect(eth.islandId).toBe("civic-acropolis"); expect(acro.islandId).toBe("civic-acropolis");
    expect(acro.subject).toEqual({ kind: "landmark", id: "civic-acropolis" });
    const cx = (b: typeof eth.bounds) => (b.minX + b.maxX) / 2;
    expect(cx(eth.bounds) - cx(acro.bounds)).toBeGreaterThan(120); // the marina lies east of the terraces
    expect(eth.harbourFacingYawRad).not.toBeCloseTo(acro.harbourFacingYawRad, 1);
    // the customs house stands inside the acropolis composition, not the marina's
    const customs = L.civic!.find((c) => c.kind === "customs")!;
    expect(customs.position[0]).toBeLessThan(eth.bounds.minX);
    expect(customs.position[0]).toBeGreaterThanOrEqual(acro.bounds.minX);
    expect(acropolisSide(L, 361, 40)).toBe("harbour");
    expect(acropolisSide(L, 130, -60)).toBe("acropolis");
  });

  it("resolves all five named sea zones and the civic set pieces with names and anchors", () => {
    for (const id of ["shoals", "far-ports", "wreck-cove", "reserve-anchorage", "the-roads"]) {
      const z = placeById(index, id)!;
      expect(z.kind).toBe("zone"); expect(z.label.length).toBeGreaterThan(0);
      expect(z.subject).toEqual({ kind: "landmark", id });
    }
    expect(placeById(index, "the-roads")!.label).toBe("The Red Passage");
    for (const id of ["pharos", "civic-acropolis", "stroll-garden", "heptastadion-arch"]) {
      const p = placeById(index, id)!;
      expect(p.label.length).toBeGreaterThan(0);
      expect(p.anchor.every(Number.isFinite)).toBe(true);
    }
    // the crag answers with the Pharos's landing; the arch is framed square to its deck from the open-sea side
    expect(placeFor(index, { kind: "landmark", id: "pharos-crag" })?.id).toBe("pharos");
    expect(Math.abs(wrap(deg(placeById(index, "heptastadion-arch")!.harbourFacingYawRad) - 20.6))).toBeLessThan(1);
    expect(placeFor(index, { kind: "harbour", id: "Solana" })?.id).toBe("harbour-solana");
  });

  it("lands every chain harbour out of the Atlas tier: tight island + pier bounds, 300–520 m, atlasMix < 0.15", () => {
    const harbours = index.filter((e) => e.kind === "harbour");
    expect(harbours.map((h) => h.chain).sort()).toEqual([...ARC_ORDER].sort());
    for (const h of harbours) {
      expect(h.focusDistance).toBeGreaterThanOrEqual(HARBOUR_FOCUS_RANGE[0]);
      expect(h.focusDistance).toBeLessThanOrEqual(HARBOUR_FOCUS_RANGE[1]);
      const rig = new CameraRig(new THREE.PerspectiveCamera(37, 1.6), L.camera);
      rig.applyPreset({ target: boundsCenter(h.bounds), distance: h.focusDistance, yawDeg: deg(h.harbourFacingYawRad), pitchDeg: deg(h.focusPitchRad),
        fovDeg: altitudeAt(L.camera.altitudeKnots!, h.focusDistance).fovDeg }, true);
      expect(rig.atlasMix).toBeLessThan(0.15);
      // the harbour's open-water sea zone no longer sprawls the framing out into the neighbours' waters
      const zone = L.seaZones!.find((z) => z.kind === "harbour" && z.chain === h.chain)!;
      expect(zone.polygon.some(([x, z]) => x < h.bounds.minX - 1 || x > h.bounds.maxX + 1 || z < h.bounds.minZ - 1 || z > h.bounds.maxZ + 1)).toBe(true);
    }
    // Solana was the worst: r 178.5 m → 807 m at 37.5°, atlasMix 0.497
    expect(placeById(index, "Solana")!.bounds.radius).toBeLessThan(160);
  });

  it("cycles round the arc and wraps", () => {
    expect(cycleEntry(index, null, 1)).toBe(index[0]);
    expect(cycleEntry(index, null, -1)).toBe(index.at(-1));
    expect(cycleEntry(index, index.at(-1)!, 1)).toBe(index[0]);
  });

  it("builds from the synthetic archipelago fixture and an absent layout", () => {
    const v3 = buildPlaceIndex(makeArchipelagoLayout());
    expect(v3.filter((e) => e.kind === "harbour")).toHaveLength(8);
    expect(buildPlaceIndex(null)).toEqual([]);
  });
});

describe("deep-link aliases", () => {
  it.each(["coin", "ship"])("preserves shared alias and chart precedence for ?%s=", (key) => {
    const search = `?${key}=ship.USDC-Circle&place=passage`;
    const hash = "#chart=1&sel=place.pharos";
    expect(parseSubjectAliases({ search, hash })).toMatchObject({ subject: { kind: "ship", id: "usdc-circle" }, chart: true, alias: key });
    expect(parseSubjectAliases({ search: search + "&chart=0", hash }).chart).toBe(false);
    expect(parseSubjectAliases({ search: search + "&sel=", hash })).toMatchObject({ subject: null, invalid: true });
  });

  it("normalizes coin / ship / chain / place to a canonical subject, keeping sel authoritative", () => {
    expect(parseSubjectAliases({ search: "?coin=usdt-tether", hash: "" })).toMatchObject({ subject: { kind: "ship", id: "usdt-tether" }, alias: "coin", invalid: false });
    expect(parseSubjectAliases({ search: "?ship=usdc-circle", hash: "" }).subject).toEqual({ kind: "ship", id: "usdc-circle" });
    expect(parseSubjectAliases({ search: "?chain=Hyperliquid%20L1", hash: "" }).subject).toEqual({ kind: "chain", id: "hyperliquid" });
    expect(parseSubjectAliases({ search: "?chain=hyperliquid-l1", hash: "" }).subject).toEqual({ kind: "chain", id: "hyperliquid" });
    expect(parseSubjectAliases({ search: "?chain=Base", hash: "" }).subject).toEqual({ kind: "chain", id: "base" });
    expect(parseSubjectAliases({ search: "?place=stroll-garden&chart=1", hash: "" })).toMatchObject({ subject: { kind: "place", id: "stroll-garden" }, chart: true });
    const selAuth = parseSubjectAliases({ search: "?sel=place.pharos&coin=usdt-tether", hash: "" });
    expect(selAuth.subject).toEqual({ kind: "place", id: "pharos" });
    expect(selAuth.alias).toBeUndefined();
    expect(parseSubjectAliases({ search: "?coin=%%%", hash: "" })).toMatchObject({ subject: null, invalid: true });
    expect(hasDeepLink({ search: "?coin=usdt-tether", hash: "" })).toBe(true);
    expect(hasDeepLink({ search: "?wake=1", hash: "" })).toBe(false);
    expect(hasDeepLink({ search: "", hash: "#sel=lighthouse" })).toBe(true);
    // the Red Passage has one identity: its layout id is an alias of the openable the-roads
    expect(parseSubjectAliases({ search: "?place=passage", hash: "" })).toMatchObject({ subject: { kind: "place", id: "the-roads" }, invalid: false });
  });
});

describe("Wreck Cove's landing", () => {
  it("frames the bay and strand from 260-340 m, facing west into the horseshoe from the east mouth", () => {
    const cove = placeById(index, "wreck-cove")!;
    expect(cove.focusDistance).toBeGreaterThanOrEqual(COVE_FOCUS_RANGE[0]);
    expect(cove.focusDistance).toBeLessThanOrEqual(COVE_FOCUS_RANGE[1]);
    // the camera stands east of the bay (yaw ≈ +90°: target + (sin yaw, ·, cos yaw)·d), looking west
    expect(Math.sin(cove.harbourFacingYawRad)).toBeGreaterThan(0.8);
    // the bay's wrecks sit inside the framed bounds
    const slots = (L.zones as { wreckCove: { slots: Array<{ position: number[] }> } }).wreckCove.slots;
    for (const s of slots) {
      expect(s.position[0]).toBeGreaterThanOrEqual(cove.bounds.minX); expect(s.position[0]).toBeLessThanOrEqual(cove.bounds.maxX);
      expect(s.position[2]).toBeGreaterThanOrEqual(cove.bounds.minZ); expect(s.position[2]).toBeLessThanOrEqual(cove.bounds.maxZ);
    }
    const c = boundsCenter(cove.bounds);
    expect(c[0]).toBeLessThan(-400);
  });
});
