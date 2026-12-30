import { readFileSync } from "node:fs";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import { assembleShader } from "../engine/shader-recipes";
import { HarbourMaterials } from "../world/materials";
import { woodblockGlobals, woodblockObjectId } from "../world/shaders/woodblock";
import font from "../../../public/harbour/chart-lettering.json";
import { labelSpecs } from "./labels";
import { ChartLettering, FRAG_SHIRO, SHIRO_NUKI } from "./lettering";
import layout from "../data/layout.json";
import crests from "../../../public/harbour/crests.json";
import { furlAwning, FURL_DEPTH, nearestChain, OfficeDresser, officePlots } from "./offices";
import { chainSlug } from "../model/classify";
import { FINGER_BOLLARD_STEP, markSites, PierMarks, PIERHEAD_LAMP_Y, PILING_PIGMENTS, wharfPilings, type MarkPier } from "./pier-marks";
import { inWarmHueGuard, isAlarmScarlet } from "../world/woodblock-palette";
import type { ChartFont, CivicPlot, CrestAtlas, SeaZone } from "./types";

const civic = (layout as unknown as { civic: CivicPlot[] }).civic;

describe("harbour heraldry", () => {
  it("the crest atlas covers every harbour office's chain", () => {
    const atlas = crests as unknown as CrestAtlas;
    const plots = officePlots(civic);
    expect(plots.length).toBe(8);
    for (const p of plots) {
      const c = atlas.chains[p.chain];
      expect(c, p.chain).toBeTruthy();
      expect(c.panel[2]).toBeGreaterThan(c.panel[0]);
      expect(c.flag[3]).toBeGreaterThan(c.flag[1]);
    }
  });

  it("a node is assigned to the nearest office plot", () => {
    const plots = officePlots(civic);
    const tron = plots.find((p) => p.chain === "tron")!;
    expect(nearestChain(plots, tron.x + 6, tron.z - 4)).toBe("tron");
    expect(nearestChain(plots, 0, 0)).toBeNull();
  });

  it("every chain pier gets chain-colour posts", () => {
    const atlas = crests as unknown as CrestAtlas;
    const piers = (layout as unknown as { piers: MarkPier[] }).piers;
    const sites = markSites(piers);
    for (const p of piers.filter((x) => x.kind !== "grand")) {
      const mine = sites.filter((s) => s.chain === chainSlug(p.chain));
      expect(atlas.chains[chainSlug(p.chain)], p.chain).toBeTruthy();
      // quay-only harbours have no dolphins at their ends: they get beacon posts
      if (!p.segments.some((s) => s.kind === "thead")) expect(mine.some((s) => s.beacon), p.chain).toBe(true);
      expect(mine.filter((s) => !s.beacon).length, p.chain).toBeGreaterThan(3);
    }
  });
});

