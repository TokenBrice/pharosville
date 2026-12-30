// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { buildHarbourModel } from "../../model/build";
import { projectedPayloads, TRUTH_NOW } from "../../__fixtures__/projection";
import { COMPARE_METRICS, compareCsv, compareFile, compareMarkdown, compareTable } from "./compare";
import { hhi } from "../concentration";
import { compareTray } from "./compare-state";

const model = () => buildHarbourModel(projectedPayloads(), TRUTH_NOW);
const subjects = [{ kind: "ship", id: "usdc-circle", bare: true }, { kind: "chain", id: "ethereum" }, { kind: "ship", id: "ghost-coin" }] as const;

describe("comparison folio truth table", () => {
  it("aligns every metric for a coin, a chain and an unknown id, citing each cell's source and never inventing a figure", () => {
    const t = compareTable(model(), [...subjects], TRUTH_NOW);
    expect(t.columns.map((c) => [c.kind, c.label])).toEqual([["ship", "USDC"], ["chain", "Ethereum"], ["missing", "ghost-coin"]]);
    const [coin, chain, ghost] = t.columns;
    expect(coin.cells.supply).toMatchObject({ text: "$1.00B", source: "stablecoins", state: "current", stale: false });
    expect(coin.cells.change7d.text).toBe("0.00%");
    expect(coin.cells.peg).toMatchObject({ text: "0 bps", source: "pegSummary" });
    expect(coin.cells.dews).toMatchObject({ text: "Calm 10", source: "stress" });
    expect(coin.cells.grade).toMatchObject({ text: "A", source: "safetyGrades" });
    expect(coin.cells.spread.text).toBe("1 chain · HHI 10000 / 10,000");
    expect(chain.cells.peg).toMatchObject({ text: "Does not apply to a chain.", source: null, state: "n/a" });
    expect(chain.cells.change7d).toMatchObject({ text: "+0.40%", source: "chains", state: "current" });
    expect(chain.cells.grade).toMatchObject({ text: "Not graded · chain health 80", source: "chains" });
    expect(chain.cells.spread.text).toBe("1 coin · HHI 10000 / 10,000");
    for (const [k] of COMPARE_METRICS) expect(ghost.cells[k]).toMatchObject({ text: "Not found in the current register.", source: null, state: "n/a" });
    expect(t.link).toBe("https://pharosville.pharos.watch/?cmp=ship.usdc-circle,chain.ethereum,ship.ghost-coin");
  });

  it("says stale and missing out loud instead of printing a calm or zero reading", () => {
    const m = model();
    m.truth.stress.state = "stale";
    m.truth.safetyGrades.state = "unavailable";
    const b = m.boats[0];
    b.supplyPrevWeek = null; b.nullPeg = true; b.pegDeviationBps = null;
    const coin = compareTable(m, [{ kind: "ship", id: b.id }], TRUTH_NOW).columns[0];
    expect(coin.cells.dews).toMatchObject({ text: "Calm 10 (stale reading)", stale: true, state: "stale" });
    expect(coin.cells.grade).toMatchObject({ text: "Last received grade: A (unverified reading)", stale: true });
    expect(coin.cells.change7d.text).toBe("Comparison unavailable.");
    expect(coin.cells.peg.text).toBe("No peg reading.");
    expect(coin.cells.fresh).toMatchObject({ stale: true, state: "stale" });
    expect(compareTable(null, [{ kind: "ship", id: b.id }], TRUTH_NOW).columns[0].kind).toBe("missing");
  });

  it("exports a Markdown citation and a CSV with per-cell source, freshness and timestamped provenance", () => {
    const t = compareTable(model(), [...subjects], TRUTH_NOW);
    const md = compareMarkdown(t);
    expect(md).toContain("| Reading | USDC | Ethereum | ghost-coin |");
    expect(md).toContain("| Supply (USD) | $1.00B [stablecoins] | $1.00B tracked [stablecoins] | Not found in the current register. |");
    expect(md).toMatch(/- \[stablecoins\] Supply: current; source updated \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\./);
    expect(md).toContain(`Link (opens current readings): ${t.link}`);
    const csv = compareCsv(t).trimEnd().split("\r\n");
    expect(csv[0]).toBe("reading,subject_kind,subject_id,subject,value,source,source_state,source_updated_utc,generated_utc");
    expect(csv).toHaveLength(1 + COMPARE_METRICS.length * 3);
    expect(csv[1]).toMatch(/^Supply \(USD\),ship,usdc-circle,USDC,\$1\.00B,stablecoins,current,\d{4}-.* UTC,\d{4}-.* UTC$/);
    expect(csv.find((r) => r.startsWith("Chain spread · HHI,ship"))).toContain("1 chain · HHI 10000 / 10,000");
    expect(compareFile(t, "csv")).toMatch(/^pharosville-compare-\d{8}T\d{6}Z\.csv$/);
  });

  it("prefixes CSV cells starting with formula characters (=, +, -, @, even after leading whitespace) for spreadsheet safety", () => {
    const m = model();
    m.boats[0].symbol = "=SUM(A1)";
    const t = compareTable(m, [{ kind: "ship", id: m.boats[0].id }], TRUTH_NOW);
    t.columns[0].cells.peg = { text: "+12 bps", source: "pegSummary", state: "current", stale: false };
    t.columns[0].cells.change7d = { text: " -5.00%", source: "stablecoins", state: "current", stale: false };
    t.columns[0].cells.grade = { text: "@ALERT", source: "safetyGrades", state: "current", stale: false };
    const rows = compareCsv(t).trimEnd().split("\r\n");
    expect(rows[1]).toContain("'=SUM(A1)");
    expect(rows.find((r) => r.startsWith("Peg deviation,"))).toContain("'+12 bps");
    expect(rows.find((r) => r.startsWith("7 d supply change,"))).toContain("' -5.00%");
    expect(rows.find((r) => r.startsWith("Safety grade,"))).toContain("'@ALERT");
  });

  it("escapes backslashes, pipes and line breaks in Markdown cells", () => {
    const m = model();
    m.boats[0].symbol = "A\\|B\r\nC";
    const t = compareTable(m, [{ kind: "ship", id: m.boats[0].id }], TRUTH_NOW);
    const md = compareMarkdown(t);
    expect(md).toContain("| Reading | A\\\\\\|B C |");
  });

  it("computes HHI on renormalised positive shares only", () => {
    expect(hhi([50, 50])).toBe(5000);
    expect(hhi([1, 0, -3, NaN])).toBe(10000);
    expect(hhi([])).toBeNull();
  });
});

