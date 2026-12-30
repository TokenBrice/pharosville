import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import listingPolicy from "../shared/data/stablecoins/listing-policy.json";
import socialCards from "../shared/data/stablecoins/social-cards.json";
import { CHAIN_META } from "../shared/lib/chains";
import { canonicalSubjectUrl, parseSubjectUrl, subjectToPick } from "../shared/lib/selection-link";
import { PANEL_LANDMARKS } from "../src/harbour/ui/facts";
import { escapeHtml, onRequest, resolveAliasSubject, socialCardForAlias, socialCardForSelection } from "./index";

const SHELL_HTML = readFileSync(fileURLToPath(new URL("../index.html", import.meta.url)), "utf8");

/**
 * Stand-in for the workerd `HTMLRewriter`.
 *
 * It is not an HTML parser and does not try to be one: it matches the handful
 * of `<title>` and `<meta>` selectors this route registers and applies the
 * handlers to them. That is enough to check which tags the route touches, what
 * it writes into them, and that it leaves everything else alone — the parts
 * this repo owns. Workerd owns the parsing.
 */
class FakeHtmlRewriter {
  readonly handlers: { handler: { element(element: FakeElement): void }; selector: string }[] = [];

  on(selector: string, handler: { element(element: FakeElement): void }): this {
    this.handlers.push({ handler, selector });
    return this;
  }

  transform(response: Response): Response {
    const rewrite = async (): Promise<string> => {
      let html = await response.text();
      for (const { handler, selector } of this.handlers) {
        html = applySelector(html, selector, handler);
      }
      return html;
    };
    return new Response(
      new ReadableStream({
        async start(controller) {
          controller.enqueue(new TextEncoder().encode(await rewrite()));
          controller.close();
        },
      }),
      { headers: response.headers, status: response.status, statusText: response.statusText },
    );
  }
}

interface FakeElement {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  setInnerContent(content: string, options?: { html?: boolean }): void;
}

function applySelector(
  html: string,
  selector: string,
  handler: { element(element: FakeElement): void },
): string {
  if (selector === "title") {
    return html.replace(/<title>([\s\S]*?)<\/title>/, (_match, inner: string) => {
      let content = inner;
      handler.element(makeElement(new Map(), (next) => { content = next; }));
      return `<title>${content}</title>`;
    });
  }
  if (selector === "#pv-shared-subject") {
    return html.replace(/<p\b([^>]*id="pv-shared-subject"[^>]*)>([\s\S]*?)<\/p>/, (_match, attrs: string, inner: string) => {
      const attributes = parseAttributes(`<p ${attrs}>`);
      if (/\bhidden\b/.test(attrs)) attributes.set("hidden", "");
      let content = inner;
      handler.element(makeElement(attributes, (next) => { content = next; }));
      return `<p ${[...attributes].map(([name, value]) => `${name}="${value}"`).join(" ")}>${content}</p>`;
    });
  }

  const attributeMatch = /^meta\[(name|property)="([^"]+)"\]$/.exec(selector);
  if (!attributeMatch) throw new Error(`unsupported selector: ${selector}`);
  const [, keyName, keyValue] = attributeMatch;

  return html.replace(/<meta\b[^>]*>/g, (tag) => {
    const attributes = parseAttributes(tag);
    if (attributes.get(keyName!) !== keyValue) return tag;
    handler.element(makeElement(attributes, () => {
      throw new Error("setInnerContent on a meta tag");
    }));
    const serialized = [...attributes].map(([name, value]) => `${name}="${value}"`).join(" ");
    return `<meta ${serialized} />`;
  });
}

function parseAttributes(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const match of tag.matchAll(/([a-zA-Z:-]+)="([^"]*)"/g)) {
    attributes.set(match[1]!, match[2]!);
  }
  return attributes;
}

/**
 * lol-html escapes what it writes, and the route is built around that: it hands
 * `setAttribute` raw text and `setInnerContent` pre-escaped text under
 * `html: true`. A stub that stored either verbatim would agree with a route that
 * escaped twice, so it models both escaping rules.
 */
