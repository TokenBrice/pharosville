#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const markdownLinkPattern = /!?\[[^\]]*]\(([^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g;
const codeSpanPattern = /`([^`\n]+)`/g;
// npm flags before the script name (`npm run -s typecheck`) are not the script.
const npmRunPattern = /\bnpm\s+run\s+(?:-{1,2}[A-Za-z-]+\s+)*([A-Za-z0-9:_][A-Za-z0-9:_-]*)/g;

const onboardingScopePrefixes = [
  "AGENTS.md",
  "CLAUDE.md",
  "README.md",
  "docs/pharosville-page.md",
  "docs/pharosville/",
];

const onboardingLintRules = [
  {
    id: "legacy-output-path",
    message: "Use outputs/pharosville/... scratch paths, not output/pharosville/...",
    pattern: /\boutput\/pharosville\//g,
  },
  {
    id: "planning-typo",
    message: "Use 'planning', not 'planing'.",
    pattern: /\bplaning artifacts\b/gi,
  },
];
// Repository-root paths recognised in prose and code spans. `outputs/` and `agents/` are untracked scratch.
const rootFiles = [
  "AGENTS.md", "CHANGELOG.md", "CLAUDE.md", "README.md", "eslint.config.mjs", "index.html", "package-lock.json",
  "package.json", "playwright.config.ts", "playwright.dist.config.ts", "tsconfig.json", "vite.config.ts",
  "vitest.config.ts", "wrangler.toml",
];
const rootDirectories = [
  ".agents", ".githooks", ".github", "assets", "data", "docs", "functions", "public", "scripts", "shared", "src", "tests",
];
const alternatives = (names) => names.map((name) => name.replaceAll(".", "\\.")).join("|");
// The lookbehind skips matches inside longer paths, URLs and package names.
const repoRootPathPattern = new RegExp(
  `(?<![A-Za-z0-9_@/.-])(?:${alternatives(rootFiles)}|(?:${alternatives(rootDirectories)})/[A-Za-z0-9._~!$&'()+,;=:@%/\\-[\\]*{}]+)(?=$|[\\s\`),.;])`,
  "g",
);
const repoRootPathStartPattern = new RegExp(`^(?:${alternatives(rootFiles)}|(?:${alternatives(rootDirectories)})/)`);

const ignoredReferencePattern =
  /^(?:https?:|mailto:|#|\/(?:api|pharosville)(?:\/|$)|[a-z]+:)/i;

export function loadPackageScripts(packageJsonPath = "package.json") {
  const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  return new Set(Object.keys(packageJson.scripts ?? {}));
}

export function listTrackedMarkdownFiles(repoRoot = process.cwd()) {
  const output = execFileSync("git", ["ls-files", "-z", "--cached", "--", "*.md"], { cwd: repoRoot });
  return output
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .filter((path) => existsSync(resolve(repoRoot, path)))
    // Design specs here describe files before they exist, so their paths are not checked.
    .filter((path) => !path.startsWith("docs/superpowers/"));
}

export function findDocumentedNpmRunCommands(text) {
  const commands = [];
  for (const match of text.matchAll(npmRunPattern)) {
    commands.push({
      scriptName: match[1],
      line: lineNumberForIndex(text, match.index ?? 0),
    });
  }
  return commands;
}

export function findPathReferencesInMarkdown(filePath, text) {
  const references = [];
  collectMarkdownLinkReferences(filePath, text, references);
  collectCodeSpanReferences(filePath, text, references);
  collectBarePathReferences(filePath, text, references);
  return dedupeReferences(references);
}

/** `[text](path#anchor)` links; `target` is null for a link within the same document. */
function findAnchorLinks(text) {
  return [...text.matchAll(markdownLinkPattern)].flatMap((match) => {
    const [path, anchor] = match[1].split("#");
    const target = path ? cleanReference(path) : null;
    if (!anchor || (path && !target)) return [];
    return [{ kind: "link", target, anchor, line: lineNumberForIndex(text, match.index) }];
  });
}

/** The anchors GitHub gives a Markdown document: one slug per heading, numbered when repeated, plus explicit HTML ids. */
export function markdownAnchors(text) {
  const anchors = new Set();
  let fence = null;
  for (const line of text.split(/\r?\n/)) {
    const [, marker] = /^ {0,3}(`{3,}|~{3,})/.exec(line) ?? [];
    if (fence) {
      if (marker?.startsWith(fence) && !line.trim().slice(marker.length)) fence = null;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    for (const [, id] of line.matchAll(/<[a-z][^>]*\s(?:id|name)=["']([^"']+)["']/gi)) anchors.add(id);
    const heading = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (!heading) continue;
    const slug = heading[1]
      .replace(/!?\[([^\]]*)]\([^)]*\)/g, "$1")
      .replace(/(`[^`]*`)|<[^>]+>/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replaceAll(" ", "-");
    let unique = slug;
    for (let count = 1; anchors.has(unique); count += 1) unique = `${slug}-${count}`;
    anchors.add(unique);
  }
  return anchors;
}

export function isOnboardingMarkdownPath(filePath) {
  return onboardingScopePrefixes.some((prefix) => filePath === prefix || filePath.startsWith(prefix));
}

// Maximum age of a "Last updated:" date in onboarding-scope docs before we
// emit a warning. Override with PV_DOC_STALENESS_DAYS: 0 disables it, a non-number falls back to 30.
const configuredStalenessDays = Number(process.env.PV_DOC_STALENESS_DAYS || "30");
const DOC_STALENESS_DAYS = Number.isFinite(configuredStalenessDays) ? configuredStalenessDays : 30;

const lastUpdatedDatePattern = /^Last updated:\s*(\d{4}-\d{2}-\d{2})/m;

function staleDocFindings(filePath, text) {
  if (DOC_STALENESS_DAYS <= 0) return [];
  const match = text.match(lastUpdatedDatePattern);
  if (!match) return [];
  const stamp = new Date(`${match[1]}T00:00:00Z`);
  if (Number.isNaN(stamp.getTime())) return [];
  const ageDays = Math.floor((Date.now() - stamp.getTime()) / 86_400_000);
  if (ageDays <= DOC_STALENESS_DAYS) return [];
  return [{
    filePath,
    line: lineNumberForIndex(text, match.index ?? 0),
    id: "doc-staleness",
    severity: "warning",
    message: `"Last updated: ${match[1]}" is ${ageDays} days old (threshold ${DOC_STALENESS_DAYS}). Refresh this doc or rotate the date if still accurate.`,
    snippet: match[0],
  }];
}

export function findOnboardingDocFindings(filePath, text) {
  const findings = [];

  for (const rule of onboardingLintRules) {
    rule.pattern.lastIndex = 0;
    for (const match of text.matchAll(rule.pattern)) {
      findings.push({
        filePath,
        line: lineNumberForIndex(text, match.index ?? 0),
        id: rule.id,
        message: rule.message,
        snippet: match[0],
      });
    }
  }

  findings.push(...staleDocFindings(filePath, text));

  if (filePath === "AGENTS.md" && !text.includes("docs/pharosville/AGENT_ONBOARDING.md")) {
    findings.push({
      filePath,
      line: 1,
      id: "agents-onboarding-link",
      message: "AGENTS.md should link to docs/pharosville/AGENT_ONBOARDING.md.",
      snippet: "missing onboarding link",
    });
  }

  if (filePath === "CLAUDE.md" && !text.includes("AGENTS.md")) {
    findings.push({
      filePath,
      line: 1,
      id: "claude-canonical-link",
      message: "CLAUDE.md should reference AGENTS.md as canonical guidance.",
      snippet: "missing AGENTS.md reference",
    });
  }

  return findings;
}

export function checkOnboardingDocs({ repoRoot = process.cwd(), markdownFiles } = {}) {
  const files = markdownFiles
    ?? listTrackedMarkdownFiles(repoRoot)
      .filter(isOnboardingMarkdownPath)
      .map((filePath) => ({ path: filePath }));
  const findings = [];

  for (const file of files) {
    const text = typeof file.text === "string"
      ? file.text
      : readFileSync(resolve(repoRoot, file.path), "utf8");
    findings.push(...findOnboardingDocFindings(file.path, text));
  }

  return { scannedFileCount: files.length, findings };
}

export function checkMarkdownFiles({ repoRoot = process.cwd(), markdownFiles, packageScripts, exists = existsSync }) {
  const missingScripts = [];
  const missingPaths = [];
  const missingAnchors = [];
  const inlineTexts = new Map(markdownFiles.filter((file) => typeof file.text === "string").map((file) => [resolve(repoRoot, file.path), file.text]));
  const readText = (path) => inlineTexts.get(path) ?? readFileSync(path, "utf8");
  const anchorsByPath = new Map();
  const anchorsOf = (path) => {
    if (!anchorsByPath.has(path)) anchorsByPath.set(path, markdownAnchors(readText(path)));
    return anchorsByPath.get(path);
  };

  for (const file of markdownFiles) {
    const documentPath = resolve(repoRoot, file.path);
    const text = readText(documentPath);
    for (const command of findDocumentedNpmRunCommands(text)) {
      if (!packageScripts.has(command.scriptName)) {
        missingScripts.push({ filePath: file.path, ...command });
      }
    }

    for (const reference of findPathReferencesInMarkdown(file.path, text)) {
      for (const target of expandBraces(reference.target)) {
        const candidates = resolveReferencePaths(repoRoot, file.path, { ...reference, target });
        if (candidates.length === 0 || candidates.some(({ path }) => referenceExists(path, exists))) continue;
        missingPaths.push({
          filePath: file.path,
          line: reference.line,
          target,
          checkedPath: candidates.map(({ displayPath }) => displayPath).join(" or "),
        });
      }
    }

    for (const link of findAnchorLinks(text)) {
      const path = link.target === null
        ? documentPath
        : resolveReferencePaths(repoRoot, file.path, link).map((candidate) => candidate.path).find((candidate) => exists(candidate));
      // A missing file is reported above; only Markdown has heading anchors (`file.ts#L10` is a line).
      if (!path?.endsWith(".md") || anchorsOf(path).has(decodeAnchor(link.anchor))) continue;
      missingAnchors.push({
        filePath: file.path,
        line: link.line,
        target: `${link.target ?? ""}#${link.anchor}`,
        checkedPath: normalizeDisplayPath(relative(repoRoot, path)),
      });
    }
  }

  return { missingScripts, missingPaths, missingAnchors };
}

function decodeAnchor(anchor) {
  try {
    return decodeURIComponent(anchor);
  } catch {
    return anchor;
  }
}

function collectMarkdownLinkReferences(filePath, text, references) {
  markdownLinkPattern.lastIndex = 0;
  for (const match of text.matchAll(markdownLinkPattern)) {
    const target = cleanReference(match[1]);
    if (target) {
      references.push({
        kind: "link",
        filePath,
        target,
        line: lineNumberForIndex(text, match.index ?? 0),
      });
    }
  }
}

function collectCodeSpanReferences(filePath, text, references) {
  codeSpanPattern.lastIndex = 0;
  for (const match of text.matchAll(codeSpanPattern)) {
    const target = cleanReference(match[1]);
    if (!target || !isPathLikeReference(target)) continue;
    references.push({
      kind: "code",
      filePath,
      target,
      line: lineNumberForIndex(text, match.index ?? 0),
    });
  }
}

function collectBarePathReferences(filePath, text, references) {
  repoRootPathPattern.lastIndex = 0;
  for (const match of text.matchAll(repoRootPathPattern)) {
    const target = cleanReference(match[0]);
    if (!target) continue;
    if (!hasBarePathSignal(target)) continue;
    references.push({
      kind: "bare",
      filePath,
      target,
      line: lineNumberForIndex(text, match.index ?? 0),
    });
  }
}

function isPathLikeReference(target) {
  if (/^(?:npm|npx|pnpm|yarn)\s/.test(target)) return false;
  if (target.startsWith("@")) return false;
  if (target.startsWith("./") || target.startsWith("../")) return true;
  return repoRootPathStartPattern.test(target);
}

function hasBarePathSignal(target) {
  if (target.endsWith("/") || /[*{[]/.test(target)) return true;
  const lastPart = target.split("/").at(-1) ?? target;
  return lastPart.includes(".");
}

function cleanReference(rawTarget) {
  const withoutAnchor = rawTarget.trim().split("#")[0];
  const withoutQuery = withoutAnchor.split("?")[0];
  const withoutTrailingPunct = withoutQuery.replace(/[,:;.)]+$/g, "");
  const withoutLineRange = withoutTrailingPunct.replace(/:(?:\d+)(?:-\d+)?(?:,\s*\d+(?:-\d+)?)*$/, "");
  const cleaned = withoutLineRange.replace(/[,:;.)]+$/g, "");
  if (!cleaned || ignoredReferencePattern.test(cleaned)) return null;
  if (cleaned.includes("://")) return null;
  if (cleaned.includes("$(") || cleaned.includes("${")) return null;
  return cleaned;
}

/** `a/{b,c}.ts` names both files; a brace group without a comma is a placeholder and stays as written. */
function expandBraces(target) {
  const group = /\{([^{}]*,[^{}]*)\}/.exec(target);
  if (!group) return [target];
  const [before, after] = [target.slice(0, group.index), target.slice(group.index + group[0].length)];
  return group[1].split(",").flatMap((option) => expandBraces(`${before}${option.trim()}${after}`));
}

/** Where a reference may live, in order; empty when it points outside the repository. */
function resolveReferencePaths(repoRoot, markdownPath, { kind, target }) {
  const fromDocument = () => resolve(repoRoot, dirname(markdownPath), target);
  const paths = [];
  if (isAbsolute(target)) {
    // GitHub resolves `/docs/...` from the repository root.
    paths.push(repoRootPathStartPattern.test(target.slice(1)) ? resolve(repoRoot, target.slice(1)) : resolve(target));
  } else if (target.startsWith("./") || target.startsWith("../")) {
    paths.push(fromDocument());
  } else if (kind === "link") {
    paths.push(fromDocument());
    if (repoRootPathStartPattern.test(target)) paths.push(resolve(repoRoot, target));
  } else {
    paths.push(resolve(repoRoot, target));
  }
  return [...new Set(paths)]
    .map((path) => ({ path, displayPath: normalizeDisplayPath(relative(repoRoot, path)) }))
    .filter(({ displayPath }) => !displayPath.startsWith("..") && !isAbsolute(displayPath));
}

/** A literal match wins, so `functions/api/[[path]].ts` is a file; otherwise a glob is checked up to its first wildcard. */
function referenceExists(path, exists) {
  const checkPath = globCheckPath(path);
  return exists(path) || (checkPath !== path && exists(checkPath)) || existsAsDirectoryImport(path, exists);
}

// Falls back to TypeScript-style directory imports when a doc reference points
// at `X.ts` but the module has been split into `X/index.ts`. Matches the
// resolution behaviour of TS / Vite for bare directory imports.
function existsAsDirectoryImport(checkPath, exists) {
  if (!checkPath.endsWith(".ts") && !checkPath.endsWith(".tsx")) return false;
  const withoutExt = checkPath.replace(/\.tsx?$/, "");
  return exists(`${withoutExt}/index.ts`) || exists(`${withoutExt}/index.tsx`);
}

function globCheckPath(resolvedPath) {
  const globIndex = resolvedPath.search(/[*{[]/);
  if (globIndex < 0) return resolvedPath;
  const prefix = resolvedPath.slice(0, globIndex);
  const slashIndex = Math.max(prefix.lastIndexOf("/"), prefix.lastIndexOf("\\"));
  return slashIndex >= 0 ? prefix.slice(0, slashIndex) : prefix;
}

function normalizeDisplayPath(filePath) {
  return filePath.replaceAll("\\", "/") || ".";
}

function dedupeReferences(references) {
  const seen = new Set();
  const deduped = [];
  for (const reference of references) {
    const key = `${reference.filePath}:${reference.line}:${reference.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(reference);
  }
  return deduped;
}

function lineNumberForIndex(text, index) {
  return text.slice(0, index).split(/\r?\n/).length;
}

function main() {
  const repoRoot = process.cwd();
  const packageScripts = loadPackageScripts(resolve(repoRoot, "package.json"));
  const markdownFiles = listTrackedMarkdownFiles(repoRoot).map((path) => ({ path }));
  const { missingScripts, missingPaths, missingAnchors } = checkMarkdownFiles({ repoRoot, markdownFiles, packageScripts });

  const onboardingFiles = markdownFiles.filter((file) => isOnboardingMarkdownPath(file.path));
  const { findings: onboardingFindings } = checkOnboardingDocs({ repoRoot, markdownFiles: onboardingFiles });

  let failed = false;

  if (missingScripts.length > 0 || missingPaths.length > 0 || missingAnchors.length > 0) {
    failed = true;
    console.error("Documentation path/script check failed:");
    if (missingScripts.length > 0) {
      console.error("\nMissing package scripts referenced by markdown:");
      for (const finding of missingScripts) {
        console.error(`- ${finding.filePath}:${finding.line} npm run ${finding.scriptName}`);
      }
    }
    if (missingPaths.length > 0) {
      console.error("\nMissing local paths referenced by markdown:");
      for (const finding of missingPaths) {
        console.error(`- ${finding.filePath}:${finding.line} ${finding.target} -> ${finding.checkedPath}`);
      }
    }
    if (missingAnchors.length > 0) {
      console.error("\nLinks to headings that do not exist:");
      for (const finding of missingAnchors) {
        console.error(`- ${finding.filePath}:${finding.line} ${finding.target} -> no such heading in ${finding.checkedPath}`);
      }
    }
  }

  const onboardingWarnings = onboardingFindings.filter((f) => f.severity === "warning");
  const onboardingErrors = onboardingFindings.filter((f) => f.severity !== "warning");

  if (onboardingErrors.length > 0) {
    failed = true;
    console.error("Agent onboarding doc check failed:");
    for (const finding of onboardingErrors) {
      console.error(
        `- ${finding.filePath}:${finding.line} [${finding.id}] ${finding.message} (${finding.snippet})`,
      );
    }
  }

  if (onboardingWarnings.length > 0) {
    console.warn("Agent onboarding doc warnings (non-blocking):");
    for (const finding of onboardingWarnings) {
      console.warn(
        `- ${finding.filePath}:${finding.line} [${finding.id}] ${finding.message}`,
      );
    }
  }

  if (failed) {
    process.exit(1);
  }

  console.log(`Documentation path/script check passed for ${markdownFiles.length} markdown files.`);
  console.log(`Agent onboarding doc check passed for ${onboardingFiles.length} markdown files (${onboardingWarnings.length} warnings).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