describe("P2-12 finger wharves: the PierMarks hook reaches the v3 piers", () => {
  const piers = (layout as unknown as { piers: MarkPier[] }).piers;
  const lights = (layout as unknown as { lights: Array<{ kind: string; position: [number, number, number] }> }).lights;
  // every v3 finger, the grand Ethereum pier's five ordinary fingers included
  const fingers = piers.flatMap((p) => p.segments.filter((s) => s.kind === "finger").map((s) => ({ chain: chainSlug(p.chain), s })));

  it("supports every generated pierhead light (Ethereum's grand-pier fingers too) with a post and cedar pilings", () => {
    // 20/8/≥2 finger & pierhead counts are owned by layout/mole-lamps.test.ts
    const heads = lights.filter((l) => l.kind === "pierhead");
    const sites = markSites(piers), pilings = wharfPilings(piers, 1.2);
    for (const l of heads) {
      const [x, , z] = l.position;
      expect(sites.filter((m) => m.pierhead && Math.hypot(m.x - x, m.z - z) < 0.5), `post under ${x},${z}`).toHaveLength(1);
      // the tip's twin dolphins (and the deck pilings) stand right by the light
      expect(pilings.filter((q) => Math.hypot(q.x - x, q.z - z) < 4).length, `pilings at ${x},${z}`).toBeGreaterThanOrEqual(4);
    }
    // the grand pier's legacy quay stays bare: no quay-row bollards or quay-end beacons on Ethereum
    const eth = sites.filter((m) => m.chain === "ethereum");
    expect(eth.every((m) => m.deck)).toBe(true);
  });

  it("seats a crisp pierhead post under every finger's pierhead light and bollards down its deck", () => {
    expect(fingers.length).toBeGreaterThan(10);
    const sites = markSites(piers);
    for (const { chain, s } of fingers) {
      const heads = sites.filter((m) => m.pierhead && m.chain === chain && Math.hypot(m.x - s.b[0], m.z - s.b[1]) < 0.5);
      expect(heads, `${chain} finger tip`).toHaveLength(1);
      expect(heads[0].deck && heads[0].beacon).toBe(true);
      // the layout's floating pierhead light hangs right over the post
      const lamp = lights.find((l) => l.kind === "pierhead" && Math.hypot(l.position[0] - s.b[0], l.position[2] - s.b[1]) < 0.01);
      expect(lamp?.position[1]).toBe(PIERHEAD_LAMP_Y);
      const L = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
      const deck = sites.filter((m) => m.deck && !m.beacon && m.chain === chain && segDist(m, s) < s.width / 2);
      if (L > 2 * 3 + FINGER_BOLLARD_STEP) expect(deck.length, `${chain} finger bollards`).toBeGreaterThanOrEqual(2);
    }
    // a finger harbour no longer doubles its pierhead posts with quay-end beacons
    for (const p of piers.filter((x) => x.segments.some((g) => g.kind === "finger"))) {
      expect(sites.filter((m) => m.chain === chainSlug(p.chain) && m.beacon && !m.pierhead), p.chain).toHaveLength(0);
    }
  });

  it("raises the posts to the light on the deck and stands the wharves on cedar pilings, on the posts' own program", () => {
    const atlas = crests as unknown as CrestAtlas;
    const chain = fingers[0].chain;
    const marks = new PierMarks([{ x: 0, z: 0, y: 1.2, beacon: true, deck: true, pierhead: true, chain }], atlas.chains, { piers, deckY: 1.2, seaY: 0 });
    const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    marks.mesh.getMatrixAt(0, m); m.decompose(p, q, sc);
    expect(p.y + sc.y).toBeLessThan(PIERHEAD_LAMP_Y);
    expect(p.y + sc.y).toBeGreaterThan(PIERHEAD_LAMP_Y - 0.4);
    const pilings = marks.pilings!;
    expect(pilings.parent).toBe(marks.mesh);
    expect(pilings.material).toBe(marks.mesh.material);
    expect(pilings.instanceColor).not.toBeNull();
    expect(Object.keys(pilings.geometry.attributes).sort()).toEqual(Object.keys(marks.mesh.geometry.attributes).sort());
    expect(pilings.count).toBe(wharfPilings(piers, 1.2).length);
    // every finger stands on pilings both sides, and a twin dolphin pair off its tip
    expect(pilings.count).toBeGreaterThan(fingers.length * 4);
    pilings.getMatrixAt(0, m); m.decompose(p, q, sc);
    expect(p.y).toBeLessThan(0);
    expect(p.y + sc.y).toBeGreaterThan(1.2);
    for (const hex of Object.values(PILING_PIGMENTS)) { expect(isAlarmScarlet(hex), hex).toBe(false); expect(inWarmHueGuard(hex), hex).toBe(false); }
    marks.dispose();
  });
});

function segDist(m: { x: number; z: number }, s: { a: [number, number]; b: [number, number] }): number {
  const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1], l2 = dx * dx + dz * dz;
  const t = Math.max(0, Math.min(1, ((m.x - s.a[0]) * dx + (m.z - s.a[1]) * dz) / l2));
  return Math.hypot(m.x - (s.a[0] + dx * t), m.z - (s.a[1] + dz * t));
}

describe("T6 furled awning", () => {
  it("rolls the awning back toward its wall to FURL_DEPTH, about the back-top edge, in the plot frame", () => {
    // a plot at (10, 0, 20) turned a quarter: local +z (the front) is world +x
    const rest = new Float32Array([10, 5, 20, /* back-top */ 14, 3, 20 /* 4 m out, 2 m down */]);
    const out = new Float32Array(6);
    furlAwning(rest, out, 0, 2, 10, 20, Math.PI / 2, 1);
    expect(out[3]).toBeCloseTo(10 + 4 * FURL_DEPTH, 5);
    expect(out[4]).toBeCloseTo(5 - 2 * FURL_DEPTH, 5);
    expect(out[5]).toBeCloseTo(20, 5);
    furlAwning(rest, out, 0, 2, 10, 20, Math.PI / 2, 0);
    expect(Array.from(out)).toEqual(Array.from(rest).map((v) => expect.closeTo(v, 5)));
  });
});