function escapeAttributeValue(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function escapeTextContent(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function makeElement(attributes: Map<string, string>, setContent: (value: string) => void): FakeElement {
  return {
    getAttribute: (name) => attributes.get(name) ?? null,
    setAttribute: (name, value) => { attributes.set(name, escapeAttributeValue(value)); },
    removeAttribute: (name) => { attributes.delete(name); },
    setInnerContent: (content, options) => {
      setContent(options?.html ? content : escapeTextContent(content));
    },
  };
}

function makeContext(url: string, init?: { html?: string; method?: string; status?: number }) {
  const assetResponse = new Response(init?.html ?? SHELL_HTML, {
    headers: {
      "cache-control": "public, max-age=0, must-revalidate",
      "content-type": "text/html; charset=utf-8",
      "x-frame-options": "DENY",
    },
    status: init?.status ?? 200,
  });
  return {
    assetResponse,
    context: {
      next: async () => assetResponse,
      request: new Request(url, { method: init?.method ?? "GET" }),
    },
  };
}

function metaContent(html: string, selector: string): string | null {
  const attributeMatch = /^meta\[(name|property)="([^"]+)"\]$/.exec(selector)!;
  for (const tag of html.matchAll(/<meta\b[^>]*>/g)) {
    const attributes = parseAttributes(tag[0]);
    if (attributes.get(attributeMatch[1]!) === attributeMatch[2]) return attributes.get("content") ?? null;
  }
  return null;
}

function titleText(html: string): string | null {
  return /<title>([\s\S]*?)<\/title>/.exec(html)?.[1] ?? null;
}

const CORE_SHIPS = Object.entries(socialCards.core as Record<string, readonly string[]>).map(([id, [symbol, name]]) => ({ id, symbol: symbol!, name: name! }));
const FUND_SHIPS = Object.entries(socialCards.funds as Record<string, readonly string[]>).map(([id, [symbol, name]]) => ({ id, symbol: symbol!, name: name! }));
const A_KNOWN_SHIP = CORE_SHIPS.find((c) => c.id === "usdt-tether") ?? CORE_SHIPS[0]!;

describe("PharosVille social card route", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("socialCardForSelection", () => {
    it("builds a card naming the ship and its permalink", () => {
      const card = socialCardForSelection(`ship.${A_KNOWN_SHIP.id}`);
      expect(card).not.toBeNull();
      expect(card!.title).toContain(A_KNOWN_SHIP.symbol);
      expect(card!.title).toContain(A_KNOWN_SHIP.name);
      expect(card!.description).toContain("peg risk");
      expect(card!.url).toBe(`https://pharosville.pharos.watch/?sel=ship.${A_KNOWN_SHIP.id}`);
    });

    // Fleet ids are `usdc-circle`, not `usdc`. The runbook's verification curl
    // names this one, so it has to keep resolving for that command to mean
    // anything.
    it("resolves the hyphenated registry id form the runbook documents", () => {
      const card = socialCardForSelection("ship.usdc-circle");
      expect(card?.title).toBe("USDC — USD Coin in PharosVille");
    });

    it("builds cards for the fixed landmarks", () => {
      expect(socialCardForSelection("lighthouse")?.title).toContain("lighthouse");
      expect(socialCardForSelection("pigeonnier")).toBeNull();
      expect(socialCardForSelection("lighthouse")?.url).toContain("sel=place.pharos");
      expect(socialCardForSelection("place.the-roads")?.title).toContain("The Red Passage");
      expect(socialCardForSelection("place.tide-gauge")).toBeNull();
    });

    it("round trips every static place, chain and synced yard identity to the client", () => {
      const yard = Object.keys(socialCards.yard).map((id) => `yard.${id}`);
      expect(yard.length).toBeGreaterThanOrEqual(40);
      for (const raw of [...PANEL_LANDMARKS].map((id) => `place.${id}`).concat(Object.keys(CHAIN_META).map((id) => `chain.${id}`), yard, [`ship.${A_KNOWN_SHIP.id}`, "lighthouse"])) {
        const card = socialCardForSelection(raw);
        expect(card, raw).not.toBeNull();
        const link = parseSubjectUrl(new URL(card!.url));
        expect(canonicalSubjectUrl(link.subject)).toBe(card!.url);
        expect(subjectToPick(link.subject!).id).not.toBe("");
        expect(card!.subjectLine).toMatch(/^Shared subject: .+\.$/);
      }
    });

    it("describes all synced tokenized funds in Reserve Anchorage and suppresses off-water Policy 2.0 classes", () => {
      expect(listingPolicy.fundIds.length).toBeGreaterThanOrEqual(10);
      for (const fid of listingPolicy.fundIds) {
        const card = socialCardForSelection(`ship.${fid}`);
        expect(card, fid).not.toBeNull();
        expect(card!.description, fid).toContain("Reserve Anchorage");
        expect(card!.description, fid).toContain("tokenized fund");
        expect(card!.description, fid).not.toContain("peg risk");
      }
      for (const id of [...listingPolicy.variantIds, ...listingPolicy.reviewHoldIds, ...listingPolicy.excludedIds, ...listingPolicy.frozenIds]) {
        expect(socialCardForSelection(`ship.${id}`), id).toBeNull();
      }
      for (const id of listingPolicy.excludedIds) {
        expect(socialCardForSelection(`yard.${id}`), `yard.${id}`).toBeNull();
      }
    });

    it("keeps wrecks and live-only yards generic without losing their client URL contract", () => {
      for (const kind of ["wreck", "yard"] as const) {
        const url = canonicalSubjectUrl({ kind, id: "live-only" });
        expect(subjectToPick(parseSubjectUrl(new URL(url)).subject!)).toEqual({ kind, id: "live-only" });
        expect(socialCardForSelection(`${kind}.live-only`)).toBeNull();
      }
    });

    it("names every active core and fund ship without ever repeating a symbol twice", () => {
      const all = [...CORE_SHIPS, ...FUND_SHIPS];
      const sameNameAndSymbol = all.find((coin) => coin.name === coin.symbol);
      if (sameNameAndSymbol) {
        const card = socialCardForSelection(`ship.${sameNameAndSymbol.id}`)!;
        expect(card.description).not.toContain(`${sameNameAndSymbol.symbol} (${sameNameAndSymbol.symbol})`);
      }
      for (const coin of all) {
        expect(socialCardForSelection(`ship.${coin.id}`), coin.id).not.toBeNull();
      }
    });

    it("falls through for a missing, unknown or unresolvable selection", () => {
      expect(socialCardForSelection(null)).toBeNull();
      expect(socialCardForSelection("")).toBeNull();
      expect(socialCardForSelection("ship.not-a-real-coin")).toBeNull();
      // Chain docks are well-shaped but have no fixed id set to check against.
      expect(socialCardForSelection("dock.ethereum")).toBeNull();
      expect(socialCardForSelection("area.dews.crisis")).toBeNull();
    });

    it("rejects every markup-shaped or otherwise malformed selection", () => {
      const malformed = [
        '"><script>alert(1)</script>',
        `ship.${A_KNOWN_SHIP.id}"><script>alert(1)</script>`,
        `ship.${A_KNOWN_SHIP.id}" data-x="`,
        "<img src=x onerror=alert(1)>",
        "javascript:alert(1)",
        "//evil.example.com",
        "ship.usdc&amp;",
        "SHIP.USDC",
        "ship usdc",
        "ship.usdc\n",
        "../../etc/passwd",
        `ship.${"a".repeat(200)}`,
      ];
      for (const selection of malformed) {
        expect(socialCardForSelection(selection), selection).toBeNull();
      }
    });
  });

  describe("escapeHtml", () => {
    it("neutralises every character that could break out of a tag", () => {
      expect(escapeHtml(`<script>"&'`)).toBe("&lt;script&gt;&quot;&amp;&#39;");
    });
  });

  describe("onRequest", () => {
    it("rewrites the text tags for a known selection and leaves the image alone", async () => {
      vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
      const { context } = makeContext(`https://pharosville.pharos.watch/?sel=ship.${A_KNOWN_SHIP.id}`);
      const html = await (await onRequest(context)).text();

      expect(html).toContain(`>${socialCardForSelection(`ship.${A_KNOWN_SHIP.id}`)!.subjectLine}</p>`);
      expect(html).not.toMatch(/id="pv-shared-subject"[^>]*hidden/);
      expect(html).toContain('<link rel="canonical" href="https://pharosville.pharos.watch/"');

      expect(titleText(html)).toContain(A_KNOWN_SHIP.symbol);
      expect(metaContent(html, 'meta[property="og:title"]')).toContain(A_KNOWN_SHIP.symbol);
      expect(metaContent(html, 'meta[name="twitter:title"]')).toContain(A_KNOWN_SHIP.symbol);
      expect(metaContent(html, 'meta[property="og:description"]')).toContain("peg risk");
      expect(metaContent(html, 'meta[name="twitter:description"]')).toContain("peg risk");
      expect(metaContent(html, 'meta[name="description"]')).toContain(A_KNOWN_SHIP.name);
      expect(metaContent(html, 'meta[property="og:url"]'))
        .toBe(`https://pharosville.pharos.watch/?sel=ship.${A_KNOWN_SHIP.id}`);

      // Text-only: the one static card image serves every variant.
      expect(metaContent(html, 'meta[property="og:image"]'))
        .toBe("https://pharosville.pharos.watch/og-card.png");
      expect(metaContent(html, 'meta[property="og:image:alt"]')).toBe(
        "The PharosVille harbour at golden hour: a lighthouse headland, a town on the quay and a bay of stablecoin boats. Illustration, not live readings.",
      );
      expect(metaContent(html, 'meta[name="twitter:image"]'))
        .toBe("https://pharosville.pharos.watch/og-card.png");
    });

    // The rewriter escapes attribute values itself, so escaping before handing
    // them over unfurled "the fleet's stability" as "the fleet&#39;s stability".
    it("escapes an attribute exactly once, so punctuation unfurls as punctuation", async () => {
      vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
      const { context } = makeContext(`https://pharosville.pharos.watch/?sel=ship.${A_KNOWN_SHIP.id}`);
      const html = await (await onRequest(context)).text();

      const description = metaContent(html, 'meta[property="og:description"]');
      expect(description).toContain("fleet's");
      expect(description).not.toContain("&amp;");
      expect(description).not.toContain("&#39;");
    });

    it("returns the pinned day asset untouched when there is no selection", async () => {
      vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
      const { assetResponse, context } = makeContext("https://pharosville.pharos.watch/?t=12");
      expect(await onRequest(context)).toBe(assetResponse);
    });

    it("returns the pinned day asset untouched for an unknown or malformed selection", async () => {
      vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
      for (const selection of ["bogus", "", "ship.not-a-real-coin", '"><script>alert(1)</script>', "dock.ethereum"]) {
        const { assetResponse, context } = makeContext(
          `https://pharosville.pharos.watch/?t=12&sel=${encodeURIComponent(selection)}`,
        );
        expect(await onRequest(context), selection).toBe(assetResponse);
      }
    });
    it("passes inherited names through like unknown selections", async () => {
      vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
      const unknown = makeContext("https://pharosville.pharos.watch/?t=12&sel=not-a-landmark");
      const inherited = makeContext("https://pharosville.pharos.watch/?t=12&sel=constructor");

      const unknownResponse = await onRequest(unknown.context);
      const inheritedResponse = await onRequest(inherited.context);

      expect(unknownResponse).toBe(unknown.assetResponse);
      expect(inheritedResponse).toBe(inherited.assetResponse);
      expect(await inheritedResponse.text()).toBe(await unknownResponse.text());
    });

    it("never lets a raw selection reach the page, escaped or otherwise", async () => {
      vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
      // A well-shaped id that resolves, carrying a suffix that does not.
      const { context } = makeContext(
        `https://pharosville.pharos.watch/?sel=${encodeURIComponent(`ship.${A_KNOWN_SHIP.id}"><script>alert(1)</script>`)}`,
      );
      const html = await (await onRequest(context)).text();
      expect(html).not.toContain("<script>alert(1)</script>");
      expect(html).not.toContain("alert(1)");
      expect(html).toBe(SHELL_HTML);
    });

    it("keeps inherited, encoded and live-only identities generic at the welcome hook", async () => {
      vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
      for (const sel of ["place.constructor", "chain.constructor", "yard.live-only", "wreck.ust-terra", "pigeonnier", "ship.%3Cscript%3E", "ship.usdc-circle<script>"]) {
        const { context } = makeContext(`https://pharosville.pharos.watch/?sel=${encodeURIComponent(sel)}`);
        expect(await (await onRequest(context)).text(), sel).toBe(SHELL_HTML);
      }
    });

    it("escapes static identity text at the welcome hook exactly once", async () => {
      vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
      const pair = (socialCards.core as Record<string, string[]>)[A_KNOWN_SHIP.id]!;
      const name = pair[1];
      try {
        pair[1] = 'Test <coin> & "name"';
        const { context } = makeContext(`https://pharosville.pharos.watch/?sel=ship.${A_KNOWN_SHIP.id}`);
        const html = await (await onRequest(context)).text();
        const line = /id="pv-shared-subject">([^<]*)<\/p>/.exec(html)?.[1];
        expect(line).toContain('Shared subject: Test &lt;coin&gt; &amp; &quot;name&quot;');
        expect(line).not.toContain("<coin>");
        expect(line).not.toContain("&amp;lt;");
      } finally { pair[1] = name; }
    });

    it("carries no credential or environment value into the page", async () => {
      vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
      const { context } = makeContext(`https://pharosville.pharos.watch/?sel=ship.${A_KNOWN_SHIP.id}`);
      const html = await (await onRequest(context)).text();
      for (const secret of ["PHAROS_API_KEY", "X-API-Key", "api.pharos.watch"]) {
        expect(html, secret).not.toContain(secret);
      }
    });

    it("gives a crawler and a visitor identical bytes regardless of user agent", async () => {
      vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
      const url = `https://pharosville.pharos.watch/?sel=ship.${A_KNOWN_SHIP.id}`;
      const asCrawler = new Request(url, { headers: { "user-agent": "Twitterbot/1.0" } });
      const asVisitor = new Request(url, { headers: { "user-agent": "Mozilla/5.0" } });
      const render = async (request: Request) => {
        const response = new Response(SHELL_HTML, { headers: { "content-type": "text/html" } });
        return (await onRequest({ next: async () => response, request })).text();
      };
      expect(await render(asCrawler)).toBe(await render(asVisitor));
    });

    it("leaves POST and non-HTML responses alone", async () => {
      vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
      const post = makeContext(`https://pharosville.pharos.watch/?sel=ship.${A_KNOWN_SHIP.id}`, { method: "POST" });
      expect(await onRequest(post.context)).toBe(post.assetResponse);

      const notHtml = new Response("{}", { headers: { "content-type": "application/json" } });
      const request = new Request(`https://pharosville.pharos.watch/?sel=ship.${A_KNOWN_SHIP.id}`);
      expect(await onRequest({ next: async () => notHtml, request })).toBe(notHtml);
    });

    it("preserves the asset response headers, including the security policy", async () => {
      vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
      const { context } = makeContext(`https://pharosville.pharos.watch/?sel=ship.${A_KNOWN_SHIP.id}`);
      const response = await onRequest(context);
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("cache-control")).toBe("private, max-age=0, must-revalidate");
      expect(response.status).toBe(200);
    });
  });
});

