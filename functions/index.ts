import socialCardsAsset from "../shared/data/stablecoins/social-cards.json";
import { CHAIN_META, resolveChainId } from "../shared/lib/chains";
import { canonicalPlaceId, canonicalSubjectUrl, formatSubject, parseSubject, parseSubjectAlias, SUBJECT_ALIASES, type Subject, type SubjectAlias } from "../shared/lib/selection-link";
import { nightShell, pinnedHour, wantsNightPoster } from "./_poster";

type SocialIdentityTable = {
  core: Record<string, [string, string]>;
  funds: Record<string, [string, string]>;
  yard: Record<string, [string, string]>;
};
const SOCIAL_CARDS = socialCardsAsset as unknown as SocialIdentityTable;

/**
 * Per-selection social cards for the app shell at `/`.
 *
 * A link shared to one ship used to unfurl exactly like the homepage: every
 * OG/Twitter tag in `index.html` is static, so Slack, Discord and X all showed
 * "PharosVille — live Pharos stablecoin signals…" whether the sender meant the
 * harbour or meant USDC. This route rewrites the text tags for a recognised
 * `?sel=` so the preview names the thing that was actually shared.
 *
 * Deliberately text-only. `og:image` keeps pointing at the one static
 * `og-card.png` for every variant; per-coin card images are a separate and much
 * larger job.
 *
 * Route: `functions/index.ts` serves exactly `/`, and nothing else. The
 * canonical app URL is `https://pharosville.pharos.watch/`, deep links are that
 * same path plus params, and every other path (`/assets/*`, `/logos/*`, the
 * models and textures) stays on the plain static-asset path with no Function in
 * front of it. A `_middleware.ts` would have intercepted all of them to serve
 * one route's needs.
 */

interface PagesContext {
  next: (input?: Request) => Promise<Response>;
  /** Pages adds `cf` (request metadata from Cloudflare's edge); only its `timezone` is read, for the night key art. */
  request: Request & { cf?: { timezone?: unknown } };
}

/**
 * The slice of workerd's `HTMLRewriter` this route uses. Declared locally
 * because the repo does not depend on `@cloudflare/workers-types`, and one
 * route's two method calls are not worth adding it for.
 */
interface HtmlRewriterElement {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  setInnerContent(content: string, options?: { html?: boolean }): void;
}

interface HtmlRewriterInstance {
  on(selector: string, handlers: { element(element: HtmlRewriterElement): void }): HtmlRewriterInstance;
  transform(response: Response): Response;
}

declare const HTMLRewriter: new () => HtmlRewriterInstance;

export interface SocialCardCopy {
  description: string;
  title: string;
  url: string;
  subjectLine: string;
  /** P2-C the canonical `sel` a friendly alias resolved to (the welcome's Copy link hands this one on). */
  sel?: string;
}

/** Fixed identities only; keep in step with the client's PANEL_LANDMARKS (tested below). */
const PLACE_NAMES: Record<string, string> = {
  pharos: "The Pharos lighthouse", shoals: "The Shoals", "customs-house": "Customs House", "tide-board": "Customs House",
  "storm-mast": "Storm-signal Station", "wreck-cove": "Wreck Cove", "far-ports": "The Far Ports", registry: "The Registry",
  harbourmaster: "Harbourmaster’s Office", slipway: "The Shipyard", mint: "The Mint", burn: "The Burn",
  chartroom: "The Chart Room", keeperslog: "The Keeper’s Log", "the-roads": "The Red Passage",
  warehouse: "Bonded Warehouse", "reserve-anchorage": "Reserve Anchorage",
};

/**
 * Escapes text for an HTML text node.
 *
 * Used only on the `<title>` path, which writes with `html: true` and so does
 * its own escaping or none at all. Attribute values are NOT escaped here:
 * `setAttribute` escapes what it is given, and escaping first turns `fleet's`
 * into a literal `fleet&#39;s` in the unfurl. What keeps markup out of the page
 * is upstream of both — every value written is a literal in this file or a name
 * from the checked-in fleet registry, reached only through an id that matched
 * the shared codec and resolved to a known entity.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The edge resolves static identity only; live-only subjects keep the generic shell. */
