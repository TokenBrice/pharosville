import { describe, expect, it } from "vitest";
import { isAlarmScarlet } from "../world/woodblock-palette";
import { ISLAND_LIFT } from "./ChartLabels";
import { decl, mediaCss, rule, uiCss } from "./__fixtures__/css";

const lum = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((y, c, i) => y + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

describe("the dial card", () => {
  it("stacks the vernier above the rose, centred in one column", () => {
    const dial = rule(".hb-instruments-dial");
    expect(dial.get("flex-direction")).toBe("column");
    expect(dial.get("align-items")).toBe("center");
    expect(dial.get("gap")).toBe("8px");
    // the vernier is the rose's own 36 px column, so the notches and the needle share its axis
    expect(decl(".hb-vernier", "width")).toBe("36px");
    expect(decl(".hb-compass", "width")).toBe("36px");
  });

  it("keeps every notch and the needle inside the card at rest; the names hang outside only on hover or keyboard focus", () => {
    const stop = rule(".hb-vernier-stop");
    expect(stop.get("left")).toBe("0");
    expect(stop.get("right")).toBe("0");
    const needle = rule(".hb-vernier-needle");
    expect(needle.get("left")).toBe("7px");
    expect(needle.get("right")).toBe("7px");
    // the needle's brass diamond (6 px, rotated, at right: -3px) stays inside the 36 px column
    expect(decl(".hb-vernier-needle::after", "right")).toBe("-3px");
    const tag = rule(".hb-vernier-tag");
    expect(tag.get("display")).toBe("none");
    expect(tag.get("position")).toBe("absolute");
    expect(tag.get("right")).toBe("calc(100% + 14px)");
    expect(decl(".hb-instruments-dial:hover .hb-vernier-tag", "display")).toBe("inline-flex");
    expect(decl(".hb-instruments-dial:has(:focus-visible) .hb-vernier-tag", "display")).toBe("inline-flex");
  });
});

describe("the print-press tokens and sheet", () => {
  it("inks the seal in indigo, never scarlet, at 3:1 or more on the paper by day, at dusk and by night", () => {
    const daySeal = decl(".hb-ui", "--seal")!;
    for (const sel of [".hb-ui", '.hb-ui[data-palette="dusk"]', '.hb-ui[data-palette="night"]']) {
      const r = rule(sel);
      const seal = r.get("--seal") ?? daySeal;
      const paper = r.get("--paper")!;
      expect(isAlarmScarlet(seal), `${sel}: ${seal}`).toBe(false);
      expect(contrast(seal, paper), sel).toBeGreaterThanOrEqual(3);
    }
    expect(decl(".hb-seal", "color")).toBe("var(--seal)");
  });

  it("prints names on cartouches, never a text-shadow glow", () => {
    expect(uiCss()).not.toMatch(/text-shadow\s*:/);
    const label = rule(".hb-label");
    expect(label.get("background-color")).toBe("var(--paper)");
    expect(label.get("border")).toBe("1px solid var(--edge)");
  });

  it("keeps each compact corner one unwrapped row, the words aside and the ports folded into one drawer", () => {
    const markRow = rule(".hb-mark-row");
    expect(markRow.get("display")).toBe("flex");
    expect(markRow.get("align-items")).toBe("center");
    expect(markRow.get("white-space")).toBe("nowrap");
    // wide windows print the rail itself and draw no drawer toggle
    expect(decl(".hb-portolan-toggle", "display")).toBe("none");

    const compact = mediaCss("(max-width: 960px)");
    expect(decl(".hb-key-word", "display", compact)).toBe("none");
    expect(decl(".hb-instr-word", "display", compact)).toBe("none");
    expect(decl(".hb-portolan-toggle", "display", compact)).toBe("inline-flex");
    expect(decl(".hb-portolan-toggle", "white-space", compact)).toBe("nowrap");
    expect(decl('.hb-portolan[data-open="true"] .hb-portolan-ports', "display", compact)).toBe("flex");
  });
});

describe("the folio's print", () => {
  it("sets a legend's linked names flush left with its plain rows", () => {
    const btn = rule(".hb-split-legend .hb-textbtn");
    expect(btn.get("text-align")).toBe("left");
    expect(btn.get("justify-self")).toBe("start");
  });

  it("keeps a vessel's four actions to one row in the drawer: trimmed padding, gaps and caps", () => {
    const actions = rule(".hb-folio-actions");
    expect(actions.get("gap")).toBe("4px");
    expect(actions.get("font-size")).toBe("var(--fs-note)");
    const act = rule(".hb-folio-act");
    expect(act.get("gap")).toBe("3px");
    expect(act.get("padding")).toBe("0 5px");
    expect(decl(".hb-folio-act kbd", "margin")).toBe("0 1px");
  });
});

describe("cartouche leaders, portolan ticks and neatlines", () => {
  it("matches the island cartouche leader height to ISLAND_LIFT - 1", () => {
    expect(decl('.hb-label[data-kind="island"] .hb-label-leader', "height")).toBe(`${ISLAND_LIFT - 1}px`);
  });

  it("draws collapsed port ticks as a 1 px rule, swaps codes on expand, and dashes stale ticks", () => {
    expect(decl('.hb-portolan:not(:hover, :focus-within, [data-open="true"]) .hb-port-tick', "height")).toBe("1px");
    expect(decl('.hb-portolan:is(:hover, :focus-within, [data-open="true"]) .hb-port-code', "display")).toBe("none");
    expect(decl(".hb-port-stale", "border-top")).toBe("1px dashed var(--stale)");
  });

  it("gives neat sheets the double neatline and registration marks, and never declares .hb-panel.hb-neat", () => {
    const before = rule(".hb-paper.hb-neat::before");
    expect(before.get("inset")).toBe("4px");
    expect(before.get("box-shadow")).toBe("inset 0 0 0 2.5px var(--paper), inset 0 0 0 3px var(--neat)");
    expect(decl(".hb-paper.hb-neat::after", "background-size")).toBeTruthy();
    expect(uiCss()).not.toContain(".hb-panel.hb-neat");
  });
});
