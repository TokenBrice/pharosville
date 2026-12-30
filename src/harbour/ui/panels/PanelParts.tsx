import type { ReactNode } from "react";
import type { HarbourModel } from "../../model/types";
import { useStore } from "../hooks";
import { PharosSeal } from "../PharosSeal";

export type PanelProps = { model: HarbourModel | null; titleRef: React.RefObject<HTMLHeadingElement | null> };

interface HeadProps { kicker: string; title: string; sub?: ReactNode; where?: string; logo?: ReactNode; actions?: ReactNode; titleRef: React.RefObject<HTMLHeadingElement | null> }
/**
 * The top folio plate (above the fold): an engraved double neatline with kento registration corners (harbour-ui.css
 * `.hb-panel-head`), the indigo seal at the kicker, the subject's crest, a monumental title and, promoted out of any
 * disclosure, the subject's spatial actions (Follow her, Show voyage, Prev / Next; Next port, View fleet).
 */
export function Head({ kicker, title, sub, where, logo, actions, titleRef }: HeadProps) {
  return (
    <header className="hb-panel-head">
      <span className="hb-kicker hb-sc"><PharosSeal className="hb-folio-seal" />{kicker}</span>
      <div className="hb-title-row">
        {logo}
        <div>
          <h2 id="hb-panel-title" className="hb-title" data-long={title.length > 10 ? (title.length > 13 ? "2" : "1") : undefined} tabIndex={-1} ref={titleRef}>{title}</h2>
          {(sub || where) && <div className="hb-sub">{sub}{sub && where && " · "}{where && <em>{where}</em>}</div>}
        </div>
      </div>
      {actions && <div className="hb-folio-actions" role="group" aria-label={`${title}: actions`}>{actions}</div>}
    </header>
  );
}

export function Scenery({ children }: { children: ReactNode }) {
  return <details className="hb-scenery hb-sec"><summary>How this appears in the harbour</summary>{children}</details>;
}

export function Sec({ title, children }: { title: string; children: ReactNode }) {
  return <section className="hb-sec"><h3 className="hb-sec-h hb-sc">{title}</h3>{children}</section>;
}

export function PlaceLink({ id, label, note, top = 10 }: { id: string; label: string; note: string; top?: number }) {
  const store = useStore();
  return <ul className="hb-list hb-stops" style={{ marginTop: top }}><li><button type="button" className="hb-row" onClick={() => store.select({ kind: "landmark", id })}><span><b>{label}</b><em>{note}</em></span><span className="hb-num" aria-hidden="true">→</span></button></li></ul>;
}

export function OutLink({ href, children, sr = "opens in a new tab" }: { href: string; children: ReactNode; sr?: string }) {
  return <a className="hb-out" href={href} target="_blank" rel="noopener noreferrer">{children}<span aria-hidden="true"> ↗</span><span className="hb-sr"> ({sr})</span></a>;
}
