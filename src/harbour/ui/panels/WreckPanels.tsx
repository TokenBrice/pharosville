import { useEffect, useState } from "react";
import { CAUSE_META } from "@shared/lib/cause-of-death";
import { deadRecords, FAMILIES, FAMILY_ORDER, type CauseFamily } from "../../model/obituary";
import { anniversaryToday, worldToday } from "../../model/anniversary";
import type { HarbourModel } from "../../model/types";
import { Logo } from "../bits";
import { ANNIVERSARY_RULE, WREATH_RULE, WRECK_RULE, obituaryText, quoted, wreckDate, wreckFormLine } from "../facts";
import { causeName, money, pegName } from "../format";
import { AudioRite } from "../harbour-report/AudioRite";
import { useStore } from "../hooks";
import type { PickHit } from "../services";
import type { HarbourUIStore } from "../store";
import { Head, OutLink, PlaceLink, Scenery, Sec, type PanelProps } from "./PanelParts";

// ------------------------------------------------------------------ Wreck Cove: the register of the dead

type CoveSort = "newest" | "oldest" | "peak" | "name";
const COVE_SORTS: Array<[CoveSort, string]> = [["newest", "Newest"], ["oldest", "Oldest"], ["peak", "Peak cap"], ["name", "A–Z"]];
/** The list's sort and filter outlive the panel (an obituary and back finds the list as it was left). */
const coveView: { sort: CoveSort; family: CauseFamily | null } = { sort: "newest", family: null };

/** A dead coin's hit: its wreck in the cove, or the payload hull lying wrecked (the sim beaches those). */
export function wreckHit(store: HarbourUIStore, id: string): PickHit {
  return store.boat(id)?.state === "wrecked" ? { kind: "boat", id } : { kind: "wreck", id };
}

export function WreckPanel({ model, titleRef }: PanelProps) {
  const store = useStore();
  const [sort, setSort] = useState<CoveSort>(coveView.sort);
  const [family, setFamily] = useState<CauseFamily | null>(coveView.family);
  useEffect(() => { coveView.sort = sort; coveView.family = family; }, [sort, family]);
  const recs = deadRecords();
  const all = (model?.readings.wrecks ?? []).map((w) => ({ w, r: recs.get(w.id) ?? null }));
  const counts = new Map<CauseFamily, number>();
  for (const { w } of all) counts.set(w.family, (counts.get(w.family) ?? 0) + 1);
  const rows = all.filter(({ w }) => !family || w.family === family).sort((a, b) =>
    sort === "peak" ? (b.w.peakMcap ?? -1) - (a.w.peakMcap ?? -1)
      : sort === "name" ? a.w.symbol.localeCompare(b.w.symbol, "en", { sensitivity: "base" })
        : sort === "oldest" ? a.w.deathDate.localeCompare(b.w.deathDate) : b.w.deathDate.localeCompare(a.w.deathDate));
  const fam = family ? FAMILIES[family] : null;
  return (
    <>
      <Head kicker="Sea zone · the cove" title="Wreck Cove" sub={`${all.length} wrecks, one for every stablecoin that died`} titleRef={titleRef} />
      <div className="hb-panel-body">

        {all.filter(({ w }) => anniversaryToday(w.deathDate, worldToday())).map(({ w }) => <p key={w.id} className="hb-caption">{w.symbol} died on this day in {w.deathDate.slice(0, 4)}: anniversary today.</p>)}
        <Sec title="How they died">
          <div className="hb-chips" role="group" aria-label="Show one cause of death">
            {FAMILY_ORDER.filter((f) => counts.get(f)).map((f) => (
              <button key={f} type="button" className="hb-chip" aria-pressed={family === f} onClick={() => setFamily(family === f ? null : f)}>
                <i style={{ background: FAMILIES[f].ink }} aria-hidden="true" />{FAMILIES[f].name}<b className="hb-num">{counts.get(f)}</b>
              </button>
            ))}
          </div>
          <MortalityAtlas wrecks={model?.readings.wrecks ?? []} />
          <p className="hb-caption">{fam ? <>{fam.name}: each lies {fam.form}. <button type="button" className="hb-textbtn" onClick={() => setFamily(null)}>Show all</button></> : FAMILY_ORDER.map((f) => `${FAMILIES[f].name}: ${FAMILIES[f].form}.`).join(" ")}</p>
        </Sec>
        <p className="hb-caption">{WRECK_RULE} {WREATH_RULE} {ANNIVERSARY_RULE}</p>
        <AudioRite label="Hear the Unplayed Names" start={async (ctx, caption) => {
          const rite = await import("../../audio/unplayed-names");
          return rite.performMemorial(ctx, rite.memorialScore(model?.readings.wrecks ?? [], store.getSnapshot().reducedMotion), caption);
        }} />
        <Sec title={`The wrecks · ${rows.length}`}>
          <div className="hb-sorts" role="group" aria-label="Sort the wrecks">
            {COVE_SORTS.map(([k, label]) => <button key={k} type="button" aria-pressed={sort === k} onClick={() => setSort(k)}>{label}</button>)}
          </div>
          <ul className="hb-list hb-wrecks">
            {rows.map(({ w, r }) => (
              <li key={w.id}>
                <button type="button" className="hb-row" onClick={() => store.select(wreckHit(store, w.id))}>
                  <span className="hb-wreck-name"><Logo src={r?.logo ?? null} label={w.symbol} color="var(--fill-wreck)" size={20} /><b>{w.symbol}</b><em>{w.name !== w.symbol ? w.name : ""}</em></span>
                  <span className="hb-num">{sort === "peak" ? money(w.peakMcap) : wreckDate(w.deathDate)}</span>
                  <span className="hb-wreck-line">{family && r?.epitaph ? <span className="hb-wreck-epitaph">{quoted(r.epitaph)}</span>
                    : <span className="hb-band" style={{ "--band": FAMILIES[w.family].ink } as React.CSSProperties}>{FAMILIES[w.family].name}</span>}
                    <span className="hb-wreck-meta">{sort === "peak" ? wreckDate(w.deathDate) : w.peakMcap ? `peak ${money(w.peakMcap)}` : "peak not recorded"}</span></span>
                </button>
              </li>
            ))}
          </ul>
        </Sec>
        <p className="hb-caption" style={{ marginTop: 14 }}><OutLink href="https://pharos.watch/cemetery/">The full cemetery on pharos.watch</OutLink></p>
        <Scenery>
        <p className="hb-why">Each wreck is one dead coin. Its size is the peak market cap it reached; its form tells how it died. The twenty largest have their posts on the memorial above the tide line, lit at dusk.</p>
        </Scenery>
      </div>
    </>
  );
}

