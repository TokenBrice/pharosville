import { describe, expect, it } from "vitest";
import { isAlarmScarlet } from "../world/woodblock-palette";
import { decl, parseRules, readCss, rule, ruleRaw, uiCss } from "./__fixtures__/css";
import { PALETTE_TOKENS, proofInks, type Palette } from "./palette";

/**
 * The Pilot's Chart contract (O8-I2): the overlay CSS sets every colour and every type size through tokens, and
 * every `[data-palette="..."]` block re-inks surfaces by tokens alone while keeping WCAG AA contrast and One Scarlet.
 */
const ui = uiCss();
const sound = readCss("../audio/sound-toggle.css", import.meta.url);
const popover = readCss("../audio/sound-popover.css", import.meta.url);
const chooser = readCss("./camera-controls.css", import.meta.url);
const tokens = (decls: Map<string, string>) => new Map([...decls].filter(([k]) => k.startsWith("--")));
const day = ruleRaw(".hb-ui");
const DAY = tokens(rule(".hb-ui"));
const paletteBlocks = parseRules(ui).flatMap((r) => {
  const m = /^\.hb-ui\[data-palette="([^"]+)"\]$/.exec(r.selector);
  if (!m) return [];
  const own = tokens(r.decls);
  return [{ name: m[1], raw: r.raw, own, resolved: new Map([...DAY, ...own]) }];
});
const NIGHT = paletteBlocks.find((p) => p.name === "night")!.own;
const PALETTES: Array<[string, Map<string, string>]> = [["day", DAY], ...paletteBlocks.map((p): [string, Map<string, string>] => [p.name, p.resolved])];
/** The Printer's Proof (palette.ts, prefers-contrast: more): inline inks over the clock's palette. */
const proofOver = (palette: Palette, base: Map<string, string>) => new Map([...base, ...Object.entries(proofInks(palette))]);
const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i;
/** Inks that belong to an object, not to the paper (initials and shading on a coin's colour, fallbacks, the veil). */
const FIXED = new Set(["--on-fill", "--shade", "--fill-chain", "--fill-yard", "--fill-wreck", "--veil"]);