describe("what the heraldry frees and paints (BUG-28, BUG-51)", () => {
  const atlas = crests as unknown as CrestAtlas;
  const piers = (layout as unknown as { piers: MarkPier[] }).piers;
  const plots = officePlots(civic);
  /** An awning (vertex-coloured unless `plain`) standing on a chain's office plot. */
  const awning = (chain: string, material: THREE.Material, plain = false) => {
    const plot = plots.find((p) => p.chain === chain)!;
    const geometry = new THREE.BoxGeometry(2, 1, 2);
    if (!plain) geometry.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(geometry.getAttribute("position").count * 3).fill(1), 3));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = "awning"; mesh.position.set(plot.x, 3, plot.z); mesh.updateMatrixWorld(true);
    return mesh;
  };

  it("frees the instance buffers of the marks and pilings with the meshes' own dispose", () => {
    const marks = new PierMarks([{ x: 0, z: 0, y: 1.2, beacon: true, chain: Object.keys(atlas.chains)[0]! }], atlas.chains, { piers, deckY: 1.2, seaY: 0 });
    const freed: string[] = [];
    marks.mesh.addEventListener("dispose", () => freed.push("marks"));
    marks.pilings!.addEventListener("dispose", () => freed.push("pilings"));
    marks.dispose();
    expect(freed.sort()).toEqual(["marks", "pilings"]);
  });

  it("paints the posts in the authored pigments, converted to linear once", () => {
    const marks = new PierMarks([{ x: 0, z: 0, y: 0, beacon: true, chain: Object.keys(atlas.chains)[0]! }], atlas.chains);
    const colours = marks.mesh.geometry.getAttribute("color");
    const hexes = new Set(Array.from({ length: colours.count }, (_, i) => new THREE.Color().fromBufferAttribute(colours, i).getHex()));
    const authored = [...readFileSync(new URL("./pier-marks.ts", import.meta.url), "utf8").matchAll(/0x([0-9a-f]{6})/gi)].map((m) => parseInt(m[1], 16));
    for (const hex of hexes) expect(authored, `#${hex.toString(16)}`).toContain(hex);
    marks.dispose();
  });

  it("furls every awning of a chain though the scene lists another chain's between them", async () => {
    const [a, b] = plots.map((p) => p.chain), material = new THREE.MeshStandardMaterial({ vertexColors: true });
    const scene = new THREE.Scene();
    scene.add(awning(a, material), awning(b, material), awning(a, material));
    const dresser = new OfficeDresser(atlas, new THREE.Texture(), plots);
    await dresser.scan(scene);
    const pos = (scene.getObjectByName("offices-awnings") as THREE.Mesh).geometry.getAttribute("position");
    const rest = Array.from(pos.array), per = pos.count / 3;
    dresser.setFurl(a, 1);
    const moved = Array.from({ length: pos.count }, (_, i) => [0, 1, 2].some((k) => pos.array[i * 3 + k] !== rest[i * 3 + k]));
    expect(moved.filter(Boolean).length).toBeGreaterThan(per); // more vertices than one awning has
    dresser.setFurl(a, 0); dresser.setFurl(b, 1);
    expect(Array.from({ length: pos.count }, (_, i) => [0, 1, 2].some((k) => Math.abs(pos.array[i * 3 + k] - rest[i * 3 + k]) > 1e-3)).filter(Boolean).length).toBeLessThanOrEqual(per);
    dresser.dispose();
  });

  it("takes its merged meshes out of the scene, and frees every geometry and material it made but none of the offices' own", async () => {
    const [a, b, c] = plots.map((p) => p.chain);
    const scene = new THREE.Scene(), plain = new THREE.MeshStandardMaterial();
    const panel = (chain: string, castShadow: boolean) => Object.assign(awning(chain, plain, true), { name: "crest_panel", castShadow });
    const office = awning(a, plain, true), lone = panel(c, true); // neither shares its (material, shadow) group
    scene.add(awning(a, new THREE.MeshStandardMaterial({ vertexColors: true })), office, panel(a, false), panel(b, false), lone);
    const dresser = new OfficeDresser(atlas, new THREE.Texture(), plots);
    await dresser.scan(scene);
    const meshes: THREE.Mesh[] = [];
    scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
    const merged = meshes.filter((m) => m.name.startsWith("offices-"));
    expect(merged.map((m) => m.name).sort()).toEqual(["offices-awnings", "offices-merged-identity_crest_panel"]);
    const freed = new Set<unknown>(), tinted = office.material as THREE.Material;
    expect(tinted).not.toBe(plain);
    for (const o of [...meshes.map((m) => m.geometry), tinted, plain]) o.addEventListener("dispose", () => freed.add(o));
    dresser.dispose();
    for (const m of merged) { expect(freed.has(m.geometry), m.name).toBe(true); expect(m.parent).toBeNull(); }
    expect([lone.geometry, tinted, office.geometry, plain].map((o) => freed.has(o))).toEqual([true, true, false, false]);
  });
});