export function socialCardForSelection(rawSelection: string | null): SocialCardCopy | null {
  const subject = parseSubject(rawSelection);
  if (!subject) return null;
  let name: string, title: string, description: string;
  if (subject.kind === "ship") {
    const isFund = Object.hasOwn(SOCIAL_CARDS.funds, subject.id);
    const pair = isFund ? SOCIAL_CARDS.funds[subject.id] : Object.hasOwn(SOCIAL_CARDS.core, subject.id) ? SOCIAL_CARDS.core[subject.id] : null;
    if (!pair) return null;
    const [symbol, fullName] = pair;
    name = symbol === fullName ? symbol : `${fullName} (${symbol})`;
    title = `${symbol} — ${fullName} in PharosVille`;
    description = isFund
      ? `Inspect ${name} in PharosVille's Reserve Anchorage: a tokenized fund anchored off the Bonded Warehouse, tracked separately from the core stablecoin fleet.`
      : `Watch ${name} in PharosVille: the water under its hull is peg risk, the harbour it docks in is its chain, and the lighthouse beam reads the fleet's stability.`;
  } else if (subject.kind === "place") {
    if (!Object.hasOwn(PLACE_NAMES, subject.id)) return null;
    name = PLACE_NAMES[subject.id];
    title = `${name} — PharosVille`;
    description = `Explore ${name} in PharosVille, where Pharos stablecoin signals are drawn as a working port.`;
  } else if (subject.kind === "chain") {
    if (!Object.hasOwn(CHAIN_META, subject.id)) return null;
    name = CHAIN_META[subject.id].name;
    title = `${name} — PharosVille`;
    description = `Explore ${name} in PharosVille: harbours show stablecoin supply by chain.`;
  } else if (subject.kind === "yard") {
    if (!Object.hasOwn(SOCIAL_CARDS.yard, subject.id)) return null;
    const [symbol, fullName] = SOCIAL_CARDS.yard[subject.id];
    name = symbol === fullName ? symbol : `${fullName} (${symbol})`;
    title = `${symbol} — ${fullName} in the PharosVille Shipyard`;
    description = `Explore the Shipyard record for ${name} in PharosVille.`;
  } else return null; // Wreck narratives stay in the deferred detail chunk.
  return { title, description, url: canonicalSubjectUrl(subject), subjectLine: `Shared subject: ${name}.` };
}

/** A ticker, a name or an id as a slug: lower case, runs of anything else as one hyphen. */
const slugOf = (raw: string): string => raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * P2-C a friendly share alias (`?coin=`, `?ship=`, `?chain=`, `?place=`) resolved to a static identity: a coin by its
 * fleet id or its ticker (one ship only: a ticker two ships share names neither), a chain by its key, name or slug
 * (shared/lib/chains), a place by its id, its alias or its name's slug. A present `sel` owns the intent (the shared
 * codec's rule), so no alias is read then. Only checked-in identities resolve; the raw value is never echoed.
 */
