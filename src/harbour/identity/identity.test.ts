import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import { assembleShader } from "../engine/shader-recipes";
import { HarbourMaterials } from "../world/materials";
import { woodblockObjectId } from "../world/shaders/woodblock";
import layout from "../data/layout.json";
import crests from "../../../public/harbour/crests.json";
import { furlAwning, FURL_DEPTH, nearestChain, OfficeDresser, officePlots } from "./offices";
import { chainSlug, markSites, PierMarks, type MarkPier } from "./pier-marks";
import type { CivicPlot, CrestAtlas } from "./types";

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
