// @vitest-environment jsdom
import { expect, it } from "vitest";
import { cornerBoxes, cornerMasks, parallaxShift, PARALLAX, Proscenium } from "./proscenium";
import { padPath, PROSCENIUM_BOUGH_SVG, PROSCENIUM_COLORS, PROSCENIUM_CRAG_SVG, prosceniumSeason } from "./proscenium-art";
import { isAlarmScarlet } from "../world/woodblock-palette";

const frame = { width: 1600, height: 1000, yaw: 0, atlasMix: 0, signals: [] };
it.each([[1600,1000,0.12],[1024,768,0.09]])("budgets masks at %i x %i", (width,height,budget) => {
  for (const yaw of [-0.7,0,0.7]) {
    const masks = cornerMasks({ ...frame, width, height, yaw });
    const area = masks.reduce((sum,m) => sum + (m.right-m.left)*(m.bottom-m.top), 0);
    expect(area).toBeGreaterThan(0);
    expect(area/(width*height)).toBeLessThanOrEqual(budget + 1e-10);
    for (const m of masks) expect(m.bottom <= height*0.12 || (width >= height && m.top >= height*0.88)).toBe(true);
  }
  expect(cornerMasks({ ...frame, atlasMix: 0.51 })).toHaveLength(0);
  expect(cornerMasks({ ...frame, waterline: true })).toHaveLength(0);
  expect(cornerMasks({ ...frame, width: 720, height: 600 })).toHaveLength(0);
  expect(cornerMasks({ ...frame, width: 600, height: 720 })).toHaveLength(0);
});

it("clips the expanded lamp and shoals boxes, even where they overlap", () => {
  const signals = [{ left: 50, top: 20, right: 70, bottom: 50 }, { left: 80, top: 40, right: 120, bottom: 60 }];
  for (const m of cornerMasks({ ...frame, signals })) for (const r of signals) {
    expect(m.left >= r.right+24 || m.right <= r.left-24 || m.top >= r.bottom+24 || m.bottom <= r.top-24).toBe(true);
  }
  // the masks stay pinned to the frame corners; the orbit parallax slides the art inside them
  expect(cornerMasks({ ...frame, yaw: 0.5 })[0].left).toBe(0);
});

it.each(["hovered","selected"])("dissolves for a %s ship without intercepting input", key => {
  const el = document.createElement("div"), layer = new Proscenium(el);
  const hit = { ...frame, [key]: { left: 1, top: 1, right: 10, bottom: 10 } };
  layer.update(hit, 0.01);
  expect(el.style.pointerEvents).toBe("none");
  expect(Number(el.style.opacity)).toBeGreaterThan(0.3);
  layer.update(hit, 2);
  expect(Number(el.style.opacity)).toBeCloseTo(0.3);
  layer.update(frame, 2);
  expect(Number(el.style.opacity)).toBeCloseTo(1);
});

it("pins the corners, drops one under HUD chrome and lays the art in with room for the parallax", () => {
  const el = document.createElement("div");
  for (const c of ["tl", "tr", "bl", "br"]) { const piece = document.createElement("div"); piece.dataset.corner = c; el.append(piece); }
  const layer = new Proscenium(el);
  const chrome = [{ left: 14, top: 14, right: 214, bottom: 54 }];
  expect(cornerBoxes({ ...frame, chrome }).map(b => b.corner)).toEqual(["tr", "bl"]);
  expect(cornerBoxes({ width: 800, height: 1000, chrome }).map(b => b.corner)).toEqual(["tr"]);
  layer.update({ ...frame, chrome, yaw: 0.5 }, 0.016);
  const tl = el.querySelector<HTMLElement>("[data-corner=tl]")!, bl = el.querySelector<HTMLElement>("[data-corner=bl]")!;
  expect(tl.style.display).toBe("none");
  // outer-side overflow only: the root runs off-frame, the inner edge stays at the box
  const blBox = cornerBoxes({ ...frame, chrome }).find(b => b.corner === "bl")!;
  expect(parseFloat(bl.style.left)).toBeLessThan(0);
  expect(parseFloat(bl.style.left) + parseFloat(bl.style.width)).toBeCloseTo(blBox.right, 5);
  const trBox = cornerBoxes({ ...frame, chrome })[0];
  const trSpan = trBox.right - trBox.left;
  expect(el.style.getPropertyValue("--hb-pros-shift")).toBe(`${Math.round(parallaxShift(0.5, trSpan) * 10) / 10}px`);
  expect(Math.abs(parallaxShift(0.7, trSpan))).toBeLessThanOrEqual(0.75 * PARALLAX * trSpan);
});

it("parts and fades toward the Atlas, darkens at night and in storms", () => {
  const el = document.createElement("div"), layer = new Proscenium(el);
  layer.update({ ...frame, atlasMix: 0.35 }, 0.016);
  expect(Number(el.style.opacity)).toBeGreaterThan(0);
  expect(Number(el.style.opacity)).toBeLessThan(1);
  expect(Number(el.style.getPropertyValue("--hb-pros-part"))).toBeGreaterThan(0);
  layer.update({ ...frame, atlasMix: 0.6 }, 0.016);
  expect(el.style.visibility).toBe("hidden");
  layer.update({ ...frame, night: 1 }, 0.016);
  expect(el.style.filter).toContain("brightness(0.5");
  expect(el.dataset.night).toBe("1");
  layer.update({ ...frame, storm: 1 }, 0.016);
  expect(el.dataset.storm).toBe("1");
  layer.update(frame, 0.016);
  expect(el.style.filter).toBe("none");
});

it("cuts its boughs from the woodblock palette without a single alarm scarlet", () => {
  for (const hex of Object.values(PROSCENIUM_COLORS)) expect(isAlarmScarlet(hex)).toBe(false);
  for (const svg of [PROSCENIUM_BOUGH_SVG, PROSCENIUM_CRAG_SVG]) {
    for (const hex of svg.match(/#[0-9a-f]{6}/gi) ?? []) expect(isAlarmScarlet(hex)).toBe(false);
    expect(svg).toContain("vector-effect=\"non-scaling-stroke\"");
    expect(svg).not.toMatch(/NaN|Infinity/);
  }
  expect(padPath(100, 50, 40, 12)).toMatch(/^M140 50Q.*Z$/);
  expect(prosceniumSeason(new Date(2026, 2, 1))).toBe("spring");
  expect(prosceniumSeason(new Date(2026, 9, 1))).toBe("autumn");
  expect(prosceniumSeason(new Date(2026, 6, 1))).toBe("none");
});

it("is well-formed SVG (a repeated attribute would be silently dropped by the HTML parser)", () => {
  for (const svg of [PROSCENIUM_BOUGH_SVG, PROSCENIUM_CRAG_SVG]) {
    const doc = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${svg}</svg>`, "image/svg+xml");
    expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
    expect(doc.querySelectorAll("path").length).toBeGreaterThan(8);
  }
});
