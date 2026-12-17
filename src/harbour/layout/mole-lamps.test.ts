import { describe, expect, it } from "vitest";
import layoutJson from "../data/layout.json";
import { hexToHsl, isAlarmScarlet } from "../world/woodblock-palette";
import type { HarbourLayout, Vec2 } from "./types";

const layout = layoutJson as unknown as HarbourLayout;
const lights = layout.lights ?? [];
const xz = (p: readonly number[]): Vec2 => [p[0], p[2]];

/**
 * E09 (v3): the archipelago retired v2's two foreground moles and their crest lamps. Its built lighting now lights
 * places, not a metronome: seven paired stations astride the Grand Heptastadion Arch's crown (dark approaches either
 * side), the Stroll Garden's terraced lantern walk, and a pierhead lamp at the head of every finger pier in all
 * eight chain harbours, all in Law 4's warm lamp-amber with nothing near the One Scarlet alarm band.
 */
describe("E09 the archipelago's lamps light places, not a metronome", () => {
  const arch = layout.bridges!.find((b) => b.id === "bridge-heptastadion")!;
  const span = arch.spans[0]!;
  const [ax, az] = arch.a, dx = arch.b[0] - ax, dz = arch.b[1] - az, length = Math.hypot(dx, dz);
  const ux = dx / length, uz = dz / length;
  /** Arc length along the arch axis and signed offset across it. */
  const onArch = ([x, z]: Vec2) => ({ s: (x - ax) * ux + (z - az) * uz, side: -(x - ax) * uz + (z - az) * ux });
  const lamps = lights.filter((l) => l.kind === "lamp" || l.kind === "arch_lamp");
  // P1-13: the parapet lanterns carry their own explicit "arch_lamp" kind (never a height test), and only they do
  const archLamps = lights.filter((l) => l.kind === "arch_lamp");
  const garden = layout.islands!.find((i) => i.id === "stroll-garden")!;
  const gardenLamps = lamps.filter((l) => !archLamps.includes(l));

  it("pairs the Grand Heptastadion Arch's 14 lamps in 7 stations astride the deck, 12 m apart over the crown", () => {
    expect(span.id).toBe("central-arch");
    expect(archLamps).toHaveLength(14);
    // every arch_lamp stands on the arch, and no plain lamp does
    const onTheArch = (l: (typeof lights)[number]) => {
      const { s, side } = onArch(xz(l.position));
      return s > 0 && s < length && Math.abs(side) < arch.width;
    };
    expect(archLamps.every(onTheArch)).toBe(true);
    expect(lights.filter((l) => l.kind === "lamp").some(onTheArch)).toBe(false);
    const stations = new Map<number, number[]>();
    for (const l of archLamps) {
      const { s, side } = onArch(xz(l.position));
      expect(Math.abs(Math.abs(side) - (arch.width / 2 + 1.6))).toBeLessThan(0.05); // on the parapet, 1.6 m out
      const key = Math.round(s);
      stations.set(key, [...(stations.get(key) ?? []), Math.sign(side)]);
    }
    const at = [...stations.keys()].sort((p, q) => p - q);
    expect(at).toHaveLength(7);
    for (const s of at) expect(stations.get(s)!.sort()).toEqual([-1, 1]); // a lamp on each side: a pair, never alone
    const gaps = at.slice(1).map((s, i) => s - at[i]);
    for (const g of gaps) expect(Math.abs(g - 12)).toBeLessThanOrEqual(1);
    // the stations sit over the arch's span, symmetric about its crown, the crown lamps highest
    const mid = (span.startM + span.endM) / 2;
    expect(Math.abs((at[0] + at.at(-1)!) / 2 - mid)).toBeLessThanOrEqual(1);
    for (const s of at) expect(s).toBeGreaterThan(span.startM);
    for (const s of at) expect(s).toBeLessThan(span.endM);
    const ys = archLamps.map((l) => ({ s: onArch(xz(l.position)).s, y: l.position[1] }));
    const crown = ys.reduce((p, q) => (Math.abs(q.s - mid) < Math.abs(p.s - mid) ? q : p));
    for (const { y } of ys) expect(y).toBeLessThanOrEqual(crown.y);
  });

  it("leaves both arch approaches dark: 45 m and more from each abutment to the first lamp", () => {
    const s = archLamps.map((l) => onArch(xz(l.position)).s);
    expect(Math.min(...s)).toBeGreaterThan(45);
    expect(length - Math.max(...s)).toBeGreaterThan(45);
  });

  it("lights the Stroll Garden's lantern walk: 8 lamps over its lawn, terraces and summit", () => {
    expect(gardenLamps).toHaveLength(8);
    const tiers = new Set<number>();
    for (const l of gardenLamps) {
      const [x, y, z] = l.position;
      expect(x).toBeGreaterThanOrEqual(garden.bounds.min[0]);
      expect(x).toBeLessThanOrEqual(garden.bounds.max[0]);
      expect(z).toBeGreaterThanOrEqual(garden.bounds.min[2]);
      expect(z).toBeLessThanOrEqual(garden.bounds.max[2]);
      tiers.add(y);
    }
    expect(tiers.size).toBe(4); // lawn, first and second terrace, summit: every tier carries a lantern
    // no lantern stands alone: each has a neighbour within 45 m
    for (const l of gardenLamps) {
      const near = Math.min(...gardenLamps.filter((o) => o !== l).map((o) => Math.hypot(o.position[0] - l.position[0], o.position[2] - l.position[2])));
      expect(near).toBeLessThan(45);
    }
  });

  it("keeps every navigation light: a pierhead lamp at the head of every finger, in all eight chain harbours", () => {
    const pierheads = lights.filter((l) => l.kind === "pierhead");
    const fingers = layout.piers.flatMap((p) => p.segments.filter((s) => s.kind === "finger").map((s) => ({ chain: p.chain, head: s.b })));
    expect(fingers.length).toBe(20);
    expect(pierheads).toHaveLength(fingers.length);
    for (const f of fingers) {
      expect(pierheads.some((l) => Math.hypot(l.position[0] - f.head[0], l.position[2] - f.head[1]) < 0.5), `${f.chain} ${f.head}`).toBe(true);
    }
    const chains = new Set(fingers.map((f) => f.chain));
    expect(chains.size).toBe(8);
    for (const c of chains) expect(fingers.filter((f) => f.chain === c).length).toBeGreaterThanOrEqual(2);
  });

  it("burns Law 4 warm amber only: no alarm scarlet, no cold or coloured navigation lights", () => {
    expect(new Set(lights.map((l) => l.kind))).toEqual(new Set(["window", "pierhead", "lamp", "arch_lamp"]));
    for (const l of lights) {
      const color = l.color!;
      expect(isAlarmScarlet(color), color).toBe(false);
      const { hDeg, l: lightness } = hexToHsl(color);
      expect(hDeg, color).toBeGreaterThan(30); // past the scarlet band's warm edge
      expect(hDeg, color).toBeLessThan(55); // and short of yellow-green: amber
      expect(lightness, color).toBeGreaterThan(0.75); // a pale lamp glow, not a signal lens
    }
  });
});
