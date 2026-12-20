import { useState, type ReactElement } from "react";
import type { Boat, HarbourModel } from "../model/types";
import { scarletSafe } from "../fleet/livery";
import { HULL_RULE, REEF_FLARE_LINE } from "./facts";
import { pctChange, titleCase, vesselKind } from "./format";
import { useStore } from "./hooks";

/** Hull length on the specimen plate (px of a 320-wide sheet), by supply class. */
const HULL_LEN: Record<string, number> = { flagship: 250, large: 214, medium: 180, small: 150, boat: 128, skiff: 104 };
const MASTS: Record<string, number> = { flagship: 3, large: 3, medium: 2, small: 1, boat: 1, skiff: 1 };
/** ±10 % week-on-week moves the waterline its full ±9 px; beyond that the mark rests at its stop. */
export const PLIMSOLL_FULL = 0.1, PLIMSOLL_PX = 9;

export type SignId = "hull" | "rig" | "reef" | "plimsoll" | "crest" | "peg";
export interface SpecimenSign { id: SignId; title: string; reading: string; rule: string; source: string; observed: boolean }
export interface Specimen { hullLen: number; masts: number; rig: Boat["rig"]; reefed: boolean; storm: boolean; draft: number | null; change: number | null; crest: string; listing: boolean; signs: SpecimenSign[] }

