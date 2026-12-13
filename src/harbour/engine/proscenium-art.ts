/**
 * The proscenium's woodblock-cut artwork: a cloud-pruned (niwaki) stone-pine limb reaching in from a top corner and
 * a faceted basalt crag lip with a low, wind-leant pine rising from a bottom corner. Mediterranean flora cut like a
 * key block: Prussian-ink keylines of constant width, three flat needle bands per pad with needle fans gouged into
 * the lit band, bark grain along the limbs, a few almond-blossom buds in spring or ochre needle tufts in autumn.
 * Zero scarlet, zero sakura, zero torii.
 *
 * Drawn for the LEFT corners (top art: frame edge at y = 0; bottom art: frame edge at its viewBox bottom); the right
 * corners mirror it. The first ~90 units are the limb root / crag foot, which run off-frame so the parallax never
 * shows a cut end. Aspects match the corner budget box (≈ 3.3 : 1 on a 1600 × 1000 window).
 */

export const PROSCENIUM_VIEWBOX = "0 0 520 160";
export const PROSCENIUM_CRAG_VIEWBOX = "0 -16 520 192";

export const PROSCENIUM_COLORS = {
  ink: "#092032",
  needleDeep: "#0e2b2c",
  needleMid: "#1d4b3c",
  needleLit: "#34694a",
  bark: "#3b3029",
  barkLit: "#5a4a3c",
  basalt: "#1f2e33",
  basaltLit: "#3d5258",
  almond: "#f5dcd0",
  ochre: "#c79046",
} as const;

const C = PROSCENIUM_COLORS;
const f = (n: number) => (Math.round(n * 10) / 10).toString();
/** Constant-width keylines whatever the corner's scale (one attribute set each: a repeated attribute is ignored). */
const key = (width = 1.6) => `stroke="${C.ink}" stroke-width="${width}" stroke-linejoin="round" vector-effect="non-scaling-stroke"`;
const fine = (color: string = C.ink, width = 0.9, opacity = 1) =>
  `stroke="${color}" stroke-width="${width}" stroke-opacity="${opacity}" stroke-linecap="round" vector-effect="non-scaling-stroke" fill="none"`;

/** A flat-bottomed niwaki cloud pad whose top is cut into alternating large and small needle clumps. */
export function padPath(cx: number, cy: number, rx: number, ry: number, lobes = 5): string {
  let d = `M${f(cx + rx)} ${f(cy)}`;
  for (let i = 1; i <= lobes; i++) {
    const a0 = Math.PI * (i - 1) / lobes, a1 = Math.PI * i / lobes, am = (a0 + a1) / 2;
    const bulge = (i % 2 ? 1.36 : 1.22) + 0.05 * Math.sin(i * 2.7 + cx);
    d += `Q${f(cx + rx * Math.cos(am) * bulge)} ${f(cy - ry * Math.sin(am) * bulge)} ${f(cx + rx * Math.cos(a1))} ${f(cy - ry * Math.sin(a1))}`;
  }
  return `${d}Q${f(cx)} ${f(cy + ry * 1.05)} ${f(cx + rx)} ${f(cy)}Z`;
}

/** Organic multi-lobe stone-pine crown: single outer sumi-ink contour, overlapping unstroked woodblock masses (zero UFO rings). */
function pad(cx: number, cy: number, rx: number, ry: number, lobes = 5): string {
  const ticks: string[] = [], fans: string[] = [];
  const n = Math.max(4, Math.round(rx / 7));
  for (let i = 1; i < n; i++) {
    const t = i / n, x = cx - rx * 0.85 + 1.7 * rx * t;
    const y = cy + ry * 0.55 - Math.abs(t - 0.5) * ry * 0.45;
    ticks.push(`M${f(x)} ${f(y)}l${f(2 - 4 * t)} ${f(-ry * 0.42)}`);
  }
  const k = Math.max(4, lobes);
  for (let i = 0; i < k; i++) {
    const t = (i + 0.5) / k;
    const bx = cx - rx * 0.7 + rx * 1.4 * t;
    const by = cy - ry * (0.25 + 0.45 * Math.sin(Math.PI * t));
    for (const s of [-0.6, 0, 0.6]) fans.push(`M${f(bx)} ${f(by)}l${f(s * ry * 0.42)} ${f(-ry * 0.45)}`);
  }
  // Asymmetric nested foliage silhouettes without interior strokes so pads read as woodblock foliage, never concentric discs
  return `<g>`
    + `<path d="${padPath(cx, cy, rx, ry * 1.15, lobes + 2)}" fill="${C.needleDeep}" ${key(1.4)}/>`
    + `<path d="${padPath(cx - rx * 0.14, cy - ry * 0.18, rx * 0.72, ry * 0.82, lobes + 1)}" fill="${C.needleMid}"/>`
    + `<path d="${padPath(cx + rx * 0.24, cy - ry * 0.1, rx * 0.54, ry * 0.68, lobes)}" fill="${C.needleMid}"/>`
    + `<path d="${padPath(cx - rx * 0.08, cy - ry * 0.34, rx * 0.52, ry * 0.52, lobes)}" fill="${C.needleLit}"/>`
    + `<path d="${fans.join("")}" ${fine(C.needleDeep, 0.85, 0.65)}/>`
    + `<path d="${ticks.join("")}" ${fine(C.ink, 0.85, 0.7)}/>`
    + `</g>`;
}

const bud = (x: number, y: number) => `<circle cx="${f(x)}" cy="${f(y)}" r="2.4" fill="${C.almond}" ${key(0.8)}/>`;
const tuft = (x: number, y: number) =>
  `<path d="M${f(x)} ${f(y)}l-4 -6M${f(x)} ${f(y)}l0 -7M${f(x)} ${f(y)}l4 -6" ${fine(C.ochre, 1.6)}/>`;

