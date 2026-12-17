import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DUSK_OFF, DUSK_ON, duskWeight, nextPalette, PALETTE_FADE, PALETTE_TOKENS, registerPaletteTokens, type Palette } from "./palette";

const css = readFileSync(new URL("./harbour-ui.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const block = (selector: string) => { const at = css.indexOf(`${selector} {`); return css.slice(at, css.indexOf("\n}", at) + 2); };
afterEach(() => { vi.unstubAllGlobals(); });

describe("the night bridge switch (O8-I1)", () => {
  it("turns night only above 0.55 and day only below 0.45, holding the current palette in between", () => {
    expect(nextPalette("day", 0.55)).toBe("day");
    expect(nextPalette("day", 0.551)).toBe("night");
    expect(nextPalette("night", 0.45)).toBe("night");
    expect(nextPalette("night", 0.449)).toBe("day");
    for (const night of [0.46, 0.5, 0.54]) {
      expect(nextPalette("day", night)).toBe("day");
      expect(nextPalette("night", night)).toBe("night");
    }
  });

  it("opens in the hour's palette: a first reading splits the band at 0.5", () => {
    expect(nextPalette(null, 0)).toBe("day");
    expect(nextPalette(null, 0.49)).toBe("day");
    expect(nextPalette(undefined, 0.5)).toBe("night");
    expect(nextPalette(null, 1)).toBe("night");
    expect(nextPalette(null, Number.NaN)).toBe("day");
  });

  it("flips once at dusk and once at dawn however the factor jitters about the threshold", () => {
    let palette: Palette = "day", flips = 0;
    for (let s = 0; s <= 400; s++) {
      const night = (s <= 200 ? s / 200 : (400 - s) / 200) + 0.04 * Math.sin(s * 2.7);
      const next = nextPalette(palette, night);
      if (next !== palette) flips++;
      palette = next;
    }
    expect(flips).toBe(2);
    expect(palette).toBe("day");
  });

  it("takes the dusk paper above 0.45 twilight and gives it back below 0.30, with night still winning on its own thresholds (P3-07)", () => {
    expect([DUSK_ON, DUSK_OFF]).toEqual([0.45, 0.3]);
    expect(nextPalette("day", 0.1, 0.45)).toBe("day");
    expect(nextPalette("day", 0.1, 0.451)).toBe("dusk");
    expect(nextPalette("dusk", 0.1, 0.3)).toBe("dusk");
    expect(nextPalette("dusk", 0.1, 0.299)).toBe("day");
    for (const d of [0.31, 0.375, 0.44]) { expect(nextPalette("day", 0.1, d)).toBe("day"); expect(nextPalette("dusk", 0.1, d)).toBe("dusk"); }
    // night wins above 0.55 whatever the twilight, and holds in its band; leaving night lands on dusk or day by the weight
    expect(nextPalette("dusk", 0.56, 1)).toBe("night");
    expect(nextPalette("night", 0.5, 1)).toBe("night");
    expect(nextPalette("night", 0.44, 1)).toBe("dusk");
    expect(nextPalette("night", 0.44, 0.1)).toBe("day");
    expect(nextPalette("night", 0.44, 0.4)).toBe("dusk"); // a first twilight reading splits its band at 0.375
    expect(nextPalette("night", 0.44, 0.35)).toBe("day");
    // a dusk palette in the night band holds until night passes 0.55; a missing weight reads as none
    expect(nextPalette("dusk", 0.5, 1)).toBe("dusk");
    expect(nextPalette(null, 0.2, 0.4)).toBe("dusk");
    expect(nextPalette(null, 0.2, 0.35)).toBe("day");
    expect(nextPalette("dusk", 0.1, Number.NaN)).toBe("day");
  });

  it("walks day → dusk → night → dusk → day once each way however the clock jitters, from the clock alone", () => {
    let palette: Palette = "day";
    const seen: Palette[] = [palette];
    for (let s = 0; s <= 400; s++) {
      const t = s <= 200 ? s / 200 : (400 - s) / 200, night = Math.max(0, t * 1.1 - 0.1 + 0.03 * Math.sin(s * 2.7));
      const sunY = 0.6 - 0.7 * t + 0.02 * Math.sin(s * 1.9);
      const next = nextPalette(palette, night, duskWeight(night, sunY));
      if (next !== palette) seen.push(next);
      palette = next;
    }
    expect(seen).toEqual(["day", "dusk", "night", "dusk", "day"]);
  });

  it("weighs twilight from the first of the night and a low sun, never by day's high sun or a non-finite reading", () => {
    expect(duskWeight(0, 0.8)).toBe(0);
    expect(duskWeight(0, 0.08)).toBeCloseTo(1, 6);
    expect(duskWeight(0.35, 1)).toBeCloseTo(1, 6);
    expect(duskWeight(0.18, 1)).toBeLessThan(DUSK_ON);
    expect(duskWeight(0.2, 1)).toBeGreaterThan(DUSK_ON);
    expect(duskWeight(1, -1)).toBe(1);
    expect(duskWeight(0)).toBe(0);
    expect(Number.isNaN(duskWeight(Number.NaN, Number.NaN))).toBe(false);
  });

  it("re-inks the dusk paper only with registered tokens, so it crossfades with the rest (P3-07)", () => {
    const dusk = [...block('.hb-ui[data-palette="dusk"]').matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name]) => name);
    expect(dusk.length).toBeGreaterThan(0);
    expect(dusk.filter((t) => !PALETTE_TOKENS.includes(t))).toEqual([]);
  });

  it("crossfades exactly the colours the night bridge redefines, over --t-palette, cut under reduced motion", () => {
    const night = [...block('.hb-ui[data-palette="night"]').matchAll(/--([\w-]+):\s*([^;]+);/g)]
      .filter(([, , value]) => !value.trim().startsWith("url(") && !/\dpx/.test(value)).map(([, name]) => name);
    expect([...PALETTE_TOKENS].sort()).toEqual(night.sort());
    expect(PALETTE_FADE.transitionProperty.split(",")).toEqual(PALETTE_TOKENS.map((t) => `--${t}`));
    const root = block(".hb-ui");
    expect(root).toContain("transition: var(--t-palette) ease-in-out;"); // the property list is inline (PALETTE_FADE)
    expect(css).toContain(".hb-ui.hb-reduced { transition-duration: 0s; }");
  });

  it("registers each token as an inherited <color> so it can interpolate, and tolerates a second registration", () => {
    const seen = new Set<string>();
    const registerProperty = vi.fn((d: PropertyDefinition) => {
      if (seen.has(d.name)) throw new DOMException("already registered", "InvalidModificationError");
      seen.add(d.name);
    });
    vi.stubGlobal("CSS", { registerProperty });
    registerPaletteTokens();
    expect(() => registerPaletteTokens()).not.toThrow();
    expect(seen).toEqual(new Set(PALETTE_TOKENS.map((t) => `--${t}`)));
    expect(registerProperty).toHaveBeenCalledWith({ name: "--paper", syntax: "<color>", inherits: true, initialValue: "transparent" });
  });

  it("is a cut, not an error, where the API is missing", () => {
    vi.stubGlobal("CSS", undefined);
    expect(() => registerPaletteTokens()).not.toThrow();
    vi.stubGlobal("CSS", {});
    expect(() => registerPaletteTokens()).not.toThrow();
  });
});