/** One dead coin's obituary, in the chart-paper voice: its lived dates, peak, cause, epitaph, story and sources. */
function externalSource(raw: string | null | undefined): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password ? url : null;
  } catch { return null; }
}

export function ObituaryPanel({ id, titleRef }: { id: string; titleRef: PanelProps["titleRef"] }) {
  const r = deadRecords().get(id);
  if (!r) return <Head kicker="In memoriam" title={id} sub="not in the register of the dead" titleRef={titleRef} />;
  const fam = FAMILIES[r.family];
  const source = externalSource(r.sourceUrl);
  const filed = (CAUSE_META as Record<string, { label: string } | undefined>)[r.cause]?.label ?? causeName(r.cause);
  return (
    <>
      <Head kicker="In memoriam · Wreck Cove" title={r.symbol} sub={r.name !== r.symbol ? r.name : `a ${pegName(r.pegCurrency)} stablecoin`}
        logo={<Logo src={r.logo} label={r.symbol} color="var(--fill-wreck)" />} titleRef={titleRef} />
      <div className="hb-panel-body">
        {r.epitaph && <p className="hb-obit-epitaph">{quoted(r.epitaph)}</p>}
        <div className="hb-where">Lies in Wreck Cove, {wreckFormLine(r.family, r.peakMcap)}</div>
        <dl className="hb-dl hb-obit-dl" style={{ marginTop: 12 }}>
          <dt>Lived</dt><dd>{r.born ? <>{r.born} – {wreckDate(r.deathDate)}</> : <>† {wreckDate(r.deathDate)}<em> · launch not recorded</em></>}</dd>
          <dt>Peak market cap</dt><dd>{r.peakMcap ? money(r.peakMcap) : <em>not recorded</em>}</dd>
          <dt>Cause of death</dt><dd><span className="hb-band" style={{ "--band": fam.ink } as React.CSSProperties}>{fam.name}</span>{filed.toLowerCase() !== fam.name.toLowerCase() ? <em> · filed as {filed.toLowerCase()}</em> : null}</dd>
          <dt>Pegged to</dt><dd>{pegName(r.pegCurrency)}</dd>
        </dl>
        <Sec title="Obituary"><p className="hb-obit">{obituaryText(r.obituary)}</p></Sec>
        {source && (
          <Sec title="Sources">
            <p className="hb-obit-src"><a href={source.href} target="_blank" rel="noopener noreferrer">{r.sourceLabel ?? source.hostname}<span aria-hidden="true"> ↗</span><span className="hb-sr"> (source, opens in a new tab)</span></a></p>
          </Sec>
        )}
        <p className="hb-caption" style={{ marginTop: 16 }}><OutLink href={r.pharosUrl}>Its grave on pharos.watch</OutLink></p>
        <PlaceLink id="wreck-cove" label="Wreck Cove" note="every wreck, by date, cause and peak" />
      </div>
    </>
  );
}

