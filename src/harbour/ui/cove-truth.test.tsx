// @vitest-environment jsdom
import { createRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { DeadStablecoin } from "@shared/types/market";
import { isHero } from "../fleet/wreck-forms";
import { deadSummaries, FAMILIES, installDeadRecords } from "../model/obituary";
import { WRECK_RULE, wreckFormLine } from "./facts";
import { ObituaryPanel } from "./panels/WreckPanels";
import { StoreContext } from "./hooks";
import { panelFixture } from "./__fixtures__/store";

afterEach(cleanup);

describe("D11 + P2-A truth in copy: the $1B+ monumental hero silhouettes", () => {
  const heroes = [...deadSummaries().values()].filter((d) => isHero(d.peakMcap));

  it("names each $1B+ collapse's restored cause silhouette (great hulk for decree/other) and its threshold", () => {
    expect(heroes.map((d) => d.symbol).sort()).toEqual(["BUSD", "FEI", "MIM", "USDN", "UST"]);
    for (const d of heroes) {
      const line = wreckFormLine(d.family, d.peakMcap);
      expect(line, d.symbol).toContain("$1B or more");
      if (d.family === "decree") expect(line, d.symbol).toContain("great hulk");
      else expect(line, d.symbol).toContain(FAMILIES[d.family].form);
    }
    // below the line the family's own form stands
    expect(wreckFormLine("spiral", 8e8)).toBe(FAMILIES.spiral.form);
    expect(WRECK_RULE).toContain("$1B or more lies monumentally in her own cause's silhouette");
  });

  it("prints the monumental silhouette in the obituary alongside the cause of death", () => {
    const rows: DeadStablecoin[] = heroes.map((d) => ({ id: d.id, name: d.name, symbol: d.symbol, deathDate: d.deathDate, causeOfDeath: d.cause, peakMcap: d.peakMcap ?? undefined, pegCurrency: d.pegCurrency, obituary: "A collapse.", sourceUrl: "", sourceLabel: "" }) as DeadStablecoin);
    installDeadRecords(rows);
    for (const d of heroes) {
      const f = panelFixture();
      const { unmount } = render(<StoreContext.Provider value={f.store}><ObituaryPanel id={d.id} titleRef={createRef()} /></StoreContext.Provider>);
      const where = document.querySelector(".hb-where")!.textContent!;
      expect(where, d.symbol).toContain("monumental");
      if (d.family === "decree") expect(where, d.symbol).toContain("great hulk");
      else expect(where, d.symbol).toContain(FAMILIES[d.family].form);
      expect(screen.getByText(FAMILIES[d.family].name)).toBeTruthy();
      unmount();
    }
  });
});
