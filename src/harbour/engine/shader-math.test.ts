import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { assembleShader, visitShaderRecipes } from "./shader-recipes";

/**
 * B07 / C04 defined shader arithmetic. GLSL leaves smoothstep(e0, e1, x) undefined when e0 >= e1 and pow(x, y)
 * undefined for x < 0, so a descending ramp or a signed square may read differently across drivers (or NaN).
 * Descending ramps are written 1.0 - smoothstep(lo, hi, x) and squares x * x; no threshold moves.
 */

const SRC = resolve(__dirname, "..");
const read = (path: string) => {
  const source = readFileSync(resolve(SRC, path), "utf8");
  const shaders = path === "world/materials.ts" ? "world/shaders" : path === "ocean/ocean-material.ts" ? "ocean/shaders" : null;
  return shaders ? source + readdirSync(resolve(SRC, shaders)).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts")).map((name) => readFileSync(resolve(SRC, shaders, name), "utf8")).join("\n") : source;
};

/** Every GLSL-side call `name(...)` in a module (THREE.MathUtils / Math calls are JavaScript), with its arguments. */
function calls(source: string, name: string): { line: number; args: string[] }[] {
  const out: { line: number; args: string[] }[] = [];
  const re = new RegExp(`(?<![\\w.])${name}\\s*\\(`, "g");
  for (let m = re.exec(source); m; m = re.exec(source)) {
    if (/(MathUtils|Math)\.$/.test(source.slice(Math.max(0, m.index - 12), m.index))) continue;
    const args: string[] = [];
    let depth = 0, cur = "", i = m.index + m[0].length;
    for (; i < source.length; i++) {
      const c = source[i];
      if (c === "(" || c === "[") depth++;
      else if (c === ")" || c === "]") { if (depth === 0) break; depth--; }
      if (c === "," && depth === 0) { args.push(cur.trim()); cur = ""; } else cur += c;
    }
    args.push(cur.trim());
    out.push({ line: source.slice(0, m.index).split("\n").length, args });
  }
  return out;
}

const C04_MODULES = [
  "ocean/ocean-material.ts",
  "ocean/wake.ts",
  "ocean/wake-collars.ts",
  "ocean/wake-ribbons.ts",
  "ocean/spray-system.ts",
  "ocean/projected-grid.ts",
  "engine/shaders/fsr1.ts",
  "engine/shaders/washi.ts",
  "beam/shaders/shaft.ts",
  ...readdirSync(resolve(SRC, "fleet/shaders")).filter((file) => file.endsWith(".ts")).map((file) => `fleet/shaders/${file}`),
  "world/materials.ts",
  "world/runup.ts",
  "world/aerial.ts",
  "weather/rainbow.ts",
  "weather/precip.ts",
  "world/shaders/woodblock.ts",
  "world/waterfalls.ts",
  "lights/lights-shaders.ts",
  "engine/woodblock-post.ts",
  "engine/hidden-keyline.ts",
  "sky/woodblock-sky.ts",
  "ocean/sail-reflections.ts",
];