export function resolveAliasSubject(query: URLSearchParams): { alias: SubjectAlias; subject: Subject } | null {
  if (query.has("sel")) return null;
  const parsed = parseSubjectAlias(query);
  if (!parsed) return null;
  const { alias, raw, subject } = parsed;
  const value = subject?.id ?? raw.trim();
  if (!value || value.length > 128) return null;
  const slug = slugOf(value);
  const kind = SUBJECT_ALIASES[alias];
  if (kind === "ship") {
    if (subject && (Object.hasOwn(SOCIAL_CARDS.core, value) || Object.hasOwn(SOCIAL_CARDS.funds, value))) return { alias, subject };
    if (Object.hasOwn(SOCIAL_CARDS.core, slug) || Object.hasOwn(SOCIAL_CARDS.funds, slug)) return { alias, subject: { kind, id: slug } };
    const upper = value.toUpperCase();
    const hits = [...Object.entries(SOCIAL_CARDS.core), ...Object.entries(SOCIAL_CARDS.funds)].filter(([, [symbol]]) => symbol.toUpperCase() === upper);
    return hits.length === 1 ? { alias, subject: { kind, id: hits[0]![0] } } : null;
  }
  if (kind === "chain") {
    const id = resolveChainId(value) ?? resolveChainId(slug.replace(/-/g, " ")) ?? (Object.hasOwn(CHAIN_META, slug) ? slug : null);
    return id && Object.hasOwn(CHAIN_META, id) ? { alias, subject: { kind, id } } : null;
  }
  const direct = canonicalPlaceId(slug);
  if (Object.hasOwn(PLACE_NAMES, direct)) return { alias, subject: { kind: "place", id: direct } };
  const bare = slug.replace(/^the-/, "");
  const byName = Object.entries(PLACE_NAMES).find(([, name]) => { const n = slugOf(name); return n === slug || n.replace(/^the-/, "") === bare; });
  return byName ? { alias, subject: { kind: "place", id: byName[0] } } : null;
}

/**
 * P2-C the card for a resolved alias: the canonical subject's card, its welcome line naming the exact destination and
 * saying truthfully what the link does here (it opens on a screen of at least 720×600, either way round; this page
 * shows no readings).
 */
export function socialCardForAlias(query: URLSearchParams): SocialCardCopy | null {
  const resolved = resolveAliasSubject(query);
  const sel = resolved && formatSubject(resolved.subject);
  const card = sel ? socialCardForSelection(sel) : null;
  if (!card || !sel) return null;
  const name = card.subjectLine.replace(/^Shared subject: /, "").replace(/\.$/, "");
  return {
    ...card, sel,
    subjectLine: `Shared ${resolved!.alias} link: ${name}. It opens there on a screen of at least 720×600, either way round; this page shows no live readings.`,
  };
}

function isHtmlResponse(response: Response): boolean {
  return (response.headers.get("content-type") ?? "").toLowerCase().includes("text/html");
}

/**
 * Which tags carry the shared text. `og:image`, `og:image:alt` and the width
 * and height are all absent on purpose: the image does not change per
 * selection, so neither should anything describing it.
 */
function metaContentBySelector(card: SocialCardCopy): Record<string, string> {
  return {
    'meta[name="description"]': card.description,
    'meta[property="og:title"]': card.title,
    'meta[property="og:description"]': card.description,
    'meta[property="og:url"]': card.url,
    'meta[name="twitter:title"]': card.title,
    'meta[name="twitter:description"]': card.description,
  };
}

function rewriteSocialCard(response: Response, card: SocialCardCopy): Response {
  // `html: true` with already-escaped text rather than the escaping text mode,
  // so this path escapes exactly once. The attribute path below escapes exactly
  // once too, in `setAttribute` — hence the raw string there.
  let rewriter = new HTMLRewriter().on("title", {
    element(element) {
      element.setInnerContent(escapeHtml(card.title), { html: true });
    },
  });

  for (const [selector, content] of Object.entries(metaContentBySelector(card))) {
    rewriter = rewriter.on(selector, {
      element(element) {
        element.setAttribute("content", content);
      },
    });
  }

  // Template contents are inert until admission chooses the welcome; no runtime or data is needed.
  rewriter = rewriter.on("#pv-shared-subject", {
    element(element) {
      element.removeAttribute("hidden");
      // P2-C a resolved alias hands its canonical subject to the welcome's Copy link (a checked-in id, never the raw value)
      if (card.sel) element.setAttribute("data-pv-sel", card.sel);
      element.setInnerContent(escapeHtml(card.subjectLine), { html: true });
    },
  });
  return rewriter.transform(response);
}

/** Keep weak asset validators weak. A malformed asset tag cannot identify a variant. */
function variantEtag(etag: string | null, suffix: string): string | null {
  return etag && /^(?:W\/)?"[!#-~\x80-\xff]*"$/.test(etag) ? `${etag.slice(0, -1)}-${suffix}"` : null;
}