describe("identity solids on the woodblock press (Decision #5)", () => {
  it("prints the pier posts and the crest panel as MRT solids, only while the press runs", () => {
    const atlas = crests as unknown as CrestAtlas;
    const chain = Object.keys(atlas.chains)[0]!;
    const marks = new PierMarks([{ x: 0, z: 0, y: 0, beacon: true, chain }], atlas.chains);
    const dresser = new OfficeDresser(atlas, new THREE.Texture(), officePlots(civic));
    const panel = (dresser as unknown as { panelMat: THREE.MeshStandardMaterial }).panelMat;
    const post = marks.mesh.material as THREE.MeshStandardMaterial;
    expect([post.userData.wbMrt, panel.userData.wbMrt]).toEqual([undefined, undefined]);
    const mats = new HarbourMaterials(createWorldUniforms());
    mats.setWoodblockMrt(true);
    expect([post.userData.wbMrt, panel.userData.wbMrt]).toEqual([true, true]);
    expect(marks.mesh.castShadow).toBe(true);   // now a genuine Pass-A caster
    const shader = assembleShader(post);
    expect(shader.vertexShader).toContain("attribute float aTint;");
    expect(shader.fragmentShader).toContain("gInk = wbInkTexel(normal, uHbWbInk.x, uHbWbInk.y, 0.0, 0.0, 0.0);");
    expect(shader.uniforms.uHbWbInk!.value.x).toBe(woodblockObjectId("identity_pier_marks"));
    expect(assembleShader(panel).uniforms.uHbWbInk!.value.x).toBe(woodblockObjectId("identity_crest_panel"));
    mats.dispose();
    expect([post.userData.wbMrt, panel.userData.wbMrt]).toEqual([undefined, undefined]);
    marks.dispose(); dresser.dispose();
  });
});

describe("v3 chart lettering prints shiro-nuki (VIS-CART-02)", () => {
  const zones = (layout as unknown as { seaZones: SeaZone[] }).seaZones;
  const lettering = (specs: ReturnType<typeof labelSpecs>) => {
    const lit = new ChartLettering(specs, font as unknown as ChartFont, new THREE.Texture(), createWorldUniforms(), undefined, 0);
    const [halo, ink] = lit.mesh.children as Array<THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>>;
    return { lit, halo: halo.material, ink: ink.material };
  };

  it("cuts the archipelago's sea names in washi paper inside a sumi keyline, the night cap bound to the ladder", () => {
    const { lit, halo, ink } = lettering(labelSpecs(zones));
    expect(ink.fragmentShader).toBe(FRAG_SHIRO);
    expect(halo.fragmentShader).toBe(FRAG_SHIRO);
    expect(halo.defines).toEqual({ HALO_PASS: 1 });
    expect(halo.uniforms).toBe(ink.uniforms);
    const hex = (k: string) => `#${(ink.uniforms[k].value as THREE.Color).getHexString()}`;
    expect([hex("uInkDay"), hex("uInkNight"), hex("uHaloCol")]).toEqual([SHIRO_NUKI.paper, SHIRO_NUKI.moon, SHIRO_NUKI.keyline]);
    expect(ink.uniforms.uHalo.value).toBe(SHIRO_NUKI.keyA);
    // Law 4 reads the finished beacon and the press exposure live (uWbExposure stays 1 until the post writes it)
    expect(ink.uniforms.uWbLadderRef).toBe(woodblockGlobals.uWbLadderRef);
    expect(ink.uniforms.uWbExposure).toBe(woodblockGlobals.uWbExposure);
    expect(woodblockGlobals.uWbExposure.value).toBe(1);
    // the paper fill is the lighter of the two passes: names pop off the noon sea, never as a dark print
    const Y = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    expect(Y(ink.uniforms.uInkDay.value)).toBeGreaterThan(0.75);
    expect(Y(ink.uniforms.uHaloCol.value)).toBeLessThan(0.02);
    lit.dispose();
  });

  it("leaves the v2 lettering's dark print and faint knock-out untouched", () => {
    const v2zone: SeaZone = { id: "the-roads", name: "The Roads", kind: "roads", polygon: [[-200, -200], [200, -200], [200, 200], [-200, 200]], labelAnchor: [0, 0], labelAngle: 0 };
    const { lit, ink } = lettering(labelSpecs([v2zone]));
    expect(ink.fragmentShader).not.toBe(FRAG_SHIRO);
    expect(ink.fragmentShader).toContain("float dens = mix(mix(0.80, 0.52, smoothstep(0.0, 0.15, uNight)), 0.13, silver) * grain;");
    expect(`#${(ink.uniforms.uInkDay.value as THREE.Color).getHexString()}`).toBe("#193b40");
    expect(ink.uniforms.uHalo.value).toBe(0.04);
    lit.dispose();
  });
});