describe("v2.1 woodblock press: MRT, keyline and tier recipe coverage", () => {
  const recipes = new Map<string, { fragmentShader: string; defines: Record<string, string>; name: string; cacheKey: string }>();
  visitShaderRecipes(({ id, material }) => {
    const shader = assembleShader(material);
    recipes.set(id, { fragmentShader: shader.fragmentShader, defines: shader.defines as Record<string, string>, name: material.name, cacheKey: material.customProgramCacheKey() });
  });

  it("covers the woodblock surface, sea, sky, post and ink-writing overlay programs in Full and Low", () => {
    const mrt = [
      ...["arch", "arch-pattern", "arch-instanced", "terrain", "foliage", "emissive", "veg", "groundcover"].flatMap((name) => [`woodblock/${name}/full`, `woodblock/${name}/low`]),
      "woodblock/sea/full", "woodblock/sea/low",
      "woodblock/sky/full", "woodblock/sky/low",
      "sail-reflections/full", "sail-reflections/low",
      "waterfalls/ribbon/full", "waterfalls/ribbon/low",
    ];
    for (const id of mrt) {
      const recipe = recipes.get(id);
      expect(recipe, id).toBeDefined();
      if (id.startsWith("woodblock/sea/")) expect(recipe!.fragmentShader, id).toContain("gl_FragColor = vec4(col, 1.0);");
      else expect(recipe!.fragmentShader, id).toContain("out vec4 gColor");
      expect(recipe!.fragmentShader, id).toMatch(/gInk\s*=/);
    }
    for (const id of mrt) {
      const recipe = recipes.get(id)!;
      if (id.endsWith("/full")) expect(recipe.defines.HB_LITE, id).toBeUndefined();
      else expect(recipe.defines.HB_LITE, id).toBe("");
    }
    for (const id of ["woodblock-post/blit", "woodblock-post/composite/full", "woodblock-post/composite/low", "woodblock-post/keyline"]) {
      expect(recipes.has(id), id).toBe(true);
    }
    expect(recipes.get("woodblock-post/blit")!.name).toBe("hb_wb_blit");
    expect(recipes.get("woodblock-post/composite/full")!.name).toBe("hb_wb_composite");
    expect(recipes.get("woodblock-post/composite/full")!.defines.HB_LITE).toBeUndefined();
    expect(recipes.get("woodblock-post/composite/low")!.defines.HB_LITE).toBe("");
    expect(recipes.get("woodblock-post/keyline")!.name).toBe("hb_wb_hidden_keyline");
    expect(recipes.has("woodblock/kigo-drift")).toBe(true);
    expect(recipes.has("weather/rainbow")).toBe(true);
    expect(recipes.has("fleet/selection-ring")).toBe(true);
  });

  it("guards the ink attachment, composite keyline inputs and hidden-keyline depth recovery", () => {
    const composite = recipes.get("woodblock-post/composite/full")!.fragmentShader;
    expect(composite).toContain("#ifndef HB_LITE\nuniform sampler2D uInk;");
    expect(composite).toContain("uniform sampler2D uScene;");
    expect(composite).toContain("uniform highp sampler2D uDepth;");
    expect(composite).toContain("float wbDist(ivec2 p)");
    expect(composite).toMatch(/uNear\s*\*\s*uFar/);
    expect(composite).toContain("vec3 wbOctDecode(vec2 e)");
    expect(recipes.get("woodblock-post/blit")!.fragmentShader).toContain("gl_FragDepth = texelFetch(uDepth, p, 0).r;");
    const keyline = read("engine/hidden-keyline.ts");
    expect(keyline).toContain("gl_FragDepth = z - 0.000001;");
    expect(keyline).toContain("float phase = mod(gl_FragCoord.x + 0.65 * gl_FragCoord.y, 10.);");
  });
});

describe("B07 defined shader arithmetic: source guards", () => {
  it("leaves no descending literal smoothstep in the C04 modules", () => {
    for (const path of C04_MODULES) {
      for (const { line, args } of calls(read(path), "smoothstep")) {
        const [e0, e1] = args.map(Number);
        if (Number.isFinite(e0) && Number.isFinite(e1)) expect(e0 < e1, `${path}:${line} smoothstep(${args.join(", ")})`).toBe(true);
      }
    }
  });

  it("writes the expression-valued and literal descending sites as complements", () => {
    const wake = read("ocean/wake.ts"), kit = read("world/materials.ts");
    expect(read("ocean/ocean-material.ts")).toContain("1.0 - smoothstep(0.067 - width, 0.083 + width, ink)");
    expect(kit).toContain("float below = 1.0 - smoothstep(p.a - 0.4, p.a + 0.6, worldPos.y);");
    expect(kit).not.toContain("smoothstep(p.a + 0.6, p.a - 0.4");
    expect(wake).toContain("(1.0 - smoothstep(0.0, hl * 1.05, abs(q.x)))");
    expect(wake).not.toContain("smoothstep(hl * 1.05, 0.0");
  });

  it("squares by multiplication; the only pow(…, 2.0) left have non-negative bases", () => {
    // precip: lat is a length over a positive width
    const allowed: Record<string, string[]> = { "weather/precip.ts": ["lat / w"] };
    for (const path of C04_MODULES) {
      const squares = calls(read(path), "pow").filter(({ args }) => /^2(\.0*)?$/.test(args[1] ?? ""));
      expect(squares.map(({ args }) => args[0]), path).toEqual(allowed[path] ?? []);
    }
    const kit = read("world/materials.ts"), rain = read("weather/precip.ts");
    expect(read("ocean/ocean-material.ts")).toContain("exp(-spread * spread -");
    expect(kit).toContain("float dy = (worldPos.y - p.a) / 2.6;");
    expect(kit).toContain("float band = exp(-dy * dy);");
    expect(rain).toContain("float rd1 = (d - 0.84) / rw;");
    expect(rain).toContain("exp(-rd1 * rd1)");
    expect(read("weather/rainbow.ts")).toContain("RAINBOW_BANDS");
    expect(read("weather/rainbow.ts")).not.toMatch(/\bpow\s*\(/);
    expect(read("ocean/wake.ts")).toContain("float stern = exp(-dot(st, st));");
  });
});
