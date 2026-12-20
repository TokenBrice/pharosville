import { useState } from "react";
import { RUNTIME_ACTIVE_IDS } from "@shared/lib/stablecoins/runtime-active-ids";
import { PHAROSVILLE_PANEL_ENDPOINT_REGISTRY, type PanelEndpointKey } from "@shared/lib/pharosville-panel-endpoints";
import type { Boat, HarbourModel } from "../../model/types";
import { sourceTruth } from "../source-state";
import { truthCopy } from "../truth-copy";
import { ReadingContent } from "./ReadingContent";

const SECTIONS: { endpoint: PanelEndpointKey; title: string }[] = [
  { endpoint: "depegEvents", title: "Depeg history" },
  { endpoint: "stablecoinReserves", title: "Backing" },
  { endpoint: "dexLiquidity", title: "Liquidity" },
];

function ReadingSection({ id, endpoint, title, supply, active }: typeof SECTIONS[number] & { id: string; supply: number | null; active: boolean }) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const reading = PHAROSVILLE_PANEL_ENDPOINT_REGISTRY[endpoint].label;
  return <details className="hb-sec" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="hb-sec-h hb-sc">{title}</summary>
    {open && (RUNTIME_ACTIVE_IDS.has(id)
      ? <ReadingContent key={attempt} id={id} endpoint={endpoint} reading={reading} supply={supply} active={active} retry={() => setAttempt((value) => value + 1)} />
      : <p className="hb-empty">{truthCopy({ kind: "reading", reading, truth: { state: "unavailable" } })}</p>)}
  </details>;
}

/** `boat`: the selected vessel, whose complete reported supply scales the liquidity ruler (never a hull-size stand-in). */
export function CoinReadings({ id, model, boat, mode = "stablecoin" }: { id: string; model: HarbourModel | null; boat?: Boat | null | undefined; mode?: "stablecoin" | "fund" }) {
  const sections = mode === "fund" ? SECTIONS.filter((s) => s.endpoint !== "depegEvents") : SECTIONS;
  const own = boat?.id === id ? boat : null;
  const pegCurrent = sourceTruth(model, "pegSummary").state === "current" && sourceTruth(model, "stablecoins").state === "current";
  const liveDepeg = !!(pegCurrent && own?.activeDepeg && own.pegDeviationBps != null && Number.isFinite(own.pegDeviationBps));
  return <>{sections.map((section) => <ReadingSection key={`${id}:${section.endpoint}`} id={id} supply={own && !own.partialSupply ? own.supply : null} active={liveDepeg} {...section} />)}</>;
}
