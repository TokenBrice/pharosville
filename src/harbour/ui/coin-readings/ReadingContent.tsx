import { useEffect, useState } from "react";
import { PHAROSVILLE_PANEL_ENDPOINT_REGISTRY, PANEL_RESERVES_MAX_AGE_SEC, type PanelEndpointKey } from "@shared/lib/pharosville-panel-endpoints";
import { FRESHNESS_RATIOS } from "@shared/lib/status-thresholds";
import { fetchPanelReading, type PanelReading } from "../../data/panel-fetch";
import { stamped } from "../bits";
import { useReadingNow } from "../source-state";
import { truthCopy, type ReadingName } from "../truth-copy";
import type { ReadingBody as ReadingBodyType } from "./ReadingBody";

/** One load per visit; a failed load is forgotten, so Try again fetches the chunk afresh. */
let body: Promise<typeof ReadingBodyType> | null = null;
const loadBody = () => (body ??= import("./ReadingBody").then((m) => m.ReadingBody, (error: unknown) => { body = null; throw error; }));

export function ReadingContent({ id, endpoint, reading, retry, supply = null, active = false }: { id: string; endpoint: PanelEndpointKey; reading: ReadingName; retry: () => void; supply?: number | null; active?: boolean }) {
  const [result, setResult] = useState<PanelReading<typeof endpoint> | null>(null);
  const [Body, setBody] = useState<typeof ReadingBodyType | null>(null);
  const now = useReadingNow();
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([fetchPanelReading(endpoint, id, controller.signal), loadBody()]).then(([value, view]) => {
      if (!controller.signal.aborted) { setBody(() => view); setResult(value); }
    }, () => {
      if (!controller.signal.aborted) setResult({ state: "unavailable", reason: "network", sourceUpdatedAtMs: null, data: null });
    });
    return () => controller.abort();
  }, [endpoint, id]);

  if (!result) return <p className="hb-caption" role="status">Waiting for {reading}.</p>;
  const maxAge = endpoint === "stablecoinReserves" ? PANEL_RESERVES_MAX_AGE_SEC
    : PHAROSVILLE_PANEL_ENDPOINT_REGISTRY[endpoint].metaMaxAgeSec * FRESHNESS_RATIOS.DEGRADED;
  // Age the visible observation without a timer-driven request.
  const state = result.state === "current" && result.sourceUpdatedAtMs != null && now - result.sourceUpdatedAtMs > maxAge * 1000 ? "stale" : result.state;
  const sentence = truthCopy({ kind: "reading", reading, truth: {
    state, sourceUpdatedAtMs: result.sourceUpdatedAtMs,
    reason: result.reason === "unverified-source" ? "unverified-source" : null,
  } });
  const failed = result.reason === "network" || result.reason === "http" || result.reason === "invalid-payload";
  return <>
    <p className="hb-caption" role="status">{stamped(sentence)}</p>
    {failed && <button type="button" className="hb-textbtn hb-control" onClick={retry}>Try again <span className="hb-sr">· {reading}</span></button>}
    {result.data && <>
      {state !== "current" && result.reason !== "no-observation" && <p className="hb-caption">{truthCopy({ kind: "retained-heading" })}</p>}
      {Body && <Body endpoint={endpoint} result={result} id={id} supply={supply} active={active && state === "current"} />}
    </>}
  </>;
}
