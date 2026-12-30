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
export const canonicalPlaceId = (id: string): string => Object.hasOwn(PLACE_ID_ALIASES, id) ? PLACE_ID_ALIASES[id] : id;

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
    const obsolete = aliased.subject?.kind === "place" && aliased.subject.id === "pigeonnier";
    return { subject: aliased.subject, chart, obsolete, invalid: !aliased.subject, alias: aliased.alias };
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

// ------------------------------------------------------------------ comparison folio (?cmp=) and restrike (?restrike=)

/** The comparison folio holds at most three subjects (stablecoins or chains). */
export const COMPARE_LIMIT = 3;
export type CompareKind = "ship" | "chain";
/** One `?cmp=` entry. `bare` marks an unprefixed id, read as a coin first and as a chain only when no coin answers. */
export interface CompareSubject { kind: CompareKind; id: string; bare?: boolean }
export interface CompareLink { subjects: CompareSubject[]; invalid: number; truncated: number }

const COMPARE_ID = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
/** One entry: `usdc-circle`, `coin.usdc-circle`, `ship.usdc-circle` or `chain.ethereum`. */
export function parseCompareEntry(raw: string): CompareSubject | null {
  const value = raw.trim().toLowerCase();
  if (!value || value.length > 128) return null;
  const m = /^(coin|ship|chain)\.(.+)$/.exec(value);
  const id = m ? m[2] : value;
  if (!COMPARE_ID.test(id)) return null;
  return m ? { kind: m[1] === "chain" ? "chain" : "ship", id } : { kind: "ship", id, bare: true };
}

/**
 * `?cmp=id1,id2,id3`: up to three distinct subjects, in the order given. Invalid entries are counted, never guessed;
 * entries past the third are counted as truncated. It never touches `sel` or the friendly aliases (`?coin=`, …).
 */
export function parseCompareSearch(search: string): CompareLink {
  const raw = new URLSearchParams(search).get("cmp");
  const out: CompareLink = { subjects: [], invalid: 0, truncated: 0 };
  if (raw == null) return out;
  const seen = new Set<string>();
  for (const [index, part] of raw.split(",").entries()) {
    if (!part.trim()) continue;
    // Bound parsing and deduplication, but report every uninspected non-empty entry.
    if (index >= 16) { out.truncated++; continue; }
    const entry = parseCompareEntry(part);
    if (!entry) { out.invalid++; continue; }
    const key = `${entry.bare ? "?" : entry.kind}.${entry.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (out.subjects.length >= COMPARE_LIMIT) { out.truncated++; continue; }
    out.subjects.push(entry);
  }
  return out;
}

/** The canonical `cmp` value: `ship.usdc-circle,chain.ethereum` (preserving bare IDs until resolved; null when empty). */
export function formatCompare(subjects: readonly CompareSubject[]): string | null {
  const parts = subjects.slice(0, COMPARE_LIMIT)
    .map((s) => {
      const token = s.bare ? s.id : `${s.kind}.${s.id}`;
      return COMPARE_ID.test(s.id) && parseCompareEntry(token) ? token : null;
    })
    .filter(Boolean);
  return parts.length ? parts.join(",") : null;
}

/** Rewrite only `cmp` in a search string, keeping every other parameter and its order. */
export function withCompareSearch(search: string, subjects: readonly CompareSubject[]): string {
  const query = new URLSearchParams(search), raw = formatCompare(subjects);
  if (raw) query.set("cmp", raw); else query.delete("cmp");
  const s = query.toString().replace(/%2C/gi, ",");
  return s ? `?${s}` : "";
}

/** The Press-Proof Lenses: full colour (nishiki-e), indigo blue print (aizuri-e) and the keyblock alone (sumi-zuri). */
export const PROOF_LENSES = ["nishiki-e", "aizuri-e", "sumi-zuri"] as const;
export type ProofLens = (typeof PROOF_LENSES)[number];

/** A restrike: the exact camera pose (world target, distance, pitch, yaw, field of view) a print was pulled from. */
export interface RestrikePose { target: [number, number, number]; distance: number; pitchDeg: number; yawDeg: number; fovDeg: number }
export interface Restrike { pose: RestrikePose; lens: ProofLens | null }
const RESTRIKE_LIMITS = { coord: 1e5, distance: [1, 1e5], pitch: [-89, 89], fov: [5, 120] } as const;
const fixed = (v: number, digits: number) => String(Number(v.toFixed(digits)));

/** `x,y,z,distance,pitch,yaw,fov` with fixed precision (null when any figure is not finite or out of range). */
export function formatRestrike(pose: RestrikePose): string | null {
  const values = [...pose.target, pose.distance, pose.pitchDeg, pose.yawDeg, pose.fovDeg];
  if (!values.every(Number.isFinite)) return null;
  const parsed = parseRestrikeValue([...pose.target.map((v) => fixed(v, 1)), fixed(pose.distance, 1), fixed(pose.pitchDeg, 2), fixed(((pose.yawDeg % 360) + 540) % 360 - 180, 2), fixed(pose.fovDeg, 1)].join(","));
  return parsed ? [...parsed.target, parsed.distance, parsed.pitchDeg, parsed.yawDeg, parsed.fovDeg].join(",") : null;
}

function parseRestrikeValue(raw: string): RestrikePose | null {
  if (raw.length > 120) return null;
  const parts = raw.split(",");
  if (parts.length !== 7 || parts.some((p) => !/^-?\d+(?:\.\d+)?$/.test(p.trim()))) return null;
  const [x, y, z, distance, pitchDeg, yawDeg, fovDeg] = parts.map(Number);
  const L = RESTRIKE_LIMITS;
  if ([x, y, z].some((v) => Math.abs(v) > L.coord) || distance < L.distance[0] || distance > L.distance[1]
    || pitchDeg < L.pitch[0] || pitchDeg > L.pitch[1] || Math.abs(yawDeg) > 180 || fovDeg < L.fov[0] || fovDeg > L.fov[1]) return null;
  return { target: [x, y, z], distance, pitchDeg, yawDeg, fovDeg };
}

/** Read `?restrike=` and `?lens=` (an invalid pose is ignored; an unknown lens is ignored on its own). */
export function parseRestrikeSearch(search: string): Restrike | null {
  const query = new URLSearchParams(search), raw = query.get("restrike");
  const pose = raw ? parseRestrikeValue(raw) : null;
  if (!pose) return null;
  const lens = query.get("lens");
  return { pose, lens: (PROOF_LENSES as readonly string[]).includes(lens ?? "") ? lens as ProofLens : null };
}

/** The Restrike URL: the canonical subject link plus the pose and proof lens, so another visitor can re-frame the plate. */
export function restrikeUrl(subject: Subject | null, pose: RestrikePose, lens: ProofLens | null = null): string {
  const base = new URL(canonicalSubjectUrl(subject)), raw = formatRestrike(pose);
  if (raw) base.searchParams.set("restrike", raw);
  if (raw && lens && lens !== "nishiki-e") base.searchParams.set("lens", lens);
  return base.toString().replace(/%2C/gi, ",");
}
