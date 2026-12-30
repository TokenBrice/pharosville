import { validObservationDate } from "@shared/lib/dated-observations";
import { useId } from "react";
import { useReadingNow } from "../source-state";
import type { PanelPayload } from "@shared/types/pharosville-panels";

function EventTime({ seconds }: { seconds: number }) {
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return <>(date unavailable)</>;
  const iso = date.toISOString();
  return <time dateTime={iso}>{iso.replace("T", " ").replace(/\.\d{3}Z$/, " UTC")}</time>;
}

function duration(start: number, end: number) {
  const seconds = end - start;
  if (seconds < 0) return "Recorded duration unavailable.";
  if (seconds < 60) return `Recorded duration: ${seconds} s.`;
  const days = Math.floor(seconds / 86400), hours = Math.floor(seconds % 86400 / 3600), minutes = Math.floor(seconds % 3600 / 60);
  const parts = [days && `${days} d`, hours && `${hours} h`, minutes && `${minutes} min`].filter(Boolean);
  return `Recorded duration: ${parts.join(" ")}.`;
}

type DepegEvent = PanelPayload<"depegEvents">["events"][number];

/**
 * Severity by duration, engraved: the peg as a rule, each event a bar along time whose depth is √ of its peak (above or
 * below the rule as recorded), solid when live and hatched when backfilled. Only an unended event on a coin off peg now
 * keeps an open One Scarlet end; an unended event without that confirmation ends in a dashed ink tick.
 */
function SeverityStrip({ events, active }: { events: DepegEvent[]; active: boolean }) {
  const uid = useId();
  const now = useReadingNow() / 1000;
  const end = (e: DepegEvent) => e.endedAt ?? Math.max(e.startedAt, now);
  const t0 = Math.min(...events.map((e) => e.startedAt)), t1 = Math.max(t0 + 1, ...events.map(end));
  const x = (t: number) => 4 + (t - t0) / (t1 - t0) * 292;
  const depth = Math.sqrt(Math.max(1, ...events.map((e) => Math.abs(e.peakDeviationBps))));
  const latestOpen = events.findIndex((e) => e.endedAt == null);
  return <svg viewBox="0 0 300 40" style={{ display: "block", width: "100%" }} role="img" aria-label={`Depeg severity by duration: ${events.length} recorded events, bar depth the square root of peak deviation. Details in the list that follows.`}>
    <defs><pattern id={uid} width="4" height="4" patternUnits="userSpaceOnUse"><path d="M0 4L4 0" stroke="currentColor" strokeWidth="0.6" /></pattern></defs>
    <path d="M0 20H300" stroke="currentColor" strokeWidth="0.6" />
    {events.map((e, i) => {
      const h = Math.max(1, Math.sqrt(Math.abs(e.peakDeviationBps)) / depth * 17), a = x(e.startedAt), w = Math.max(1.5, x(end(e)) - a), top = e.direction === "above" ? 20 - h : 20;
      const openScarlet = active && i === latestOpen;
      return <g key={i}>
        <rect x={a} y={top} width={w} height={h} fill={e.source === "live" ? "currentColor" : `url(#${uid})`} stroke="currentColor" strokeWidth="0.4"><title>{`${Math.abs(e.peakDeviationBps)} bps ${e.direction} peg, ${e.source === "live" ? "live" : "backfill"} record`}</title></rect>
        {e.endedAt == null && (openScarlet
          ? <path className="hb-down" d={`M${a + w} ${top - 2}l4 ${h / 2 + 2}l-4 ${h / 2 + 2}`} fill="none" stroke="currentColor" strokeWidth="1.2" />
          : <path d={`M${a + w} ${top}v${h}`} stroke="currentColor" strokeWidth="0.8" strokeDasharray="1.5 1.5" />)}
      </g>;
    })}
  </svg>;
}

export function DepegHistory({ data, active = false }: { data: PanelPayload<"depegEvents">; active?: boolean }) {
  const events = [...data.events].sort((a, b) => b.startedAt - a.startedAt).slice(0, 30);
  const plottable = events.filter((e) => validObservationDate(e.startedAt) && (e.endedAt == null || validObservationDate(e.endedAt)));
  return <>
    {plottable.length > 0 && <SeverityStrip events={plottable} active={active} />}
    {events.length ? <ol className="hb-list hb-events" aria-label="Depeg events, newest first">
      {events.map((event, index) => <li key={index}>
        <p>Started <EventTime seconds={event.startedAt} />.</p>
        <p>{event.endedAt == null ? "Ongoing recorded event" : <>Ended <EventTime seconds={event.endedAt} />. {duration(event.startedAt, event.endedAt)}</>}</p>
        <p>Peak deviation: {Math.abs(event.peakDeviationBps)} bps {event.direction} peg. {event.source === "live" ? "Live record." : "Backfill record."}</p>
      </li>)}
    </ol> : <p className="hb-empty">No recorded events were returned. An empty history does not imply safety.</p>}
    {data.total > events.length && <p className="hb-caption">Showing {events.length} of {data.total} recorded events.</p>}
    <p className="hb-caption">Methodology: {data.methodology?.version ?? "Version unavailable."}</p>
  </>;
}
