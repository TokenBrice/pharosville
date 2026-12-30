import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CivicBoards } from "./boards";
import { createWorldUniforms } from "../engine/uniforms";
import { assembleShader } from "../engine/shader-recipes";
import { HarbourMaterials } from "../world/materials";
import { woodblockObjectId } from "../world/shaders/woodblock";
import { paintWeatherBoard, spaced } from "./paint";
import { Shipyard, YARD_BOARD_SLOT } from "./shipyard";
import type { YardPlace } from "./yard";

type ManifestSpec = { kinds: Record<string, { anchors?: Record<string, { size?: [number, number] }> }> };
const manifest = JSON.parse(readFileSync(resolve(process.cwd(), "public/harbour/civic/manifest.json"), "utf8")) as ManifestSpec;

function anchorSize(kind: string, anchor: string): [number, number] {
  const size = manifest.kinds[kind]?.anchors?.[anchor]?.size;
  if (!size) throw new Error(`Missing manifest anchor ${kind}.${anchor}`);
  return size;
}

function installCanvas(): void {
  const g = { save() {}, restore() {}, clearRect() {}, beginPath() {}, rect() {}, clip() {}, drawImage: vi.fn() };
  vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => g }) });
}

class FakeCanvasContext {
  fillStyle = "";
  strokeStyle = "";
  lineWidth = 0;
  textAlign: CanvasTextAlign = "start";
  textBaseline: CanvasTextBaseline = "alphabetic";
  font = "";
  readonly texts: Array<{ text: string; x: number; y: number; align: CanvasTextAlign; font: string }> = [];
  save(): void {}
  restore(): void {}
  fillRect(): void {}
  strokeRect(): void {}
  beginPath(): void {}
  rect(): void {}
  clip(): void {}
  arc(): void {}
  fill(): void {}
  drawImage(): void {}
  measure(text: string, font = this.font): number {
    const px = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16);
    return [...text].reduce((sum, ch) => sum + (ch === " " ? 0.3 : 0.6) * px, 0);
  }
  measureText(text: string): TextMetrics {
    return { width: this.measure(text) } as TextMetrics;
  }
  fillText(text: string, x: number, y: number): void {
    this.texts.push({ text, x, y, align: this.textAlign, font: this.font });
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("civic board atlas budget", () => {
  it("fits the nine civic boards and all 43 shipyard name boards inside the 2048² atlas", () => {
    installCanvas();
    const [friezeW, friezeH] = anchorSize("registry", "frieze");
    const [gradeW, gradeH] = anchorSize("registry", "grade_board");
    const [flagW, flagH] = anchorSize("registry", "register_flag");
    const [weatherW, weatherH] = anchorSize("stormstation", "weather_board");
    const [moverW, moverH] = anchorSize("harbourmaster", "mover_up");
    const slots: Array<[number, number, string]> = [
      [1024, Math.round(1024 * friezeH / friezeW), "registry:frieze"],
      [1024, Math.round(1024 * gradeH / gradeW), "registry:grades"],
      [256, Math.round(256 * flagH / flagW), "registry:flag"],
      // P2-B the Customs House: the 24 h dial (square) and the double-entry frieze's two pages (8.4 × 1 m)
      [256, 256, "customs:dial"],
      [1024, Math.round(1024 / 8.4), "customs:ledger-mint"],
      [1024, Math.round(1024 / 8.4), "customs:ledger-burn"],
      [512, Math.round(512 * weatherH / weatherW), "storm:weather"],
      [256, Math.round(256 * moverH / moverW), "harbourmaster:up"],
      [256, Math.round(256 * moverH / moverW), "harbourmaster:down"],
      ...Array.from({ length: 43 }, (_, i): [number, number, string] => [YARD_BOARD_SLOT.w, YARD_BOARD_SLOT.h, `yard:${i}`]),
    ];
    const boards = new CivicBoards(2048);
    try {
      const placed = slots.map(([w, h, name]) => {
        const slot = boards.alloc(w, h);
        expect(slot, name).not.toBeNull();
        return slot!;
      });
      for (const slot of placed) {
        expect(slot.x).toBeGreaterThanOrEqual(0);
        expect(slot.y).toBeGreaterThanOrEqual(0);
        expect(slot.x + slot.w).toBeLessThanOrEqual(2048);
        expect(slot.y + slot.h).toBeLessThanOrEqual(2048);
      }
      for (let i = 0; i < placed.length; i++) {
        for (let j = i + 1; j < placed.length; j++) {
          const a = placed[i], b = placed[j];
          expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h, `${slots[i][2]} overlaps ${slots[j][2]}`).toBe(false);
        }
      }
    } finally {
      boards.dispose();
      expect([boards.canvas.width, boards.canvas.height]).toEqual([0, 0]);
    }
  });

  it("warns and throws in dev/tests instead of silently skipping a board when the atlas fills", () => {
    installCanvas();
    const boards = new CivicBoards(128);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(boards.alloc(120, 64)).not.toBeNull();
      expect(() => boards.alloc(120, 64)).toThrow(/civic board atlas .* full/);
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      boards.dispose();
    }
  });
});

