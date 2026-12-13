// @vitest-environment jsdom
import { expect, it } from "vitest";
import { cornerMasks, Proscenium } from "./proscenium";

const frame = { width: 1600, height: 1000, yaw: 0, atlasMix: 0, signals: [] };
it.each([[1600,1000,0.12],[720,600,0.06],[600,720,0.06]])("budgets masks at %i x %i", (width,height,budget) => {
  for (const yaw of [-0.7,0,0.7]) {
    const masks = cornerMasks({ ...frame, width, height, yaw });
    const area = masks.reduce((sum,m) => sum + (m.right-m.left)*(m.bottom-m.top), 0);
    expect(area).toBeGreaterThan(0);
    expect(area/(width*height)).toBeLessThanOrEqual(budget + 1e-10);
    for (const m of masks) expect(m.bottom <= height*0.12 || (width >= height && m.top >= height*0.88)).toBe(true);
  }
  expect(cornerMasks({ ...frame, atlasMix: 0.51 })).toHaveLength(0);
});

it("clips the expanded lamp and shoals boxes, even where they overlap", () => {
  const signals = [{ left: 50, top: 20, right: 70, bottom: 50 }, { left: 80, top: 40, right: 120, bottom: 60 }];
  for (const m of cornerMasks({ ...frame, signals })) for (const r of signals) {
    expect(m.left >= r.right+24 || m.right <= r.left-24 || m.top >= r.bottom+24 || m.bottom <= r.top-24).toBe(true);
  }
  expect(cornerMasks({ ...frame, yaw: 0.5 })[0].left).toBe(160);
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
