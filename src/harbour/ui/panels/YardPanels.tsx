import type { ReactNode } from "react";
import { Logo } from "../bits";
import { pegName } from "../format";
import { useStore, useUISlice } from "../hooks";
import { expectedLabel, groupYard, launchedFromYard, PHASE_NAME, PHASES, STAGE_NAME, STAGE_OF, UPCOMING_URL, yardCoins, YARD_EXPLANATION, type YardCoin } from "../yard";
import { BoatList, Head, OutLink, PlaceLink, Sec, type PanelProps as P } from "./PanelParts";

// ------------------------------------------------------------------ P6: the Shipyard

/** The hull each phase stands for, in one word (the build line's second row). */
const STAGE_WORD = { keel: "keel", ribs: "frames", planked: "planks", painted: "paint", rigged: "rigging" } as const;

const fullDate = (d: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : d;
};

function UpcomingLink({ children }: { children: ReactNode }) {
  return <OutLink href={UPCOMING_URL} sr="opens pharos.watch in a new tab">{children}</OutLink>;
}

/** The yard's build line: one step per launch phase, the coin's own step marked. */
function BuildStages({ coins, current }: { coins?: readonly YardCoin[]; current?: YardCoin }) {
  const counts = new Map(PHASES.map((p) => [p, coins?.filter((c) => c.phase === p).length ?? 0]));
  const at = current?.phase ? PHASES.indexOf(current.phase) : -1;
  return (
    <ol className="hb-stages" aria-label={current ? `Launch phase: ${current.phase ? PHASE_NAME[current.phase] : "not stated"}` : "Coins by launch phase"}>
      {PHASES.map((p, i) => (
        <li key={p} data-done={current ? i <= at : undefined} aria-current={current && i === at ? "step" : undefined}>
          <i aria-hidden="true" />
          <span>{PHASE_NAME[p]}</span>
          <small>{STAGE_WORD[STAGE_OF[p]]}</small>
          {coins && <b className="hb-num">{counts.get(p)}</b>}
        </li>
      ))}
    </ol>
  );
}

export function ShipyardPanel({ titleRef }: { titleRef: P["titleRef"] }) {
  const store = useStore();
  const model = useUISlice((s) => s.model);
  // Subscribe to the 1 Hz tick while open so the panel refreshes once the deferred civic shipyard finishes building.
  useUISlice((s) => s.tick);
  const coins = yardCoins(store.ctx);
  const gone = launchedFromYard(model).filter((g) => !coins.some((c) => c.id === g.id));
  const groups = groupYard(coins);
  return (
    <>
      <Head kicker="The yard" title="The Shipyard" sub="Awaiting admission to the tracked fleet." titleRef={titleRef} />
      <div className="hb-panel-body">
        <p className="hb-why">{YARD_EXPLANATION}</p>
        <Sec title="By phase"><BuildStages coins={coins} /></Sec>
        {gone.length > 0 && (
          <Sec title="Admitted to the fleet">
            <BoatList rows={gone.map((g) => ({ id: g.id, label: <><b>{g.symbol}</b> <em>down the slip, now with the fleet</em></>, value: "→" }))} />
          </Sec>
        )}
        {groups.map((g) => (
          <Sec key={g.label} title={`${g.label} · ${g.coins.length}`}>
            <ul className="hb-list hb-yard">
              {g.coins.map((c) => (
                <li key={c.id}>
                  <button type="button" className="hb-row" onClick={() => store.select({ kind: "yard", id: c.id })}>
                    <span><Logo src={c.logo} label={c.symbol} color="var(--fill-yard)" size={22} /><b>{c.symbol}</b><em>{c.name !== c.symbol ? c.name : ""}</em></span>
                    <span className="hb-num">{expectedLabel(c.expected)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Sec>
        ))}
        {coins.length === 0 && <p className="hb-empty">No records are awaiting admission to the tracked fleet.</p>}
        <p className="hb-caption" style={{ marginTop: 16 }}>Bundled admission records; see sources for dates. Dates are expected, not promised. <UpcomingLink>All upcoming coins on Pharos</UpcomingLink></p>
      </div>
    </>
  );
}

/** A pre-launch coin's dossier: phase, expected date, milestones. */
export function YardCoinPanel({ id, titleRef }: { id: string; titleRef: P["titleRef"] }) {
  const store = useStore();
  useUISlice((s) => s.tick);
  const c = yardCoins(store.ctx).find((y) => y.id === id);
  if (!c) return <Head kicker="On the slips" title={id} sub="no longer in the yard" titleRef={titleRef} />;
  const shown = c.milestones.slice(0, 6);
  return (
    <>
      <Head kicker="Awaiting admission to the tracked fleet." title={c.symbol} sub={c.name !== c.symbol ? c.name : c.issuer ?? "Awaiting admission to the tracked fleet."} logo={<Logo src={c.logo} label={c.symbol} color="var(--fill-yard)" />} titleRef={titleRef} />
      <div className="hb-panel-body">
        <div className="hb-where">Building at the Shipyard · {STAGE_NAME[c.stage]}</div>
        <p className="hb-why">{YARD_EXPLANATION}</p>
        <Sec title="Launch phase"><BuildStages current={c} /></Sec>
        <dl className="hb-dl" style={{ marginTop: 10 }}>
          <dt>Expected</dt><dd>{c.expected ? expectedLabel(c.expected) : <em>not stated</em>}</dd>
          {c.peg && c.peg !== "OTHER" && <><dt>Pegged to</dt><dd>{pegName(c.peg)}</dd></>}
        </dl>
        {c.phaseDetail && <details><summary>More about this record</summary><p className="hb-caption">{c.phaseDetail}</p></details>}
        <Sec title={`Milestones${c.milestones.length ? ` · ${c.milestones.length}` : ""}`}>
          {shown.length ? (
            <ol className="hb-milestones">
              {shown.map((m, i) => (
                <li key={`${m.date}-${i}`}>
                  <span className="hb-ms-date hb-num">{fullDate(m.date)}<i className="hb-sc">{m.type}</i></span>
                  <span className="hb-ms-title">{m.sourceUrl ? <a href={m.sourceUrl} target="_blank" rel="noopener noreferrer">{m.title}<span className="hb-sr"> (source, opens in a new tab)</span></a> : m.title}</span>
                </li>
              ))}
            </ol>
          ) : <p className="hb-empty">No milestones recorded yet.</p>}
          {c.milestones.length > shown.length && <p className="hb-caption">and {c.milestones.length - shown.length} earlier on pharos.watch.</p>}
        </Sec>
        <p className="hb-caption" style={{ marginTop: 16 }}>Bundled admission records; see sources for dates. <UpcomingLink>All upcoming coins on Pharos</UpcomingLink></p>
        <PlaceLink id="slipway" label="The Shipyard" note="every coin on the slips" />
      </div>
    </>
  );
}