/** #rrggbb or rgba(r,g,b,a) as channels (0-255, alpha last). */
const channels = (v: string): number[] => v.startsWith("#") ? [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16)) : v.slice(v.indexOf("(") + 1, -1).split(",").map(Number);
/** A translucent wash composited over an opaque ground, as the browser draws it (in sRGB). */
const over = (wash: string, ground: string): number[] => { const [r, g, b, a] = channels(wash), base = channels(ground); return [r, g, b].map((c, i) => c * a + base[i] * (1 - a)); };
function contrast(a: string | number[], b: string | number[]): number {
  const lum = (v: string | number[]) => {
    const [r, g, bl] = (typeof v === "string" ? channels(v) : v).map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
const TEXT_INKS = ["--ink", "--ink-2", "--ink-3", "--brass-ink", "--link", "--up", "--down", "--stale-ink"];

describe("Pilot's Chart tokens", () => {
  it("leaves no colour literal outside the palette token blocks", () => {
    let stripped = ui.replace(day, "");
    for (const p of paletteBlocks) stripped = stripped.replace(p.raw, "");
    expect(stripped).not.toMatch(LITERAL);
    expect(sound).not.toMatch(LITERAL);
    expect(popover).not.toMatch(LITERAL);
    expect(chooser).not.toMatch(LITERAL);
  });

  it("redefines every palette colour for the night bridge and only known tokens in every palette block", () => {
    const palette = [...DAY].filter(([k, v]) => !FIXED.has(k) && !v.startsWith("var(") && (LITERAL.test(v) || v.startsWith("url(")));
    expect(palette.length).toBeGreaterThan(30);
    expect(palette.map(([k]) => k).filter((k) => !NIGHT.has(k))).toEqual([]);
    expect(paletteBlocks.length).toBeGreaterThanOrEqual(1);
    for (const p of paletteBlocks) {
      expect([...p.own.keys()].filter((k) => !DAY.has(k)), p.name).toEqual([]);
    }
  });

  it("sets type only in the eight steps", () => {
    const steps = [...DAY].filter(([k]) => k.startsWith("--fs-")).map(([k, v]) => `${k.slice(5)} ${v}`);
    expect(steps).toEqual(["cap 11.5px", "note 13.5px", "small 14.5px", "body 16px", "lead 17.5px", "h3 21px", "title 30px", "title-long 26px", "display 38px"]);
    for (const sheet of [ui.replace(day, ""), sound, popover, chooser]) {
      const sizes = [...sheet.matchAll(/font(?:-size)?:\s*([^;}]+)/g)].map((m) => m[1]).filter((v) => /\d(?:px|em|rem)\b/.test(v.replace(/var\([^)]*\)/g, "")));
      expect(sizes).toEqual([]);
    }
  });

  it("tests the dusk paper as well as the night bridge: light grounds, the scarlet deepened inside One Scarlet (P3-07)", () => {
    expect(paletteBlocks.map((p) => p.name).sort()).toEqual(["dusk", "night"]);
    const dusk = paletteBlocks.find((p) => p.name === "dusk")!;
    expect(dusk.own.get("--down")).toBe("#982f23");
    expect(isAlarmScarlet("#982f23")).toBe(true);
    // no dusk ground darker than #e2d3b7 (W3 B3/B4): the evening is carried by the paper's warmth, not its darkness
    const Y = (v: string) => channels(v).map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((y, c, i) => y + c * [0.2126, 0.7152, 0.0722][i], 0);
    for (const g of ["--paper", "--paper-2", "--paper-3"]) expect(Y(dusk.resolved.get(g)!), g).toBeGreaterThanOrEqual(Y("#e2d3b7"));
    for (const mark of ["--seal", "--sea-ink", "--c1", "--c2", "--c3", "--c4", "--c5"]) expect(contrast(dusk.resolved.get(mark)!, dusk.resolved.get("--paper")!), mark).toBeGreaterThanOrEqual(3);
  });

  it("keeps text inks at 4.5:1 and marks at 3:1 on the paper across every palette", () => {
    for (const [name, set] of PALETTES) {
      const paper = set.get("--paper")!;
      for (const ink of TEXT_INKS) expect(contrast(set.get(ink)!, paper), `${name}: ${ink}`).toBeGreaterThanOrEqual(4.5);
      for (const mark of ["--rule", "--focus", "--live", "--stale", "--unavail"]) expect(contrast(set.get(mark)!, paper), `${name}: ${mark}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps --down and --chart-down strictly inside the One Scarlet alarm band across every palette (P0-15)", () => {
    for (const [name, set] of PALETTES) {
      expect(isAlarmScarlet(set.get("--down")!), `${name}: --down (${set.get("--down")})`).toBe(true);
      expect(isAlarmScarlet(set.get("--chart-down")!), `${name}: --chart-down (${set.get("--chart-down")})`).toBe(true);
    }
  });

  it("keeps every night alarm and categorical ink at or under the night ink's luminance, so the fire owns the night (UI AD B1)", () => {
    const Y = (v: string) => { const [r, g, b] = channels(v).map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ceiling = Y(NIGHT.get("--ink")!);
    for (const ink of ["--down", "--chart-down", "--c1", "--c2", "--c3", "--c4", "--c5"]) expect(Y(NIGHT.get(ink)!), ink).toBeLessThanOrEqual(ceiling);
  });

  it("keeps every text ink at 4.5:1 on the hover and pressed grounds and on each wash over the paper across every palette", () => {
    // the grounds text sits on when a control is hovered or pressed, a row is hovered or active, a chip is pressed
    for (const [name, set] of PALETTES) {
      const paper = set.get("--paper")!;
      const grounds: Array<[string, string | number[]]> = [["--paper-2", set.get("--paper-2")!], ["--paper-3", set.get("--paper-3")!],
        ...["--wash-1", "--wash-2", "--wash-3"].map((w): [string, number[]] => [`${w} over --paper`, over(set.get(w)!, paper)])];
      for (const [ground, color] of grounds) {
        for (const ink of TEXT_INKS) expect(contrast(set.get(ink)!, color), `${name}: ${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps .hb-pill unwashed so active search rows and night panels never double-stack or drop below 4.5:1", () => {
    const bg = decl(".hb-pill", "background") ?? "";
    expect(bg).toBe("none");
    expect(bg).not.toMatch(/var\(--wash/);
    expect(contrast(DAY.get("--brass-ink")!, over(DAY.get("--wash-2")!, DAY.get("--paper")!))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(NIGHT.get("--brass-ink")!, NIGHT.get("--paper")!)).toBeGreaterThanOrEqual(4.5);
  });

  it("prints the Printer's Proof in solid ink over every palette: 10:1 and up at night, 7:1 by day, inside One Scarlet, no sheen or grain", () => {
    for (const [name, base] of PALETTES) {
      const set = proofOver(name as Palette, base), floor = name === "night" ? 10 : 7;
      expect([...Object.keys(proofInks(name as Palette))].filter((k) => !DAY.has(k)), name).toEqual([]);
      expect(PALETTE_TOKENS.filter((t) => set.get(`--${t}`) === undefined), name).toEqual([]);
      for (const ground of ["--paper", "--paper-2", "--paper-3"]) {
        for (const ink of ["--ink", "--ink-2", "--ink-3", "--brass-ink"]) expect(contrast(set.get(ink)!, set.get(ground)!), `${name} proof: ${ink} on ${ground}`).toBeGreaterThanOrEqual(floor);
        for (const ink of TEXT_INKS) expect(contrast(set.get(ink)!, set.get(ground)!), `${name} proof: ${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(isAlarmScarlet(set.get("--down")!)).toBe(true);
      expect([set.get("--sheen-hi"), set.get("--sheen-lo"), set.get("--grain"), set.get("--neat")]).toEqual(["transparent", "transparent", "none", "var(--rule)"]);
    }
    // night proof stays dark paper: the fire owns the night
    expect(contrast(proofOver("night", PALETTES.find(([n]) => n === "night")![1]).get("--paper")!, "#000000")).toBeLessThan(1.5);
    expect(decl("[data-proof] .hb-neat::before", "border-width")).toBe("1px");
  });
});
