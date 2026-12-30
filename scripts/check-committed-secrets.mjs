#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const excludedPathParts = new Set([
  ".git",
  ".next",
  ".turbo",
  ".vercel",
  ".wrangler",
  "coverage",
  "dist",
  "node_modules",
  "playwright-report",
  "report",
  "reports",
  "test-results",
  "tmp",
  "temp",
]);

const generatedOutputPatterns = [
  /(?:^|\/)generated(?:\/|$)/i,
  /(?:^|\/)__generated__(?:\/|$)/i,
  /(?:^|\/)snapshots?(?:\/|$)/i,
  /\.(?:map|min\.js|snap)$/i,
];

const binaryExtensionPattern =
  /\.(?:avif|bmp|gif|ico|jpeg|jpg|pdf|png|webp|woff2?|ttf|otf|eot|zip|gz|tgz|br|wasm)$/i;
const maxTextFileBytes = 1_500_000;

const privateKeyPattern = new RegExp(["-----BEGIN ", "(?:[A-Z0-9]+ )?PRIVATE KEY", "-----"].join(""), "i");
const bearerPattern = new RegExp("\\bBearer\\s+([A-Za-z0-9._~+/-]{20,})\\b", "g");
// `_authToken=…`, or the per-registry form `//registry.npmjs.org/:_authToken=…`.
const npmAuthTokenPattern = /(?<=^|[\s"'`])(?:\/\/[^\s"'`]+:)?_authToken\s*=\s*["'`]?([^\s#;"'`]{12,})/gm;
// These prefixes identify a real credential on their own, so placeholder-looking text inside one does not excuse it.
const vendorTokenPatterns = [
  {
    label: "OpenAI-style API key",
    pattern: new RegExp("\\bsk-[A-Za-z0-9_-]{32,}\\b", "g"),
  },
  {
    label: "GitHub token",
    pattern: new RegExp("\\bgh[pousr]_[A-Za-z0-9_]{30,}\\b", "g"),
  },
  {
    label: "GitHub fine-grained token",
    pattern: new RegExp("\\bgithub_pat_[A-Za-z0-9_]{22,}\\b", "g"),
  },
  {
    label: "Cloudflare token",
    pattern: new RegExp("\\bCF_[A-Za-z0-9_-]{24,}\\b", "g"),
  },
];

