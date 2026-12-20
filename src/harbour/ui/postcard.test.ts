// @vitest-environment jsdom
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalSubjectUrl } from "@shared/lib/selection-link";
import { buildHarbourModel } from "../model/build";
import { projectedPayloads, TRUTH_NOW, upstreamFixtures } from "../__fixtures__/projection";
import { TimeOfDay } from "../engine/time-of-day";
import { createWorldUniforms } from "../engine/uniforms";
import { composePostcard, emboss, headlineFigures, OBAN_MAX_PX, plateNumber, lightMood, marketLine, postcardCaption, postcardReceipt, printPalette, printScale, PRINT_INKS, PRINT_MAX_PX, PRINT_MIN_PX, registrationMarks } from "./postcard";
import { isAlarmScarlet } from "../world/woodblock-palette";
import { readingSentence } from "./source-state";

const NOW = Date.UTC(2026, 9, 24, 17, 10, 9);
const COMPLETE = { status: "complete", revision: 7, displayed: 1, expected: 1 } as const;
function model(input = upstreamFixtures()) {
  return buildHarbourModel(projectedPayloads(input), TRUTH_NOW);
}
const receipt = (m = model()) => postcardReceipt(m, 17, NOW, COMPLETE, null, false);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("postcard receipt", () => {
  it("labels clock time separately from seasonal lighting and names the file by capture UTC", () => {
    const clock = new TimeOfDay();
    clock.season = { sunrise: 7, sunset: 17, noonElevation: 40, sunTint: new THREE.Color(1, 1, 1), saturation: 1, skyPale: 0 }; clock.setHour(17);
    clock.update(NOW, 0, createWorldUniforms());
    expect(clock.hour).not.toBe(clock.clockHour);
    const cap = postcardCaption(postcardReceipt(model(), clock.clockHour, NOW, COMPLETE, null, false));
    expect(cap.lines.slice(0, 3)).toEqual([
      "Picture captured 2026-10-24 17:10:09 UTC.", "Decorative scene time: 17:00 local.",
      "Pharos Stability Index: 91, Bedrock.",
    ]);
    expect(cap.file).toBe("pharosville-2026-10-24-171009.png");
  });

  it("keeps all seven independent source states, mixed timestamps, unknown ages and coverage", () => {
    const m = model();
    m.truth.stability = { state: "stale", ageSec: 7200, sourceUpdatedAtMs: TRUTH_NOW - 7200000, serverStatus: null };
    m.truth.stress = { state: "unavailable", ageSec: null, reason: "unverified-source", serverStatus: null };
    m.truth.mintBurn = { state: "stale", ageSec: null, serverStatus: null };
    m.boats[0]!.pegDeviationBps = null;
    const r = receipt(m), cap = postcardCaption(r);
    expect(Object.keys(r.sources)).toHaveLength(7);
    for (const [key, source] of Object.entries(r.sources)) {
      expect(source.sentence).toBe(readingSentence(m, key as keyof typeof r.sources));
      expect(cap.text).toContain(source.sentence);
    }
    expect(cap.text).toContain("Supply: current. Updated 2026-11-08 11:59:00 UTC.");
    expect(cap.text).toContain("PSI: stale. Last observed 2026-11-08 10:00:00 UTC.");
    expect(cap.text).toContain("Stress readings: unavailable. Source freshness is unverified.");
    expect(cap.text).toContain("Flow readings: stale. Source freshness is unverified.");
    expect(cap.text).toContain("Peg readings: unavailable.");
    expect(cap.stale).toBe(true);
  });

  it.each([
    [true, false, "stress signals"], [false, true, "depeg events"], [true, true, "stress signals and depeg events"],
  ])("keeps the installed PSI qualification %s/%s", (dewsUnavailable, depegEventsUnavailable, missing) => {
    const input = upstreamFixtures();
    (input.stability.current as Record<string, unknown>).inputDegradation = { dewsUnavailable, depegEventsUnavailable };
    const m = model(input), r = receipt(m);
    (m.readings.psi.inputDegradation as { dewsUnavailable: boolean }).dewsUnavailable = false;
    expect(postcardCaption(r).text).toContain(`Computed without ${missing}. A horn shutter narrows the beam until those inputs return.`);
    expect(r.psi?.qualified).toBe(true);
    expect(Object.isFrozen(r.psi?.inputDegradation)).toBe(true);
  });

  it("does not invent a PSI or source time when data is absent", () => {
    const cap = postcardCaption(postcardReceipt(null, 0, NOW, COMPLETE, null, false));
    expect(cap.lines[2]).toBe("PSI: unavailable.");
    expect(cap.text).not.toContain("Updated");
    expect(cap.text).not.toContain("Computed without");
    expect(cap.text).toContain("Source: https://pharosville.pharos.watch/ — this link opens current readings.");
  });

  it.each([
    ["partial", "2 of 3 boats displayed. This view is incomplete."],
    ["pending", "The fleet’s readings are still arriving; boats are not shown yet."],
    ["failed", "The fleet could not be prepared. Readings remain available in Pharos analytics."],
  ] as const)("keeps %s completeness and freezes the fleet revision and all evidence", (status, sentence) => {
    const m = model(), display = { status, revision: 42, displayed: 2, expected: 3 };
    const r = postcardReceipt(m, 12, NOW, display, null, false);
    m.truth.stablecoins.state = "unavailable"; m.readings.psi.score = 0; display.revision = 43;
    expect(r.fleetRevision).toBe(42); expect(r.modelBuiltAtMs).toBe(m.builtAtMs);
    expect(r.sources.stablecoins.state).toBe("current"); expect(r.psi?.score).toBe(91);
    expect(postcardCaption(r).text).toContain(sentence);
    expect(Object.isFrozen(r)).toBe(true); expect(Object.isFrozen(r.sources.stability)).toBe(true);
  });

  it("uses the canonical subject codec and drops malformed subject IDs and capture pins", () => {
    const r = postcardReceipt(model(), 12, NOW, COMPLETE, { kind: "boat", id: "usdc-circle" }, true);
    expect(r.sourceUrl).toBe(canonicalSubjectUrl({ kind: "ship", id: "usdc-circle" }, true));
    expect(postcardCaption(r).text).toContain(`Source: ${r.sourceUrl} — this link opens current readings.`);
    expect(postcardReceipt(model(), 12, NOW, COMPLETE, { kind: "harbour", id: "Ethereum" }, false).sourceUrl).toBe(canonicalSubjectUrl({ kind: "chain", id: "ethereum" }));
    expect(postcardReceipt(model(), 12, NOW, COMPLETE, { kind: "boat", id: "bad&hour=3" }, false).sourceUrl).toBe(canonicalSubjectUrl(null));
    expect(receipt().sourceUrl).not.toContain("hour");
  });

  it.each([[1600, 1000], [834 * 2, 1112 * 2], [720, 600], [3840, 2160]])("pulls a museum plate from %s×%s: scaled, wrapped, the paper expanded and every printed word the caption", async (width, height) => {
    const text = vi.fn(), drawImage = vi.fn();
    const known: Record<string, unknown> = { measureText: (line: string) => ({ width: line.length * 14 }), fillText: text, drawImage,
      createRadialGradient: () => ({ addColorStop() {} }) };
    const context = new Proxy(known, { get: (t, k: string) => k in t ? t[k] : () => {}, set: (t, k: string, v) => { t[k] = v; return true; } }) as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context);
    const frame = document.createElement("canvas"); frame.width = width; frame.height = height;
    const cap = postcardCaption(postcardReceipt(model(), 12, NOW, COMPLETE, { kind: "boat", id: "a".repeat(120) }, false, "USDC"));
    const out = await composePostcard(frame, cap);
    const plateW = Math.round(width * printScale(width));
    expect(plateW).toBeGreaterThanOrEqual(Math.min(PRINT_MIN_PX, width * 2));
    expect(plateW).toBeLessThanOrEqual(PRINT_MAX_PX);
    const printed = text.mock.calls.map(([line]) => line as string);
    expect(printed.length).toBeGreaterThan(cap.lines.length + 1);
    expect(printed.every((line) => context.measureText(line).width <= plateW)).toBe(true);
    expect(printed.join("").replace(/\s/g, "")).toBe(cap.text.replace(/\s/g, ""));
    const lastY = text.mock.calls.at(-1)![2] as number;
    expect(lastY).toBeLessThan(out.height - 20);
    expect(out.width).toBeGreaterThan(plateW);
    expect(out.height).toBeGreaterThan(Math.round(height * plateW / width) + 300);
    expect(drawImage).toHaveBeenCalledWith(frame, expect.any(Number), expect.any(Number), plateW, Math.round(height * plateW / width));
  });

  it("sizes the print at 2400 px from a 1× frame, keeps a 2× frame's pixels, and never passes 3200 px", () => {
    expect(720 * printScale(720)).toBe(1440);
    expect(1200 * printScale(1200)).toBe(2400);
    expect(1600 * printScale(1600)).toBe(2400);
    expect(2560 * printScale(2560)).toBe(2560);
    expect(3840 * printScale(3840)).toBe(3200);
  });

  it("titles the plate with the view, names the decorative light from the scene clock and carries honest headline figures", () => {
    expect([lightMood(6), lightMood(12), lightMood(17.5), lightMood(22), lightMood(-1), lightMood(NaN)])
      .toEqual(["Dawn", "Noon", "Golden Dusk", "Night", "Night", "Noon"]);
    const m = model(), r = postcardReceipt(m, 17, NOW, COMPLETE, null, false, "The Red Passage"), cap = postcardCaption(r);
    expect(cap.title).toBe("PharosVille — The Red Passage");
    expect(r.lightMood).toBe("Golden Dusk"); expect(cap.night).toBe(false);
    expect(cap.lines).toContain("Light: Golden Dusk (decorative, not a reading).");
    expect(r.trackedSupplyUsd).toBe(m.supplyTotal);
    expect(r.activeAlerts).toBeTypeOf("number"); expect(r.offPegCount).toBeTypeOf("number");
    expect(cap.lines[3]).toBe(marketLine(r));
    expect(cap.lines[3]).toMatch(/^Harbour readings: \d+ active DEWS alerts? · \d+ coins? off peg · \$[\d.]+[KMBT]? tracked supply\.$/);
    expect(postcardReceipt(m, 23, NOW, COMPLETE, null, false).viewLabel).toBe("The Harbour");
    expect(postcardCaption(postcardReceipt(m, 23, NOW, COMPLETE, null, false)).night).toBe(true);
  });

  it("never prints a stale or missing feed's figure: the gap is named instead", () => {
    const m = model();
    m.truth.stress = { state: "stale", ageSec: 7200, sourceUpdatedAtMs: TRUTH_NOW - 7200000, serverStatus: null };
    m.truth.pegSummary = { state: "unavailable", ageSec: null, reason: "no-observation", serverStatus: null };
    const r = postcardReceipt(m, 12, NOW, COMPLETE, null, false);
    expect(r.activeAlerts).toBeNull(); expect(r.offPegCount).toBeNull(); expect(r.trackedSupplyUsd).toBe(m.supplyTotal);
    expect(marketLine(r)).toMatch(/^Harbour readings: DEWS alerts stale · off-peg count unavailable · \$[\d.]+[KMBT]? tracked supply\.$/);
    m.truth.stablecoins = { state: "stale", ageSec: 7200, sourceUpdatedAtMs: TRUTH_NOW - 7200000, serverStatus: null };
    expect(headlineFigures(m)).toEqual({ activeAlerts: null, offPegCount: null, trackedSupplyUsd: null });
    expect(marketLine(postcardReceipt(m, 12, NOW, COMPLETE, null, false))).toBe("Harbour readings: DEWS alerts stale · off-peg count stale · tracked supply stale.");
    expect(marketLine(postcardReceipt(null, 12, NOW, COMPLETE, null, false))).toBe("Harbour readings: DEWS alerts unavailable · off-peg count unavailable · tracked supply unavailable.");
    const frozen = postcardReceipt(model(), 12, NOW, COMPLETE, null, false);
    expect(Object.isFrozen(frozen)).toBe(true);
  });

  it("prints on the paper of its light: day at noon, the evening parchment at dawn and dusk, night paper after dark", () => {
    expect((["Dawn", "Noon", "Golden Dusk", "Night"] as const).map(printPalette)).toEqual(["dusk", "day", "dusk", "night"]);
    expect(postcardCaption(postcardReceipt(model(), 17.5, NOW, COMPLETE, null, false)).palette).toBe("dusk");
    expect(postcardCaption(postcardReceipt(model(), 12, NOW, COMPLETE, null, false)).palette).toBe("day");
    expect(postcardCaption(postcardReceipt(model(), 23, NOW, COMPLETE, null, false)).palette).toBe("night");
    expect(PRINT_INKS.dusk).toMatchObject({ paper: "#ede1ca", ink: "#1d2a36", seal: "#1d3b5c", sealCut: "#ede1ca" });
    const lum = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((y, c, i) => y + c * [0.2126, 0.7152, 0.0722][i], 0);
    const contrast = (x: string, y: string) => { const [a, b] = [lum(x), lum(y)].sort((p, q) => q - p); return (a + 0.05) / (b + 0.05); };
    for (const [name, inks] of Object.entries(PRINT_INKS)) {
      for (const k of ["ink", "note", "stale"] as const) expect(contrast(inks[k], inks.paper), `${name} ${k}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(inks.seal, inks.paper), `${name} seal`).toBeGreaterThanOrEqual(3);
    }
  });

  it("sets four clean corner registration marks outside the plate, one L per corner", () => {
    const marks = registrationMarks(100, 50, 800, 600, 20, 30);
    expect(marks).toHaveLength(4);
    expect(marks.map((m) => m[1])).toEqual([[80, 30], [920, 30], [80, 670], [920, 670]]);
    for (const [a, corner, b] of marks) {
      expect(Math.hypot(a[0] - corner[0], a[1] - corner[1])).toBe(30);
      expect(Math.hypot(b[0] - corner[0], b[1] - corner[1])).toBe(30);
      expect(a[1] === corner[1] && b[0] === corner[0]).toBe(true); // one horizontal arm, one vertical
    }
  });

  it("inks each stale or missing feed's own line in the stale ink, never the whole receipt and never a calm gap", () => {
    const m = model();
    m.truth.stress = { state: "stale", ageSec: 7200, sourceUpdatedAtMs: TRUTH_NOW - 7200000, serverStatus: null };
    const cap = postcardCaption(postcardReceipt(m, 12, NOW, COMPLETE, null, false));
    expect(cap.gaps).toHaveLength(cap.lines.length);
    const flagged = cap.lines.filter((_, i) => cap.gaps[i]);
    expect(flagged).toContain(marketLine(postcardReceipt(m, 12, NOW, COMPLETE, null, false)));
    expect(flagged.some((line) => line.startsWith("Stress readings: stale"))).toBe(true);
    expect(flagged).not.toContain(cap.lines[0]);
    expect(flagged.some((line) => line.startsWith("Supply: current"))).toBe(false);
    expect(cap.gaps[cap.lines.length - 1]).toBe(false); // the source link
    const empty = postcardCaption(postcardReceipt(null, 12, NOW, COMPLETE, null, false));
    expect(empty.gaps[empty.lines.indexOf("PSI: unavailable.")]).toBe(true);
  });

  it("rules the colophon bar with the UTC stamp at left and the scene time at right, still printing only the caption", async () => {
    const calls: Array<{ text: string; x: number; align: string; fill: string }> = [];
    const known: Record<string, unknown> = { measureText: (line: string) => ({ width: line.length * 7 }), textAlign: "start", fillStyle: "",
      fillText(this: Record<string, string>, text: string, x: number) { calls.push({ text, x, align: this.textAlign, fill: this.fillStyle }); },
      createRadialGradient: () => ({ addColorStop() {} }) };
    const context = new Proxy(known, { get: (t, k: string) => k in t ? t[k] : () => {}, set: (t, k: string, v) => { t[k] = v; return true; } }) as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context);
    const frame = document.createElement("canvas"); frame.width = 1600; frame.height = 1000;
    const m = model();
    m.truth.stress = { state: "stale", ageSec: 7200, sourceUpdatedAtMs: TRUTH_NOW - 7200000, serverStatus: null };
    const cap = postcardCaption(postcardReceipt(m, 17.5, NOW, COMPLETE, null, false));
    await composePostcard(frame, cap);
    expect(calls.map((c) => c.text).join("").replace(/\s/g, "")).toBe(cap.text.replace(/\s/g, ""));
    const stamp = calls.find((c) => c.text === cap.lines[0])!, scene = calls.find((c) => c.text === cap.lines[1])!;
    expect([stamp.align, scene.align]).toEqual(["left", "right"]);
    expect(stamp.x).toBeLessThan(scene.x);
    const stress = calls.find((c) => c.text.startsWith("Stress readings: stale"))!, supply = calls.find((c) => c.text.startsWith("Supply: current"))!;
    expect(stress.fill).toBe(PRINT_INKS.dusk.stale);
    expect(supply.fill).toBe(PRINT_INKS.dusk.note);
  });

  it("keeps every print ink, the Indigo Pharos Press seal included, off the alarm scarlet", () => {
    for (const inks of Object.values(PRINT_INKS)) for (const hex of Object.values(inks)) expect(isAlarmScarlet(hex)).toBe(false);
    expect(PRINT_INKS.day).toMatchObject({ paper: "#f4ecda", ink: "#1d2a36", seal: "#1d3b5c" });
    expect(PRINT_INKS.night).toMatchObject({ paper: "#141c2a", ink: "#e8e0cf", seal: "#c8b88a" });
  });
});

describe("the Collector's plate", () => {
  it("numbers the plate from its fleet revision and UTC pull time, last on the caption and printed last in the deckle margin", async () => {
    const r = receipt();
    expect(plateNumber(r)).toBe("7-171009");
    const cap = postcardCaption(r);
    expect(cap.lines.at(-1)).toBe("Plate No. 7-171009.");
    expect(cap.plate).toBe(cap.lines.at(-1));
    expect(cap.lines.at(-2)).toMatch(/^Source: /);
    const calls: Array<{ text: string; y: number; align: string }> = [];
    const known: Record<string, unknown> = { measureText: (line: string) => ({ width: line.length * 7 }), textAlign: "start",
      fillText(this: Record<string, string>, text: string, _x: number, y: number) { calls.push({ text, y, align: this.textAlign }); },
      createRadialGradient: () => ({ addColorStop() {} }) };
    const context = new Proxy(known, { get: (t, k: string) => k in t ? t[k] : () => {}, set: (t, k: string, v) => { t[k] = v; return true; } }) as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context);
    const frame = document.createElement("canvas"); frame.width = 1600; frame.height = 1000;
    const out = await composePostcard(frame, cap);
    expect(calls.at(-1)).toMatchObject({ text: cap.plate, align: "left" });
    expect(calls.at(-1)!.y).toBeGreaterThan(Math.max(...calls.slice(0, -1).map((c) => c.y)));
    expect(out.emboss).toMatchObject({ x: expect.any(Number), y: expect.any(Number), r: expect.any(Number) });
    expect(out.emboss!.x).toBeLessThan(out.width / 2);
  });

  it("lets only the Ōban press pass the museum width, and blind-embosses without any ink of its own", async () => {
    expect(3840 * printScale(3840, OBAN_MAX_PX)).toBe(3840);
    expect(8000 * printScale(8000, OBAN_MAX_PX)).toBe(OBAN_MAX_PX);
    const strokes: string[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, { get: (t, k: string) => k in t ? t[k] : () => {}, set: (t, k: string, v) => { if (k === "strokeStyle") strokes.push(v as string); t[k] = v; return true; } }) as unknown as CanvasRenderingContext2D;
    emboss(ctx, { x: 50, y: 50, r: 40 }, 0, 0.5, "day");
    expect(strokes).toEqual(["#ffffff", "#5a4a30"]);
    for (const hex of strokes) expect(isAlarmScarlet(hex)).toBe(false);
  });
});
