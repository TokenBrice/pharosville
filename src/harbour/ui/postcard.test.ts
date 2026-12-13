// @vitest-environment jsdom
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalSubjectUrl } from "@shared/lib/selection-link";
import { buildHarbourModel } from "../model/build";
import type { HarbourPayloads } from "../model/types";
import { projectedFixtures, TRUTH_NOW, upstreamFixtures } from "../__fixtures__/projection";
import { TimeOfDay } from "../engine/time-of-day";
import { createWorldUniforms } from "../engine/uniforms";
import { composePostcard, headlineFigures, lightMood, marketLine, postcardCaption, postcardReceipt, printScale, PRINT_INKS, PRINT_MAX_PX, PRINT_MIN_PX } from "./postcard";
import { isAlarmScarlet } from "../world/woodblock-palette";
import { readingSentence } from "./source-state";

const NOW = Date.UTC(2026, 9, 24, 17, 10, 9);
const COMPLETE = { status: "complete", revision: 7, displayed: 1, expected: 1 } as const;
function model(input = upstreamFixtures()) {
  const payloads = Object.fromEntries(Object.entries(projectedFixtures(input)).map(([key, data]) => [key,
    { data, meta: (data as { _meta?: unknown })._meta, fetchedAtMs: TRUTH_NOW },
  ])) as HarbourPayloads;
  return buildHarbourModel(payloads, TRUTH_NOW);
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

  it("keeps every print ink, the Indigo Pharos Press seal included, off the alarm scarlet", () => {
    for (const inks of Object.values(PRINT_INKS)) for (const hex of Object.values(inks)) expect(isAlarmScarlet(hex)).toBe(false);
    expect(PRINT_INKS.day).toMatchObject({ paper: "#f4ecda", ink: "#1d2a36", seal: "#1d3b5c" });
    expect(PRINT_INKS.night).toMatchObject({ paper: "#141c2a", ink: "#e8e0cf", seal: "#c8b88a" });
  });
});