const requestCredentialPatterns = [
  {
    label: "basic authorization",
    pattern: /\bAuthorization["'`]?\s*[:=,]\s*["'`]?Basic\s+([A-Za-z0-9+/_-]{12,}={0,2})/gi,
  },
  {
    // `X-API-Key: value`, or a quoted value after the quoted name; `"X-API-Key": env.KEY` is code, not a value.
    label: "API key header",
    pattern: /(?:\bX-API-Key\s*[:=]\s*|["'`]X-API-Key["'`]\s*:\s*["'`]|\[\s*["'`]X-API-Key["'`]\s*]\s*=\s*["'`]|\(\s*["'`]X-API-Key["'`]\s*,\s*["'`])([A-Za-z0-9._~+/=-]{12,})/gi,
  },
  {
    label: "API key in URL",
    pattern: /[?&](?:api[_-]?key|access[_-]?token|auth[_-]?token)=([A-Za-z0-9._~%+/-]{12,})/gi,
  },
];

const sensitiveKey = "([A-Z0-9_.-]*(?:secret|token|password|passwd|api[_-]?key|private[_-]?key|auth)[A-Z0-9_.-]*)";
const literalValue = "[^'\"`\\s#;,)}\\]]{8,}";
// key, optional closing quote (JSON) or `"]` (a computed member), separator, optional opening quote, value, same quote
const sensitiveAssignmentPattern = new RegExp(
  `(?:^|[\\s"'\`{,(;|&=>])${sensitiveKey}(["'\`]?)]?\\s*([:=])\\s*(['"\`]?)(${literalValue})(?:\\4)`, "gi",
);
const quotedLiteralKey = `(?<![A-Z0-9_.-])${sensitiveKey}`;
const quotedLiteralPatterns = [
  // `env.KEY ?? "value"` and `env.KEY || "value"`, also after `env["KEY"]` or `env.KEY?.trim()`
  new RegExp(`${quotedLiteralKey}(?:["'\`]]|\\??\\.\\w+\\(\\)|\\))*\\s*(?:\\?\\?|\\|\\|)=?\\s*(["'\`])(${literalValue})\\2`, "gi"),
  // `const apiKey: string = "value"`
  new RegExp(`${quotedLiteralKey}[?!]?\\s*:\\s*[\\w.<>[\\]|& ]{1,80}=\\s*(["'\`])(${literalValue})\\2`, "gi"),
];

const placeholderValuePattern =
  /^(?:\$[A-Z0-9_]+|%[A-Z0-9_]+%|<[^>]+>|\{[^}]+\}|your[_-].*|(?:.*[_-])?(?:changeme|dummy|example|fake|fixture|mock|placeholder|redacted|sample|test|todo|xxx|not[_-]?a[_-]?secret)(?:[_-].*)?)$/i;

// A 20-byte 0x address (public contract data), an env-variable name, or a template literal filled in at runtime.
const nonSecretValuePattern = /^0x[0-9a-fA-F]{40}$|^[A-Z]+(?:_[A-Z]+)+$|\$\{/;
// Quoted lowercase-hyphenated keys are often coin slugs ("idrt-rupiah-token") whose values are another slug or a public
// file path. `PHAROS_API_KEY`, `apiKey` and `secret` never are, and `api-key` holding digits is a key.
const slugKeyPattern = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;
const credentialSlugKeyPattern = /(?:^|-)(?:access|api|auth|client|passwd|password|private|secret)(?:-|$)/;
const slugOrPathPattern = /^[a-z]+\d{0,2}(?:-[a-z]+\d{0,2})+$|^\/(?:[\w.-]+\/)+[\w.-]+\.[a-z0-9]{2,5}$/;

/** Whether the heuristic patterns apply. Vendor tokens and private keys are unmistakable, so they are sought in every text file. */
export function shouldScanCommittedPath(filePath) {
  const normalized = filePath.replaceAll("\\", "/");
  const parts = normalized.split("/");
  if (parts.some((part) => excludedPathParts.has(part))) return false;
  if (generatedOutputPatterns.some((pattern) => pattern.test(normalized))) return false;
  if (binaryExtensionPattern.test(normalized)) return false;
  return true;
}

export function isProbablyText(buffer) {
  if (buffer.length > maxTextFileBytes) return false;
  if (buffer.includes(0)) return false;
  return true;
}

export function findSecretFindingsInText(filePath, text) {
  const findings = [];
  const reported = new Set();
  const lines = text.split(/\r?\n/);
  const report = (line, label, value) => {
    const id = `${line}\0${value}`;
    if (reported.has(id)) return;
    reported.add(id);
    findings.push({ filePath, line, label, snippet: redactLine(lines[line - 1] ?? "", value) });
  };

  if (privateKeyPattern.test(text)) {
    const lineIndex = lines.findIndex((line) => privateKeyPattern.test(line));
    findings.push({
      filePath,
      line: lineIndex >= 0 ? lineIndex + 1 : 1,
      label: "private key block",
      snippet: "private key material redacted",
    });
  }

  const scan = (patterns, isSecret) => {
    for (const { label, pattern } of patterns) {
      for (const match of text.matchAll(pattern)) {
        const value = match[1] ?? match[0];
        if (isSecret(value)) report(lineNumberForIndex(text, match.index), label, value);
      }
    }
  };
  scan(vendorTokenPatterns, () => true);
  if (!shouldScanCommittedPath(filePath)) return findings;
  scan([
    { label: "bearer token", pattern: bearerPattern },
    { label: "npm auth token", pattern: npmAuthTokenPattern },
  ], isSuspiciousSecretValue);
  scan(requestCredentialPatterns, (value) => !placeholderValuePattern.test(value) && !slugOrPathPattern.test(value));

  for (const [index, sourceLine] of lines.entries()) {
    const reportAssignment = (key, value) => {
      if (isSuspiciousSecretValue(value)) report(index + 1, `sensitive assignment (${key})`, value);
    };
    sensitiveAssignmentPattern.lastIndex = 0;
    for (let match; (match = sensitiveAssignmentPattern.exec(sourceLine));) {
      const [matched, key, keyQuote, separator, quote, value] = match;
      // Resume before the value: in `the token: API_KEY=…` it is an assignment of its own.
      sensitiveAssignmentPattern.lastIndex = match.index + matched.length - value.length - 2 * quote.length - (quote ? 0 : 1);
      if (!quote && !isUnquotedAssignment(filePath, sourceLine, { key, keyQuote, separator, value })) continue;
      if (keyQuote && isSlugEntry(key, value)) continue;
      reportAssignment(key, value);
    }
    for (const pattern of quotedLiteralPatterns) {
      for (const [, key, , value] of sourceLine.matchAll(pattern)) reportAssignment(key, value);
    }
  }

  return findings;
}

function isSlugEntry(key, value) {
  if (!slugKeyPattern.test(key) || !slugOrPathPattern.test(value)) return false;
  return !credentialSlugKeyPattern.test(key) || !/[0-9]/.test(value);
}

/**
 * Bare values count only where the syntax makes them literals: `KEY=value` lines, a shell `KEY=value` word anywhere
 * (after a prompt, `env`, `docker run -e`, `run:` or a Markdown delimiter), YAML, and `KEY: value` in prose.
 */
function isUnquotedAssignment(filePath, line, { key, keyQuote, separator, value }) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const isEnvName = /^[A-Z][A-Z0-9_]*$/.test(key);
  if (separator === "=") {
    if (new RegExp(`^\\s*(?:export\\s+)?${escapedKey}\\s*=`).test(line)) return true;
    // `$NAME` and `$(command)` are expansions, not literals.
    return isEnvName && !keyQuote && !/^\$[A-Za-z_({]/.test(value) && line.includes(`${key}=${value}`);
  }
  const isYaml = /\.ya?ml$/i.test(filePath);
  const isProse = isEnvName && /[0-9]/.test(value) && /\.(?:md|txt|toml|env)$|(?:^|\/)\.env/i.test(filePath);
  return (isYaml || isProse) && new RegExp(`^\\s*(?:-\\s+)?["']?${escapedKey}["']?\\s*:`).test(line);
}

export function scanCommittedFiles(repoRoot = process.cwd()) {
  const trackedFiles = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot });
  const files = trackedFiles
    .toString("utf8")
    .split("\0")
    .filter((filePath) => filePath && !binaryExtensionPattern.test(filePath));

  const findings = [];
  let scannedCount = 0;

  for (const filePath of files) {
    const fullPath = resolve(repoRoot, filePath);
    if (!existsSync(fullPath)) continue;
    const stats = statSync(fullPath);
    if (!stats.isFile()) continue;
    const buffer = readFileSync(fullPath);
    if (!isProbablyText(buffer)) continue;
    scannedCount += 1;
    findings.push(...findSecretFindingsInText(filePath, buffer.toString("utf8")));
  }

  return { scannedCount, findings };
}

function isSuspiciousSecretValue(value) {
  const trimmed = value.trim();
  if (trimmed.length < 12) return false;
  if (placeholderValuePattern.test(trimmed)) return false;
  if (nonSecretValuePattern.test(trimmed)) return false;
  return /[A-Za-z]/.test(trimmed) && /[0-9_-]/.test(trimmed);
}

function redactLine(line, value) {
  return line.replaceAll(value, () => redactValue(value)).trim();
}

function redactValue(value) {
  if (value.length <= 8) return "[REDACTED]";
  return `${value.slice(0, 3)}...[REDACTED]...${value.slice(-2)}`;
}

function lineNumberForIndex(text, index) {
  return text.slice(0, index).split(/\r?\n/).length;
}

function main() {
  const { scannedCount, findings } = scanCommittedFiles();
  if (findings.length > 0) {
    console.error("Committed-file secret scan failed:");
    for (const finding of findings) {
      console.error(`- ${finding.filePath}:${finding.line} ${finding.label}: ${finding.snippet}`);
    }
    process.exit(1);
  }

  console.log(`Committed-file secret scan passed for ${scannedCount} tracked text files.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