describe("comparison tray", () => {
  afterEach(() => { compareTray.reset(); history.replaceState(null, "", "/"); });
  it("holds three subjects, lets the oldest go, mirrors only ?cmp= and opens from a shared link", () => {
    history.replaceState(null, "", "/?sel=ship.usdc-circle&chart=1");
    for (const id of ["a", "b", "c", "d"]) compareTray.add({ kind: "ship", id });
    expect(compareTray.get()).toMatchObject({ open: true, dropped: 1, subjects: [{ id: "b" }, { id: "c" }, { id: "d" }] });
    expect(location.search).toBe("?sel=ship.usdc-circle&chart=1&cmp=ship.b,ship.c,ship.d");
    compareTray.add({ kind: "ship", id: "c" });
    expect(compareTray.get().subjects).toHaveLength(3);
    compareTray.close();
    expect(location.search).toBe("?sel=ship.usdc-circle&chart=1");
    compareTray.reset();
    expect(compareTray.fromSearch("?cmp=nope%20x")).toBeNull();
    expect(compareTray.fromSearch("?cmp=usdc-circle,chain.ethereum")?.subjects).toHaveLength(2);
    expect(compareTray.get().open).toBe(true);
    compareTray.remove({ kind: "ship", id: "usdc-circle" });
    compareTray.remove({ kind: "chain", id: "ethereum" });
    expect(compareTray.get().open).toBe(false);
  });
});