describe("E28 night key art on the shell route", () => {
  const NIGHT_IN_BELGRADE = "2026-11-09T21:00:00Z"; // 22:00 local
  const DAY_IN_BELGRADE = "2026-11-09T10:00:00Z"; // 11:00 local
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  function nightContext(url: string, opts: { at?: string; timezone?: unknown; method?: string; headers?: Record<string, string>; asset?: Response } = {}) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(opts.at ?? NIGHT_IN_BELGRADE));
    const assetResponse = opts.asset ?? new Response(SHELL_HTML, {
      headers: {
        "cache-control": "public, max-age=0, must-revalidate",
        "content-length": String(SHELL_HTML.length),
        "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
        "content-type": "text/html; charset=utf-8",
        "accept-ranges": "bytes",
        vary: "Accept-Encoding",
        etag: '"5f2c0a"',
        "last-modified": "Mon, 09 Nov 2026 00:00:00 GMT",
        "x-frame-options": "DENY",
      },
    });
    const seen: Request[] = [];
    const request = Object.assign(new Request(url, { method: opts.method ?? "GET", headers: opts.headers ?? {} }), {
      cf: { timezone: "timezone" in opts ? opts.timezone : "Europe/Belgrade" },
    });
    return { assetResponse, seen, context: { next: async (input?: Request) => { seen.push(input ?? request); return assetResponse; }, request } };
  }

  it("opens a night visit on the night poster, with the security policy and revalidation profile intact", async () => {
    const { context, seen } = nightContext("https://pharosville.pharos.watch/");
    const response = await onRequest(context);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain('<html lang="en" data-pv-hour="night">');
    expect(html).toContain('srcset="/harbour/poster-night-960.avif 960w, /harbour/poster-night-1600.avif 1600w"');
    expect(html).not.toMatch(/poster-(?:960|1600)\./);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'self'; frame-ancestors 'none'");
    expect(response.headers.get("cache-control")).toBe("private, max-age=0, must-revalidate");
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    // its own validator, and nothing that could revalidate it against the day body
    expect(response.headers.get("etag")).toBe('"5f2c0a-night"');
    expect(response.headers.get("last-modified")).toBeNull();
    expect(response.headers.get("content-length")).toBeNull();
    expect(seen).toHaveLength(1);
  });

  it("answers conditional requests for the night shell itself, never with a body cached at another hour", async () => {
    const same = nightContext("https://pharosville.pharos.watch/", { headers: { "if-none-match": 'W/"5f2c0a-night"', "if-modified-since": "Mon, 09 Nov 2026 00:00:00 GMT" } });
    const notModified = await onRequest(same.context);
    expect(notModified.status).toBe(304);
    expect(await notModified.text()).toBe("");
    expect(notModified.headers.get("etag")).toBe('"5f2c0a-night"');
    expect(notModified.headers.get("x-frame-options")).toBe("DENY");
    // the asset is always fetched whole: the edge never answers a night request with the day 304
    for (const header of ["if-none-match", "if-modified-since"]) expect(same.seen[0]!.headers.get(header)).toBeNull();

    const dayCached = nightContext("https://pharosville.pharos.watch/", { headers: { "if-none-match": '"5f2c0a"' } });
    const fresh = await onRequest(dayCached.context);
    expect(fresh.status).toBe(200);
    expect(await fresh.text()).toContain('data-pv-hour="night"');

    // by day the asset route's own conditional handling is untouched: a night validator simply does not match there
    const nightCachedByDay = nightContext("https://pharosville.pharos.watch/", { at: DAY_IN_BELGRADE, headers: { "if-none-match": '"5f2c0a-night"' } });
    const day = await onRequest(nightCachedByDay.context);
    expect(day.headers.get("etag")).toBe('"5f2c0a"');
    expect(await day.text()).toBe(SHELL_HTML);
    expect(nightCachedByDay.seen[0]!.headers.get("if-none-match")).toBe('"5f2c0a-night"');
  });

  it("streams the plain day asset privately for unpinned visits, including unknown clocks", async () => {
    for (const opts of [{ at: DAY_IN_BELGRADE }, { timezone: "Not/AZone" }, { timezone: undefined }, { timezone: "" }]) {
      const { assetResponse, context } = nightContext("https://pharosville.pharos.watch/", opts);
      const day = await onRequest(context);
      expect(day.body).toBe(assetResponse.body);
      expect(day.headers.get("cache-control")).toBe("private, max-age=0, must-revalidate");
      expect(day.headers.get("vary")).toBe("Accept-Encoding");
      expect(await day.text()).toBe(SHELL_HTML);
    }
    const unpinned = nightContext("https://pharosville.pharos.watch/?t=nonsense");
    const night = await onRequest(unpinned.context);
    expect(night.headers.get("cache-control")).toBe("private, max-age=0, must-revalidate");
    expect(await night.text()).toContain('data-pv-hour="night"');
    const cached = nightContext("https://pharosville.pharos.watch/", { at: DAY_IN_BELGRADE, asset: new Response(null, { status: 304 }) });
    expect((await onRequest(cached.context)).headers.get("cache-control")).toBe("private, max-age=0, must-revalidate");
  });

  it("follows a pinned ?t= as the harbour's clock does", async () => {
    const pinnedNight = nightContext("https://pharosville.pharos.watch/?t=22", { at: DAY_IN_BELGRADE, timezone: undefined });
    expect(await (await onRequest(pinnedNight.context)).text()).toContain('data-pv-hour="night"');
    const pinnedDay = nightContext("https://pharosville.pharos.watch/?t=11");
    expect(await onRequest(pinnedDay.context)).toBe(pinnedDay.assetResponse);
  });

  it("never writes a request value into the page", async () => {
    const hostile = '"><script>alert(1)</script>';
    const zone = nightContext("https://pharosville.pharos.watch/", { timezone: hostile });
    expect(await (await onRequest(zone.context)).text()).toBe(SHELL_HTML);
    const query = nightContext(`https://pharosville.pharos.watch/?t=22&season=${encodeURIComponent(hostile)}&month=${encodeURIComponent(hostile)}`);
    const html = await (await onRequest(query.context)).text();
    expect(html).not.toContain("alert(1)");
    expect(html.match(/<script\b/g)).toEqual(SHELL_HTML.match(/<script\b/g));
  });

  it("passes non-HTML and failed assets through, cancelling unread bodies on HEAD", async () => {
    for (const [status, type] of [[200, "application/json"], [404, "text/html"]] as const) {
      const url = "https://pharosville.pharos.watch/?t=22";
      const asset = new Response("original", { status, headers: { "content-type": type } });
      expect(await onRequest(nightContext(url, { asset }).context)).toBe(asset);
      const head = await onRequest(nightContext(url, { asset, method: "HEAD" }).context);
      expect(head.status).toBe(status);
      expect(head.body).toBeNull();
      expect(asset.bodyUsed).toBe(true);
    }
  });

  it.each(["?t=22", "?t=12&sel=ship.usdc-circle", "?t=22&coin=USDC", "?place=lighthouse"])(
    "fetches a whole asset for %s and gives HEAD the same headers as GET without rewriting the body",
    async (query) => {
      vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
      const url = `https://pharosville.pharos.watch/${query}`;
      const headers = {
        range: "bytes=0-99", "if-range": '"5f2c0a"', "if-none-match": '"5f2c0a"', "if-match": '"5f2c0a"',
        "if-modified-since": "Mon, 09 Nov 2026 00:00:00 GMT", "if-unmodified-since": "Mon, 09 Nov 2026 00:00:00 GMT",
      };
      const get = nightContext(url, { headers });
      const response = await onRequest(get.context);
      expect(response.status).toBe(200);
      expect(response.headers.get("etag")).not.toBe('"5f2c0a"');
      expect(response.headers.get("cache-control")).toBe(`${query.includes("t=") ? "public" : "private"}, max-age=0, must-revalidate`);
      expect(response.headers.get("vary")).toBe("Accept-Encoding");
      for (const key of ["last-modified", "content-length", "accept-ranges"]) expect(response.headers.has(key)).toBe(false);
      const html = await response.text();
      expect(html.includes('data-pv-hour="night"')).toBe(!query.includes("t=12"));
      if (query !== "?t=22") expect(html).toContain("Shared ");

      vi.stubGlobal("HTMLRewriter", class { constructor() { throw new Error("Unexpected rewriter"); } });
      const head = nightContext(url, { method: "HEAD", headers });
      const probe = await onRequest(head.context);
      expect(probe.status).toBe(response.status);
      expect([...probe.headers]).toEqual([...response.headers]);
      expect(probe.body).toBeNull();
      expect(head.assetResponse.bodyUsed).toBe(true);
      for (const { seen } of [get, head]) {
        expect(seen).toHaveLength(1);
        expect(seen[0].method).toBe("GET");
        for (const key of Object.keys(headers)) expect(seen[0].headers.has(key), key).toBe(false);
      }
      for (const method of ["GET", "HEAD"]) {
        const matched = nightContext(url, { method, headers: { "if-none-match": `"other", W/${probe.headers.get("etag")}` } });
        const cached = await onRequest(matched.context);
        expect(cached.status).toBe(304);
        expect(cached.body).toBeNull();
        expect([...cached.headers]).toEqual([...probe.headers]);
        expect(matched.assetResponse.bodyUsed).toBe(true);
      }
    },
  );

  it("separates social validators by copy, selection, alias and poster, even with the same base asset", async () => {
    vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
    const tags = new Set<string>();
    for (const query of ["sel=ship.usdc-circle&t=12", "sel=ship.usdt-tether&t=12", "ship=USDC&t=12", "coin=USDC&t=12", "coin=USDC&t=22"]) {
      const { context } = nightContext(`https://pharosville.pharos.watch/?${query}`, { headers: { "if-none-match": '"5f2c0a", "5f2c0a-night"' } });
      const response = await onRequest(context);
      expect(response.status).toBe(200);
      const etag = response.headers.get("etag")!;
      expect(etag).toMatch(/^"5f2c0a-card-[0-9a-f]+(-night)?"$/);
      tags.add(etag);
      await response.text();
    }
    expect(tags.size).toBe(5);
    const pair = socialCards.core["usdc-circle"];
    const name = pair[1];
    try {
      pair[1] = "Updated name";
      const changed = nightContext("https://pharosville.pharos.watch/?coin=USDC&t=12", { method: "HEAD" });
      expect(tags.has((await onRequest(changed.context)).headers.get("etag")!)).toBe(false);
    } finally { pair[1] = name; }
  });

  it.each([
    ['"other", "release,42-night"', 304], ['W/"release,42-night"', 304], ["*", 304],
    ['"release,42"', 200], ["garbage*token", 200], ['"other", *', 200], ['"*" ', 200],
  ])("compares quoted opaque tags and standalone wildcards in %s", async (condition, status) => {
    const cancel = vi.fn();
    const asset = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(SHELL_HTML)); },
      pull(controller) { controller.close(); },
      cancel,
    }), { headers: { "content-type": "text/html", etag: 'W/"release,42"' } });
    const { context } = nightContext("https://pharosville.pharos.watch/?t=22", { asset, headers: { "if-none-match": condition } });
    const response = await onRequest(context);
    expect(response.status).toBe(status);
    expect(response.headers.get("etag")).toBe('W/"release,42-night"');
    expect(cancel).toHaveBeenCalledTimes(status === 304 ? 1 : 0);
    await response.text();
  });

  it("drops a malformed asset validator and skips the rewriter on a downstream 304", async () => {
    const url = "https://pharosville.pharos.watch/?coin=USDC&t=12";
    const malformed = new Response(SHELL_HTML, { headers: { "content-type": "text/html", etag: 'bad"' } });
    const probe = await onRequest(nightContext(url, { asset: malformed, method: "HEAD" }).context);
    expect(probe.headers.has("etag")).toBe(false);
    const asset = new Response(null, { status: 304, headers: { "content-type": "text/html" } });
    expect(await onRequest(nightContext(url, { asset }).context)).toBe(asset);
  });

  it("combines with a social card: the night poster and the ship's text", async () => {
    vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
    const { context } = nightContext(`https://pharosville.pharos.watch/?sel=ship.${A_KNOWN_SHIP.id}`);
    const html = await (await onRequest(context)).text();
    expect(html).toContain('data-pv-hour="night"');
    expect(metaContent(html, 'meta[property="og:title"]')).toContain(A_KNOWN_SHIP.symbol);
    expect(metaContent(html, 'meta[property="og:image"]')).toBe("https://pharosville.pharos.watch/og-card.png");
    expect(html).toContain(`>${socialCardForSelection(`ship.${A_KNOWN_SHIP.id}`)!.subjectLine}</p>`);
    expect(html).not.toMatch(/id="pv-shared-subject"[^>]*hidden/);
  });
});

