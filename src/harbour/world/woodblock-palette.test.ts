import { describe, expect, it } from "vitest";
import {
  ALARM_SCARLET_BAND,
  DEWS_AIZURI_SAT,
  NIGHT_LUMINANCE_LADDER,
  PEG_CLOTH_PALETTE,
  WOODBLOCK_MOODS,
  WOODBLOCK_TOKENS,
  isAlarmScarlet,
} from "./woodblock-palette";

describe("woodblock-palette semantic firewall", () => {
  it("keeps canonical alarm scarlet inside the reserved band", () => {
    expect(isAlarmScarlet(ALARM_SCARLET_BAND.canonicalHex)).toBe(true);
    expect(isAlarmScarlet(ALARM_SCARLET_BAND.distressFlagHex)).toBe(true);
    // Reject the prints' legacy vermilion as decorative
    expect(isAlarmScarlet("#cd3924")).toBe(true);
    expect(isAlarmScarlet("#be2917")).toBe(true);
  });

  it("keeps every decorative woodblock token, peg cloth, and mood outside alarm scarlet", () => {
    for (const [name, hex] of Object.entries(WOODBLOCK_TOKENS)) {
      expect(isAlarmScarlet(hex), `WOODBLOCK_TOKENS.${name} (${hex}) entered alarm scarlet`).toBe(false);
    }
    for (const [peg, hex] of Object.entries(PEG_CLOTH_PALETTE)) {
      expect(isAlarmScarlet(hex), `PEG_CLOTH_PALETTE.${peg} (${hex}) entered alarm scarlet`).toBe(false);
    }
    for (const [mood, pal] of Object.entries(WOODBLOCK_MOODS)) {
      for (const [k, hex] of Object.entries(pal)) {
        expect(isAlarmScarlet(hex), `WOODBLOCK_MOODS.${mood}.${k} (${hex}) entered alarm scarlet`).toBe(false);
      }
    }
  });

  it("enforces monotonic aizuri-e DEWS desaturation and night luminance ladder", () => {
    expect(DEWS_AIZURI_SAT.CALM).toBeGreaterThan(DEWS_AIZURI_SAT.WATCH);
    expect(DEWS_AIZURI_SAT.WATCH).toBeGreaterThan(DEWS_AIZURI_SAT.ALERT);
    expect(DEWS_AIZURI_SAT.ALERT).toBeGreaterThan(DEWS_AIZURI_SAT.WARNING);
    expect(DEWS_AIZURI_SAT.WARNING).toBeGreaterThan(DEWS_AIZURI_SAT.DANGER);

    expect(NIGHT_LUMINANCE_LADDER.beamLamp).toBe(1.0);
    expect(NIGHT_LUMINANCE_LADDER.beamShaft).toBeGreaterThan(NIGHT_LUMINANCE_LADDER.selectedShip);
    expect(NIGHT_LUMINANCE_LADDER.selectedShip).toBeGreaterThan(NIGHT_LUMINANCE_LADDER.civicDataFire);
    expect(NIGHT_LUMINANCE_LADDER.civicDataFire).toBeGreaterThan(NIGHT_LUMINANCE_LADDER.inhabitedWindow);
    expect(NIGHT_LUMINANCE_LADDER.inhabitedWindow).toBeGreaterThan(NIGHT_LUMINANCE_LADDER.decorativeLanternMax);
  });
});
