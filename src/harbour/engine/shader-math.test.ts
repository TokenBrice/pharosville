import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { assembleShader, visitShaderRecipes } from "./shader-recipes";

/**
 * B07 / C04 defined shader arithmetic. GLSL leaves smoothstep(e0, e1, x) undefined when e0 >= e1 and pow(x, y)
 * undefined for x < 0, so a descending ramp or a signed square may read differently across drivers (or NaN).
 * Descending ramps are written 1.0 - smoothstep(lo, hi, x) and squares x * x; no threshold moves.
 */

// GLSL ES 3.00 §8.3: smoothstep as the permissive drivers compute it (also for e0 > e1, which the spec leaves open)
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
// pow as drivers commonly lower it, exp2(y · log2(x)): NaN for a negative base
const powDriver = (x: number, y: number) => 2 ** (y * Math.log2(x));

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
  "beam/shaders/shaft.ts",
  ...readdirSync(resolve(SRC, "fleet/shaders")).filter((file) => file.endsWith(".ts")).map((file) => `fleet/shaders/${file}`),
  "sky/backdrop-glsl.ts",
  "world/materials.ts",
  "world/runup.ts",
  "world/aerial.ts",
  "weather/rainbow.ts",
  "weather/precip.ts",
  "world/shaders/woodblock.ts",
  "world/waterfalls.ts",
  "engine/woodblock-post.ts",
  "engine/hidden-keyline.ts",
  "sky/woodblock-sky.ts",
  "ocean/sail-reflections.ts",
];

describe("B07 defined shader arithmetic: reference math", () => {
  const xs = [-12, -3, -1, -0.9, -0.5, -1e-6, 0, 1e-6, 0.1, 0.7, 1.5, 1.6, 2.5, 5, 7, 9.5, 12];

  it("complements an ascending ramp to the descending shape it replaces, at every edge and sign", () => {
    // Coast shoaling, distant swell, the sky's shelf lip and the ink contour.
    for (const [hi, lo] of [[56, 18], [5000, 2500], [2.5, -0.5], [0.012, 0.003]]) {
      for (const x of [...xs, lo, (lo + hi) / 2, hi]) expect(1 - smoothstep(lo, hi, x)).toBeCloseTo(smoothstep(hi, lo, x), 12);
      expect(1 - smoothstep(lo, hi, lo)).toBe(1);
      expect(1 - smoothstep(lo, hi, hi)).toBe(0);
    }
    // expression-valued edges: the kit's light pools (source height p.a, any sign) and the wake's stern sides (hl > 0)
    for (const pa of [-3, 0, 0.4, 4]) for (const y of xs) {
      expect(1 - smoothstep(pa - 0.4, pa + 0.6, y)).toBeCloseTo(smoothstep(pa + 0.6, pa - 0.4, y), 12);
    }
    for (const hl of [0.5, 3, 7]) for (const x of xs.map(Math.abs)) {
      expect(1 - smoothstep(0, hl * 1.05, x)).toBeCloseTo(smoothstep(hl * 1.05, 0, x), 12);
    }
  });

  it("squares a signed value by multiplication: finite where pow(x, 2.0) is undefined", () => {
    for (const x of xs) {
      expect(Number.isFinite(x * x)).toBe(true);
      expect(Math.exp(-x * x)).toBeLessThanOrEqual(1);
      if (x < 0) expect(powDriver(x, 2)).toBeNaN();
      else expect(powDriver(x, 2)).toBeCloseTo(x * x, 9);
    }
    // a gaussian lobe is symmetric about its centre (the rainbow's colour lobes, the wake's rings)
    const lobe = (x: number, c: number, w: number) => { const u = (x - c) / w; return Math.exp(-u * u); };
    for (const d of [0.01, 0.05, 0.2]) expect(lobe(0.3 - d, 0.3, 0.14)).toBeCloseTo(lobe(0.3 + d, 0.3, 0.14), 12);
  });
});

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
