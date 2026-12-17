import { readFileSync } from "node:fs";

export interface CssRule {
  /** Normalized full selector list (whitespace collapsed). */
  selector: string;
  /** Normalized individual selectors split on top-level commas. */
  selectors: string[];
  /** Parsed declarations after the in-rule cascade, `!important` stripped (custom properties keep case; standard properties are lowercased). */
  decls: Map<string, string>;
  /** Properties declared `!important` in this rule. */
  important: Set<string>;
  /** Raw rule text including selector and braces (from the comment-stripped source). */
  raw: string;
}

const UI_CSS_URL = new URL("../harbour-ui.css", import.meta.url);
let cachedUiCss: string | null = null;
let cachedUiRules: CssRule[] | null = null;

/** Collapse whitespace outside quoted strings and trim. */
function normalizeWhitespace(input: string): string {
  let out = "";
  let quote: string | null = null;
  let space = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < input.length) out += input[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (space && out.length) out += " ";
      space = false;
      quote = ch;
      out += ch;
    } else if (/\s/.test(ch)) {
      space = true;
    } else {
      if (space && out.length) out += " ";
      space = false;
      out += ch;
    }
  }
  return out;
}

/** Strip block comments outside quoted strings. */
export function stripCssComments(css: string): string {
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < css.length) out += css[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
    } else if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end === -1 ? css.length : end + 1;
    } else {
      out += ch;
    }
  }
  return out;
}

/** Split `input` on a single-character `delimiter` outside quotes, parens and brackets. */
function splitTopLevel(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quote: string | null = null;
  let paren = 0;
  let bracket = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === delimiter && paren === 0 && bracket === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

function findMatchingBrace(css: string, openIndex: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIndex; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const IMPORTANT = /\s*!\s*important\s*$/i;

/** Parsed declarations with their priority; `!important` is stripped from the value. */
type Declared = Map<string, { value: string; important: boolean }>;

/** Cascade one declaration: a normal declaration never overrides an earlier `!important` one. */
function cascade(into: Declared, prop: string, value: string, important: boolean): void {
  if (!important && into.get(prop)?.important) return;
  into.set(prop, { value, important });
}

function parseDeclarations(body: string): Declared {
  const decls: Declared = new Map();
  for (const entry of splitTopLevel(body, ";")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(":");
    if (colon === -1) continue;
    const rawProp = trimmed.slice(0, colon).trim();
    const prop = rawProp.startsWith("--") ? rawProp : rawProp.toLowerCase();
    const rawValue = normalizeWhitespace(trimmed.slice(colon + 1));
    const important = IMPORTANT.test(rawValue);
    cascade(decls, prop, important ? rawValue.replace(IMPORTANT, "") : rawValue, important);
  }
  return decls;
}

const plain = (decls: Declared) => new Map([...decls].map(([prop, d]) => [prop, d.value]));

/** Read a CSS file (relative to `fromUrl`, defaulting to this module) with block comments stripped. */
export function readCss(pathOrUrl: string | URL, fromUrl: string = import.meta.url): string {
  const target = pathOrUrl instanceof URL ? pathOrUrl : new URL(pathOrUrl, fromUrl);
  return stripCssComments(readFileSync(target, "utf8"));
}

/** Return `src/harbour/ui/harbour-ui.css` with block comments stripped (cached once). */
export function uiCss(): string {
  cachedUiCss ??= readCss(UI_CSS_URL);
  return cachedUiCss;
}

interface ParsedBlock {
  prelude: string;
  body: string;
  raw: string;
}

function scanTopLevelBlocks(css: string): ParsedBlock[] {
  const blocks: ParsedBlock[] = [];
  let i = 0;
  let quote: string | null = null;
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i])) i++;
    if (i >= css.length) break;
    const start = i;
    let open = -1;
    let semi = -1;
    while (i < css.length) {
      const ch = css[i];
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "{") {
        open = i;
        break;
      } else if (ch === ";") {
        semi = i;
        break;
      }
      i++;
    }
    if (semi !== -1) {
      i = semi + 1;
      continue;
    }
    if (open === -1) break;
    const close = findMatchingBrace(css, open);
    if (close === -1) break;
    blocks.push({
      prelude: normalizeWhitespace(css.slice(start, open)),
      body: css.slice(open + 1, close),
      raw: css.slice(start, close + 1),
    });
    i = close + 1;
  }
  return blocks;
}

/** Parse all top-level style rules (excluding at-rules like `@media` / `@keyframes`). */
export function parseRules(css: string = uiCss()): CssRule[] {
  if (css === cachedUiCss && cachedUiRules) return cachedUiRules;
  const rules: CssRule[] = [];
  for (const b of scanTopLevelBlocks(css)) {
    if (!b.prelude || b.prelude.startsWith("@")) continue;
    const selectors = splitTopLevel(b.prelude, ",").map(normalizeWhitespace);
    // a selector list with an empty member is invalid, and a browser drops the whole rule
    if (selectors.some((sel) => !sel)) continue;
    const decls = parseDeclarations(b.body);
    const important = new Set([...decls].filter(([, d]) => d.important).map(([prop]) => prop));
    rules.push({ selector: b.prelude, selectors, decls: plain(decls), important, raw: b.raw });
  }
  if (css === cachedUiCss) cachedUiRules = rules;
  return rules;
}

/** Return the concatenated inner CSS of all top-level `@media <query>` blocks (whitespace-tolerant). */
export function mediaCss(query: string, css: string = uiCss()): string {
  const target = `@media ${normalizeWhitespace(query)}`;
  return scanTopLevelBlocks(css)
    .filter((b) => b.prelude === target)
    .map((b) => b.body)
    .join("\n");
}

function matchingRules(selector: string, css: string): CssRule[] {
  const target = normalizeWhitespace(selector);
  return parseRules(css).filter((r) => r.selector === target || r.selectors.includes(target));
}

/** Merged declaration map for all top-level rules matching `selector` (whitespace- and order-tolerant). */
export function rule(selector: string, css: string = uiCss()): Map<string, string> {
  const merged: Declared = new Map();
  for (const r of matchingRules(selector, css)) {
    for (const [prop, value] of r.decls) cascade(merged, prop, value, r.important.has(prop));
  }
  return plain(merged);
}

/** Raw text of the first top-level rule whose selector matches `selector`. */
export function ruleRaw(selector: string, css: string = uiCss()): string {
  const target = normalizeWhitespace(selector);
  return parseRules(css).find((r) => r.selector === target)?.raw ?? "";
}

/** Normalized declaration value for `prop` in the top-level rule(s) matching `selector`, or `undefined`. */
export function decl(selector: string, prop: string, css: string = uiCss()): string | undefined {
  const key = prop.trim();
  return rule(selector, css).get(key.startsWith("--") ? key : key.toLowerCase());
}
