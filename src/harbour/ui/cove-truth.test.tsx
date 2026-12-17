// @vitest-environment jsdom
import { createRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { DeadStablecoin } from "@shared/types/market";
import { isHero } from "../fleet/wreck-forms";
import { deadSummaries, FAMILIES, installDeadRecords } from "../model/obituary";
import { WRECK_RULE, wreckFormLine } from "./facts";
import { ObituaryPanel } from "./Panel";
import { StoreContext } from "./hooks";
import { panelFixture } from "./__fixtures__/store";

afterEach(cleanup);

describe("D11 truth in copy: the $1B+ hero hulks", () => {
  const heroes = [...deadSummaries().values()].filter((d) => isHero(d.peakMcap));

  it("names the great hulk the cove draws for all five $1B+ collapses, never their cause family's form", () => {
    expect(heroes.map((d) => d.symbol).sort()).toEqual(["BUSD", "FEI", "MIM", "USDN", "UST"]);
    for (const d of heroes) {
      const line = wreckFormLine(d.family, d.peakMcap);
      expect(line, d.symbol).toContain("great hulk");
      expect(line).toContain("$1B or more");
      if (d.family !== "decree") expect(line).not.toContain(FAMILIES[d.family].form);
    }
    // below the line the family's own form stands
    expect(wreckFormLine("spiral", 8e8)).toBe(FAMILIES.spiral.form);
    expect(WRECK_RULE).toContain("$1B or more lies as a monumental great hulk whatever its cause");
  });

  it("prints the hulk in the obituary while the cause of death stays factual and apart", () => {
    const rows: DeadStablecoin[] = heroes.map((d) => ({ id: d.id, name: d.name, symbol: d.symbol, deathDate: d.deathDate, causeOfDeath: d.cause, peakMcap: d.peakMcap ?? undefined, pegCurrency: d.pegCurrency, obituary: "A collapse.", sourceUrl: "", sourceLabel: "" }) as DeadStablecoin);
    installDeadRecords(rows);
    for (const d of heroes) {
      const f = panelFixture();
      const { unmount } = render(<StoreContext.Provider value={f.store}><ObituaryPanel id={d.id} titleRef={createRef()} /></StoreContext.Provider>);
      const where = document.querySelector(".hb-where")!.textContent!;
      expect(where, d.symbol).toContain("great hulk");
      if (d.family !== "decree") {
        expect(where).not.toContain(FAMILIES[d.family].form);
        expect(screen.getByText(FAMILIES[d.family].name)).toBeTruthy();
      }
      unmount();
    }
  });
});