describe("weather board sign-writing", () => {
  it("centres letter-spaced glyphs from the measured tracked width and restores textAlign", () => {
    const fake = new FakeCanvasContext();
    fake.font = "700 40px Georgia, serif";
    fake.textAlign = "right";
    const total = spaced(fake as unknown as CanvasRenderingContext2D, "DANGER", 256, 80, 4);
    expect(fake.textAlign).toBe("right");
    expect(fake.texts.map((call) => call.text).join("")).toBe("DANGER");
    const glyphs = fake.texts;
    expect(glyphs[0]!.x).toBeCloseTo(256 - total / 2, 6);
    const last = glyphs[glyphs.length - 1]!;
    expect(last.x + fake.measure(last.text, last.font)).toBeCloseTo(256 + total / 2, 6);
    expect(glyphs.every((call) => call.align === "left")).toBe(true);
  });

  it("keeps the full danger legend centred inside the 512 px weather board", () => {
    const fake = new FakeCanvasContext();
    paintWeatherBoard(fake as unknown as CanvasRenderingContext2D, { x: 0, y: 0, w: 512, h: 192 }, 4);
    const legend = fake.texts.find((call) => call.text.includes("red pennant"));
    expect(legend?.text).toBe("2 cones · 2 drums · red pennant");
    expect(legend?.align).toBe("center");
    expect(legend?.x).toBe(256);
    const width = fake.measure(legend!.text, legend!.font);
    expect(legend!.x - width / 2).toBeGreaterThanOrEqual(0);
    expect(legend!.x + width / 2).toBeLessThanOrEqual(512);
  });
});

describe("shipyard name-board painting", () => {
  it("cancels pending logo loads and ignores callbacks already queued at disposal", () => {
    const img = { onload: null as (() => void) | null, onerror: null as (() => void) | null, removeAttribute: vi.fn() };
    vi.stubGlobal("Image", class { constructor() { return img; } });
    const yard = new (Shipyard as unknown as new (plot: unknown, mats: unknown, boards: unknown) => Shipyard)({ nodes: new Map() }, {}, {});
    const ctx = new FakeCanvasContext(), done = vi.fn();
    const place = { stage: "rigged", coin: { id: "test", symbol: "TEST", logo: "/logos/test.png" } } as unknown as YardPlace;
    yard["drawBoard"](ctx as unknown as CanvasRenderingContext2D, place, 0, 0, 384, 96, done);
    const load = img.onload!, error = img.onerror!;
    yard.dispose();
    expect(img.removeAttribute).toHaveBeenCalledWith("src");
    expect(img.onload).toBeNull();
    expect(img.onerror).toBeNull();
    load(); error();
    expect(done).not.toHaveBeenCalled();
  });

  it("scales type and rules down with the compact 384×96 atlas slot", () => {
    const material = new THREE.MeshStandardMaterial();
    const yard = new (Shipyard as unknown as new (plot: unknown, mats: unknown, boards: unknown) => Shipyard)(
      { nodes: new Map() }, { kit: () => material }, {},
    );
    const fake = new FakeCanvasContext();
    const place = {
      stage: "rigged",
      coin: { id: "usdt", symbol: "USDT", logo: null, brandColor: "#1E5AA8" },
    } as unknown as YardPlace;
    yard["drawBoard"](fake as unknown as CanvasRenderingContext2D, place, 10, 20, 384, 96, () => {});
    const label = fake.texts.find((call) => call.text === "USDT");
    const stage = fake.texts.find((call) => call.text === "awaiting launch");
    expect(label && stage).toBeTruthy();
    expect(Number(/600 (\d+)px/.exec(label!.font)?.[1])).toBe(41);
    expect(Number(/italic (\d+)px/.exec(stage!.font)?.[1])).toBe(17);
    for (const call of fake.texts) {
      const width = fake.measure(call.text, call.font);
      expect(call.x).toBeGreaterThanOrEqual(10);
      expect(call.x + width).toBeLessThanOrEqual(10 + 384);
    }
    material.dispose();
  });
});

describe("civic boards on the woodblock press (Decision #5)", () => {
  it("prints the alpha-tested board atlas as an MRT solid only while the press runs", () => {
    installCanvas();
    const boards = new CivicBoards(256);
    const m = boards.material;
    try {
      expect(m.userData.wbMrt).toBeUndefined();
      expect(m.customProgramCacheKey()).toBe("hb_civic_boards");
      const mats = new HarbourMaterials(createWorldUniforms());
      mats.setWoodblockMrt(true);
      expect(m.userData.wbMrt).toBe(true);
      expect(m.customProgramCacheKey()).toBe("hb_civic_boards_wbmrt1");
      const shader = assembleShader(m);
      expect(shader.vertexShader).toContain("attribute float aFly;");   // the flag flutter still runs
      expect(shader.fragmentShader.match(/layout\(location = 1\) out highp vec4 gInk;/g)).toHaveLength(1);
      expect(shader.uniforms.uHbWbInk!.value.x).toBe(woodblockObjectId("hb_civic_boards"));
      mats.dispose();
      expect(m.userData.wbMrt).toBeUndefined();
    } finally {
      boards.dispose();
    }
  });
});
