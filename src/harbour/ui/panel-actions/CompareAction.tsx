import type { CompareSubject } from "@shared/lib/selection-link";
import { resolveChainId } from "@shared/lib/chains";
import { isTokenizedFund } from "../../model/types";
import { useUISlice } from "../hooks";

/** Subjects waiting for the lazy Comparison Folio (its tray drains them as it mounts, then on every signal). */
export const compareQueue: CompareSubject[] = [];
export const COMPARE_EVENT = "pharosville:compare";

/** Compare: hold this coin or chain in the lazy Comparison Folio (up to three; mirrored into `?cmp=`). */
export function CompareAction() {
  const selected = useUISlice((s) => s.selected), model = useUISlice((s) => s.model);
  const boat = selected?.kind === "boat" ? model?.boats.find((b) => b.id === selected.id) : null;
  if (!selected || !(selected.kind === "harbour" || (boat && !isTokenizedFund(boat)))) return null;
  const subject: CompareSubject = { kind: selected.kind === "boat" ? "ship" : "chain", id: selected.kind === "boat" ? selected.id : resolveChainId(selected.id) ?? selected.id.toLowerCase() };
  return <button type="button" className="hb-textbtn" onClick={() => { compareQueue.push(subject); dispatchEvent(new Event(COMPARE_EVENT)); }}>Compare</button>;
}
