// npm run quay:bake regenerates both siblings before island:build. CI replays the saved layout in Node.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { BufferGeometry } from "three";
import { MAX_SHADE } from "../../src/harbour/world/garden/apply";
import { quayShapes, type QuayPlan } from "../../src/harbour/world/garden/quay-shapes";

const island = "scripts/harbour/blender/island";
const shadePath = "src/harbour/world/garden/quay-shade.json";
const write = process.argv.includes("--write");

function layout(): QuayPlan {
  if (!write) return JSON.parse(readFileSync(shadePath, "utf8")).plan;
  const python = `
import json, terrain, waterfront as street
lots = list(street.parcels(terrain.from_uv(*terrain.CT), terrain.RINGS))
court, = [p for p in lots if p["street"]["roof"] == "court"]
steps = list(street.court_steps(-court["d"] / 2))
keys = ("seed", "c", "face", "z", "w", "d", "shop")
print(json.dumps(dict(lots=[{k: p[k] for k in keys} for p in lots], pine=street.PINE, steps=steps)))
`;
  return JSON.parse(execFileSync("python3", ["-B", "-c", python], { cwd: island, encoding: "utf8" }));
}

// Rasterise depth from 40 directions over the hemisphere and 20 low views around the camera.
// The shader handles terrain occlusion, so only objects within four metres darken a vertex here.
function shade(g: BufferGeometry) {
  const pos = g.getAttribute("position"), normal = g.getAttribute("normal");
  const ix = g.index!.array, n = pos.count, size = 1280;
  const pixels = new Float32Array(size * size), front = new Int32Array(pixels.length);
  const seen = new Uint8Array(n), sum = new Float32Array(n), weights = new Float32Array(n);
  const x = new Float32Array(n), y = new Float32Array(n), z = new Float32Array(n);
  g.computeBoundingBox();
  const { min, max } = g.boundingBox!;
  const center = min.clone().lerp(max, .5);
  const scale = (size - 4) / max.distanceTo(min);

  for (let sample = 0; sample < 60; sample++) {
    const light = sample < 40;
    const angle = light ? sample * 2.39996 : Math.PI / 4 + ((sample % 5) - 2) * .42;
    const v = light ? (sample + .5) / 40 : [-.68, -.28, .14, .49][Math.floor((sample - 40) / 5)];
    const s = Math.sin(angle), c = Math.cos(angle), r = Math.sqrt(1 - v * v);
    const facing = (j: number) => (normal.getX(j) * s + normal.getZ(j) * c) * r + normal.getY(j) * v;
    front.fill(-1);
    pixels.fill(-Infinity);
    for (let j = 0; j < n; j++) {
      const dx = pos.getX(j) - center.x, dy = pos.getY(j) - center.y, dz = pos.getZ(j) - center.z;
      x[j] = size / 2 + (dx * c - dz * s) * scale;
      y[j] = size / 2 + (dy * r - (dx * s + dz * c) * v) * scale;
      z[j] = (dx * s + dz * c) * r + dy * v;
    }

    for (let i = 0; i < ix.length; i += 3) {
      const a = ix[i], b = ix[i + 1], e = ix[i + 2], ax = x[a], ay = y[a];
      const bx = x[b] - ax, by = y[b] - ay, ex = x[e] - ax, ey = y[e] - ay;
      const det = bx * ey - by * ex;
      if (Math.abs(det) < .01) continue;
      const x0 = Math.ceil(Math.min(ax, x[b], x[e])), x1 = Math.max(ax, x[b], x[e]);
      const y0 = Math.ceil(Math.min(ay, y[b], y[e])), y1 = Math.max(ay, y[b], y[e]);
      for (let j = y0; j <= y1; j++) for (let k = x0; k <= x1; k++) {
        const u = ((k - ax) * ey - (j - ay) * ex) / det;
        const w = ((j - ay) * bx - (k - ax) * by) / det;
        if (u < 0 || w < 0 || u + w > 1) continue;
        const depth = z[a] + u * (z[b] - z[a]) + w * (z[e] - z[a]);
        const pixel = j * size + k;
        if (depth > pixels[pixel]) {
          pixels[pixel] = depth;
          front[pixel] = i;
        }
      }
    }
    // Keep off-camera shadow casters as well as the camera-facing triangles.
    for (let i = 0; i < front.length; i++) {
      const t = front[i];
      if (t >= 0 && facing(ix[t]) > 0) seen[ix[t]] = seen[ix[t + 1]] = seen[ix[t + 2]] = 1;
    }
    if (!light) continue;
    for (let j = 0; j < n; j++) {
      const q = facing(j);
      if (q < .16) continue;
      const gap = pixels[Math.round(y[j]) * size + Math.round(x[j])] - z[j];
      if (gap > .055 / q) sum[j] += q * Math.max(0, 1 - gap / 4);
      weights[j] += q;
    }
  }

  // Keep a whole quad even if just one of its triangles is visible.
  const visible = seen.slice();
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    if (seen[a] || seen[b] || seen[c]) visible[a] = visible[b] = visible[c] = 1;
  }
  return Array.from(visible, (bit, i) =>
    bit ? String.fromCharCode(65 + Math.round(MAX_SHADE * sum[i] / Math.max(1, weights[i]))) : ".").join("");
}

function emit(path: string, value: unknown) {
  const text = JSON.stringify(value) + "\n";
  if (write) writeFileSync(path, text);
  else if (readFileSync(path, "utf8") !== text) throw Error(`Stale ${path}. Regenerate with npm run quay:bake`);
}

const plan = layout();
const { k, glass, lights, chimneys, ends } = quayShapes(plan);
assert.deepEqual(plan.lots.map(p => p.seed), [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12]);
// Match check_waterfront.py's reserves using actual generated vertices, including the court pine.
const footings = ends.map((end, lot) => {
  const { c, face: [u, v], seed, w, d, shop } = plan.lots[lot];
  const front = seed === 5 ? -plan.steps[0][1] : d / 2 + (shop ? 3.6 : 1.4);
  const points = new Map<string, number[]>();
  for (let i = ends[lot - 1] ?? 0; i < end; i += 3) {
    const x = k.pos[i] - c[0], z = k.pos[i + 2] + c[1];
    const along = -v * x - u * z, out = u * x - v * z;
    assert(Math.abs(along) <= w / 2 + .4, `Parcel ${seed} crosses its side reserve`);
    assert(out >= -d / 2 - .42 && out <= front + 1e-6, `Parcel ${seed} crosses a retaining wall or lane`);
    if (k.pos[i + 1] >= 0) continue;
    const p = [k.pos[i], -k.pos[i + 2]];
    points.set(p.join(), p);
  }
  return [...points.values()];
}).filter(f => f.length);
assert.equal(footings.length, 4);

const sources = createHash("sha256");
for (const name of ["geom", "terrain", "waterfront"]) sources.update(readFileSync(`${island}/${name}.py`));
const digest = createHash("sha256").update(JSON.stringify([plan, k, glass, lights])).digest("hex");
const baked = shade(k.geometry());
emit(shadePath, { version: 2, inputs: sources.digest("hex"), digest, plan, baked });
emit(`${island}/quay.json`, { footings, chimneys: chimneys.map(p => p.map(n => +n.toFixed(3))) });
console.log(`Quay: ${ends.length} parcels, ${baked.length} vertices, ${lights.length} lamps, ${footings.length} footings.`);