/** Seasonal accents: shown by the layer's data-season (spring buds, autumn tufts; none otherwise). */
const seasonal = (buds: readonly [number, number][], tufts: readonly [number, number][]) =>
  `<g class="hb-pros-spring">${buds.map(([x, y]) => bud(x, y)).join("")}</g>`
  + `<g class="hb-pros-autumn">${tufts.map(([x, y]) => tuft(x, y)).join("")}</g>`;

/** A tapering twig from (x0,y0) to (x1,y1), w0 → w1 wide, bowed by `bow` units to its right. */
function twig(x0: number, y0: number, x1: number, y1: number, w0: number, w1: number, bow: number): string {
  const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
  const mx = (x0 + x1) / 2 + nx * bow, my = (y0 + y1) / 2 + ny * bow;
  return `<path d="M${f(x0 + nx * w0 / 2)} ${f(y0 + ny * w0 / 2)}Q${f(mx + nx * (w0 + w1) / 4)} ${f(my + ny * (w0 + w1) / 4)} ${f(x1 + nx * w1 / 2)} ${f(y1 + ny * w1 / 2)}`
    + `L${f(x1 - nx * w1 / 2)} ${f(y1 - ny * w1 / 2)}Q${f(mx - nx * (w0 + w1) / 4)} ${f(my - ny * (w0 + w1) / 4)} ${f(x0 - nx * w0 / 2)} ${f(y0 - ny * w0 / 2)}Z" fill="${C.bark}" ${key()}/>`;
}

/** Top corner: a gnarled stone-pine limb entering from the frame edge, pads clouded along it, back to front. */
export const PROSCENIUM_BOUGH_SVG = [
  // twigs behind the limb, then the limb itself: thick at the root, kinked at a knot, tapering to the tip
  twig(122, 30, 98, 86, 14, 6, -10),
  twig(212, 40, 236, 98, 13, 5, 12),
  twig(318, 50, 342, 90, 10, 4, 8),
  twig(430, 62, 466, 80, 7, 3, -4),
  `<path d="M-16 -8C60 4 128 14 190 24C206 18 222 22 236 30C300 40 370 50 470 60C468 66 464 70 456 70C380 66 310 58 244 52C226 50 210 52 196 50C130 46 60 44 -16 42Z" fill="${C.bark}" ${key()}/>`,
  `<path d="M-8 4C70 14 140 22 192 32M244 40C310 48 380 56 450 64" ${fine(C.barkLit, 1.3)}/>`,
  `<path d="M40 22c12 5 22 6 32 3M104 30c9 5 18 6 27 2M206 36a6 4 0 1 0 12 0a6 4 0 1 0 -12 0M290 48c8 3 15 3 22 1M370 58c6 2 12 2 17 0" ${fine()}/>`,
  // filler pads deep behind, then the main clouds
  pad(194, 66, 40, 14, 4),
  pad(340, 92, 38, 13, 4),
  pad(96, 92, 52, 20, 5),
  pad(238, 104, 62, 22, 5),
  pad(152, 26, 76, 26, 7),
  pad(302, 40, 62, 22, 6),
  pad(394, 64, 56, 20, 5),
  pad(468, 84, 40, 15, 4),
  seasonal([[136, 6], [178, 10], [296, 22], [228, 86], [388, 46], [462, 72], [90, 76]], [[144, 8], [312, 22], [246, 86], [400, 46]]),
].join("");

/** Bottom corner: a faceted basalt lip, strata cut in ink, with a low wind-leant pine and a seedling tuft. */
export const PROSCENIUM_CRAG_SVG = [
  `<path d="M-16 176L-16 68L26 54L66 64L102 44L150 60L188 86L232 102L286 124L336 144L378 162L392 176Z" fill="${C.basalt}" ${key()}/>`,
  `<path d="M26 54L66 64L78 98L34 90ZM102 44L150 60L140 94L108 82ZM188 86L232 102L220 124L184 112ZM286 124L336 144L318 156L280 140Z" fill="${C.basaltLit}" ${key(0.9)}/>`,
  `<path d="M-6 108L40 116L96 126M60 146L130 136L200 148M150 166L250 160M226 136L280 150" ${fine(C.ink, 0.9, 0.85)}/>`,
  // trunk leaning out of the crag, a limb and a twig
  twig(258, 26, 300, 62, 7, 3, 4),
  `<path d="M108 48C120 28 146 14 192 10C228 8 262 18 292 32L286 40C258 28 232 22 204 22C170 24 140 36 124 56Z" fill="${C.bark}" ${key()}/>`,
  `<path d="M116 46C130 30 156 20 194 16" ${fine(C.barkLit, 1.2)}/>`,
  twig(148, 26, 126, 60, 8, 3, -6),
  pad(126, 62, 30, 11, 4),
  pad(300, 66, 34, 12, 4),
  pad(142, 32, 38, 14, 4),
  pad(292, 36, 48, 17, 5),
  pad(210, 16, 60, 20, 6),
  // a seedling tuft in a crevice, and grass ticks on the lip
  pad(56, 58, 18, 7, 3),
  `<path d="M38 56l-3 -9M50 60l1 -10M86 52l-2 -8M160 62l3 -9M200 84l2 -8" ${fine()}/>`,
  seasonal([[200, 0], [288, 22], [140, 20], [306, 56]], [[220, 2], [298, 24], [130, 52]]),
].join("");

/** Spring buds Jan–May, autumn tufts Sep–Nov, neither in high summer or early winter. */
export function prosceniumSeason(date: Date): "spring" | "autumn" | "none" {
  const m = date.getMonth();
  return m <= 4 ? "spring" : m >= 8 && m <= 10 ? "autumn" : "none";
}