export function nightEtag(etag: string | null): string | null {
  return variantEtag(etag, "night");
}

/** Hash all checked-in copy, including the canonical URL and the alias-specific welcome line. */
async function cardEtag(etag: string | null, card: SocialCardCopy): Promise<string | null> {
  if (!etag) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(card)));
  const key = Array.from(new Uint8Array(digest, 0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return variantEtag(etag, `card-${key}`);
}

function ifNoneMatch(request: Request, etag: string | null): boolean {
  const condition = request.headers.get("if-none-match")?.trim();
  if (!condition) return false;
  if (condition === "*") return true;
  if (!etag) return false;
  // Weak comparison. A comma inside a quoted opaque tag belongs to the tag.
  const target = etag.replace(/^W\//, "");
  for (const match of condition.matchAll(/(?:^|,)[ \t]*(?:W\/)?("[!#-~\x80-\xff]*")[ \t]*(?=,|$)/g)) {
    if (match[1] === target) return true;
  }
  return false;
}

// A string response makes workerd synthesize Content-Length on GET alone. Stream the
// transformed shell so GET and HEAD both omit the obsolete asset length.
async function nightBody(response: Response): Promise<ReadableStream<Uint8Array>> {
  const html = nightShell(await response.text());
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(html));
      controller.close();
    },
  });
}

function withoutBody(response: Response, headers: Headers, notModified = false): Response {
  void response.body?.cancel().catch(() => {});
  return new Response(null, {
    headers,
    status: notModified ? 304 : response.status,
    statusText: notModified ? "Not Modified" : response.statusText,
  });
}

/**
 * Fetch the whole shell for either rewrite, even for HEAD. Only the final representation can
 * answer a conditional request. A plain day visit keeps the asset's streaming and range support.
 * The visitor's zone and clock are not request headers, so Vary alone cannot isolate unpinned HTML.
 */
export async function onRequest(context: PagesContext): Promise<Response> {
  const { request } = context;
  if (request.method !== "GET" && request.method !== "HEAD") return context.next();

  const search = new URL(request.url).searchParams;
  const night = wantsNightPoster({ timeZone: request.cf?.timezone, nowMs: Date.now(), search });
  const card = socialCardForSelection(search.get("sel")) ?? socialCardForAlias(search);
  const head = request.method === "HEAD";
  const scope = pinnedHour(search) === null ? "private" : "public";
  const cacheControl = `${scope}, max-age=0, must-revalidate`;
  if (!night && !card) {
    const response = await context.next();
    const personalize = scope === "private" && (response.status === 304 || (response.ok && isHtmlResponse(response)));
    if (!personalize && !head) return response;
    const headers = new Headers(response.headers);
    if (personalize) headers.set("cache-control", cacheControl);
    if (head) return withoutBody(response, headers);
    return new Response(response.body, { headers, status: response.status, statusText: response.statusText });
  }

  const asset = new Request(request.url, { headers: request.headers, method: "GET" });
  for (const name of ["if-none-match", "if-modified-since", "if-match", "if-unmodified-since", "if-range", "range"]) {
    asset.headers.delete(name);
  }
  const response = await context.next(asset);
  const headers = new Headers(response.headers);
  if (response.status !== 200 || !isHtmlResponse(response)) return head ? withoutBody(response, headers) : response;

  let etag = headers.get("etag");
  if (card) etag = await cardEtag(etag, card);
  if (night) etag = nightEtag(etag);
  if (etag) headers.set("etag", etag); else headers.delete("etag");
  headers.delete("content-length");
  headers.delete("last-modified");
  headers.delete("accept-ranges");
  headers.set("cache-control", cacheControl);

  const notModified = ifNoneMatch(request, etag);
  if (head || notModified) return withoutBody(response, headers, notModified);

  const body = night ? await nightBody(response) : response.body;
  const shell = new Response(body, { headers, status: response.status, statusText: response.statusText });
  return card ? rewriteSocialCard(shell, card) : shell;
}
