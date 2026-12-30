import { canonicalSubjectUrl, parseSubject, parseSubjectAlias, parseSubjectUrl } from "../shared/lib/selection-link";
import { MIN_LONG_SIDE_PX, MIN_SHORT_SIDE_PX } from "./systems/viewport-gate";

/** The edge resolved aliases for the original document URL only. */
let initialDocumentSearch: string | undefined;
function edgeSubject(element: Element | null, search: string): string | null {
  if (!element?.hasAttribute("data-pv-sel")) return null;
  if (initialDocumentSearch == null) {
    const navigation = performance.getEntriesByType?.("navigation")[0];
    initialDocumentSearch = navigation ? new URL(navigation.name).search : location.search;
  }
  return search === initialDocumentSearch ? element.getAttribute("data-pv-sel") : null;
}

/**
 * The welcome's own script, loaded by main.tsx only below the gate (never with the world): "Copy harbour link"
 * (S08-I2, D18's allowlist; no native Share, U14; no QR, S5) and the live window gauge (O8-I5). Plain DOM, no data.
 */
export const CANONICAL_ORIGIN = "https://pharosville.pharos.watch/";
/** The link the welcome hands to a larger screen: the canonical origin plus a valid subject only (D18's codec). */
export function harbourLink(search: string, hash: string, resolved?: string | null): string {
  // P2-C the edge's alias resolution (functions/index.ts data-pv-sel: a checked-in id) wins over the raw alias
  const link = parseSubjectUrl({ search, hash });
  const edge = resolved && link.alias ? parseSubject(resolved) : null;
  if (edge) return canonicalSubjectUrl(edge);
  return canonicalSubjectUrl(link.subject);
}

/**
 * P2-C the welcome's line for a friendly alias the edge did not name (a local preview, or an unknown ticker): what was
 * shared, as typed (letters, digits, spaces, dots and hyphens only, at most 40), and the truth: the harbour will look
 * for it on a larger screen, and this page shows no readings. Null without an alias, or when the edge already named it.
 */
export function aliasNote(search: string): string | null {
  const query = new URLSearchParams(search);
  if (query.has("sel")) return null;
  const alias = parseSubjectAlias(query);
  if (!alias) return null;
  const shown = alias.raw.replace(/[^\p{L}\p{N} .-]/gu, "").trim().slice(0, 40);
  if (!shown) return null;
  return `Shared ${alias.alias} link: “${shown}”. The harbour looks for it on a screen of at least 720×600, either way round; this page shows no live readings.`;
}

const SIDES = [["Long side", MIN_LONG_SIDE_PX], ["Short side", MIN_SHORT_SIDE_PX]] as const;

/** This window against the 720×600 the harbour needs, side by side and sorted, so rotating never reads as room. */
function drawGauge(gauge: HTMLElement): void {
  const sides = [Math.max(innerWidth, innerHeight), Math.min(innerWidth, innerHeight)];
  gauge.replaceChildren(...SIDES.map(([label, need], i) => {
    const row = document.createElement("p"), bar = document.createElement("span"), fill = document.createElement("span");
    row.className = "pharosville-gauge__side";
    row.dataset.met = String(sides[i] >= need);
    bar.className = "pharosville-gauge__bar";
    fill.style.setProperty("--pv-fill", String(Math.min(1, sides[i] / need)));
    bar.append(fill);
    row.append(`${label} `, bar, ` ${sides[i]} of ${need} px`);
    return row;
  }));
}

/** Wire the welcome page; returns the teardown main.tsx runs at admission. */
export function startWelcome(page: HTMLElement): () => void {
  const copy = page.querySelector<HTMLButtonElement>("[data-pv-copy]");
  const status = page.querySelector<HTMLElement>("[data-pv-copy-status]");
  const gauge = page.querySelector<HTMLElement>("[data-pv-gauge]");
  const subject = page.querySelector<HTMLElement>("#pv-shared-subject");
  const initialSearch = location.search;
  const resolved = edgeSubject(subject, initialSearch);
  const original = subject?.hidden ? null : subject?.textContent;
  let disposed = false, copySeq = 0;
  const refresh = () => {
    copySeq++;
    status?.replaceChildren();
    if (!subject) return;
    const line = location.search === initialSearch && resolved ? original : aliasNote(location.search);
    subject.textContent = line ?? "";
    subject.hidden = !line;
  };
  refresh();
  addEventListener("popstate", refresh);
  const redraw = () => { if (gauge) drawGauge(gauge); };
  const onCopy = () => {
    const seq = ++copySeq;
    const active = () => !disposed && seq === copySeq;
    const url = harbourLink(location.search, location.hash, location.search === initialSearch ? resolved : null);
    const fallback = () => {
      if (!status || !active()) return;
      const label = document.createElement("label"), field = document.createElement("input");
      field.readOnly = true;
      field.value = url;
      label.append("Copy this link: ", field);
      status.replaceChildren(label);
      field.focus();
      field.select();
    };
    if (!navigator.clipboard?.writeText) { fallback(); return; }
    try {
      navigator.clipboard.writeText(url).then(() => { if (status && active()) status.textContent = "Link copied. Opens latest readings."; }, fallback);
    } catch { fallback(); }
  };
  copy?.addEventListener("click", onCopy);
  if (copy) copy.hidden = false;
  if (gauge) gauge.hidden = false;
  redraw();
  addEventListener("resize", redraw);
  return () => {
    disposed = true;
    removeEventListener("popstate", refresh);
    removeEventListener("resize", redraw);
    copy?.removeEventListener("click", onCopy);
  };
}
