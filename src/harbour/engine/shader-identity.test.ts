import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import fixture from "./shader-identity.json";
import { assembleShader, visitShaderRecipes } from "./shader-recipes";
import { declarations, writesInk } from "./shaders/matrix-runner";

type Identity = { vertex: string; fragment: string; defines: string; cacheKey: string };

/** One line per recipe that moved, naming the parts that did (never the whole 140 KB map). */
function identityDiff(actual: Record<string, Identity>, expected: Record<string, Identity>): string[] {
  const parts = ["vertex", "fragment", "defines", "cacheKey"] as const;
  return [
    ...Object.keys(actual).filter((id) => !expected[id]).map((id) => `added ${id}`),
    ...Object.keys(expected).filter((id) => !actual[id]).map((id) => `removed ${id}`),
    ...Object.keys(actual).filter((id) => expected[id]).flatMap((id) => {
      const moved = parts.filter((part) => actual[id]![part] !== expected[id]![part]);
      return moved.length ? [`changed ${id}: ${moved.join(", ")}`] : [];
    }),
  ];
}

it("preserves every assembled shader source, feature define and program cache key", () => {
  const hash = (source: string) => createHash("sha256").update(source).digest("hex");
  const actual: Record<string, Identity> = {};
  visitShaderRecipes(({ id, material }) => {
    const shader = assembleShader(material);
    actual[id] = { vertex: hash(shader.vertexShader), fragment: hash(shader.fragmentShader), defines: hash(JSON.stringify(shader.defines)), cacheKey: material.customProgramCacheKey() };
  });
  if (process.env.UPDATE_SHADER_IDENTITY === "1") {
    writeFileSync(resolve(__dirname, "shader-identity.json"), `${JSON.stringify(actual, null, 2)}\n`);
    return;
  }
  expect(identityDiff(actual, fixture), "rerun with UPDATE_SHADER_IDENTITY=1 if every change is meant").toEqual([]);
});

it("tracks the programs v3 ships, writing the ink attachment on the Full tiers only", () => {
  const ink = new Map<string, boolean>();
  visitShaderRecipes(({ id, material }) => { ink.set(id, writesInk(assembleShader(material))); });
  const ids = [...ink.keys()];
  const kit = ids.filter((id) => /^kit\/.+\/static\/colour$/.test(id)).map((id) => id.split("/")[1]!);
  expect(kit.length).toBeGreaterThan(2);
  for (const signature of kit) {
    const full = !signature.endsWith("_lite");
    for (const id of [`woodblock/kit/${signature}/static`, `woodblock/kit/${signature}/instanced`, `woodblock/fleet/${signature}`]) expect(ink.get(id), id).toBe(full);
    // the v2 programs of the same season stay single-output: the press's state never leaks back into them
    for (const id of [`kit/${signature}/static/colour`, `fleet/${signature}/batched/colour`]) expect(ink.get(id), id).toBe(false);
  }
  for (const name of ["life", "house-flags", "crest-flags", "pharos-lens", "arch", "groundcover", "sea", "sky"]) {
    expect(ink.get(`woodblock/${name}/full`), name).toBe(true);
    expect(ink.get(`woodblock/${name}/low`), name).toBe(false);
  }
  for (const id of ["woodblock/groundcover/rock-depth", "woodblock-post/bloom-finish", "woodblock-post/fxaa-paper"]) expect(ink.get(id), id).toBe(false);
});

it("reads GLSL3 vertex inputs, and only those: no parameters, locals, macros or outputs", () => {
  const source = `#define varying in
layout(location = 3) in highp vec4 aInstPos; in float aPart, aBladeT;
flat in ivec2 aCell; out vec3 vOut; // in vec3 bogus;
float pick(in vec2 uv, in float k) { float in_ = k; return uv.x * in_; }
attribute vec3 aOld;`;
  expect(declarations(source, "attribute").map(({ type, name }) => `${type} ${name}`)).toEqual([
    "vec4 aInstPos", "float aPart", "float aBladeT", "ivec2 aCell", "vec3 aOld",
  ]);
  visitShaderRecipes(({ id, material }) => {
    if (id !== "woodblock/groundcover/full") return;
    const names = declarations(assembleShader(material).vertexShader, "attribute").map((d) => d.name);
    expect(names).toEqual(expect.arrayContaining(["aBladeT", "aPart", "aInstPos", "aInstGround", "aInstMeta"]));
  });
});