/**
 * The Mortality Atlas: an engraved year × cause-family grid of the bundled register of the dead, each cell shaded by
 * its count, with its table twin. Recorded peaks are summed only where recorded: an unrecorded peak is not zero.
 */
export function MortalityAtlas({ wrecks }: { wrecks: HarbourModel["readings"]["wrecks"] }) {
  // every year from the first death to the last, so a year without a death reads as an empty cell, not a gap
  const dated = wrecks.map((w) => Number(w.deathDate.slice(0, 4))).filter(Number.isInteger);
  if (!dated.length) return null;
  const first = Math.min(...dated), years = Array.from({ length: Math.max(...dated) - first + 1 }, (_, i) => String(first + i));
  const grid = FAMILY_ORDER.map((f) => years.map((y) => wrecks.filter((w) => w.family === f && w.deathDate.startsWith(y)).length));
  const max = Math.max(1, ...grid.flat()), cw = 206 / years.length, every = Math.ceil(years.length / 9);
  const peaks = (ws: typeof wrecks) => ws.filter((w) => w.peakMcap != null && w.peakMcap > 0).map((w) => w.peakMcap!);
  return <figure style={{ margin: "8px 0" }}>
    <svg viewBox="0 0 300 84" style={{ display: "block", width: "100%" }} role="img" aria-label={`Wrecks by year of death and cause: ${wrecks.length} from ${years[0]} to ${years[years.length - 1]}, darker cells hold more. Values in the table that follows.`}>
      {years.map((y, j) => j % every ? null : <text key={y} x={92 + (j + 0.5) * cw} y="8" fontSize="7" textAnchor="middle" fill="currentColor">{`’${y.slice(2)}`}</text>)}
      {FAMILY_ORDER.map((f, i) => <g key={f}>
        <text x="88" y={20 + i * 12} fontSize="7" textAnchor="end" fill="currentColor">{FAMILIES[f].name}</text>
        {grid[i].map((n, j) => <rect key={j} x={92 + j * cw + 0.5} y={12 + i * 12} width={cw - 1} height="11" fill={n ? "currentColor" : "none"} fillOpacity={0.12 + 0.68 * n / max} stroke="currentColor" strokeWidth="0.4" strokeDasharray={n ? undefined : "1 1.5"}><title>{`${FAMILIES[f].name}, ${years[j]}: ${n}`}</title></rect>)}
      </g>)}
    </svg>
    <figcaption className="hb-caption">Peak market cap recorded for {peaks(wrecks).length} of {wrecks.length} wrecks; an unrecorded peak is not zero.</figcaption>
    <details><summary>View values</summary><table className="hb-table"><caption>Wrecks by cause and year of death</caption>
      <thead><tr><th scope="col"><span className="hb-sc">Cause</span></th><th scope="col" className="r"><span className="hb-sc">Wrecks</span></th><th scope="col"><span className="hb-sc">By year</span></th><th scope="col" className="r"><span className="hb-sc">Recorded peak</span></th></tr></thead>
      <tbody>{FAMILY_ORDER.map((f, i) => { const ws = wrecks.filter((w) => w.family === f), p = peaks(ws); return <tr key={f}><th scope="row">{FAMILIES[f].name}</th><td className="r">{ws.length}</td><td className="hb-wrap">{years.flatMap((y, j) => grid[i][j] ? [`${y}: ${grid[i][j]}`] : []).join(" · ") || "None"}</td><td className="r hb-wrap">{p.length ? `${money(p.reduce((a, b) => a + b, 0))} (${p.length} of ${ws.length} recorded)` : "Not recorded"}</td></tr>; })}</tbody>
    </table></details>
  </figure>;
}