describe("P2-C alias-aware welcome cards", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const q = (search: string) => new URLSearchParams(search);

  it("resolves tickers, ids, chain names and place names to checked-in identities only", () => {
    expect(resolveAliasSubject(q("?coin=USDC"))).toEqual({ alias: "coin", subject: { kind: "ship", id: "usdc-circle" } });
    expect(resolveAliasSubject(q("?coin=usdc-circle"))).toEqual({ alias: "coin", subject: { kind: "ship", id: "usdc-circle" } });
    expect(resolveAliasSubject(q("?ship=usdt"))?.subject).toEqual({ kind: "ship", id: "usdt-tether" });
    expect(resolveAliasSubject(q("?chain=Ethereum"))?.subject).toEqual({ kind: "chain", id: "ethereum" });
    expect(resolveAliasSubject(q("?place=pharos"))?.subject).toEqual({ kind: "place", id: "pharos" });
    expect(resolveAliasSubject(q("?place=passage"))?.subject).toEqual({ kind: "place", id: "the-roads" });
    expect(resolveAliasSubject(q("?place=The%20Shoals"))?.subject).toEqual({ kind: "place", id: "shoals" });
    for (const bad of ["?coin=not-a-coin", "?chain=atlantis", "?place=constructor", "?coin=", "?sel=ship.usdc-circle&coin=USDC", `?coin=${"a".repeat(200)}`, "?coin=%3Cscript%3E"]) {
      expect(resolveAliasSubject(q(bad)), bad).toBeNull();
    }
  });

  it.each([
    ["?ship=ship.usdc-circle", "ship.usdc-circle"], ["?coin=ship.usdc-circle", "ship.usdc-circle"],
    ["?chain=chain.ethereum", "chain.ethereum"], ["?chain=kaia", "chain.klaytn"], ["?chain=op-mainnet", "chain.optimism"],
    ["?place=place.pharos", "place.pharos"], ["?place=lighthouse", "place.pharos"], ["?place=place.passage", "place.the-roads"],
  ])("uses the shared alias codec for %s", (query, sel) => {
    expect(socialCardForAlias(q(query))?.sel).toBe(sel);
  });

  it("names the exact destination and says truthfully what the link does below the gate", () => {
    const card = socialCardForAlias(q("?coin=USDC"))!;
    expect(card.sel).toBe("ship.usdc-circle");
    expect(card.url).toBe("https://pharosville.pharos.watch/?sel=ship.usdc-circle");
    expect(card.subjectLine).toBe("Shared coin link: USD Coin (USDC). It opens there on a screen of at least 720×600, either way round; this page shows no live readings.");
    expect(socialCardForAlias(q("?coin=nope"))).toBeNull();
  });

  it("rewrites the shell for a resolved alias, carries the canonical sel and never echoes the raw value", async () => {
    vi.stubGlobal("HTMLRewriter", FakeHtmlRewriter);
    const { context } = makeContext("https://pharosville.pharos.watch/?coin=USDC");
    const html = await (await onRequest(context)).text();
    expect(html).toContain('data-pv-sel="ship.usdc-circle"');
    expect(html).toContain("Shared coin link: USD Coin (USDC).");
    expect(metaContent(html, 'meta[property="og:url"]')).toBe("https://pharosville.pharos.watch/?sel=ship.usdc-circle");
    const odd = makeContext(`https://pharosville.pharos.watch/?t=12&coin=${encodeURIComponent("<b>x</b>")}`);
    expect(await onRequest(odd.context)).toBe(odd.assetResponse);
  });
});
