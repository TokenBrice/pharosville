import { describe, expect, it } from "vitest";

/**
 * The runtime loads public/harbour/sea-sdf.webp; its RGBA channels are data (coast distance etc.), so the
 * WebP must be a lossless, pixel-exact copy of the baked PNG (assets/harbour/sea-sdf.png, not deployed), alpha = 1 throughout (no premultiplication
 * can touch the colour channels). Decoded with sharp when it is installed (it is, through wrangler).
 */
describe("sea-sdf.webp", () => {
  it("decodes to the baked PNG's exact RGBA, alpha 1", async () => {
    let sharp: typeof import("sharp").default | null = null;
    try { sharp = (await import("sharp")).default; } catch { /* no decoder here: nothing to compare */ }
    if (!sharp) { console.warn("sea-sdf.webp: sharp unavailable, not compared"); return; }
    const png = new URL("../../../assets/harbour/sea-sdf.png", import.meta.url).pathname;
    const webp = new URL("../../../public/harbour/sea-sdf.webp", import.meta.url).pathname;
    const [a, b] = await Promise.all([png, webp].map((p) => sharp!(p).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
    expect([b.info.width, b.info.height, b.info.channels]).toEqual([a.info.width, a.info.height, 4]);
    expect(Buffer.compare(a.data, b.data)).toBe(0);
    let opaque = true;
    for (let i = 3; i < b.data.length; i += 4) if (b.data[i] !== 255) { opaque = false; break; }
    expect(opaque).toBe(true);
  }, 30_000);
});

/**
 * E02 (v3 archipelago): the retired mainland is gone from the bake, and the woodblock sea no longer fades the SDF
 * about the scene centre (the outer chain islands reach ~720 m from it). So the baked SDF must (a) carry land and a
 * shore band for every authored island, crag, garden and Shoals reef stack, (b) hold no shore that no authored solid
 * (island, stone quay, bridge pier, reef stack) explains, and (c) end in clean open sea on the whole perimeter of
 * its [-768, 768] square: no phantom mainland at the edge.
 */
describe("sea-sdf.webp and the v3 archipelago", () => {
  it("draws every authored island's shore, no unexplained shore, and open sea on the whole perimeter", async () => {
    let sharp: typeof import("sharp").default | null = null;
    try { sharp = (await import("sharp")).default; } catch { /* no decoder here */ }
    if (!sharp) { console.warn("sea-sdf.webp: sharp unavailable, not measured"); return; }
    const { SDF_COAST_RANGE } = await import("./sea-sdf");
    const { REEF_STACKS, reefStackOutline } = await import("../../../scripts/harbour/archipelago/world");
    type Box = { id: string; x0: number; x1: number; z0: number; z1: number; land: number; shore: number };
    const layout = (await import("../data/layout.json")).default as unknown as {
      version: number;
      sea: { bounds: number[] };
      islands: Array<{ id: string; bounds: { min: number[]; max: number[] } }>;
      piers: Array<{ id: string; segments: Array<{ kind: string; a: number[]; b: number[]; width: number }> }>;
      bridges: Array<{ id: string; piers: Array<{ outer: number[][] }> }>;
    };
    expect(layout.version).toBe(3);
    const [minX, minZ, maxX, maxZ] = layout.sea.bounds;
    expect([minX, minZ, maxX, maxZ]).toEqual([-768, -768, 768, 768]);
    const box = (id: string, pts: number[][], grow = 0): Box => ({
      id, land: 0, shore: 0,
      x0: Math.min(...pts.map((p) => p[0])) - grow, x1: Math.max(...pts.map((p) => p[0])) + grow,
      z0: Math.min(...pts.map((p) => p[1])) - grow, z1: Math.max(...pts.map((p) => p[1])) + grow,
    });
    const islands = layout.islands.map((isl) => box(isl.id, [[isl.bounds.min[0], isl.bounds.min[2]], [isl.bounds.max[0], isl.bounds.max[2]]]));
    const reefs = REEF_STACKS.map((_, k) => box(`reef-stack-${k}`, reefStackOutline(k)));
    const built = [
      ...layout.bridges.flatMap((b) => b.piers.map((p, k) => box(`${b.id}-pier-${k}`, p.outer))),
      ...layout.piers.flatMap((p) => p.segments.filter((s) => s.kind === "quay").map((s, k) => box(`${p.id}-quay-${k}`, [s.a, s.b], s.width / 2))),
    ];
    expect(islands.length).toBeGreaterThanOrEqual(10);
    expect(reefs.length).toBeGreaterThan(0);
    // shore band: within 12 m of land (the coast foam, the shallows' colour); R < 128 is land; the PNG's top row is maxZ
    const shore = Math.round((0.5 + 12 / SDF_COAST_RANGE) * 255);
    const pad = 12 + 2; // the shore band plus slack for texel rounding about each authored outline
    const webp = new URL("../../../public/harbour/sea-sdf.webp", import.meta.url).pathname;
    const { data, info } = await sharp(webp).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let unexplained = 0, first = "";
    for (let row = 0; row < info.height; row++) for (let col = 0; col < info.width; col++) {
      const r = data[(row * info.width + col) * 4];
      if (r > shore) continue;
      const x = minX + ((col + 0.5) / info.width) * (maxX - minX), z = maxZ - ((row + 0.5) / info.height) * (maxZ - minZ);
      let owned = false;
      for (const b of [...islands, ...reefs, ...built]) {
        if (x < b.x0 - pad || x > b.x1 + pad || z < b.z0 - pad || z > b.z1 + pad) continue;
        owned = true;
        if (r < 128) b.land++; else b.shore++;
      }
      if (!owned) { unexplained++; first ||= `${x.toFixed(1)}, ${z.toFixed(1)}`; }
    }
    for (const b of [...islands, ...reefs]) {
      expect(b.land, `${b.id} land texels`).toBeGreaterThan(0);
      expect(b.shore, `${b.id} shore texels`).toBeGreaterThan(0);
    }
    expect(unexplained, `shore outside every authored solid (first at ${first})`).toBe(0);

    // the perimeter ring (outermost 4 texels a side) is open sea, well past the shore band: no phantom mainland
    const ring = 4;
    let edgeMin = 255;
    for (let row = 0; row < info.height; row++) for (let col = 0; col < info.width; col++) {
      if (row >= ring && row < info.height - ring && col >= ring && col < info.width - ring) continue;
      edgeMin = Math.min(edgeMin, data[(row * info.width + col) * 4]);
    }
    expect(edgeMin / 255).toBeGreaterThan(0.5);
    expect(edgeMin).toBeGreaterThan(shore);
  }, 30_000);
});
