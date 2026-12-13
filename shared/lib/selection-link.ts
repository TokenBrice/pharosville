/** Identity only: membership belongs to the model/registry at the point of resolution. */
export type SubjectKind = "ship" | "chain" | "yard" | "wreck" | "place";
export interface Subject { kind: SubjectKind; id: string }
/** `alias` names the friendly query key (`coin`, `ship`, `chain`, `place`) the subject came from, when it did. */
export interface SubjectLink { subject: Subject | null; chart: boolean; obsolete: boolean; invalid: boolean; alias?: SubjectAlias }

/**
 * Friendly share-link aliases, in precedence order: `?coin=usdc-circle`, `?ship=…`, `?chain=ethereum`, `?place=pharos`.
 * They are read only when the query has no canonical `sel`, and canonicalised once to `?sel=<kind>.<id>`.
 */
export const SUBJECT_ALIASES = { coin: "ship", ship: "ship", chain: "chain", place: "place" } as const satisfies Record<string, SubjectKind>;
export type SubjectAlias = keyof typeof SUBJECT_ALIASES;
const ALIAS_KEYS = Object.keys(SUBJECT_ALIASES) as SubjectAlias[];

const KINDS = { ship: "boat", chain: "harbour", yard: "yard", wreck: "wreck", place: "landmark" } as const;
export type SubjectPick = { kind: typeof KINDS[SubjectKind]; id: string };

/**
 * Place ids that name the same place as another, canonical one. The v3 Red Passage is laid out as landmark / sea zone
 * "passage" (kind "roads") but opens, links and is written as "the-roads": a click on its water or its anchor, and a
 * `?place=passage` link, all land on the one openable subject.
 */
export const PLACE_ID_ALIASES: Readonly<Record<string, string>> = { passage: "the-roads" };
export const canonicalPlaceId = (id: string): string => PLACE_ID_ALIASES[id] ?? id;

export function parseSubject(raw: string | null): Subject | null {
  if (raw === "lighthouse") return { kind: "place", id: "pharos" };
  if (!raw || raw.length > 128) return null;
  const m = /^(ship|chain|yard|wreck|place)\.([a-z0-9]+(?:[._-][a-z0-9]+)*)$/.exec(raw);
  if (!m) return null;
  const kind = m[1] as SubjectKind;
  return { kind, id: kind === "place" ? canonicalPlaceId(m[2]) : m[2] };
}

export function formatSubject(subject: Subject): string | null {
  const parsed = parseSubject(`${subject.kind}.${subject.id}`);
  return parsed ? `${parsed.kind}.${parsed.id}` : null;
}

/** The first friendly alias present in a query, read as a subject (null subject when its value is not a valid id). */
export function parseSubjectAlias(query: URLSearchParams): { alias: SubjectAlias; raw: string; subject: Subject | null } | null {
  for (const alias of ALIAS_KEYS) {
    const raw = query.get(alias);
    if (raw === null) continue;
    const kind = SUBJECT_ALIASES[alias], value = raw.trim().toLowerCase();
    // tolerate a pasted canonical value (`?ship=ship.usdc-circle`) and the legacy lighthouse name
    const id = value.startsWith(`${kind}.`) ? value.slice(kind.length + 1) : value;
    const subject = kind === "place" && id === "lighthouse" ? parseSubject("lighthouse") : parseSubject(`${kind}.${id}`);
    return { alias, raw, subject };
  }
  return null;
}

/**
 * A present query sel (even an empty/invalid one) owns the intent over a friendly alias, and both over a legacy
 * fragment.
 */
export function parseSubjectUrl(url: { search: string; hash: string }): SubjectLink {
  const query = new URLSearchParams(url.search), hash = new URLSearchParams(url.hash.replace(/^#/, ""));
  const aliased = query.has("sel") ? null : parseSubjectAlias(query);
  if (aliased) {
    const chart = (query.has("chart") ? query : hash).get("chart") === "1";
    return { subject: aliased.subject, chart, obsolete: aliased.subject === null && /pigeonnier$/.test(aliased.raw), invalid: !aliased.subject, alias: aliased.alias };
  }
  const params = query.has("sel") ? query : hash;
  const raw = params.get("sel"), subject = parseSubject(raw);
  return { subject, chart: (query.has("chart") ? query : params).get("chart") === "1", obsolete: raw === "pigeonnier" || raw === "place.pigeonnier", invalid: raw !== null && !subject };
}

export function canonicalSubjectUrl(subject: Subject | null, chart = false): string {
  const query = new URLSearchParams(), raw = subject && formatSubject(subject);
  if (raw) query.set("sel", raw);
  if (chart) query.set("chart", "1");
  return `https://pharosville.pharos.watch/${query.size ? `?${query}` : ""}`;
}

/**
 * Canonicalise a friendly alias once: `?coin=usdc-circle&t=6` -> `?t=6&sel=ship.usdc-circle`. Every alias key is
 * dropped, unrelated params (and their order) are kept, and the result is null when there is nothing to rewrite
 * (a canonical sel is already present, no alias is present, or the alias does not name a valid subject, which is left
 * in the address for the user to see).
 */
export function canonicalizeSubjectSearch(search: string): string | null {
  const query = new URLSearchParams(search);
  if (query.has("sel")) return null;
  const aliased = parseSubjectAlias(query), raw = aliased?.subject && formatSubject(aliased.subject);
  if (!raw) return null;
  for (const alias of ALIAS_KEYS) query.delete(alias);
  query.set("sel", raw);
  return `?${query}`;
}

export function subjectToPick(subject: Subject): SubjectPick {
  return { kind: KINDS[subject.kind], id: subject.kind === "place" ? canonicalPlaceId(subject.id) : subject.id };
}
export function pickToSubject(hit: SubjectPick): Subject {
  const kind = hit.kind === "boat" ? "ship" : hit.kind === "harbour" ? "chain" : hit.kind === "landmark" ? "place" : hit.kind;
  return { kind, id: kind === "place" ? canonicalPlaceId(hit.id) : hit.id };
}