/** The specimen's signs, each read from the vessel's own reading and fleet / stress / peg freshness (never a calm default). */
export function specimen(b: Boat, model: HarbourModel | null): Specimen {
  const fleet = model?.truth.stablecoins?.state === "current";
  const stress = fleet && model?.truth.stress?.state === "current";
  const peg = fleet && model?.truth.pegSummary?.state === "current";
  const change = fleet && b.supply != null && b.supply > 0 && b.supplyPrevWeek != null && b.supplyPrevWeek > 0 ? b.supply / b.supplyPrevWeek - 1 : null;
  const ok = change != null && Number.isFinite(change);
  const reefed = stress && (b.dews === "ALERT" || b.dews === "WARNING" || b.dews === "DANGER");
  const crest = scarletSafe(/^#[0-9a-f]{6}$/i.test(b.brandColor) ? b.brandColor : "#5a6470");
  const signs: SpecimenSign[] = [
    { id: "hull", title: "Hull", reading: `${titleCase(b.hullClass)} class · ${vesselKind(b.rig, b.hullClass)}`, rule: HULL_RULE, source: "stablecoins", observed: fleet && b.supply != null },
    { id: "rig", title: "Peg rig", reading: `${b.rig.toUpperCase()} family rig`, rule: "The rig follows the peg currency family; ordinary sail motion is decorative.", source: "stablecoins", observed: fleet },
    { id: "reef", title: "Reefed canvas", reading: !stress ? "Stress reading not current: the canvas is drawn neither reefed nor calm." : reefed ? `Reefed: DEWS ${titleCase(b.dews!)}` : b.dews ? `Full canvas: DEWS ${titleCase(b.dews)}` : "No stress reading for this coin.",
      rule: "Reefed sails mean a current DEWS Alert, Warning or Danger, and nothing else.", source: "stress", observed: stress && b.dews != null },
    { id: "plimsoll", title: "Plimsoll tide", reading: ok ? `7 d supply ${pctChange(change)}: ${change! > 0 ? "laden, riding deeper" : change! < 0 ? "lightened, riding higher" : "on her mark"}` : "No 7 d comparison: the waterline sits on the mark, drawn hollow.",
      rule: "The waterline against the Plimsoll mark is 7 d supply momentum, and nothing else.", source: "stablecoins", observed: ok },
    { id: "crest", title: "Crest pigment", reading: `Brand colour ${crest}${crest !== b.brandColor.toLowerCase() ? " (softened off the alarm scarlet)" : ""}`, rule: "The crest carries the coin’s colours; scarlet is reserved strictly for an observed active depeg.", source: "brand", observed: true },
    { id: "peg", title: "Peg", reading: !peg ? "Peg reading not current." : b.activeDepeg ? (b.nullPeg ? "Observed off peg (deviation unreported): listing on the Shoals." : "Observed off peg: listing on the Shoals.") : b.nullPeg ? "No peg reading: the stern lantern is unlit." : "On peg: the stern lantern is lit.",
      rule: REEF_FLARE_LINE, source: "pegSummary", observed: peg && (!b.nullPeg || b.activeDepeg) },
  ];
  return { hullLen: HULL_LEN[b.hullClass] ?? 150, masts: MASTS[b.hullClass] ?? 1, rig: b.rig, reefed, storm: stress && b.dews === "DANGER",
    draft: ok ? Math.max(-1, Math.min(1, change! / PLIMSOLL_FULL)) * PLIMSOLL_PX : null, change: ok ? change : null, crest, listing: peg && b.activeDepeg, signs };
}

const INK = "currentColor";
function Sails({ s, x0, len, top, active }: { s: Specimen; x0: number; len: number; top: number; active: boolean }) {
  const sw = active ? 1.8 : 1, out: ReactElement[] = [];
  const reef = s.reefed ? 0.55 : 1;
  for (let i = 0; i < s.masts; i++) {
    const x = x0 + len * ((i + 1) / (s.masts + 1)), h = (top - 30) * (i === Math.floor(s.masts / 2) ? 1 : 0.86);
    out.push(<path key={`m${i}`} d={`M${x} ${top}V${top - h}`} stroke={INK} strokeWidth={1.2} />);
    const w = Math.min(46, len / (s.masts + 1) * 0.9), sh = h * 0.62 * reef, sy = top - h + 6;
    const sail = s.rig === "other" ? `M${x} ${sy}L${x + w * 0.9} ${sy + 6}L${x + w * 0.7} ${sy + sh}L${x} ${sy + sh}Z`
      : s.rig === "eur" ? `M${x - w / 2} ${sy}Q${x} ${sy - 6} ${x + w / 2} ${sy}L${x + w / 2.3} ${sy + sh}H${x - w / 2.3}Z`
        : s.rig === "fiat" ? `M${x} ${sy}L${x + w * 0.8} ${sy + sh}H${x}Z`
          : `M${x - w / 2} ${sy}H${x + w / 2}L${x + w / 2.2} ${sy + sh}H${x - w / 2.2}Z`;
    out.push(<path key={`s${i}`} d={sail} fill="var(--paper, #f4ecda)" stroke={INK} strokeWidth={sw} />);
    if (s.reefed) for (let r = 1; r <= 2; r++) out.push(<path key={`r${i}${r}`} d={`M${x - w / 2.4} ${sy + sh + r * 4}H${x + w / 2.4}`} stroke={INK} strokeWidth={0.8} strokeDasharray="1.5 2" />);
    if (s.rig === "gold") for (let o = 0; o < 6; o++) out.push(<path key={`o${i}${o}`} d={`M${x0 + 20 + o * (len - 40) / 5} ${top + 18}l-6 14`} stroke={INK} strokeWidth={0.9} />);
  }
  return <g data-sign="rig">{out}</g>;
}

/** The Vessel Specimen (lazy): an engraved specimen plate of this exact vessel, with a live legend of each sign. */
export default function VesselSpecimen({ b, model }: { b: Boat; model: HarbourModel | null }) {
  const store = useStore();
  const s = specimen(b, model);
  const [hot, setHot] = useState<SignId | null>(null);
  const x0 = 160 - s.hullLen / 2, deck = 128, sea = 146 - (s.draft ?? 0);
  const on = (id: SignId) => hot === id ? 2 : 1;
  const hull = `M${x0} ${deck}H${x0 + s.hullLen}L${x0 + s.hullLen - 18} ${deck + 32}H${x0 + 22}Z`;
  const px = x0 + s.hullLen * 0.62, py = 152;
  return <figure style={{ margin: "8px 0" }}>
    <svg viewBox="0 0 320 200" role="img" aria-label={`Specimen plate of ${b.symbol}: ${s.signs.map((g) => `${g.title}, ${g.reading}`).join("; ")}`} style={{ width: "100%", color: "var(--ink)" }}>
      <rect x="2" y="2" width="316" height="196" fill="none" stroke={INK} strokeWidth={0.6} />
      <rect x="6" y="6" width="308" height="188" fill="none" stroke={INK} strokeWidth={0.4} />
      <g transform={s.listing ? `rotate(6 160 ${deck})` : undefined}>
        <Sails s={s} x0={x0} len={s.hullLen} top={deck} active={hot === "rig" || hot === "reef"} />
        <path d={hull} fill="var(--paper-2, #ede1ca)" stroke={INK} strokeWidth={on("hull") * 1.3} data-sign="hull" />
        {Array.from({ length: 6 }, (_, i) => <path key={i} d={`M${x0 + 8 + i * 3} ${deck + 6 + i * 4}H${x0 + s.hullLen - 8 - i * 3}`} stroke={INK} strokeWidth={0.4} />)}
        <g data-sign="plimsoll" strokeWidth={on("plimsoll")}>
          <circle cx={px} cy={py} r={6} fill="none" stroke={INK} strokeDasharray={s.draft == null ? "2 2" : undefined} />
          <path d={`M${px - 9} ${py}H${px + 9}`} stroke={INK} />
        </g>
        <path data-sign="crest" d={`M${x0 + s.hullLen / 2} ${deck - (deck - 30) - 4}l18 5-18 5z`} fill={s.crest} stroke={INK} strokeWidth={on("crest") * 0.6} />
        <circle data-sign="peg" cx={x0 + 6} cy={deck - 4} r={3.2} fill={!b.nullPeg && !b.activeDepeg && model?.truth.stablecoins?.state === "current" && model?.truth.pegSummary?.state === "current" ? "#b08a3e" : "none"} stroke={INK} strokeWidth={on("peg")} />
        {s.storm && <path d={`M${x0 + s.hullLen / 2 - 5} 18l5-9 5 9zM${x0 + s.hullLen / 2 - 4} 20h8v7h-8z`} fill={INK} />}
      </g>
      <path data-sign="plimsoll" d={`M8 ${sea}Q40 ${sea - 3} 80 ${sea}T160 ${sea}T240 ${sea}T312 ${sea}`} fill="none" stroke={INK} strokeWidth={hot === "plimsoll" ? 1.6 : 0.9} />
      <path d={`M8 ${sea + 8}Q60 ${sea + 5} 110 ${sea + 8}T210 ${sea + 8}T312 ${sea + 8}`} fill="none" stroke={INK} strokeWidth={0.5} strokeDasharray="4 3" />
      <text x="160" y="188" textAnchor="middle" fontSize="9" fontStyle="italic" fill={INK}>{`${b.symbol} · specimen`}</text>
    </svg>
    <figcaption>
      <ul className="hb-list" aria-label={`${b.symbol}: the signs on this specimen`}>
        {s.signs.map((g) => <li key={g.id}>
          <button type="button" className="hb-row" aria-pressed={hot === g.id} onClick={() => setHot(hot === g.id ? null : g.id)} onFocus={() => setHot(g.id)}>
            <span><b>{g.title}</b> <em>{g.reading}</em></span><span className="hb-sc">{g.observed ? g.source : "not observed"}</span>
          </button>
          {hot === g.id && <p className="hb-caption">{g.rule}</p>}
        </li>)}
      </ul>
      <button type="button" className="hb-textbtn" onClick={() => { store.updateLedger({ tab: "Legend", returning: false }); store.select(null, { fly: false }); store.set({ ledgerOpen: true, ledgerOrigin: false }); }}>Read every sign in the Legend</button>
    </figcaption>
  </figure>;
}
