import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  chmodSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { crc32, deflateSync } from "node:zlib";

// Everything here must load without node_modules: this file runs in `npm run validate:docs`, before any install.
import { CRON_INTERVALS_CLIENT } from "../shared/lib/cron-intervals-client.ts";
import { hardwareGpuLaunchArgs } from "../tests/helpers/gpu-launch-args.mjs";
import { checkHttpDelivery, isImmutableCachePolicy } from "./harbour/check-asset-delivery.mjs";
import { CHROME_PATH } from "./harbour/chrome-path.mjs";
import { LISTING_POLICY_PATH, SOCIAL_CARDS_PATH } from "./harbour/sync-listing-policy.mjs";
import { RUNTIME_ACTIVE_IDS, RUNTIME_SLIM } from "./harbour/sync-runtime.mjs";
import { SOURCE_PATHS } from "./harbour/sync-source.mjs";
import {
  findSecretFindingsInText,
  shouldScanCommittedPath,
} from "./check-committed-secrets.mjs";
import {
  checkMarkdownFiles,
  checkOnboardingDocs,
  findDocumentedNpmRunCommands,
  findOnboardingDocFindings,
  findPathReferencesInMarkdown,
  markdownAnchors,
} from "./check-doc-paths-and-scripts.mjs";
import {
  audioJsChunkPattern,
  checkCoreAudioIsolation,
  evaluateBundleBudgets,
  forbiddenCoreAudioMarkers,
} from "./check-bundle-size.mjs";
import { bundleBudgets as sharedBundleBudgets } from "./bundle-budgets.mjs";
import {
  discoverPharosApiConfig,
  loadWorktreeSharedPharosEnv,
  parseLoosePharosEnvFile,
  resolveLocalPharosEnv,
} from "./pharosville/local-api-env.mjs";
import { writeSharedPharosEnv } from "./pharosville/setup-local-api-key.mjs";
import { smokeEndpoint } from "./pharosville/smoke-local-api.mjs";
import { shutdownProcess, waitForHttp } from "./pharosville/smoke-dev-proxy.mjs";
import {
  changedValidationUpdatesFromPrePushInput,
  chooseValidationLane,
  collectChangedPaths,
  collectPrePushChangedPaths,
  parseChangedPaths,
  parseGitNameStatusPaths,
  parsePrePushUpdates,
} from "./pharosville/validate-changed.mjs";
import {
  parseArgs as parseWorktreeArgs,
  resolveWorktreePath,
  sanitizeSegment,
} from "./pharosville/new-worktree.mjs";
import {
  formatDate,
  sanitizeSlug,
  writePlanFile,
} from "./pharosville/new-agent-plan.mjs";
import {
  parseArgs as parseAgentInitArgs,
} from "./pharosville/agent-init.mjs";
import { nodeVersionSatisfies } from "./pharosville/onboard-agent.mjs";
import {
  buildRuntimeFactsMarkdown,
} from "./pharosville/generate-runtime-facts.mjs";
import {
  AUDIO_GATE_STEPS,
  DEPLOY_GATE_COMMANDS,
  evaluateHarbourLoad,
  formatGateVerdict,
  hasAudioChanges,
  runAudioGate,
} from "./pharosville/validate-deploy-gate.mjs";
import {
  DOCS_STATIC_CHECKS,
  SCRIPT_TEST_FILES,
  STATIC_CHECKS,
} from "./run-static-checks.mjs";
import {
  MAX_SVG_BYTES,
  findMediaFileProblems,
} from "./pharosville/media-formats.mjs";
import {
  checkViewportGate,
} from "./check-viewport-gate.mjs";
import {
  REQUIRED_PERMISSIONS_POLICY_FEATURES,
  SECURITY_HEADER_DEFINITIONS,
  SELF_ONLY_PERMISSIONS_POLICY_FEATURES,
  parseCloudflareHeaders,
  validateCsp,
  validateFunctionHeaders,
  validatePermissionsPolicy,
  validateStaticHeadersText,
} from "./pharosville/check-security-headers.mjs";
import {
  compareGithubReleaseState,
  parseChangelogReleases,
  parseVersionRegistry,
  validateReleaseContract,
} from "./pharosville/release-contract.mjs";
import {
  approvalPolicyForCollaborators,
  assertSafeBranchName,
  parseRepositorySlug,
  validateBranchProtection,
  validateBranchRulesetProtection,
  validateBranchRulesets,
} from "./pharosville/check-branch-protection.mjs";
import {
  RELEASE_ACTIONS_CREDENTIAL,
  RELEASE_DEPLOY_KEY_TITLE,
  validateReleaseCredentialState,
} from "./pharosville/check-release-credentials.mjs";

const packageJson = JSON.parse(readFileSync(resolve("package.json"), "utf8"));

function cleanGitEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("GIT_")));
}
// A pre-push hook in a linked worktree exports GIT_DIR, which would aim every fixture `git` below (and subjects such as
// hasAudioChanges, which read process.env themselves) at the real repository and its index.
const inheritedEnv = cleanGitEnv();
for (const key of Object.keys(process.env)) if (!(key in inheritedEnv)) delete process.env[key];

// Fixture repositories also ignore the operator's own git config (signing, hooks, templates).
const fixtureGitEnv = {
  ...inheritedEnv,
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_AUTHOR_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
const fixtureGit = (cwd, ...args) => execFileSync("git", args, {
  cwd, encoding: "utf8", env: fixtureGitEnv, stdio: ["ignore", "pipe", "ignore"],
}).trim();

function runCommand(command, args, { cwd = process.cwd(), env = inheritedEnv, input = "" } = {}) {
  return new Promise((done) => {
    const child = execFile(command, args, { cwd, env, encoding: "utf8" }, (error, stdout, stderr) => {
      done({ status: error ? error.code : 0, stdout, stderr });
    });
    child.stdin.on("error", () => {}); // the command may exit without reading stdin
    child.stdin.end(input);
  });
}
const runScript = (script, args, options) => runCommand(process.execPath, [resolve("scripts", script), ...args], options);

async function withTempDir(fn) {
  const directory = mkdtempSync(join(tmpdir(), "pharosville-guard-"));
  try {
    return await fn(directory);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

function writeFiles(root, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

function writeExecutable(path, lines) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${lines.join("\n")}\n`);
  chmodSync(path, 0o755);
}

/** Mirrors this checkout into `root` through symlinks, with `files` written as real files in place of the originals. */
function overlayCheckout(root, files) {
  const directories = new Set(["."]);
  for (const path of Object.keys(files)) {
    for (let parent = dirname(path); parent !== "."; parent = dirname(parent)) directories.add(parent);
  }
  for (const directory of [...directories].sort()) {
    mkdirSync(join(root, directory), { recursive: true });
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      if (!directories.has(path) && !(path in files)) symlinkSync(resolve(path), join(root, path));
    }
  }
  writeFiles(root, files);
}

/**
 * Just enough YAML for the files under .github: indented maps, block lists and block scalars, with comment lines dropped.
 * Returns the text under a key path (a scalar, or the dedented block), or null when any key is absent at its own level.
 */
function yamlAt(source, ...keys) {
  let lines = source.split("\n").filter((line) => line.trim() && !line.trim().startsWith("#"));
  for (const key of keys) {
    const start = lines.findIndex((line) => line === `${key}:` || line.startsWith(`${key}: `));
    if (start < 0) return null;
    const length = lines.slice(start + 1).findIndex((line) => /^\S/.test(line));
    const nested = lines.slice(start + 1, length < 0 ? undefined : start + 1 + length);
    const indent = Math.min(...nested.map((line) => line.search(/\S/)));
    lines = [lines[start].slice(key.length + 1).trim(), ...nested.map((line) => line.slice(indent))].filter(Boolean);
  }
  return lines.join("\n");
}

const yamlItems = (list) => list.split(/^(?=- )/m).map((item) => item.replace(/^- /, "  ").replace(/^ {2}/gm, ""));

function readWorkflow(file) {
  const source = readFileSync(join(".github/workflows", file), "utf8");
  const names = yamlAt(source, "jobs").match(/^[\w-]+(?=:$)/gm);
  return {
    source,
    jobs: Object.fromEntries(names.map((name) => {
      const job = yamlAt(source, "jobs", name);
      const steps = yamlItems(yamlAt(job, "steps")).map((step) => ({
        source: step, if: yamlAt(step, "if"), run: yamlAt(step, "run"), uses: yamlAt(step, "uses"),
      }));
      return [name, { source: job, steps }];
    })),
  };
}

const neutralValue = ["alpha", "beta", "gamma", "9876543210"].join("_");
const guardedEnvKeys = [
  "FAKE_GIT_COMMON_DIR",
  "FAKE_GIT_EXIT_CODE",
  "PATH",
  "PHAROS_API_BASE",
  "PHAROS_API_KEY",
];

function withEnvPatch(patch, fn) {
  const previous = new Map();
  for (const key of guardedEnvKeys) {
    previous.set(key, process.env[key]);
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || value === null) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  try {
    return fn();
  } finally {
    for (const key of guardedEnvKeys) {
      const value = previous.get(key);
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

/** A live-looking child process that never emits, for the smoke-script wait and shutdown helpers. */
function spawnedStub(state = {}) {
  return Object.assign(new EventEmitter(), { exitCode: null, pid: process.pid, signalCode: null }, state);
}

function releaseHeadingOnly(version) {
  return `# Changelog\n\n## ${version} - 2026-01-01 - Title\n\nNotes.\n`;
}

function createApiConfigFixture() {
  const root = mkdtempSync(join(tmpdir(), "pharosville-guard-"));
  const fakeBinDir = join(root, "fake-bin");
  const fakeGitPath = join(fakeBinDir, "git");
  const mainRoot = join(root, "main-worktree");
  const worktreeRoot = join(root, "linked-worktree");
  const commonDir = join(mainRoot, ".git");
  const worktreeEnvPath = join(worktreeRoot, ".env.local");
  const mainEnvPath = join(mainRoot, ".env.local");
  const sharedEnvPath = join(commonDir, "pharosville.env.local");

  mkdirSync(fakeBinDir, { recursive: true });
  mkdirSync(commonDir, { recursive: true });
  mkdirSync(worktreeRoot, { recursive: true });

  writeFileSync(
    fakeGitPath,
    [
      "#!/usr/bin/env bash",
      'if [ "$1" = "rev-parse" ] && [ "$2" = "--git-common-dir" ]; then',
      '  if [ -n "${FAKE_GIT_COMMON_DIR:-}" ]; then',
      '    printf "%s\\n" "$FAKE_GIT_COMMON_DIR"',
      "    exit 0",
      "  fi",
      '  exit "${FAKE_GIT_EXIT_CODE:-1}"',
      "fi",
      "exit 1",
      "",
    ].join("\n"),
  );
  chmodSync(fakeGitPath, 0o755);

  return {
    root,
    fakeBinDir,
    commonDir,
    mainEnvPath,
    sharedEnvPath,
    worktreeEnvPath,
    worktreeRoot,
    cleanup() {
      rmSync(root, { force: true, recursive: true });
    },
  };
}

test("committed-secret scan", () => {
  assert.equal(shouldScanCommittedPath("src/App.tsx"), true);
  assert.equal(shouldScanCommittedPath("node_modules/pkg/index.js"), false);
  assert.equal(shouldScanCommittedPath("dist/assets/app.js"), false);
  assert.equal(shouldScanCommittedPath("reports/output.json"), false);
  assert.equal(shouldScanCommittedPath("public/logo.png"), false);

  assert.equal(
    findSecretFindingsInText("docs/example.md", "PHAROS_API_KEY=<placeholder>").length,
    0,
  );
  assert.equal(
    findSecretFindingsInText("docs/example.md", 'PHAROS_API_KEY="my_test_key_1234"').length,
    0,
  );
  assert.equal(
    findSecretFindingsInText("src/example.ts", `PHAROS_API_KEY="${neutralValue}"`).length,
    1,
  );
  const embeddedPlaceholderValue = ["aB9kL2", "test", "8mN4pQ"].join("");
  assert.equal(
    findSecretFindingsInText("src/example.ts", `PHAROS_API_KEY="${embeddedPlaceholderValue}"`).length,
    1,
  );

  // Every credential below is assembled at runtime so this file passes the scan it tests.
  const credential = ["aB9kL2mN", "4pQ7rS1t", "U5vW8xY3"].join("");
  const labelsFor = (path, text) => findSecretFindingsInText(path, text).map((finding) => finding.label);
  for (const [path, text, label] of [
    ["config.json", `{"PHAROS_API_KEY": "${credential}"}`, "sensitive assignment (PHAROS_API_KEY)"],
    ["config.yml", `  PHAROS_API_KEY: ${credential}`, "sensitive assignment (PHAROS_API_KEY)"],
    ["docs/setup.md", `PHAROS_API_KEY: ${credential}`, "sensitive assignment (PHAROS_API_KEY)"],
    ["src/example.ts", `const apiKey = \`${credential}\`;`, "sensitive assignment (apiKey)"],
    ["src/example.ts", `use("${["github", "pat", `11AB_test_${credential}`].join("_")}")`, "GitHub fine-grained token"],
    ["src/example.ts", `use("${["ghp", `test_${credential}${credential}`].join("_")}")`, "GitHub token"],
    ["src/example.ts", `use("${["sk", `sample-${credential}${credential}`].join("-")}")`, "OpenAI-style API key"],
    ["docs/setup.md", `curl -H "${["Authorization: Basic", "dXNlcjpwYXNz"].join(" ")}"`, "basic authorization"],
    ["docs/setup.md", `curl -H 'X-API-Key: ${credential}'`, "API key header"],
    ["src/example.ts", `headers.set("X-API-Key", "${credential}")`, "API key header"],
    ["docs/setup.md", `https://api.example/v1?api_key=${credential}`, "API key in URL"],
    ["config.json", `{"privateKey": "0x${"ab12".repeat(16)}"}`, "sensitive assignment (privateKey)"],
  ]) {
    assert.deepEqual(labelsFor(path, text), [label], label);
    assert.equal(findSecretFindingsInText(path, text)[0].snippet.includes(credential), false, `${label} is redacted`);
  }
  for (const [path, text] of [
    ["data/contracts.json", `{"token": "0x${"ab12".repeat(10)}"}`],
    ["data/logos.json", '{"idrt-rupiah-token": "/logos/idrt-rupiah-token2.png", "gold-token": "usd1-world-liberty"}'],
    ["workflow.yml", "PHAROS_API_KEY: ${{ secrets.PHAROS_API_KEY }}"],
    ["src/example.ts", "const headers = { \"X-API-Key\": env.PHAROS_API_KEY_2, apiKey: config.api_key_2 };"],
    ["src/example.ts", "const token = `${prefix}-${id}-0001`;"],
    ["src/example.ts", 'const apiKey = env.PHAROS_API_KEY ?? ""; const token: string = config.token_2;'],
    ["src/example.ts", 'if (headers["x-token-kind"] === "world-liberty-2") return "x-api-key" in headers;'],
    ["src/example.ts", '{ "x-api-key": "upstream-value", "auth-token": "some-word-slug" }'],
    ["docs/setup.md", "- `PHAROS_API_KEY=<your-key> npm run dev`, `API_TOKEN=$OTHER_TOKEN_2 x`, `API_TOKEN=$(get-token-2) x`"],
    ["workflow.yml", "  - run: PHAROS_API_KEY=${{ secrets.PHAROS_API_KEY }} npm test"],
    [".npmrc", "//registry.npmjs.org/:_authToken=${NPM_TOKEN}"],
    ["docs/setup.md", "The secret: `RELEASE_TAG_SSH_KEY`, sent as `?api_key=<your-key>`."],
  ]) {
    assert.deepEqual(labelsFor(path, text), [], text);
  }

  // Ways a live key has slipped past this scan.
  const envKey = ["PHAROS", "API", "KEY"].join("_"), headerName = ["X", "API", "Key"].join("-");
  const digitFree = ["live", "abcd", "efgh", "ijkl", "mnop"].join("_"), hyphenated = ["ab12", "cd34", "ef56", "gh78"].join("-");
  const npmToken = ["npm", credential].join("_");
  const assignment = `sensitive assignment (${envKey})`;
  for (const [path, text, label, secret = credential] of [
    ["docs/setup.md", `- ${envKey}=${credential}`, assignment],
    ["docs/setup.md", `Run \`${envKey}=${credential} npm run dev\`.`, assignment],
    ["docs/setup.md", `$ ${envKey}=${credential} npm run dev`, assignment],
    ["docs/setup.md", `Set the token: ${envKey}=${credential}`, assignment],
    ["docs/setup.md", `env ${envKey}=${credential} npm run dev`, assignment],
    ["docs/setup.md", `docker run -e ${envKey}=${credential} image`, assignment],
    ["docs/setup.md", `docker run --env=${envKey}=${credential} image`, assignment],
    ["docs/setup.md", `docker run -e "${envKey}=${credential}" image`, assignment],
    ["config.yml", `      - run: ${envKey}=${credential} node foo.mjs`, assignment],
    ["config.yml", `run: ${envKey}=${credential} node foo.mjs`, assignment],
    ["config.yml", `  ${envKey}: ${digitFree}`, assignment, digitFree],
    ["config.yaml", `  "${envKey}": ${digitFree}`, assignment, digitFree],
    ["src/example.ts", `const key = process.env.${envKey} ?? "${credential}";`, `sensitive assignment (process.env.${envKey})`],
    ["src/example.ts", `const key = process.env.${envKey} || '${credential}';`, `sensitive assignment (process.env.${envKey})`],
    ["src/example.ts", `const key = process.env["${envKey}"] ?? "${credential}";`, assignment],
    ["src/example.ts", `const apiKey: string = "${credential}";`, "sensitive assignment (apiKey)"],
    ["src/example.ts", `let apiKey: string | undefined = "${credential}";`, "sensitive assignment (apiKey)"],
    ["src/example.ts", `headers["${headerName}"] = "${credential}";`, "API key header"],
    ["src/example.ts", `process.env["${envKey}"] = "${credential}";`, assignment],
    [".npmrc", `//registry.npmjs.org/:_authToken=${npmToken}`, "npm auth token", npmToken],
    [".npmrc", `registry=https://registry.npmjs.org/\n_authToken=${npmToken}`, "npm auth token", npmToken],
    ["config.json", `{"${envKey}": "${hyphenated}"}`, assignment, hyphenated],
    ["config.json", `{"apiKey": "${hyphenated}"}`, "sensitive assignment (apiKey)", hyphenated],
    ["config.json", `{"secret": "${hyphenated}"}`, "sensitive assignment (secret)", hyphenated],
    ["config.json", `{"api-key": "${hyphenated}"}`, "sensitive assignment (api-key)", hyphenated],
  ]) {
    assert.deepEqual(labelsFor(path, text), [label], `${path}: ${text}`);
    assert.equal(findSecretFindingsInText(path, text)[0].snippet.includes(secret), false, `${text} is redacted`);
  }
  // Generated and report paths skip the heuristics, never a vendor's own token prefix.
  const githubToken = ["ghp", `${credential}${credential}`].join("_");
  for (const path of ["reports/run.json", "tmp/x.txt", "src/generated/x.ts", "tests/snapshots/x.txt", "public/vendor.min.js"]) {
    assert.deepEqual(labelsFor(path, `{"${envKey}": "${credential}", "x": "${githubToken}"}`), ["GitHub token"], path);
  }
});

test("committed-secret scan reads every tracked text file", async () => {
  await withTempDir(async (root) => {
    const githubToken = ["ghp", "aB9kL2mN4pQ7rS1t".repeat(3)].join("_");
    writeFiles(root, { "reports/run.txt": `${githubToken}\n`, "docs/ok.md": "ok\n", "logo.png": githubToken });
    fixtureGit(root, "init", "-q");
    fixtureGit(root, "add", ".");
    const scan = () => runScript("check-committed-secrets.mjs", [], { cwd: root });
    const found = await scan();
    assert.equal(found.status, 1);
    assert.match(found.stderr, /^Committed-file secret scan failed:\n- reports\/run\.txt:1 GitHub token: ghp\.\.\.\[REDACTED\]\.\.\.1t\n$/);
    writeFiles(root, { "reports/run.txt": "ok\n" });
    assert.match((await scan()).stdout, /passed for 2 tracked text files/);
  });
});

test("documentation paths and scripts", () => {
  const markdown = [
    "Run `npm run typecheck`, then `npm run missing-command`, then `npm run -s typecheck`.",
    "See `src/App.tsx:12,18-20`, `docs/example-plan.md`, `agents/scratch-plan.md`, `src/missing.ts:12-18`, and [guide](./guide.md).",
  ].join("\n");

  assert.deepEqual(
    findDocumentedNpmRunCommands(markdown).map((command) => command.scriptName),
    ["typecheck", "missing-command", "typecheck"],
  );
  assert.deepEqual(
    findPathReferencesInMarkdown("docs/check.md", markdown).map((reference) => reference.target),
    ["./guide.md", "src/App.tsx", "docs/example-plan.md", "src/missing.ts"],
  );

  const repoRoot = resolve("/repo");
  const existingPaths = new Set([
    resolve(repoRoot, "docs/check.md"),
    resolve(repoRoot, "docs/guide.md"),
    resolve(repoRoot, "docs/example-plan.md"),
    resolve(repoRoot, "src/App.tsx"),
  ]);
  const result = checkMarkdownFiles({
    repoRoot,
    markdownFiles: [{ path: "docs/check.md", text: markdown }],
    packageScripts: new Set(["typecheck"]),
    exists: (filePath) => existingPaths.has(resolve(filePath)),
  });

  assert.deepEqual(
    result.missingScripts.map((finding) => finding.scriptName),
    ["missing-command"],
  );
  assert.deepEqual(
    result.missingPaths.map((finding) => join(finding.checkedPath)),
    ["src/missing.ts"],
  );

  const missingFrom = (path, text, existing) => checkMarkdownFiles({
    repoRoot,
    markdownFiles: [{ path, text }],
    packageScripts: new Set(),
    exists: (filePath) => existing.some((file) => resolve(repoRoot, file) === resolve(filePath)),
  }).missingPaths.map((finding) => finding.checkedPath);
  const guide = "docs/pharosville/GUIDE.md";
  assert.deepEqual(missingFrom(guide, "[Testing](TESTING.md)", ["docs/pharosville/TESTING.md"]), [], "links are relative to their document");
  assert.deepEqual(missingFrom(guide, "[Testing](TESTING.md)", ["TESTING.md"]), ["docs/pharosville/TESTING.md"]);
  assert.deepEqual(missingFrom(guide, "[Main](src/main.tsx) [Main](/src/main.tsx)", ["src/main.tsx"]), []);
  assert.deepEqual(missingFrom(guide, "[Gone](/src/gone.ts)", []), ["src/gone.ts"]);
  const rootReferences = [
    ".github/workflows/x.yml", ".agents/skills/x.md", ".githooks/pre-push.sh", "assets/harbour/x.png", "CHANGELOG.md", "index.html",
    "eslint.config.mjs", "playwright.dist.config.ts",
  ];
  for (const quote of ["`", ""]) {
    assert.deepEqual(missingFrom(guide, rootReferences.map((path) => `${quote}${path}${quote}`).join("\n"), []), rootReferences);
  }
  assert.deepEqual(missingFrom(guide, "Use `src/a.{ts,css}` and `src/{b,c/{d,e}}.ts`.", ["src/a.ts", "src/b.ts", "src/c/d.ts"]), ["src/a.css", "src/c/e.ts"]);
  assert.deepEqual(missingFrom(guide, "`functions/api/[[path]].ts`", ["functions/api/[[path]].ts"]), []);
  assert.deepEqual(missingFrom(guide, "[Gone](./gone.md 'A title') [Gone too](./gone2.md \"A title\")", []), [
    "docs/pharosville/gone.md", "docs/pharosville/gone2.md",
  ], "a titled link is still a link");

  // Anchors follow GitHub's heading slugs.
  const targetDoc = [
    "# Sync `pharos-watch` data (weekly)", "## API & keys", "## Repeated", "## Repeated", "### The [linked](https://example.com/x) one ##", '<a id="pinned"></a>',
    "```bash", "# not a heading", "```", "## `run <name>`", "## A_b, c.d: É",
  ].join("\n");
  assert.deepEqual([...markdownAnchors(targetDoc)], [
    "sync-pharos-watch-data-weekly", "api--keys", "repeated", "repeated-1", "the-linked-one", "pinned", "run-name", "a_b-cd-é",
  ]);
  const anchorsMissing = (text) => {
    const files = [{ path: guide, text: `# Guide\n${text}` }, { path: "docs/pharosville/TARGET.md", text: targetDoc }];
    const { missingAnchors, missingPaths } = checkMarkdownFiles({
      repoRoot, markdownFiles: files, packageScripts: new Set(),
      exists: (filePath) => [...files.map((file) => file.path), "src/main.tsx"].some((path) => resolve(repoRoot, path) === resolve(filePath)),
    });
    assert.deepEqual(missingPaths, []);
    return missingAnchors.map((finding) => `${finding.line} ${finding.target} ${finding.checkedPath}`);
  };
  assert.deepEqual(anchorsMissing([
    "[a](TARGET.md#api--keys) [b](./TARGET.md#repeated-1 'Title') [c](/docs/pharosville/TARGET.md#pinned) [d](#guide)",
    "[e](TARGET.md#a_b-cd-%C3%A9) [f](/src/main.tsx#L10) [g](https://example.com/x.md#gone)",
  ].join("\n")), []);
  assert.deepEqual(anchorsMissing("[a](TARGET.md#api-keys)\n[b](#gone 'Title') [c](TARGET.md#not-a-heading)"), [
    "2 TARGET.md#api-keys docs/pharosville/TARGET.md", "3 #gone docs/pharosville/GUIDE.md", "3 TARGET.md#not-a-heading docs/pharosville/TARGET.md",
  ]);
});

test("onboarding doc lint", () => {
  const onboardingLintFindings = findOnboardingDocFindings(
    "docs/pharosville/TESTING.md",
    "Store candidates in `output/pharosville/pixellab-prototypes/` and use /agents/ for planing artifacts.",
  );
  assert.equal(onboardingLintFindings.some((finding) => finding.id === "legacy-output-path"), true);
  assert.equal(onboardingLintFindings.some((finding) => finding.id === "planning-typo"), true);

  const onboardingCheck = checkOnboardingDocs({
    markdownFiles: [
      {
        path: "AGENTS.md",
        text: "Use /agents/ for planning artifacts.",
      },
      {
        path: "CLAUDE.md",
        text: "# Claude Guide",
      },
    ],
  });
  assert.equal(onboardingCheck.findings.some((finding) => finding.id === "agents-onboarding-link"), true);
  assert.equal(onboardingCheck.findings.some((finding) => finding.id === "claude-canonical-link"), true);
});

test("changed paths pick a validation lane", () => {
  assert.deepEqual(
    parseChangedPaths(" M README.md\0?? docs/pharosville/AGENT_ONBOARDING.md\0R  docs/b.md\0docs/a.md\0 M docs/c.md\0"),
    ["README.md", "docs/pharosville/AGENT_ONBOARDING.md", "docs/b.md", "docs/a.md", "docs/c.md"],
  );
  assert.deepEqual(
    parseGitNameStatusPaths("A\0docs/a.md\0D\0src/old.ts\0R100\0docs/old.md\0docs/new.md\0M\0docs/café -> tab\t.md\0"),
    ["docs/a.md", "src/old.ts", "docs/old.md", "docs/new.md", "docs/café -> tab\t.md"],
  );
  assert.equal(chooseValidationLane(["README.md", "docs/pharosville/CURRENT.md"]), "docs");
  assert.equal(chooseValidationLane(["README.md", "src/main.tsx"]), "full");
  assert.equal(chooseValidationLane([]), "none");
  assert.equal(chooseValidationLane(null), "full", "an unknown change set validates everything");
  assert.equal(chooseValidationLane(["AGENTS.md", "CLAUDE.md", "agents/new-plan.md"]), "docs");
  assert.equal(chooseValidationLane(["docs/pharosville/CURRENT.md", "functions/api/[[path]].ts"]), "full");
  assert.equal(chooseValidationLane(parseGitNameStatusPaths("D\0docs/old.md\0")), "docs");
  assert.equal(chooseValidationLane(parseGitNameStatusPaths("R100\0src/old.ts\0docs/old.md\0")), "full");
});

test("runtime facts", async () => {
  const runtimeFactsMarkdown = buildRuntimeFactsMarkdown();
  assert.match(runtimeFactsMarkdown, /^# PharosVille Runtime Facts/);
  assert.match(runtimeFactsMarkdown, /## API Allowlist/);
  assert.match(runtimeFactsMarkdown, /## Bundle Budgets/);
  assert.match(runtimeFactsMarkdown, /- Audio JS: raw <= /);
  assert.match(runtimeFactsMarkdown, /- Lazy CSS: raw <= /);
  assert.match(runtimeFactsMarkdown, /- Audio JS: raw <= \d+\.\d KiB \([\d,]+ B\), gzip <= \d+\.\d KiB \([\d,]+ B\)/);
  assert.match(runtimeFactsMarkdown, /- Lazy CSS: raw <= \d+\.\d KiB \([\d,]+ B\), gzip <= \d+\.\d KiB \([\d,]+ B\)/);
  const desktopRaw = sharedBundleBudgets.desktop.maxRawBytes.toLocaleString("en-US");
  const desktopGzip = sharedBundleBudgets.desktop.maxGzipBytes.toLocaleString("en-US");
  assert.match(runtimeFactsMarkdown, new RegExp(`- Harbour lazy chunk: raw <= .* \\(${desktopRaw} B\\), gzip <= .* \\(${desktopGzip} B\\)`));
  for (const workflow of readdirSync(".github/workflows")) {
    assert.equal(runtimeFactsMarkdown.includes(`\`${workflow}\` (`), true, `runtime facts must list ${workflow}`);
  }
  for (const poster of ["poster-960.avif", "poster-night-1600.webp"]) assert.equal(runtimeFactsMarkdown.includes(poster), true, poster);

  // Source the generator cannot read faithfully fails instead of producing wrong facts.
  {
    const read = (path) => readFileSync(path, "utf8");
    const factsFor = (path, content) => withTempDir((root) => {
      overlayCheckout(root, { [path]: content });
      return buildRuntimeFactsMarkdown({ repoRoot: root });
    });
    const systemsPath = "src/harbour/systems.ts";
    const registryPath = "shared/lib/pharosville-endpoint-registry.ts";
    const patchRegistry = (entry) => read(systemsPath).replace(/(export const SYSTEMS[\s\S]*?=\s*\[)/, `$1\n  ${entry}`);
    await Promise.all([
      factsFor(systemsPath, patchRegistry("// () => new RetiredSystem(),\n  /* () => new OtherSystem(), */"))
        .then((facts) => assert.equal(facts, runtimeFactsMarkdown, "commented-out systems are ignored")),
      assert.rejects(factsFor(systemsPath, patchRegistry("() => makeSystem(),")), /21 factories, 20 constructor names/),
      assert.rejects(factsFor("CHANGELOG.md", releaseHeadingOnly("v0.0.1")), /newest release is v0\.0\.1, but PHAROSVILLE_LATEST_VERSION is/),
      assert.rejects(factsFor("CHANGELOG.md", "# Changelog\n"), /newest release is missing/),
      assert.rejects(
        factsFor(registryPath, read(registryPath).replace("API_PATHS.mintBurnFlows()", "API_PATHS.mintBurnFlows({ hours: 24 })")),
        /Unhandled API path arguments: API_PATHS\.mintBurnFlows\(\{ hours: 24 \}\)/,
      ),
    ]);

    await withTempDir(async (root) => {
      const factsPath = "docs/pharosville/RUNTIME_FACTS.md";
      const stale = runtimeFactsMarkdown.replace("## API Allowlist", "## Stale Heading");
      overlayCheckout(root, { [factsPath]: stale });
      const runFacts = (...args) => runScript("pharosville/generate-runtime-facts.mjs", args, { cwd: root });
      const [help, typo, inlineValue, positional, check] = await Promise.all([
        runFacts("--help"), runFacts("--chek"), runFacts("--check=true"), runFacts("check"), runFacts("--check"),
      ]);
      assert.equal(help.status, 0);
      assert.match(help.stdout, /^Usage: /);
      for (const rejected of [typo, inlineValue, positional]) assert.equal(rejected.status, 1);
      assert.equal(check.status, 1);
      assert.match(check.stderr, /First difference, line \d+:\n- ## Stale Heading\n\+ ## API Allowlist/);
      assert.equal(readFileSync(join(root, factsPath), "utf8"), stale, "only a flagless run writes");
    });
  }
});

test("bundle budget patterns", () => {
  assert.equal(sharedBundleBudgets.desktop.label, "Harbour lazy chunk");
  assert.equal(sharedBundleBudgets.renderer.label, "Three.js renderer chunk");
  assert.equal(sharedBundleBudgets.renderer.required, true);
  assert.equal(sharedBundleBudgets.mountCss.label, "Harbour mount CSS");
  assert.equal(sharedBundleBudgets.mountCss.pattern.test("mount-C9OfkCUK.css"), true);
  assert.equal(sharedBundleBudgets.mountCss.pattern.test("sound-popover-C9OfkCUK.css"), false);
  assert.equal(sharedBundleBudgets.audioReverbWorklet.label, "Audio reverb worklet chunk");
  assert.equal(sharedBundleBudgets.audioReverbWorklet.required, true);
  assert.equal(sharedBundleBudgets.audioReverbWorklet.pattern.test("audio-reverb.worklet-D3k38M1f.js"), true);
  assert.equal(sharedBundleBudgets.audioReverbWorklet.pattern.test("audio-limiter.worklet-D3k38M1f.js"), false);
  assert.equal(audioJsChunkPattern.test("audio-reverb.worklet-D3k38M1f.js"), true);
  assert.equal(sharedBundleBudgets.audioWorklet.label, "Audio limiter worklet chunk");
  assert.equal(sharedBundleBudgets.audioWorklet.required, true);
  assert.equal(sharedBundleBudgets.audioWorklet.pattern.test("audio-limiter.worklet-D3k38M1f.js"), true);
  assert.equal(sharedBundleBudgets.audioWorklet.pattern.test("ambience--SybS837.js"), false);
  assert.equal(audioJsChunkPattern.test("ambience--SybS837.js"), true);
  assert.equal(audioJsChunkPattern.test("music-DgN5k15W.js"), true);
  assert.equal(audioJsChunkPattern.test("feed-CH_1L5kX.js"), true);
  assert.equal(audioJsChunkPattern.test("audio-shared-abc.js"), true);
  assert.equal(audioJsChunkPattern.test("audio-limiter.worklet-D3k38M1f.js"), true);
  assert.equal(audioJsChunkPattern.test("lamp-wave-abc.js"), false);
  assert.equal(audioJsChunkPattern.test("vendor-react-abc.js"), false);
  assert.deepEqual(forbiddenCoreAudioMarkers, [
    "registerProcessor",
    "pharos-lookahead-limiter",
    "audio-limiter.worklet",
    "pharos-fdn-reverb",
    "audio-reverb.worklet",
    "rain-stone-garden",
    "pine-wind-mole",
    "snow-stillness",
    "layer-c-water",
  ]);
});

test("content security policies", () => {
  assert.equal(
    validateCsp("default-src 'self'; script-src 'self' https://*.googletagmanager.com").some((finding) => finding.includes("wildcard")),
    true,
  );
  // The meshopt GLBs and SVG logos fail closed to procedural fallbacks under a
  // document policy without these two sources — the deployed lighthouse
  // regressed to the plain shell exactly this way. The JSON proxy's policy runs
  // no script and is not held to them.
  const apiCsp = "default-src 'self'; base-uri 'self'; object-src 'none'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'";
  assert.deepEqual(validateCsp(apiCsp), ["img-src missing blob:", "script-src missing 'wasm-unsafe-eval'"]);
  assert.deepEqual(validateCsp(apiCsp, { document: false }), []);
  // The live gate checks the proxy's real header, so hold the shipped one to it here too (v1.5.0's
  // deploy failed when the fixture said connect-src 'self' but the function still named the upstream).
  const shippedApiCsp = readFileSync(resolve("functions/api/[[path]].ts"), "utf8").match(/"content-security-policy": "([^"]+)"/)?.[1];
  assert.ok(shippedApiCsp, "functions/api/[[path]].ts declares the API content-security-policy");
  assert.deepEqual(validateCsp(shippedApiCsp, { document: false }), []);
  // A complete policy cannot gain unsafe execution, an external host, or a duplicate override.
  const documentCsp = apiCsp.replace("img-src 'self' data:", "img-src 'self' data: blob:").replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'");
  assert.deepEqual(validateCsp(documentCsp), []);
  for (const directive of ["script-src", "connect-src", "img-src", "style-src"]) {
    for (const source of ["'unsafe-inline'", "'unsafe-eval'", "https://example.com", "https:", "data:"]) {
      if (directive === "img-src" && source === "data:") continue;
      assert.ok(validateCsp(documentCsp.replace(`${directive} 'self'`, `${directive} 'self' ${source}`)).length > 0);
    }
  }
  assert.ok(validateCsp(`${documentCsp}; script-src 'self'`).some((finding) => finding.includes("duplicate")));
  assert.ok(validateCsp(`${documentCsp}; worker-src https://example.com`).length > 0);
  // What a document needs is not thereby allowed on the JSON proxy.
  assert.deepEqual(validateCsp(documentCsp, { document: false }), [
    "img-src uses unapproved source blob:",
    "script-src uses unapproved source 'wasm-unsafe-eval'",
  ]);
});

test("static security headers", () => {
  const shipped = readFileSync(resolve("public/_headers"), "utf8");
  assert.deepEqual(validateStaticHeadersText(shipped), []);
  const findingsFor = (text) => validateStaticHeadersText(text).join("\n");
  const swap = (from, to) => {
    assert.ok(shipped.includes(from), from);
    return shipped.replace(from, to);
  };

  // Each of these shipped a weaker response than the file seemed to promise, and passed.
  for (const [label, text, expected] of [
    ["colon-less line", swap("  X-Frame-Options: DENY", "  X-Frame-Options: DENY\n  Security policy"), /line \d+ is not a route.*Security policy/],
    ["colon-less line outside a route", `stray\n${shipped}`, /line 1 is not a route/],
    ["empty value", swap("X-Frame-Options: DENY", "X-Frame-Options:"), /line \d+ is not a route/],
    ["detached CSP", `${shipped}\n/\n  ! Content-Security-Policy\n`, /^\/ detaches CSP/m],
    ["detached in the root block", swap("  X-Frame-Options: DENY", "  X-Frame-Options: DENY\n  ! X-Frame-Options"), /^\/\* detaches X-Frame-Options/m],
    ["sub-route override", `${shipped}\n/embed\n  X-Frame-Options: SAMEORIGIN\n`, /^\/embed X-Frame-Options: must be DENY/m],
    ["unindented sub-route override", `${shipped}\n/embed\nContent-Security-Policy: default-src *\n`, /^\/embed CSP: default-src uses wildcard/m],
    ["duplicate header", swap("  X-Frame-Options: DENY", "  X-Frame-Options: ALLOWALL\n  X-Frame-Options: DENY"), /^\/\* repeats x-frame-options/m],
    ["duplicate route block", `${shipped}\n/*\n  Referrer-Policy: strict-origin-when-cross-origin\n`, /^\/\* repeats referrer-policy/m],
    ["missing header", swap("  X-Content-Type-Options: nosniff\n", ""), /^\/\* missing X-Content-Type-Options/m],
    ["undecodable glb", swap("  Content-Type: model/gltf-binary\n  Content-Encoding: br", "  Content-Type: model/gltf-binary"), /\*\.glb\.br content-encoding must be "br", found none/],
    ["missing pack block", swap("/harbour/_immutable/:hash/*.pack.br", "/harbour/_immutable/:hash/*.pak.br"), /\*\.pack\.br content-type must be/],
    ["uncached chunks", swap("/assets/*\n  Cache-Control: public, max-age=31536000, immutable", "/assets/*\n  Cache-Control: public, max-age=60"), /^\/assets\/\* cache-control must be/m],
    ["pinned registry", swap("/asset-registry.json\n  Cache-Control: public, max-age=0, must-revalidate", "/asset-registry.json\n  Cache-Control: public, max-age=31536000, immutable"), /^\/asset-registry\.json is a stable name/m],
  ]) assert.match(findingsFor(text), expected, label);

  // Callers that serve the file still get one value per header, without detach lines.
  const parsed = parseCloudflareHeaders("/a\n  X-One: 1\n  X-One: 2\n  ! X-Two\n/b\n  X-Three: a:b\n");
  assert.deepEqual([...parsed].map(([route, headers]) => [route, [...headers]]), [["/a", [["x-one", "2"]]], ["/b", [["x-three", "a:b"]]]]);
});

test("security header values are matched whole", () => {
  const findings = (name, value) => SECURITY_HEADER_DEFINITIONS[name].findings(value);
  for (const [name, good, bad] of [
    ["strict-transport-security", ["max-age=31536000; includeSubDomains; preload", "Max-Age=63072000; PRELOAD; includesubdomains"],
      ["max-age=0; includeSubDomains; preload", "max-age=31535999; includeSubDomains; preload", "max-age=31536000", "max-age=31536000; preload", "x-max-age=31536000; includeSubDomains; preload", "max-age=31536000; max-age=0; includeSubDomains; preload"]],
    ["cross-origin-opener-policy", ["same-origin"], ["same-origin-allow-popups", "unsafe-none"]],
    ["cross-origin-resource-policy", ["same-origin"], ["same-site", "not-same-origin"]],
    ["x-content-type-options", ["nosniff"], ["nosniff, sniff"]],
    ["x-frame-options", ["DENY", "deny"], ["ALLOW-FROM https://deny.evil", "SAMEORIGIN"]],
    ["referrer-policy", ["strict-origin-when-cross-origin"], ["unsafe-url, strict-origin-when-cross-origin"]],
  ]) {
    for (const value of good) assert.deepEqual(findings(name, value), [], `${name}: ${value}`);
    for (const value of bad) assert.ok(findings(name, value).length > 0, `${name}: ${value}`);
  }
});

test("the Pages Functions repeat the static security policy", () => {
  const staticText = readFileSync(resolve("public/_headers"), "utf8");
  const read = (path) => readFileSync(resolve("functions", path), "utf8");
  const sources = { shared: read("_shared.ts"), api: read("api/[[path]].ts"), log: read("_log.ts") };
  assert.deepEqual(validateFunctionHeaders(sources, staticText), []);
  for (const [key, from, to, expected] of [
    ["shared", '  "cross-origin-opener-policy": "same-origin",\n', "", /_shared\.ts cross-origin-opener-policy differs/],
    ["shared", "camera=()", "camera=(self)", /_shared\.ts permissions-policy differs/],
    ["api", "img-src 'self' data:", "img-src 'self' data: blob:", /\[\[path\]\]\.ts CSP: img-src uses unapproved source blob:/],
    ["log", "default-src 'none'", "default-src 'self'", /_log\.ts CSP must be/],
    ["log", '"no-store"', '"public, max-age=60"', /_log\.ts cache-control must be no-store/],
    ["shared", '  "cross-origin-opener-policy": "same-origin",\n', "", /_log\.ts must send cross-origin-opener-policy/],
    ["shared", "Object.entries(BASE_SECURITY_RESPONSE_HEADERS)", "[]", /_log\.ts must send cross-origin-opener-policy/],
    ["log", "return withSecurityHeaders(new Response(null, { status: 204 }), LOG_SECURITY_RESPONSE_HEADERS)", "return new Response(null, { status: 204, headers: LOG_SECURITY_RESPONSE_HEADERS })", /_log\.ts must send cross-origin-opener-policy/],
    ["log", "return jsonErrorResponse(message, status, LOG_SECURITY_RESPONSE_HEADERS, headers)", "return Response.json({ error: message }, { status, headers })", /_log\.ts must send cross-origin-opener-policy/],
    ["log", '  "cache-control": "no-store",', '  "cache-control": "no-store",\n  "cross-origin-opener-policy": "unsafe-none",', /_log\.ts must send cross-origin-opener-policy/],
    ["log", ', { Allow: "POST" }', "", /_log\.ts 405 must send Allow: POST/],
    ["log", 'Allow: "POST"', 'Allow: "GET"', /_log\.ts 405 must send Allow: POST/],
    ["log", "LOG_SECURITY_RESPONSE_HEADERS, headers)", "LOG_SECURITY_RESPONSE_HEADERS)", /_log\.ts 405 must send Allow: POST/],
  ]) {
    assert.ok(sources[key].includes(from), from);
    assert.match(validateFunctionHeaders({ ...sources, [key]: sources[key].replace(from, to) }, staticText).join("\n"), expected);
  }
});

test("permissions policy", () => {
  assert.equal(validatePermissionsPolicy("autoplay=(), camera=()").some((finding) => finding.includes("display-capture")), true);
  assert.equal(REQUIRED_PERMISSIONS_POLICY_FEATURES.includes("screen-wake-lock"), true);
  // Stay mode's two features are self-only: denying them breaks Stay in production,
  // and opening them to other origins (`*`) is refused like any other widening.
  {
    const denyAll = REQUIRED_PERMISSIONS_POLICY_FEATURES.map((feature) => `${feature}=()`).join(", ");
    const stayPolicy = REQUIRED_PERMISSIONS_POLICY_FEATURES
      .map((feature) => `${feature}=${SELF_ONLY_PERMISSIONS_POLICY_FEATURES.includes(feature) ? "(self)" : "()"}`)
      .join(", ");
    assert.deepEqual(validatePermissionsPolicy(stayPolicy), []);
    assert.deepEqual(validatePermissionsPolicy(denyAll), [
      "fullscreen must be self-only with (self)",
      "screen-wake-lock must be self-only with (self)",
    ]);
    assert.deepEqual(validatePermissionsPolicy(stayPolicy.replace("fullscreen=(self)", "fullscreen=*")), [
      "fullscreen must be self-only with (self)",
    ]);
    assert.deepEqual(validatePermissionsPolicy(stayPolicy.replace("camera=()", "camera=(self)")), [
      "camera must be denied with ()",
    ]);
    assert.deepEqual(validatePermissionsPolicy(`${stayPolicy}, hid=(), bluetooth=(self)`), []);
    for (const [entry, finding] of [
      ["bluetooth=*", "bluetooth must be denied with () or self-only with (self)"],
      ['bluetooth=(self "https://example.com")', "bluetooth must be denied with () or self-only with (self)"],
      ["camera=*", "duplicate camera"],
      ["bluetooth", 'malformed entry "bluetooth"'],
      ["", 'malformed entry ""'],
    ]) assert.deepEqual(validatePermissionsPolicy(`${stayPolicy}, ${entry}`), [finding], entry);
  }
});

test("viewport gate", () => {
  const viewportGateSource = [
    "export const MIN_LONG_SIDE_PX = 720;",
    "export const MIN_SHORT_SIDE_PX = 600;",
  ].join("\n");
  const viewportGateEntry = [
    'import { canViewportShowMap, isWidescreenViewport } from "./systems/viewport-gate";',
    'import { dismissPoster } from "./harbour/app/poster";',
    "const screenCapable = isWidescreenViewport(window.screen.width, window.screen.height);",
    "const next = screenCapable && canViewportShowMap(window.innerWidth, window.innerHeight);",
    'if (!next) { void import("./welcome-handoff"); return; }',
    'for (const hint of document.querySelectorAll("link[data-pv-preload]")) hint.rel = "modulepreload";',
    'void import("./harbour/app/react-entry");',
  ].join("\n");
  const viewportGateWelcome = 'import { MIN_LONG_SIDE_PX } from "./systems/viewport-gate";\nimport { canonicalSubjectUrl } from "../shared/lib/selection-link";';
  const viewportGateCheck = checkViewportGate({
    gateSource: viewportGateSource,
    entrySource: viewportGateEntry,
    welcomeSource: viewportGateWelcome,
  });
  assert.deepEqual(viewportGateCheck.errors, []);
  assert.deepEqual(viewportGateCheck.gate, {
    longSide: 720,
    shortSide: 600,
  });

  const driftedViewportGateCheck = checkViewportGate({
    gateSource: viewportGateSource,
    entrySource: viewportGateEntry.replace(
      'import("./harbour/app/react-entry")',
      'import("./world")',
    ),
    welcomeSource: viewportGateWelcome,
  });
  assert.deepEqual(driftedViewportGateCheck.errors, [
    "src/main.tsx must lazy-import ./harbour/app/react-entry after the viewport gate.",
    "src/main.tsx may import only the shell, the gate, the poster, the welcome and (lazily) the world: ./world.",
  ]);
  assert.deepEqual(checkViewportGate({
    gateSource: viewportGateSource,
    entrySource: `${viewportGateEntry}\nimport { Engine } from "./harbour/engine/engine";\nmatchMedia("(orientation: portrait)");`,
    welcomeSource: viewportGateWelcome,
  }).errors, [
    "src/main.tsx must not gate on (orientation: portrait); both gate halves are size tests.",
    "src/main.tsx may import only the shell, the gate, the poster, the welcome and (lazily) the world: ./harbour/engine/engine.",
    "src/main.tsx must not statically import the Harbour runtime (only ./harbour/app/poster).",
  ]);
  // The world's hints wake only past the denied branch; the welcome's module stays off the world.
  assert.deepEqual(checkViewportGate({
    gateSource: viewportGateSource,
    entrySource: viewportGateEntry.replace('if (!next) { void import("./welcome-handoff"); return; }\n', "").replace("void import", 'if (!next) return;\nvoid import'),
    welcomeSource: viewportGateWelcome,
  }).errors, ["src/main.tsx must activate the inert world hints (data-pv-preload) only after the denied branch returns."]);
  assert.deepEqual(checkViewportGate({
    gateSource: viewportGateSource,
    entrySource: viewportGateEntry,
    welcomeSource: `${viewportGateWelcome}\nimport { HarbourApp } from "./harbour/app/harbour-app";`,
  }).errors, ["src/welcome-handoff.ts loads below the gate and may import only the gate and the subject codec: ./harbour/app/harbour-app."]);
  assert.throws(
    () => checkViewportGate({
      gateSource: "export const MIN_LONG_SIDE_PX = 720;",
      entrySource: viewportGateEntry,
      welcomeSource: viewportGateWelcome,
    }),
    /Could not parse the size-profile thresholds/,
  );

  const viewportErrors = (patch) => checkViewportGate({
    gateSource: viewportGateSource, entrySource: viewportGateEntry, welcomeSource: viewportGateWelcome, ...patch,
  }).errors;
  const commented = `/* import { Engine } from "./harbour/engine/engine"; */\n// orientation: portrait, see "https://example.com"\n${viewportGateEntry}`;
  assert.deepEqual(viewportErrors({ entrySource: commented }), [], "comments are not code");
  assert.deepEqual(viewportErrors({
    entrySource: viewportGateEntry.replace("(window.innerWidth, window.innerHeight)", "(\n  window.innerWidth,\n  window.innerHeight,\n)"),
  }), [], "a wrapped call is the same call");
  for (const statement of ['import "./harbour/app/react-entry";', 'import * as world from "./harbour/app/react-entry";', 'export * from "./harbour/app/react-entry";']) {
    assert.deepEqual(viewportErrors({ entrySource: `${statement}\n${viewportGateEntry}` }), [
      "src/main.tsx must not statically import the Harbour runtime (only ./harbour/app/poster).",
    ], statement);
  }
  for (const branch of [
    "", " if (page) { return; }", " // return;", " if (page) return;", " if (page)\n return;", " if (page) stop(); else return;",
    " if (page) { stop(); } else return;", " while (page) return;", " for (const x of y) return;", ' note("; return;");',
  ]) {
    assert.deepEqual(viewportErrors({ entrySource: viewportGateEntry.replace(" return; }", `${branch}\n}`) }), [
      "src/main.tsx must end its denied branch, if (!next), with return;.",
    ], `denied branch ending in "${branch}"`);
  }
  for (const branch of [" if (page) stop(); return;", " if (page) { stop(); } return;", ' note("}"); return;', " load().then(() => { stop(); });\n return ;"]) {
    assert.deepEqual(viewportErrors({ entrySource: viewportGateEntry.replace(" return; }", `${branch}\n}`) }), [], `denied branch ending in "${branch}"`);
  }
  for (const [statement, name] of [
    ['fetch("/api/stablecoins");', "fetch()"], ['window.fetch?.("/api/stablecoins");', "fetch()"],
    ['new Worker(new URL("./harbour/x.ts", location.href));', "new Worker()"], ["new window.SharedWorker(url);", "new Worker()"],
    ['import.meta.glob("./harbour/*.ts");', "import.meta.glob"],
  ]) {
    for (const [key, path, source] of [["entrySource", "src/main.tsx", viewportGateEntry], ["welcomeSource", "src/welcome-handoff.ts", viewportGateWelcome]]) {
      assert.deepEqual(viewportErrors({ [key]: `${source}\n${statement}` }), [`${path} runs before or below the gate and must not use ${name}.`], statement);
      assert.deepEqual(viewportErrors({ [key]: `${source}\n// ${statement}\nprefetch();` }), [], "comments and other names are allowed");
    }
  }
  assert.deepEqual(viewportErrors({ entrySource: `void import("./harbour/app/react-entry");\n${viewportGateEntry}` }), [
    "src/main.tsx must import the world only after the denied branch returns.",
  ]);
  assert.deepEqual(viewportErrors({ gateSource: `${viewportGateSource}\nmatchMedia("(orientation: landscape)");` }), [
    "src/systems/viewport-gate.ts must not gate on (orientation: portrait); both gate halves are size tests.",
  ]);

  // The stylesheet repeats the window half of the gate for the first paint.
  const shellCss = readFileSync("public/arrival-shell.css", "utf8");
  const pickOnce = /must pick the first paint with one @media rule: 720×600 or 600×720/;
  for (const [label, from, to, error] of [
    ["narrower threshold", "(min-width: 720px) and (min-height: 600px)", "(min-width: 700px) and (min-height: 600px)", pickOnce],
    ["one way up only", ", (min-width: 600px) and (min-height: 720px)", "", pickOnce],
    ["orientation query", "(min-width: 720px) and (min-height: 600px)", "(orientation: landscape)", /must not use an orientation media query/],
    ["arrival shown by default", ":is(#root, .pv-poster) { display: none; }", ":is(#root, .pv-poster) { display: block; }", /must hide #root by default/],
  ]) {
    assert.equal(shellCss.includes(from), true, label);
    assert.match(viewportErrors({ shellCssSource: shellCss.replace(from, to) }).join("\n"), error, label);
  }
  assert.match(viewportErrors({ gateSource: viewportGateSource.replace("720", "800") }).join("\n"), /800×600 or 600×800/);
});

test("package scripts", () => {
  assert.equal(
    packageJson.scripts["check:security-headers:static"],
    "node scripts/pharosville/check-security-headers.mjs --static",
  );
  assert.equal(packageJson.scripts["validate:docs"], "node scripts/run-static-checks.mjs --docs");
  assert.equal(
    packageJson.scripts["validate:verify"],
    "node scripts/run-static-checks.mjs && npm run typecheck && npm run lint && npm test",
  );
  assert.equal(
    packageJson.scripts["validate:build"],
    "npm run build && npm run check:bundle-size && npm run perf:bytes && npm run check:asset-registry",
  );
  assert.equal(packageJson.scripts["validate"], "npm run validate:verify && npm run validate:build");
  assert.equal(packageJson.scripts["validate:release"], "npm run validate:deploy-gate");
  assert.equal(packageJson.scripts["test"], "vitest run --project pose-budget --project suite --project archipelago");
  assert.equal(packageJson.scripts["test:world"], "vitest run --project world-compile");
  assert.match(packageJson.scripts["audio:gate"], /--stage p4-garden/);
  for (const retired of ["audio:gate:p1", "audio:gate:p2", "perf:extras", "perf:supersample", "smoke:links"]) {
    assert.equal(packageJson.scripts[retired], undefined, `retired script must stay absent: ${retired}`);
  }
  const docsCheckNames = DOCS_STATIC_CHECKS.map((check) => check.name);
  assert.equal(docsCheckNames.includes("check:security-headers:static"), true);
  assert.equal(docsCheckNames.includes("check:security-headers"), false);
  assert.equal(docsCheckNames.includes("check:committed-secrets"), true, "docs-only changes still get the secret scan");
});

test("static check runner reports failures", async () => {
  {
    const runChecks = (code) => runCommand(process.execPath, ["--input-type=module", "-e", [
      'import { runStaticChecks } from "./scripts/run-static-checks.mjs";',
      `await runStaticChecks({ checks: [{ name: "probe", args: ["--input-type=module", "-e", ${JSON.stringify(code)}] }] });`,
    ].join("\n")]);
    const [passed, failed] = await Promise.all([runChecks(""), runChecks('import "pharosville-absent-package"')]);
    assert.match(passed.stdout, /\[PASS\] probe/);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /\[FAIL \(exit 1\)\] probe[\s\S]*Hint: a dependency is missing; run npm ci/);
    assert.equal(failed.stdout.includes("FAIL"), false);
  }
  // Only the docs lane adds a check's relaxed arguments.
  assert.deepEqual(STATIC_CHECKS.filter((check) => check.docsArgs).map((check) => [check.name, check.docsArgs]), [["check:pharos-watch-sync", ["--docs"]]]);
  const lane = (docs) => runCommand(process.execPath, ["--input-type=module", "-e", [
    'import { runStaticChecks } from "./scripts/run-static-checks.mjs";',
    `await runStaticChecks({ docs: ${docs}, checks: [{ name: "probe", args: ["-p", "process.argv.length"], docsArgs: ["relaxed"] }] });`,
  ].join("\n")]);
  const [docsLane, fullLane] = await Promise.all([lane(true), lane(false)]);
  assert.match(docsLane.stdout, /\(node -p process\.argv\.length relaxed\)\n2\n/);
  assert.match(fullLane.stdout, /\(node -p process\.argv\.length\)\n1\n/);
});

// `validate:docs` runs without node_modules; only that case may skip, never CI.
const eslintMissing = (() => {
  if (process.env.CI) return false;
  try { import.meta.resolve("eslint"); return false; } catch { return "eslint is not installed"; }
})();

test("ESLint import boundaries", { skip: eslintMissing }, async () => {
  const { ESLint } = await import("eslint");
  // ESLint import boundaries, probed against the real config.
  {
    const eslint = new ESLint();
    const ruleFor = async (filePath, code) => (await eslint.lintText(code, { filePath }))[0].messages[0]?.ruleId ?? null;
    await Promise.all([
      ["shared/a/b/c/d/x.ts", 'import "../../../../../src/main";', "no-restricted-imports"],
      ["shared/lib/x.mjs", 'import "../../functions/index";', "no-restricted-imports"],
      ["shared/lib/x.mts", 'import "three/webgpu";', "no-restricted-imports"],
      ["shared/lib/x.ts", "export const width = window.innerWidth;", "no-restricted-globals"],
      ["shared/lib/x.ts", 'import "./source";', null],
      ["functions/x.ts", 'import "zod";', "no-restricted-imports"],
      ["functions/x.ts", 'import "react-dom/server";', "no-restricted-imports"],
      ["functions/x.ts", 'import "../src/error-diagnostic";', null],
      ["src/harbour/engine/x.ts", 'import "../ui/places";', "no-restricted-imports"],
      ["src/harbour/layout/x.ts", 'import "@/harbour/ui/places";', "no-restricted-imports"],
      ["src/harbour/fleet/shaders/x.ts", 'import "../../ui/places";', "no-restricted-imports"],
      ["src/harbour/fleet/x.tsx", 'import type {} from "../ui";', "no-restricted-imports"],
      ["src/harbour/engine/x.ts", 'import "../model/events";', null],
      ["src/harbour/app/x.ts", 'import "../ui/places";', null],
    ].map(async ([filePath, code, rule]) => assert.equal(await ruleFor(filePath, code), rule, `${filePath}: ${code}`)));
    for (const scratch of ["agents", ".agents", ".codex", ".superpowers"]) {
      assert.equal(await eslint.isPathIgnored(`${scratch}/probe.mjs`), true, scratch);
    }
  }
});

test("static checks and script tests have one authority", () => {
  for (const check of STATIC_CHECKS) {
    // The script-test list lives in run-static-checks.mjs alone, so package.json calls back into it.
    if (check.name === "test:script-tests") continue;
    assert.equal(
      packageJson.scripts[check.name],
      `node ${check.args.join(" ")}`,
      `STATIC_CHECKS entry ${check.name} must match package.json`,
    );
  }
  const checkNames = STATIC_CHECKS.map((check) => check.name);
  assert.equal(new Set(checkNames).size, checkNames.length, "no static check runs twice");
  for (const name of ["check:wreck-capacity", "check:runtime-media", "check:harbour-contracts"]) assert.equal(checkNames.includes(name), true, name);
  assert.equal(packageJson.scripts["test:script-tests"], "node scripts/run-static-checks.mjs --script-tests");
  const testFiles = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "scripts/*.test.mjs"], { encoding: "utf8" })
    .split("\n").filter((file) => file && existsSync(file));
  assert.deepEqual([...SCRIPT_TEST_FILES, "scripts/check-guards.test.mjs"].sort(), testFiles.sort(), "every script test is registered");
  assert.deepEqual(STATIC_CHECKS.find((check) => check.name === "test:script-tests").args, ["--test", ...SCRIPT_TEST_FILES]);
});

test("deploy gate covers every CI pre-deploy step", () => {
  const normalizeCommand = ([command, args]) => [command === process.execPath ? "node" : command, ...args].join(" ");
  const expandScript = (command) => command.split("&&").map((part) => part.trim()).flatMap((part) => {
    const match = part.match(/^npm run (validate:(?:verify|build))$/);
    return match ? expandScript(packageJson.scripts[match[1]]) : [part];
  });
  const deployGateCommandList = DEPLOY_GATE_COMMANDS.map(normalizeCommand);
  assert.equal(deployGateCommandList.includes("npm run test:world"), true);
  assert.equal(deployGateCommandList.includes("npm run perf:bytes"), false, "deploy gate must not double-run perf:bytes");
  for (const step of expandScript(packageJson.scripts["validate"])) {
    if (step === "npm run perf:bytes") continue; // the perf tripwire runs it
    assert.equal(deployGateCommandList.includes(step), true, `DEPLOY_GATE_COMMANDS missing validate step: ${step}`);
  }
});

test("deploy gate command line and audio arm", async () => {
  const audioScripts = ["scripts/audio/check-worklet-csp.mjs", "scripts/audio/mix-report.mjs"];
  assert.deepEqual(AUDIO_GATE_STEPS.map((step) => step.script), audioScripts);
  for (const script of audioScripts) assert.equal(existsSync(script), true, script);
  assert.match(AUDIO_GATE_STEPS[1].args({ reportPath: "report.json" }).join(" "), /^--stage p4-garden --hybrid --scenes \S+ --out report\.json$/);
  assert.deepEqual(AUDIO_GATE_STEPS[0].args({ dist: resolve("scripts") }), ["--dist", resolve("scripts")], "the worklet check reads the given build");
  for (const dist of [undefined, resolve("absent-build")]) assert.deepEqual(AUDIO_GATE_STEPS[0].args({ dist }), []);

  await withTempDir(async (root) => {
    const env = { ...inheritedEnv, CI: "", GITHUB_ACTIONS: "" };
    const gate = (args, extra = {}) => runScript("pharosville/validate-deploy-gate.mjs", args, { cwd: root, env: { ...env, ...extra } });
    const [help, unknown, ci] = await Promise.all([gate(["--help"]), gate(["--bogus"]), gate(["--audio-only"], { CI: "1" })]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /^Usage: /);
    assert.equal(unknown.status, 1);
    assert.equal(ci.status, 78, "a skipped audio arm is not a pass");
    assert.match(ci.stdout, /SKIP_AUDIO_CI/);

    const previous = { CI: process.env.CI, GITHUB_ACTIONS: process.env.GITHUB_ACTIONS };
    delete process.env.CI;
    delete process.env.GITHUB_ACTIONS;
    try {
      const ran = [], lastArgs = {};
      const audio = (codes, options) => runAudioGate({ cwd: root, out: join(root, "out"), force: true, ...options }, {
        chromePath: process.execPath,
        run: async (_cwd, script, args) => { ran.push(script); lastArgs[script] = args; return codes[script] ?? 0; },
      });
      assert.equal(await audio({}, { force: false }), 0, "nothing audio-scoped changed");
      assert.deepEqual(ran, []);
      assert.equal(await audio({}), 0);
      assert.deepEqual(ran.splice(0), audioScripts);
      assert.deepEqual(lastArgs[audioScripts[0]], []);
      assert.equal(await audio({}, { dist: root }), 0);
      assert.deepEqual(lastArgs[audioScripts[0]], ["--dist", root]);
      await assert.rejects(audio({ [audioScripts[0]]: 1 }), /check-worklet-csp\.mjs\) exited 1/);
      await assert.rejects(audio({ [audioScripts[1]]: 78 }), /mix-report\.mjs\) exited 78/);
      assert.equal(await runAudioGate({ cwd: root, out: root, force: true }, { chromePath: join(root, "absent") }), 78);
    } finally {
      for (const [key, value] of Object.entries(previous)) if (value !== undefined) process.env[key] = value;
    }
  });
  // shared-browser.mjs needs Playwright, so it cannot be imported here; its source must take the path from chrome-path.mjs.
  const sharedBrowserSource = readFileSync("scripts/harbour/shared-browser.mjs", "utf8");
  assert.match(sharedBrowserSource, /^import \{ CHROME_PATH \} from "\.\/chrome-path\.mjs";$/m);
  assert.match(sharedBrowserSource, /^export \{ CHROME_PATH \};$/m);
  assert.match(sharedBrowserSource, /\bspawn\(CHROME_PATH,/);
  for (const literal of [CHROME_PATH, "/opt/google/", "Google Chrome.app"]) assert.equal(sharedBrowserSource.includes(literal), false, `second Chrome path: ${literal}`);
  // A failed close must not skip the next one or leave the capture lock held.
  for (const file of ["scripts/harbour/check-asset-delivery.mjs", "scripts/pharosville/validate-deploy-gate.mjs"]) {
    const closes = readFileSync(file, "utf8").match(/await (?:page|context|browser)\?\.close\(\).*$/gm);
    assert.equal(closes.length, 2, file);
    for (const close of closes) assert.match(close, /\.close\(\)\.catch\(\(\) => \{\}\);$/, file);
  }
});

test("audio change scope", () => {
  // Audio changes are scoped: docs/UI-only diffs skip, audio-scoped paths gate; a non-git tree fails cleanly.
  {
    const notGit = mkdtempSync(join(tmpdir(), "pharosville-no-git-"));
    try {
      assert.equal(hasAudioChanges(notGit), false);
    } finally {
      rmSync(notGit, { recursive: true, force: true });
    }
    const repo = mkdtempSync(join(tmpdir(), "pharosville-audio-scope-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
      const track = (rel) => {
        mkdirSync(resolve(repo, rel, ".."), { recursive: true });
        writeFileSync(resolve(repo, rel), "x\n");
        execFileSync("git", ["add", rel], { cwd: repo, stdio: "ignore" });
      };
      track("src/harbour/keep");
      track("scripts/keep");
      track("public/keep");
      assert.equal(hasAudioChanges(repo), false);
      const touch = (rel) => {
        mkdirSync(resolve(repo, rel, ".."), { recursive: true });
        writeFileSync(resolve(repo, rel), "x\n");
        return hasAudioChanges(repo);
      };
      assert.equal(touch("docs/only.md"), false);
      assert.equal(touch("src/harbour/audio/engine/scope.ts"), true);
      rmSync(resolve(repo, "src"), { recursive: true, force: true });
      assert.equal(hasAudioChanges(repo), false);
      assert.equal(touch("scripts/audio/scope.mjs"), true);
      rmSync(resolve(repo, "scripts"), { recursive: true, force: true });
      assert.equal(touch("vite.config.ts"), true);
      rmSync(resolve(repo, "vite.config.ts"), { force: true });
      assert.equal(touch("public/_headers"), true);
      rmSync(resolve(repo, "public"), { recursive: true, force: true });
      assert.equal(touch("scripts/bundle-budgets.mjs"), true);
      rmSync(resolve(repo, "scripts"), { recursive: true, force: true });
      for (const scoped of ["public/harbour/audio/manifest.json", "scripts/vite/plugin.ts", "src/harbour/ui/harbour-report/AudioRitePlayer.tsx"]) {
        assert.equal(touch(scoped), true, scoped);
        rmSync(resolve(repo, scoped));
      }
      assert.equal(hasAudioChanges(repo), false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }

    // A committed branch with a `main` ref evaluates working-tree status without the
    // leading-space porcelain bug; tracked modifications/deletions and audio-wired UI files gate.
    const mainRepo = mkdtempSync(join(tmpdir(), "pharosville-audio-main-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: mainRepo, stdio: "ignore" });
      execFileSync("git", ["symbolic-ref", "HEAD", "refs/heads/main"], { cwd: mainRepo, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: mainRepo, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: mainRepo, stdio: "ignore" });
      const write = (rel, content = "x\n") => {
        mkdirSync(resolve(mainRepo, rel, ".."), { recursive: true });
        writeFileSync(resolve(mainRepo, rel), content);
      };
      write("src/harbour/audio/tracked.ts");
      write("src/harbour/audio/deleted.ts");
      write("docs.md");
      execFileSync("git", ["add", "src/harbour/audio/tracked.ts", "src/harbour/audio/deleted.ts", "docs.md"], {
        cwd: mainRepo, stdio: "ignore",
      });
      execFileSync("git", ["commit", "-q", "-m", "base"], { cwd: mainRepo, stdio: "ignore" });
      assert.equal(hasAudioChanges(mainRepo), true, "a local main cannot vouch for itself");
      fixtureGit(mainRepo, "update-ref", "refs/remotes/origin/main", "HEAD");
      assert.equal(hasAudioChanges(mainRepo), false, "clean committed tree skips");
      // (a) tracked unstaged modification: porcelain ` M src/harbour/audio/tracked.ts`
      write("src/harbour/audio/tracked.ts", "changed\n");
      assert.equal(hasAudioChanges(mainRepo), true, "unstaged tracked audio modification gates");
      write("src/harbour/audio/tracked.ts");
      // (b) tracked unstaged deletion: porcelain ` D src/harbour/audio/deleted.ts`
      rmSync(resolve(mainRepo, "src/harbour/audio/deleted.ts"));
      assert.equal(hasAudioChanges(mainRepo), true, "unstaged tracked audio deletion gates");
      write("src/harbour/audio/deleted.ts");
      // (c) audio-wired UI file
      write("src/harbour/ui/KeyList.tsx");
      assert.equal(hasAudioChanges(mainRepo), true, "audio-wired UI file gates");
      rmSync(resolve(mainRepo, "src/harbour/ui"), { recursive: true });
      // (d) moving a file out of the audio tree, staged and then committed on a branch
      fixtureGit(mainRepo, "checkout", "-qb", "topic");
      fixtureGit(mainRepo, "mv", "src/harbour/audio/tracked.ts", "docs-tracked.md");
      assert.equal(hasAudioChanges(mainRepo), true, "a staged rename counts on its old path");
      fixtureGit(mainRepo, "commit", "-qm", "move");
      assert.equal(hasAudioChanges(mainRepo), true, "a committed rename counts on its old path");
    } finally {
      rmSync(mainRepo, { recursive: true, force: true });
    }

    // (e) A committed branch with no main/origin/main ref fails closed to true.
    const orphanBranch = mkdtempSync(join(tmpdir(), "pharosville-audio-nobase-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: orphanBranch, stdio: "ignore" });
      execFileSync("git", ["symbolic-ref", "HEAD", "refs/heads/topic"], { cwd: orphanBranch, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: orphanBranch, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: orphanBranch, stdio: "ignore" });
      writeFileSync(resolve(orphanBranch, "docs.md"), "x\n");
      execFileSync("git", ["add", "docs.md"], { cwd: orphanBranch, stdio: "ignore" });
      execFileSync("git", ["commit", "-q", "-m", "base"], { cwd: orphanBranch, stdio: "ignore" });
      assert.equal(hasAudioChanges(orphanBranch), true, "committed branch without base refs fails closed");
    } finally {
      rmSync(orphanBranch, { recursive: true, force: true });
    }
  }
});

test("deploy gate verdict", () => {
  // A skipped perf tripwire still exits 0 — CI has no GPU to measure — but the
  // run must never read as if the frame time had been checked.
  assert.notEqual(formatGateVerdict("skipped"), formatGateVerdict("measured"));
  assert.match(formatGateVerdict("skipped"), /^PHAROSVILLE_DEPLOY_GATE: PASS_PERF_SKIPPED\b/);
  assert.match(formatGateVerdict("measured"), /^PHAROSVILLE_DEPLOY_GATE: PASS\b/);
  assert.doesNotMatch(formatGateVerdict("measured"), /SKIP/);
  assert.equal(formatGateVerdict("skipped").includes("NOT measured"), true);
});

test("load tripwire", () => {
  const loadGroup = (median, n = 3) => ({
    status: "PASS",
    groups: [{ label: "A", config: "fast4g", arm: "cold", n,
      metrics: { firstFleetFrameMs: { n, median } } }],
  });
  assert.equal(evaluateHarbourLoad(loadGroup(1150), loadGroup(1000, 5)).pass, true);
  assert.equal(evaluateHarbourLoad(loadGroup(1151), loadGroup(1000, 5)).pass, false);
  assert.equal(evaluateHarbourLoad(loadGroup(900), loadGroup(1000, 5)).deltaPercent.toFixed(1), "-10.0");
  assert.throws(() => evaluateHarbourLoad(loadGroup(1000, 2), loadGroup(1000, 5)), /three valid/);
  assert.throws(() => evaluateHarbourLoad({ ...loadGroup(1000), status: "SKIP" }, loadGroup(1000, 5)), /three valid/);
  assert.throws(() => evaluateHarbourLoad(loadGroup(NaN), loadGroup(1000, 5)), /three valid/);
  assert.throws(() => evaluateHarbourLoad(loadGroup(1000), loadGroup(0, 5)), /baseline/);
  assert.throws(() => evaluateHarbourLoad(loadGroup(1000), { status: "PASS", groups: [] }), /baseline/);
});

test("workflows: triggers, permissions, limits and pins", () => {
  const expectedPermissions = {
    "canary-smoke.yml": { smoke: "contents: read" },
    "codeql.yml": { "codeql-analyze": "contents: read, security-events: write" },
    "deploy-cloudflare.yml": Object.fromEntries(["build", "validate", "world", "visual", "deploy"].map((job) => [job, "contents: read"])),
    "release.yml": { publish: "actions: read, contents: write", audit: "contents: read" },
    "sync-pharos-data.yml": { sync: "actions: write, contents: write, pull-requests: write" },
  };
  assert.deepEqual(readdirSync(".github/workflows").sort(), Object.keys(expectedPermissions));
  let limits = 0;
  for (const [file, jobs] of Object.entries(expectedPermissions)) {
    const workflow = readWorkflow(file);
    assert.deepEqual(Object.keys(workflow.jobs), Object.keys(jobs), `${file} jobs`);
    for (const [name, permissions] of Object.entries(jobs)) {
      const job = workflow.jobs[name];
      assert.equal((yamlAt(job.source, "permissions") ?? yamlAt(workflow.source, "permissions"))?.replaceAll("\n", ", "), permissions, `${file} ${name} permissions`);
      assert.match(yamlAt(job.source, "timeout-minutes") ?? "", /^\d+$/, `${file} ${name} timeout-minutes`);
      limits += 1;
      assert.equal(yamlAt(job.source, "continue-on-error"), null, `${file} ${name}`);
      for (const step of job.steps.filter((candidate) => candidate.uses?.startsWith("actions/checkout@"))) {
        // Only publication pushes with the checkout's credential, the release deploy key.
        const persists = file === "release.yml" && name === "publish";
        assert.equal(yamlAt(step.source, "with", "persist-credentials"), persists ? null : "false", `${file} ${name} checkout`);
      }
    }
  }
  assert.equal(limits, 10, "every job has a limit");
  assert.equal(yamlAt(readWorkflow("sync-pharos-data.yml").jobs.sync.source, "timeout-minutes"), "25");
  const pinned = [...Object.keys(expectedPermissions).map((file) => `.github/workflows/${file}`), ".github/actions/setup-workspace/action.yml"];
  for (const file of pinned) {
    for (const [, action] of readFileSync(file, "utf8").matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)) {
      assert.match(action, /^(?:\.\/|[\w.-]+\/[\w./-]+@[0-9a-f]{40}$)/, `${file}: ${action} must be pinned to a commit`);
    }
  }
  for (const file of ["codeql.yml", "deploy-cloudflare.yml"]) {
    assert.equal(yamlAt(readWorkflow(file).source, "concurrency", "cancel-in-progress"), "${{ github.event_name == 'pull_request' }}", file);
  }
});

test("deploy workflow gates production on every check", async () => {
  const { source, jobs } = readWorkflow("deploy-cloudflare.yml");
  assert.deepEqual(yamlAt(source, "on").split("\n").filter((line) => /^\S/.test(line)), ["pull_request:", "push:", "workflow_dispatch:"]);
  assert.equal(yamlAt(source, "on", "push", "branches"), "- main");
  assert.deepEqual(yamlAt(jobs.deploy.source, "needs").split("\n").sort(), ["- build", "- validate", "- visual", "- world"]);
  assert.equal(yamlAt(jobs.deploy.source, "if"), "github.event_name == 'push' && github.ref == 'refs/heads/main'");
  assert.equal(yamlAt(jobs.deploy.source, "environment"), "production");
  for (const name of ["build", "validate", "world"]) assert.equal(yamlAt(jobs[name].source, "if"), null, `${name} always runs`);

  // `visual` is a required check: it must report a failure, not a skip, when the build it needs has failed.
  assert.equal(yamlAt(jobs.visual.source, "needs"), "build");
  assert.equal(yamlAt(jobs.visual.source, "if"), "${{ !cancelled() }}");
  assert.equal(jobs.visual.steps[0].if, "needs.build.result != 'success'");
  assert.match(jobs.visual.steps[0].run, /^exit 1$/m);
  assert.equal(yamlAt(jobs.visual.source, "env", "HOME"), "/root");
  assert.equal(yamlAt(jobs.visual.source, "container", "image"), `mcr.microsoft.com/playwright:v${packageJson.devDependencies.playwright}-noble`);
  assert.equal(packageJson.devDependencies["@playwright/test"], packageJson.devDependencies.playwright);

  const stepRunning = (job, pattern) => {
    const matches = jobs[job].steps.filter((step) => pattern.test(step.run ?? step.uses ?? ""));
    assert.equal(matches.length, 1, `${job} has one step running ${pattern}`);
    assert.equal(yamlAt(matches[0].source, "continue-on-error"), null, `${job}: ${pattern}`);
    return matches[0];
  };
  assert.equal(stepRunning("build", /^npm run validate:build$/m).if, null);
  assert.equal(stepRunning("validate", /^npm run validate:verify$/m).if, null);
  assert.match(stepRunning("validate", /glslang-tools/).run, /^command -v glslangValidator$/m);
  assert.equal(stepRunning("visual", /^npm run test:visual:dist:ci$/m).if, null);
  assert.equal(stepRunning("world", /affected\.mjs/).if, null);
  assert.equal(stepRunning("world", /^npm run test:world$/m).if, "steps.affected.outputs.run == 'true'");
  // The step itself, run as Actions runs it, with `node` stubbed: only a pull request may skip the compile.
  const affected = stepRunning("world", /affected\.mjs/);
  assert.equal(yamlAt(affected.source, "id"), "affected");
  assert.equal(yamlAt(affected.source, "env", "EVENT_NAME"), "${{ github.event_name }}");
  assert.equal(yamlAt(affected.source, "env", "BASE"), "${{ github.event.pull_request.base.sha }}");
  await withTempDir(async (root) => {
    writeExecutable(join(root, "bin/node"), ["#!/usr/bin/env bash", 'echo "stub=$*"']);
    for (const [event, base, expected] of [
      ["push", "", "run=true"], ["workflow_dispatch", "", "run=true"], ["pull_request", "", "run=true"],
      ["pull_request", "abc123", "stub=scripts/harbour/archipelago/affected.mjs abc123"],
    ]) {
      const output = join(root, `output-${event}-${base}`);
      const result = await runCommand("bash", ["-e", "-c", affected.run.replace(/^\|\n/, "")], {
        env: { ...inheritedEnv, PATH: [join(root, "bin"), process.env.PATH].join(delimiter), GITHUB_OUTPUT: output, EVENT_NAME: event, BASE: base },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(output, "utf8").trim(), expected, `${event} ${base}`);
    }
  });
  const worldCheckout = stepRunning("world", /^actions\/checkout@/).source;
  assert.equal(yamlAt(worldCheckout, "with", "fetch-depth"), "${{ github.event_name == 'pull_request' && '0' || '1' }}");
  assert.equal(yamlAt(worldCheckout, "with", "filter"), "${{ github.event_name == 'pull_request' && 'blob:none' || '' }}");

  const wrangler = stepRunning("deploy", /^cloudflare\/wrangler-action@/);
  assert.equal(yamlAt(wrangler.source, "with", "wranglerVersion"), JSON.stringify(packageJson.devDependencies.wrangler));
  const verify = stepRunning("deploy", /smoke:live/);
  assert.equal(yamlAt(verify.source, "env", "SMOKE_UI_URL"), "${{ steps.pages.outputs.deployment-url }}");
  assert.match(verify.run, /^for delay in 0 5 10 15; do$/m);
  assert.match(verify.run, /check-security-headers\.mjs --url "\$SMOKE_UI_URL" \\\n\s*&& npm run smoke:live -- --url "\$SMOKE_UI_URL"/);
  assert.match(verify.run, /^exit 1$/m);
  const delivery = stepRunning("deploy", /check-asset-delivery\.mjs dist https:\/\/pharosville\.pharos\.watch --http$/);
  const order = [stepRunning("deploy", /retain-assets\.mjs/), wrangler, verify, delivery].map((step) => jobs.deploy.steps.indexOf(step));
  assert.deepEqual(order, order.toSorted((a, b) => a - b), "retain, deploy, verify, then check delivery");
  for (const step of jobs.deploy.steps) {
    assert.equal(step.if, null, "no deploy step is conditional");
    assert.doesNotMatch(step.run ?? "", /playwright/, "deploying needs no browser");
  }
});

/**
 * Why wrangler.toml's CLIENT_ERROR_KV binding is unsafe to deploy, or null. `wrangler pages deploy` rejects an active binding
 * whose id is not a real namespace, so the binding is either one whole active table or a wholly commented template.
 * Reads one key per line, whatever its indentation, spacing or quotes; any other spelling of an active binding is refused.
 */
function kvBindingProblem(toml) {
  const tables = [{ header: "", entries: [] }];
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.replace(/^((?:[^#"']|"(?:\\.|[^"\\])*"|'[^']*')*)#.*$/, "$1").trim();
    if (!line) continue;
    const header = /^\[.*\]$/.test(line) ? line.replace(/[\s"']/g, "") : null;
    if (header) { tables.push({ header, entries: [] }); continue; }
    const [, key, value] = /^["']?([\w.-]+)["']?\s*=\s*(.*)$/.exec(line) ?? [null, null, line];
    tables.at(-1).entries.push({ key, value });
  }
  const string = (value) => /^(["'])(.*)\1$/.exec(value)?.[2] ?? null;
  let active = 0;
  for (const { header, entries } of tables) {
    if (header !== "[[kv_namespaces]]") {
      if (/kv_namespaces/.test(header)) return `unsupported table ${header}`;
      const stray = entries.find(({ key, value }) => /kv_namespaces/.test(key ?? value) || /CLIENT_ERROR_KV/.test(value) || key === "binding" || key === "id");
      if (stray) return `${stray.key ?? stray.value} is active outside [[kv_namespaces]]`;
      continue;
    }
    const values = (name) => entries.filter(({ key }) => key === name).map(({ value }) => string(value));
    const bindings = values("binding"), ids = values("id");
    if (bindings.length !== 1 || !bindings[0]) return "an active [[kv_namespaces]] table needs one binding";
    if (ids.length !== 1 || !/^[0-9a-f]{32}$/.test(ids[0] ?? "")) return `${bindings[0]} needs exactly one 32-hex id`;
    if (bindings[0] === "CLIENT_ERROR_KV") active += 1;
  }
  if (active > 1) return "CLIENT_ERROR_KV is bound twice";
  const template = /^[ \t]*#[ \t]*\[\[kv_namespaces\]\][ \t]*\r?\n[ \t]*#[ \t]*binding[ \t]*=[ \t]*["']CLIENT_ERROR_KV["'][ \t]*\r?\n[ \t]*#[ \t]*id[ \t]*=/m;
  return active || template.test(toml) ? null : "CLIENT_ERROR_KV is neither bound nor documented";
}

test("the KV binding stays documented without a placeholder id", () => {
  const wrangler = readFileSync("wrangler.toml", "utf8");
  assert.equal(kvBindingProblem(wrangler), null);

  const id = "0123456789abcdef".repeat(2), base = 'name = "x"\n[vars]\nA = "https://a.example/#b" # note\n';
  const problem = (...lines) => kvBindingProblem(base + lines.join("\n"));
  const table = "[[kv_namespaces]]", binding = 'binding = "CLIENT_ERROR_KV"';
  for (const lines of [
    [`# ${table}`, `# ${binding}`, '# id = "<namespace id>"'],
    [table, binding, `id = "${id}"`],
    [`  ${table} # live`, "\tbinding='CLIENT_ERROR_KV'", `  id='${id}' # real`],
    [table, `id="${id}"`, binding, "[other]", 'x = "y"'],
    [table, 'binding = "OTHER"', `id = "${id}"`, table, binding, `id = "${id}"`],
  ]) assert.equal(problem(...lines), null, lines.join(" | "));
  for (const [error, ...lines] of [
    [/one 32-hex id/, table, binding],
    [/one 32-hex id/, table, binding, 'id = "<namespace id>"'],
    [/one 32-hex id/, table, binding, 'id="<namespace id>"'],
    [/one 32-hex id/, table, binding, '  id = "<namespace id>"'],
    [/one 32-hex id/, table, binding, "id = '<namespace id>'"],
    [/one 32-hex id/, `  ${table}`, `  ${binding}`, `  # id = "${id}"`],
    [/one 32-hex id/, table, binding, `id = "${id}"`, `id = "${id}"`],
    [/one 32-hex id/, table, binding, `id = "${id}0"`],
    [/one 32-hex id/, table, binding, `id = ${id}`],
    [/one 32-hex id/, table, binding, "[other]", `x = "${id}"`],
    [/needs one binding/, table, `# ${binding}`, `id = "${id}"`],
    [/bound twice/, table, binding, `id = "${id}"`, table, binding, `id = "${id}"`],
    [/outside/, `# ${table}`, binding, `id = "${id}"`],
    [/outside/, `# ${table}`, `# ${binding}`, 'id = "<namespace id>"'],
    [/outside/, 'kv_namespaces = [{ binding = "CLIENT_ERROR_KV", id = "x" }]'],
    [/unsupported table/, "[[env.production.kv_namespaces]]", binding, `id = "${id}"`],
    [/neither/, `# ${table}`, `# ${binding}`],
    [/neither/],
  ]) assert.match(problem(...lines) ?? "accepted", error, lines.join(" | "));
});

test("canary, CodeQL, Dependabot and workspace setup", () => {
  const canary = readWorkflow("canary-smoke.yml").jobs.smoke;
  const probe = canary.steps.findIndex((step) => /\/_log/.test(step.run ?? ""));
  assert.ok(probe > 0);
  for (const step of canary.steps.slice(probe)) assert.match(step.if ?? "", /^\$\{\{ !cancelled\(\)/, "a failed smoke does not hide the /_log probe");
  const smokes = canary.steps.flatMap((step) => (step.run ?? "").split("\n").filter((line) => line.includes("smoke:live")));
  assert.equal(smokes.length, 2);
  for (const smoke of smokes) assert.match(smoke, /^\s*npm run smoke:live -- --url "\$SMOKE_UI_URL" --strict-freshness --warn-enrichment-freshness$/);
  const [first, confirm] = canary.steps.filter((step) => /smoke:live/.test(step.run ?? ""));
  assert.equal(yamlAt(first.source, "id"), "first-smoke");
  assert.equal(yamlAt(first.source, "continue-on-error"), "true");
  assert.equal(confirm.if, "steps.first-smoke.outcome == 'failure'");
  assert.equal(yamlAt(confirm.source, "continue-on-error"), null, "a sustained failure fails the run");
  // Upstream sends s-maxage=300; past that edge cache life the confirmation meets expired copies again and fails on Warning 110.
  const waitSec = Number(confirm.run.match(/^\s*sleep (\d+)$/m)?.[1]);
  assert.ok(waitSec > 0 && waitSec < Math.min(300, CRON_INTERVALS_CLIENT["sync-stablecoins"]), `confirmation wait ${waitSec}s`);
  assert.ok(Number(yamlAt(canary.source, "timeout-minutes")) * 60 >= waitSec + 600, "the job outlives the wait, the probe and the readback");
  const readback = canary.steps.find((step) => /kv-readback\.mjs/.test(step.run ?? ""));
  assert.equal(readback?.if, "${{ !cancelled() && steps.kv-config.outputs.configured == 'true' && steps.log-probe.outputs.storage == 'accepted' }}");
  // The canary has no environment, so moving the deploy secrets into `production` must not switch its readback off.
  const readbackAccounts = canary.steps.map((step) => yamlAt(step.source, "env", "CLOUDFLARE_ACCOUNT_ID")).filter(Boolean);
  assert.deepEqual(readbackAccounts, Array(2).fill("${{ secrets.CLOUDFLARE_READBACK_ACCOUNT_ID || secrets.CLOUDFLARE_ACCOUNT_ID }}"));
  const codeqlTriggers = yamlAt(readWorkflow("codeql.yml").source, "on");
  assert.deepEqual(codeqlTriggers.split("\n").filter((line) => /^\S/.test(line)), ["push:", "pull_request:", "schedule:"]);
  for (const trigger of ["push", "pull_request"]) assert.equal(yamlAt(codeqlTriggers, trigger, "branches"), "- main", trigger);
  assert.equal(yamlAt(readFileSync(".github/codeql/codeql-config.yml", "utf8"), "paths-ignore").includes('- "**/*.test.mjs"'), true);
  const [npmUpdates] = yamlItems(yamlAt(readFileSync(".github/dependabot.yml", "utf8"), "updates"));
  assert.deepEqual(yamlAt(npmUpdates, "groups").match(/^\S+(?=:$)/gm), ["playwright", "world-render-stack", "minor-and-patch"]);
  assert.equal(yamlAt(npmUpdates, "groups", "playwright", "patterns"), '- "playwright"\n- "@playwright/test"');
  for (const [, pattern] of yamlAt(npmUpdates, "groups", "world-render-stack", "patterns").matchAll(/"([^"]+)"/g)) {
    const known = Object.keys({ ...packageJson.dependencies, ...packageJson.devDependencies });
    assert.equal(known.some((name) => (pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern)), true, pattern);
  }
  const setupNode = yamlItems(yamlAt(readFileSync(".github/actions/setup-workspace/action.yml", "utf8"), "runs", "steps"))[0];
  assert.equal(yamlAt(setupNode, "with", "node-version-file"), ".node-version");
  const lockRoot = JSON.parse(readFileSync("package-lock.json", "utf8")).packages[""];
  for (const key of ["dependencies", "devDependencies", "engines"]) assert.deepEqual(lockRoot[key], packageJson[key], `package-lock.json ${key}`);
});

test("sync workflow", () => {
  const syncWorkflow = readWorkflow("sync-pharos-data.yml");
  const syncRuns = syncWorkflow.jobs.sync.steps.map((step) => step.run ?? "").join("\n");
  // The token reaches git only through its environment: never a URL, never a `git -c` argument.
  assert.doesNotMatch(syncRuns, /x-access-token:\$|@github\.com/);
  assert.doesNotMatch(syncRuns, /\bgit -c\s/);
  assert.equal(syncRuns.match(/GIT_CONFIG_KEY_0="http\.https:\/\/github\.com\/\.extraHeader" GIT_CONFIG_VALUE_0="AUTHORIZATION: basic \$auth"/g)?.length, 2, "ls-remote and push");
  assert.equal(syncRuns.match(/^echo "::add-mask::\$auth"$/gm)?.length, 2, "the encoded token is masked in the log");
  assert.match(syncRuns, /gh workflow run deploy-cloudflare\.yml --ref "\$BRANCH"/);
  assert.match(syncRuns, /git push --force-with-lease="refs\/heads\/\$BRANCH:\$BRANCH_LEASE"/);
  assert.doesNotMatch(syncRuns, /git push (?:.*\s)?(?:--force|-f)(?:\s|$)/m);

  // One list of synced paths; a failed world build still opens the pull request, then fails the job.
  const steps = syncWorkflow.jobs.sync.steps, step = (name) => steps.find((candidate) => yamlAt(candidate.source, "name") === name);
  const env = (name) => yamlAt(syncWorkflow.jobs.sync.source, "env", name).replace(/^>-/, "").trim().split(/\s+/);
  const syncPaths = env("SYNC_PATHS");
  assert.equal(new Set(syncPaths).size, 10);
  for (const path of [...syncPaths, ...env("EMBLEM_INPUTS")]) assert.ok(existsSync(path), path);
  for (const path of env("EMBLEM_INPUTS")) assert.ok(syncPaths.includes(path), `${path} is synced`);
  assert.equal(syncRuns.match(/read -ra paths <<< "\$SYNC_PATHS"/g)?.length, 2);
  assert.doesNotMatch(syncRuns, /paths=\(/);
  // the workflow stages exactly what the sync script writes, and names those files once
  const syncScript = readFileSync("scripts/harbour/sync-pharos-watch.mjs", "utf8");
  const written = [...`${syncScript.match(/^const STAMP = .*$/m)[0]}${syncScript.match(/^const FILES = \{[^}]*\}/m)[0]}`.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(
    [...written, LISTING_POLICY_PATH, SOCIAL_CARDS_PATH, RUNTIME_SLIM, RUNTIME_ACTIVE_IDS, "public/logos"].sort(), [...syncPaths].sort(), "SYNC_PATHS");
  for (const path of syncPaths) assert.ok(!syncRuns.includes(path), `${path} is listed only in SYNC_PATHS`);
  assert.match(syncRuns, /import \{ COMPILER_OUTPUTS \} from "\.\/scripts\/harbour\/archipelago\/closure\.mjs"/);
  assert.doesNotMatch(syncRuns, /[^"]\$world_changed/);
  assert.equal(step("Rebuild the sail-emblem atlas").if, "steps.changes.outputs.emblems == 'true'");
  assert.equal(yamlAt(step("Rebuild, check and publish the archipelago world").source, "continue-on-error"), "true");
  const pullRequest = step("Open or refresh the sync pull request");
  assert.equal(pullRequest.if, "steps.changes.outputs.changed == 'true'");
  assert.equal(yamlAt(pullRequest.source, "env", "WORLD_FAILED"), "${{ steps.world_build.outcome == 'failure' }}");
  assert.match(pullRequest.run, /if \[ "\$WORLD_FAILED" = "true" \]; then\n\s*echo "> \[!CAUTION\]"/);
  assert.equal(steps.at(-1).if, "steps.world_build.outcome == 'failure'");
  assert.match(steps.at(-1).run, /^exit 1$/m);

  const sparse = syncWorkflow.jobs.sync.steps.map((step) => yamlAt(step.source, "with", "sparse-checkout")).find(Boolean);
  assert.equal(sparse, "${{ steps.source.outputs.paths }}", "the sparse checkout takes SOURCE_PATHS, never its own list");
  const source = step("List the pharos-watch paths the sync reads");
  assert.equal(yamlAt(source.source, "id"), "source");
  assert.ok(steps.indexOf(source) < steps.indexOf(step("Check out pharos-watch (read-only token)")));
  const output = join(mkdtempSync(join(tmpdir(), "sync-source-")), "output");
  execFileSync("bash", ["-c", source.run.replace(/^\|\n/, "")], { env: { ...process.env, GITHUB_OUTPUT: output } });
  assert.equal(readFileSync(output, "utf8"), `paths<<SOURCE_PATHS_END\n${SOURCE_PATHS.join("\n")}\nSOURCE_PATHS_END\n`);
});

test("release workflow publishes only from a green main deploy", async () => {
  const { source, jobs } = readWorkflow("release.yml");
  assert.equal(yamlAt(source, "on", "workflow_run", "workflows"), `- ${yamlAt(readWorkflow("deploy-cloudflare.yml").source, "name")}`);
  assert.equal(yamlAt(source, "on", "workflow_run", "branches"), "- main");
  assert.equal(yamlAt(source, "on", "workflow_dispatch", "inputs", "operation", "options"), "- publish\n- audit\n- historical-backfill");
  assert.equal(yamlAt(source, "concurrency", "cancel-in-progress"), "false");
  assert.equal(yamlAt(jobs.publish.source, "if").replace(/\s+/g, " "), [
    ">- (github.event_name == 'workflow_run' && github.event.workflow_run.conclusion == 'success' &&",
    "github.event.workflow_run.event == 'push' && github.event.workflow_run.head_branch == 'main') ||",
    "(github.event_name == 'workflow_dispatch' && inputs.operation != 'audit')",
  ].join(" "));
  for (const job of Object.values(jobs)) {
    const setup = job.steps.find((step) => step.uses === "./.github/actions/setup-workspace");
    assert.equal(yamlAt(setup.source, "with", "install-deps"), '"false"');
    assert.equal(yamlAt(job.steps[0].source, "with", "ref"), "main");
  }
  assert.equal(yamlAt(jobs.publish.steps[0].source, "with", "ssh-key"), "${{ secrets.RELEASE_TAG_SSH_KEY }}");
  assert.match(jobs.audit.steps.at(-1).run, /release-contract\.mjs audit-github --repo "\$GITHUB_REPOSITORY"/);

  const step = (name) => jobs.publish.steps.find((candidate) => yamlAt(candidate.source, "name") === name);
  const lookup = step("Resolve existing GitHub Release state"), publish = step("Publish or verify GitHub Release");
  assert.equal(yamlAt(lookup.source, "env", "RELEASE_TITLE"), "${{ steps.release.outputs.title }}");
  assert.equal(yamlAt(lookup.source, "env", "TAG_EXISTS"), "${{ steps.release.outputs.tag_exists }}");
  assert.equal(yamlAt(publish.source, "env", "IS_LATEST"), "${{ steps.release.outputs.is_latest }}");
  const requireDeploy = step("Require a successful production deploy");
  assert.equal(yamlAt(requireDeploy.source, "env", "TARGET_SHA"), "${{ steps.release.outputs.target_sha }}");
  for (const candidate of [publish, requireDeploy]) assert.match(candidate.if, /steps\.published\.outputs\.exists != 'true'/);

  // The three shell steps, run as Actions runs them, against a stub `gh` and `git`.
  await withTempDir(async (root) => {
    const [output, log] = ["output", "calls.log"].map((name) => join(root, name));
    for (const tool of ["gh", "git"]) {
      writeExecutable(join(root, "bin", tool), [
        "#!/usr/bin/env bash",
        `echo "${tool} $*" >> ${JSON.stringify(log)}`,
        `if [ "${tool} $1" = "gh api" ]; then printf '%s' "$STUB_RELEASES"; exit "$STUB_STATUS"; fi`,
        `if [ "${tool} $1" = "gh run" ]; then printf '%s' "$STUB_DEPLOY"; exit "$STUB_STATUS"; fi`,
      ]);
    }
    const run = async (candidate, extra) => {
      for (const file of [output, log]) rmSync(file, { force: true });
      const result = await runCommand("bash", ["-e", "-c", candidate.run.replace(/^\|\n/, "")], { env: {
        ...inheritedEnv, PATH: [join(root, "bin"), process.env.PATH].join(delimiter), GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "o/r",
        RUNNER_TEMP: root, RELEASE_TAG: "v1.0.0", RELEASE_TITLE: "v1.0.0 - One", STUB_DEPLOY: "", STUB_RELEASES: "", STUB_STATUS: "0", ...extra,
      } });
      const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");
      return { status: result.status, stderr: result.stderr, output: read(output).trim(), calls: read(log) };
    };
    for (const [label, extra, status, exists] of [
      ["published", { STUB_RELEASES: "draft=false name=v1.0.0 - One", TAG_EXISTS: "true", TAG_MATCHES_TARGET: "true" }, 0, "exists=true"],
      ["published, unchanged on a later commit", { STUB_RELEASES: "draft=false name=v1.0.0 - One", TAG_EXISTS: "true", TAG_MATCHES_TARGET: "false" }, 0, "exists=true"],
      ["published without its tag", { STUB_RELEASES: "draft=false name=v1.0.0 - One", TAG_EXISTS: "false", TAG_MATCHES_TARGET: "true" }, 1, ""],
      ["published, tag state unknown", { STUB_RELEASES: "draft=false name=v1.0.0 - One" }, 1, ""],
      ["absent", { TAG_MATCHES_TARGET: "true" }, 0, "exists=false"],
      ["absent with a moved tag", { TAG_MATCHES_TARGET: "false" }, 1, "exists=false"],
      ["draft", { STUB_RELEASES: "draft=true name=v1.0.0 - One" }, 1, ""],
      ["wrong title", { STUB_RELEASES: "draft=false name=v1.0.0 - Won" }, 1, ""],
      ["API failure", { STUB_STATUS: "1", TAG_MATCHES_TARGET: "true" }, 1, ""],
    ]) {
      const result = await run(lookup, extra);
      assert.deepEqual([result.status, result.output], [status, exists], label);
      assert.match(result.calls, /^gh api --paginate repos\/o\/r\/releases\?per_page=100 /, label);
    }
    const untagged = await run(lookup, { STUB_RELEASES: "draft=false name=v1.0.0 - One", TAG_EXISTS: "false" });
    assert.match(untagged.stderr, /Git tag v1\.0\.0 is missing\.\nRestore the tag/);
    for (const [label, extra, status] of [
      ["deployed", { STUB_DEPLOY: "https://example.com/run/1" }, 0], ["never deployed", {}, 1], ["API failure", { STUB_STATUS: "1" }, 1],
    ]) {
      const result = await run(requireDeploy, { TARGET_SHA: "abc123", ...extra });
      assert.equal(result.status === 0, status === 0, label);
      assert.match(result.calls, /^gh run list .*--workflow deploy-cloudflare\.yml --commit abc123 --event push --status completed /, label);
      if (label === "never deployed") assert.match(result.stderr, /No successful production deploy workflow run found for abc123/);
    }
    for (const [isLatest, flag] of [["true", "--latest"], ["false", "--latest=false"], ["", "--latest=false"]]) {
      const { status, calls } = await run(publish, { IS_LATEST: isLatest, TAG_EXISTS: "false", TARGET_SHA: "abc123" });
      assert.equal(status, 0);
      assert.match(calls, /^git tag -a v1\.0\.0 abc123 -m Release v1\.0\.0\ngit push origin refs\/tags\/v1\.0\.0\ngh release create v1\.0\.0 .*--verify-tag /m);
      assert.equal(calls.trim().endsWith(` ${flag}`), true, `is_latest="${isLatest}"`);
    }
    assert.doesNotMatch((await run(publish, { IS_LATEST: "true", TAG_EXISTS: "true" })).calls, /^git /m, "an existing tag is never recreated");
  });
});

test("release credentials", () => {
  assert.match(packageJson.scripts["check:release-admin"], /check:release-credentials/);

  assert.deepEqual(
    validateReleaseCredentialState({
      deployKeys: [{ read_only: false, title: RELEASE_DEPLOY_KEY_TITLE }],
      secrets: [{ name: RELEASE_ACTIONS_CREDENTIAL }],
    }).failures,
    [],
  );
  assert.deepEqual(
    validateReleaseCredentialState({
      deployKeys: [{ read_only: true, title: RELEASE_DEPLOY_KEY_TITLE }],
      secrets: [],
    }).failures,
    [
      `Actions secret ${RELEASE_ACTIONS_CREDENTIAL} is missing`,
      `deploy key ${RELEASE_DEPLOY_KEY_TITLE} must allow write access`,
    ],
  );
});

test("release contract", async () => {
  const releaseChangelogFixture = [
    "# Changelog",
    "",
    "## v0.2.0 - 2026-02-02 - Second",
    "",
    "Second release notes.",
    "",
    "## v0.1.0 - 2026-01-01 - First",
    "",
    "First release notes.",
  ].join("\n");
  const releaseVersionFixture = [
    "export const PHAROSVILLE_RELEASE_VERSIONS = {",
    '  first: "v0.1.0",',
    '  second: "v0.2.0",',
    "} as const;",
    "export const PHAROSVILLE_LATEST_VERSION = PHAROSVILLE_RELEASE_VERSIONS.second;",
  ].join("\n");
  assert.deepEqual(
    parseChangelogReleases(releaseChangelogFixture).map((release) => release.version),
    ["v0.2.0", "v0.1.0"],
  );
  assert.equal(parseVersionRegistry(releaseVersionFixture).latestVersion, "v0.2.0");
  assert.deepEqual(
    validateReleaseContract({
      changelogSource: releaseChangelogFixture,
      versionSource: releaseVersionFixture,
    }).errors,
    [],
  );
  assert.match(
    validateReleaseContract({
      changelogSource: releaseChangelogFixture.replace("## v0.2.0", "## v0.0.9"),
      versionSource: releaseVersionFixture,
    }).errors.join("\n"),
    /ordered newest semantic version first|missing from/,
  );
  const releaseErrors = (from, to) => validateReleaseContract({
    changelogSource: releaseChangelogFixture.replace(from, to), versionSource: releaseVersionFixture,
  }).errors.join("\n");
  for (const date of ["2026-99-99", "2026-02-30", "2026-04-31"]) assert.match(releaseErrors("2026-02-02", date), /v0\.2\.0 has an impossible date/, date);
  assert.equal(releaseErrors("2026-02-02", "2028-02-29"), "", "leap days are real");
  assert.match(releaseErrors("Second release notes.", ""), /v0\.2\.0 has no release notes/);
  assert.match(releaseErrors("- Second", "-    "), /v0\.2\.0 has an empty title/);
  for (const heading of ["## v0.3.0 — 2026-03-03 — Third", "### v0.3.0 - 2026-03-03 - Third", "## Release v0.3.0", "## v0.3.0 - Third"]) {
    assert.match(releaseErrors("# Changelog\n", `# Changelog\n\n${heading}\n\nNotes.\n`), /release heading must read/, heading);
  }
  const releaseStateFixture = parseChangelogReleases(releaseChangelogFixture);
  assert.deepEqual(
    compareGithubReleaseState({
      releases: releaseStateFixture,
      githubReleases: [
        { isDraft: false, name: "v0.2.0 - Second", tagName: "v0.2.0" },
        { isDraft: false, name: "v0.1.0 - First", tagName: "v0.1.0" },
      ],
      gitTags: ["v0.1.0", "v0.2.0", "checkpoint"],
    }),
    [],
  );
  assert.deepEqual(
    compareGithubReleaseState({
      releases: releaseStateFixture,
      githubReleases: [{ isDraft: false, name: "v0.2.0 - Second", tagName: "v0.2.0" }],
      gitTags: ["v0.2.0"],
    }),
    ["Missing Git tag: v0.1.0.", "Missing published GitHub Release: v0.1.0."],
  );

  // `prepare` and `audit-github` against a real repository whose origin/main is one release ahead of the first commit.
  await withTempDir(async (root) => {
    const [repo, output, log] = ["repo", "output.txt", "gh.log"].map((name) => join(root, name));
    const versions = releaseVersionFixture.split("\n");
    mkdirSync(repo);
    fixtureGit(repo, "init", "-q", "-b", "main");
    const release = (changelog, version) => {
      writeFiles(repo, { "CHANGELOG.md": changelog, "src/content/pharosville-version.ts": version });
      fixtureGit(repo, "add", ".");
      fixtureGit(repo, "commit", "-qm", "release");
      return fixtureGit(repo, "rev-parse", "HEAD");
    };
    const older = release(
      releaseChangelogFixture.replace(/## v0\.2\.0[\s\S]*?(?=## v0\.1\.0)/, ""),
      versions.filter((line) => !line.includes("v0.2.0")).join("\n").replace(".second", ".first"),
    );
    const newest = release(releaseChangelogFixture, releaseVersionFixture);
    fixtureGit(repo, "update-ref", "refs/remotes/origin/main", newest);

    // 150 releases over two pages, as `gh api --paginate --slurp` prints them.
    const page = (from, count) => Array.from({ length: count }, (_, index) => ({ tag_name: `nightly-${from + index}`, name: "n", draft: false }));
    const published = ["v0.1.0 - First", "v0.2.0 - Second"].map((name) => ({ tag_name: name.slice(0, 6), name, draft: false }));
    writeExecutable(join(root, "bin/gh"), [
      "#!/usr/bin/env node",
      `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" "));`,
      `console.log(${JSON.stringify(JSON.stringify([page(0, 100), [...page(100, 48), ...published]]))});`,
    ]);
    const env = { ...fixtureGitEnv, PATH: [join(root, "bin"), process.env.PATH].join(delimiter) };
    const contract = (...args) => runScript("pharosville/release-contract.mjs", args, { cwd: repo, env });
    const prepare = async (...args) => {
      rmSync(output, { force: true });
      const result = await contract("prepare", "--notes-file", join(root, "notes.md"), "--github-output", output, ...args);
      return { ...result, outputs: existsSync(output) ? Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((line) => line.split(/=(.*)/s))) : null };
    };
    const latest = await prepare("--target", newest);
    assert.equal(latest.status, 0, latest.stderr);
    assert.deepEqual([latest.outputs.tag, latest.outputs.is_latest, latest.outputs.title], ["v0.2.0", "true", "v0.2.0 - Second"]);
    const recovery = await prepare("--target", older);
    assert.equal(recovery.status, 0, recovery.stderr);
    assert.deepEqual([recovery.outputs.tag, recovery.outputs.is_latest], ["v0.1.0", "false"], "recovering an older release keeps the Latest badge");
    const backfill = await prepare("--target", newest, "--tag", "v0.2.0", "--historical");
    assert.equal(backfill.outputs.is_latest, "false");
    assert.equal((await prepare("--target", "--all")).status, 1, "a target is never read as a git option");

    fixtureGit(repo, "tag", "v0.1.0", older);
    fixtureGit(repo, "tag", "v0.2.0", newest);
    const audit = await contract("audit-github", "--repo", "o/r");
    assert.equal(audit.status, 0, audit.stderr);
    assert.equal(readFileSync(log, "utf8"), "api --paginate --slurp repos/o/r/releases?per_page=100");
  });
});

const rulesetFixture = {
  conditions: { ref_name: { exclude: [], include: ["refs/heads/main"] } },
  enforcement: "active",
  name: "Protect main",
  rules: [
    { type: "deletion" },
    { type: "non_fast_forward" },
    {
      parameters: {
        required_approving_review_count: 0,
      },
      type: "pull_request",
    },
    {
      parameters: {
        required_status_checks: [
          { context: "validate" },
          { context: "visual" },
          { context: "world" },
        ],
        strict_required_status_checks_policy: true,
      },
      type: "required_status_checks",
    },
  ],
  target: "branch",
};

test("branch protection", () => {
  const soloApprovalPolicy = approvalPolicyForCollaborators([
    { permissions: { admin: true, push: true } },
  ]);
  assert.deepEqual(soloApprovalPolicy, { maximum: 0, minimum: 0, writeCapableCount: 1 });
  assert.deepEqual(
    approvalPolicyForCollaborators([
      { permissions: { admin: true, push: true } },
      { permissions: { admin: false, push: true } },
    ]),
    { maximum: 1, minimum: 1, writeCapableCount: 2 },
  );
  const branchProtectionFixture = {
    allow_deletions: { enabled: false },
    allow_force_pushes: { enabled: false },
    enforce_admins: { enabled: true },
    required_pull_request_reviews: { required_approving_review_count: 0 },
    required_status_checks: {
      contexts: ["validate", "visual", "world"],
      strict: true,
    },
  };
  assert.deepEqual(
    validateBranchProtection(branchProtectionFixture, "main", soloApprovalPolicy).failures,
    [],
  );
  assert.match(
    validateBranchProtection({
      ...branchProtectionFixture,
      required_status_checks: { contexts: ["validate", "visual"], strict: true },
    }, "main", soloApprovalPolicy).failures.join("\n"),
    /missing.*\bworld\b/,
  );
  assert.match(
    validateBranchProtection({
      ...branchProtectionFixture,
      required_pull_request_reviews: { required_approving_review_count: 1 },
    }, "main", soloApprovalPolicy).failures.join("\n"),
    /authors cannot self-approve/,
  );
  assert.deepEqual(
    validateBranchRulesetProtection(rulesetFixture, "main", soloApprovalPolicy).failures,
    [],
  );
  assert.match(
    validateBranchRulesetProtection({
      ...rulesetFixture,
      rules: rulesetFixture.rules.filter((rule) => rule.type !== "pull_request"),
    }, "main", soloApprovalPolicy).failures.join("\n"),
    /pull-request rule is missing/,
  );
  for (const type of ["deletion", "non_fast_forward"]) {
    assert.match(
      validateBranchRulesetProtection({
        ...rulesetFixture,
        rules: rulesetFixture.rules.filter((rule) => rule.type !== type),
      }, "main", soloApprovalPolicy).failures.join("\n"),
      new RegExp(`${type} rule is missing`),
    );
  }
  for (const enforcement of ["disabled", "evaluate", undefined]) {
    const validation = validateBranchRulesetProtection({ ...rulesetFixture, enforcement }, "main", soloApprovalPolicy);
    assert.equal(validation.isActive, false);
    assert.match(validation.failures.join("\n"), /ruleset enforcement is (?:disabled|evaluate|missing), expected active/);
  }
  for (const [refName, branch, expected] of [
    [{ include: ["refs/heads/main"] }, "main", true],
    [{ include: ["main"] }, "refs/heads/main", true],
    [{ include: ["~DEFAULT_BRANCH"] }, "main", true],
    [{ include: ["~DEFAULT_BRANCH"] }, "release", false],
    [{ include: ["~ALL"] }, "release", true],
    [{ include: ["~ALL"], exclude: ["refs/heads/main"] }, "main", false],
    [{ include: ["refs/heads/release/*"] }, "release/1", true],
    [{ include: ["refs/heads/release/*"] }, "release/1/fix", false],
    [{ include: ["refs/heads/**/*"] }, "main", true],
    [{ include: ["refs/heads/mai."] }, "main", false],
    [{ include: [] }, "main", false],
  ]) {
    assert.equal(
      validateBranchRulesetProtection({ ...rulesetFixture, conditions: { ref_name: refName } }, branch, soloApprovalPolicy).isActive,
      expected,
      `${JSON.stringify(refName)} on ${branch}`,
    );
  }

  const withChecks = (name, ...contexts) => ({
    ...rulesetFixture,
    name,
    rules: rulesetFixture.rules.map((rule) => (rule.type === "required_status_checks"
      ? { ...rule, parameters: { ...rule.parameters, required_status_checks: contexts.map((context) => ({ context })) } } : rule)),
  });
  assert.deepEqual(validateBranchRulesets([
    withChecks("Partial", "validate"),
    { ...withChecks("Retired", "validate", "visual", "world"), enforcement: "disabled" },
    { ...withChecks("Other branch", "nightly"), conditions: { ref_name: { include: ["refs/heads/release"] } } },
  ], "main", soloApprovalPolicy), {
    activeName: "Partial", checks: ["validate"], failures: ["Partial: required status checks missing: visual, world"],
  }, "only rulesets in force count");

  assert.deepEqual(parseRepositorySlug("TokenBrice/pharosville.git"), { owner: "TokenBrice", repo: "pharosville" });
  for (const slug of ["a/b;id", "a/$(id)", "a/b c", "a/b\n", "../..", "a", "a/b/c", ""]) {
    assert.throws(() => parseRepositorySlug(slug), /Invalid repository/, slug);
  }
  for (const branch of ["main", "feat/x-1", "dependabot/npm/@types+node"]) assertSafeBranchName(branch);
  for (const branch of ["", "-x", "a b", "$(id)", "a'b", "a;b", "a..b", "a\nb"]) {
    assert.throws(() => assertSafeBranchName(branch), /Invalid branch name/, branch);
  }
});

test("GitHub settings checks never reach a shell", async () => {
  // The rulesets fallback reads each ruleset's own endpoint, and hostile arguments never reach a shell or `gh`.
  await withTempDir(async (root) => {
    const log = join(root, "gh.log");
    writeExecutable(join(root, "bin/gh"), [
      "#!/usr/bin/env node",
      `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n");`,
      `const responses = ${JSON.stringify({
        "/repos/o/r/collaborators?per_page=100": [{ permissions: { admin: true } }],
        "/repos/o/r/rulesets?per_page=100": [{ id: 7, target: "branch" }, { id: 8, target: "tag" }],
        "/repos/o/r/rulesets/7": rulesetFixture,
        "/repos/o/off/collaborators?per_page=100": [{ permissions: { admin: true } }],
        "/repos/o/off/rulesets?per_page=100": [{ id: 9, target: "branch" }],
        "/repos/o/off/rulesets/9": { ...rulesetFixture, enforcement: "disabled" },
      })};`,
      'if (process.argv[2] === "--version") process.exit(0);',
      "const response = responses[process.argv[3]];",
      "if (!response) process.exit(1);",
      "console.log(JSON.stringify(response));",
    ]);
    const env = { ...inheritedEnv, PATH: [join(root, "bin"), process.env.PATH].join(delimiter) };
    const check = (script, ...args) => runScript(`pharosville/${script}.mjs`, args, { env });
    const [active, disabled] = await Promise.all([
      check("check-branch-protection", "--repo", "o/r"),
      check("check-branch-protection", "--repo", "o/off"),
    ]);
    assert.equal(active.status, 0, active.stderr);
    assert.match(active.stdout, /Active rulesets: Protect main/);
    assert.equal(disabled.status, 1);
    assert.match(disabled.stderr, /no active ruleset found for branch main/);
    assert.equal(readFileSync(log, "utf8").includes("rulesets/8"), false, "tag rulesets are skipped");

    rmSync(log);
    const marker = join(root, "injected");
    const hostile = await Promise.all([
      check("check-branch-protection", "--repo", `o/r;touch ${marker}`),
      check("check-branch-protection", "--repo", "o/r", "--branch", `$(touch ${marker})`),
      check("check-release-credentials", "--repo", `o/r;touch ${marker}`),
    ]);
    for (const result of hostile) assert.equal(result.status, 1);
    assert.equal(existsSync(marker), false);
    assert.equal(existsSync(log), false, "gh is not called with an unvalidated target");
    const help = await check("check-release-credentials", "--help");
    assert.equal(help.status, 0);
    assert.match(help.stdout, /^Usage: /);
  });
});

test("visual test scripts", () => {
  assert.match(packageJson.scripts["test:visual:dist:ci"], /chromium,firefox/);
  assert.match(packageJson.scripts["test:visual:dist:ci"], /--config=playwright\.dist\.config\.ts/);
  assert.match(packageJson.scripts["test:visual:dist:ci"], /--grep-invert @hardware-required/);
  assert.match(packageJson.scripts["test:visual:dist:ci"], /harbour-dom\.spec\.ts/);
  assert.match(packageJson.scripts["test:visual:dist:ci"], /overlay-accessibility\.spec\.ts/);
  assert.match(packageJson.scripts["test:visual:dist:ci"], /subject-links\.spec\.ts/);
  assert.match(packageJson.scripts["test:visual:dist:ci"], /--workers=2/);
  assert.match(packageJson.scripts["test:visual:dist"], /overlay-accessibility\.spec\.ts/);
  assert.match(packageJson.scripts["test:visual:dist"], /subject-links\.spec\.ts/);
  assert.match(packageJson.scripts["test:visual:dist:accessibility:firefox"], /overlay-accessibility\.spec\.ts/);
  for (const retired of ["test:visual:dist:dom", "test:visual:dist:dom:firefox", "test:visual:dist:accessibility", "test:visual:cross-browser"]) {
    assert.equal(packageJson.scripts[retired], undefined, `retired visual script must stay absent: ${retired}`);
  }
  assert.match(packageJson.scripts["check:release-readiness"], /npm run test:visual:dist:ci/);
});

test("Claude imports scoped agent guides and shares the canonical skills directory", async () => {
  const { readlink } = await import("node:fs/promises");
  for (const file of ["CLAUDE.md", "shared/CLAUDE.md", "shared/data/stablecoins/CLAUDE.md"]) {
    assert.equal(readFileSync(resolve(file), "utf8").trim(), "@AGENTS.md", file);
    assert.ok(existsSync(resolve(dirname(file), "AGENTS.md")), `${file} must import a local guide`);
  }
  assert.equal(await readlink(".claude/skills"), "../.agents/skills");
  assert.ok(existsSync(".claude/skills/changelog-collect/SKILL.md"));
});

test("pre-push update lines", () => {
  assert.deepEqual(parseChangedPaths("AM src/index.ts\0 D docs/pharosville/AGENT_ONBOARDING.md\0"), [
    "src/index.ts",
    "docs/pharosville/AGENT_ONBOARDING.md",
  ]);
  assert.deepEqual(parseChangedPaths(""), []);
  assert.deepEqual(parseChangedPaths("?? docs/new guide.md\0"), ["docs/new guide.md"]);

  const zeroSha = "0000000000000000000000000000000000000000";
  const prePushInput = [
    "refs/heads/feature aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa refs/heads/feature bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    `refs/heads/new cccccccccccccccccccccccccccccccccccccccc refs/heads/new ${zeroSha}`,
    "refs/heads/main dddddddddddddddddddddddddddddddddddddddd refs/heads/main eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    `refs/heads/delete ${zeroSha} refs/heads/delete ffffffffffffffffffffffffffffffffffffffff`,
    `refs/tags/v1 1111111111111111111111111111111111111111 refs/tags/v1 ${zeroSha}`,
  ].join("\n");
  assert.equal(parsePrePushUpdates(prePushInput).length, 5);
  assert.deepEqual(
    changedValidationUpdatesFromPrePushInput(prePushInput).map((update) => update.remoteRef),
    ["refs/heads/feature", "refs/heads/new"],
  );

  const sha256 = [`refs/heads/x ${"a".repeat(64)} refs/heads/x ${"0".repeat(64)}`, `(delete) ${"0".repeat(64)} refs/heads/y ${"b".repeat(64)}`].join("\n");
  assert.deepEqual(changedValidationUpdatesFromPrePushInput(sha256).map((update) => update.remoteRef), ["refs/heads/x"], "a SHA-256 zero id is a deletion");

  assert.equal(parsePrePushUpdates("\n  \n").length, 0);
  assert.equal(
    parsePrePushUpdates(`:/fix the bug ${"a".repeat(40)} refs/heads/fix ${zeroSha}\n`)[0].localRef,
    ":/fix the bug",
  );
  for (const malformed of ["garbage", `refs/heads/x ${"a".repeat(40)} refs/heads/x`, `refs/heads/x nope refs/heads/x ${zeroSha}`]) {
    assert.throws(() => parsePrePushUpdates(`${prePushInput}\n${malformed}`), /Malformed pre-push update line/, malformed);
  }

  const diffCalls = [];
  const prePushPaths = collectPrePushChangedPaths(prePushInput, {
    remoteName: "upstream",
    exec(_command, args) {
      if (args[0] === "cat-file") {
        assert.deepEqual(args, ["cat-file", "-e", `${"b".repeat(40)}^{commit}`]);
        return "";
      }
      if (args[0] === "merge-base") {
        assert.equal(args[2], "upstream/main");
        return "main-base\n";
      }
      if (args[0] === "diff") {
        assert.deepEqual(args.slice(1, 4), ["--name-status", "-z", "-M"]);
        diffCalls.push(args.slice(4));
        if (args[4] === "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb") {
          return "A\0docs/range.md\0R100\0docs/old.md\0docs/new.md\0";
        }
        if (args[4] === "main-base") {
          return "D\0src/deleted.ts\0";
        }
      }
      throw new Error(`Unexpected fake git call: ${args.join(" ")}`);
    },
  });
  assert.deepEqual(diffCalls, [
    ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
    ["main-base", "cccccccccccccccccccccccccccccccccccccccc"],
  ]);
  assert.deepEqual(prePushPaths, ["docs/range.md", "docs/old.md", "docs/new.md", "src/deleted.ts"]);
  assert.equal(chooseValidationLane(prePushPaths), "full");
});

test("changed paths against real git", async () => {
  // Against real git: committed work counts, unusual names survive, and an unknown base fails closed.
  await withTempDir(async (root) => {
    const repo = join(root, "repo");
    mkdirSync(repo);
    fixtureGit(repo, "init", "-q", "-b", "main");
    writeFiles(repo, { "docs/a.md": "a\n", "src/a.ts": "a\n" });
    assert.deepEqual(collectChangedPaths({ cwd: repo }), ["docs/a.md", "src/a.ts"], "unborn HEAD lists the working tree");
    fixtureGit(repo, "add", ".");
    fixtureGit(repo, "commit", "-qm", "base");
    assert.equal(collectChangedPaths({ cwd: repo }), null, "a local main that is the tip has no known base");
    const base = fixtureGit(repo, "rev-parse", "HEAD");
    fixtureGit(repo, "update-ref", "refs/remotes/origin/main", base);
    assert.deepEqual(collectChangedPaths({ cwd: repo }), [], "clean main");
    fixtureGit(repo, "update-ref", "-d", "refs/remotes/origin/main");

    fixtureGit(repo, "checkout", "-qb", "topic");
    writeFiles(repo, { "docs/café notes.md": "x\n" });
    fixtureGit(repo, "mv", "src/a.ts", "src/b.ts");
    fixtureGit(repo, "add", ".");
    fixtureGit(repo, "commit", "-qm", "topic");
    writeFiles(repo, { "docs/new dir/draft.md": "x\n" });
    assert.deepEqual(
      collectChangedPaths({ cwd: repo }).sort(),
      ["docs/café notes.md", "docs/new dir/draft.md", "src/a.ts", "src/b.ts"],
    );

    const tip = fixtureGit(repo, "rev-parse", "HEAD");
    const push = (remoteSha) => `refs/heads/topic ${tip} refs/heads/topic ${remoteSha}\n`;
    const unfetched = "1".repeat(40);
    assert.deepEqual(collectPrePushChangedPaths(push(unfetched), { cwd: repo }), ["docs/café notes.md", "src/a.ts", "src/b.ts"]);
    fixtureGit(repo, "branch", "-m", "main", "trunk");
    assert.equal(collectPrePushChangedPaths(push(unfetched), { cwd: repo }), null);
    assert.equal(collectChangedPaths({ cwd: repo }), null);
    assert.throws(() => collectChangedPaths({ cwd: root }), /not a git repository/);

    const run = (args, input) => runScript("pharosville/validate-changed.mjs", args, { cwd: repo, input });
    const [help, malformed, unknownFlag, nothing] = await Promise.all([
      run(["--help"]), run(["--pre-push"], "garbage\n"), run(["--bogus"]), run(["--pre-push"]),
    ]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /^Usage: /);
    assert.equal(malformed.status, 1);
    assert.match(malformed.stderr, /^\[validate:changed\] Malformed pre-push update line: "garbage"\n$/, "no stack trace");
    assert.equal(unknownFlag.status, 1);
    assert.equal(nothing.status, 0);

    // A local full run points at the archipelago compile it leaves out; other runs stay quiet.
    writeExecutable(join(root, "bin/npm"), ["#!/usr/bin/env bash", 'echo "npm $*"']);
    const env = { ...fixtureGitEnv, PATH: [join(root, "bin"), process.env.PATH].join(delimiter) };
    const local = (args = [], input = "") => runScript("pharosville/validate-changed.mjs", args, { cwd: repo, env, input });
    const note = /^Note: .*`npm run test:world`\.$/m;
    fixtureGit(repo, "update-ref", "refs/remotes/origin/main", tip);
    const docsOnly = await local();
    assert.match(docsOnly.stdout, /npm run validate:docs/);
    assert.doesNotMatch(docsOnly.stdout, note);
    writeFiles(repo, { "package.json": "{}\n" });
    const worldInput = await local();
    assert.match(worldInput.stdout, note);
    assert.match(worldInput.stdout, /^npm run validate$/m);
    fixtureGit(repo, "update-ref", "-d", "refs/remotes/origin/main");
    assert.match((await local()).stdout, note, "an unknown change set may affect it");
    const pushed = await local(["--pre-push"], push(unfetched));
    assert.match(pushed.stdout, /^npm run validate$/m);
    assert.doesNotMatch(pushed.stdout, note);
  });
});

test("pre-push hook", async () => {
  // The hook itself, pushed from a linked worktree to a local bare remote with `npm` stubbed out.
  await withTempDir(async (root) => {
    const [main, linked, remote, npmLog] = ["main", "linked", "remote.git", "npm.log"].map((name) => join(root, name));
    writeExecutable(join(root, "bin/npm"), [
      "#!/usr/bin/env bash",
      `echo "$* GIT_DIR=\${GIT_DIR:-unset}" >> ${JSON.stringify(npmLog)}`,
    ]);
    mkdirSync(join(main, ".githooks"), { recursive: true });
    fixtureGit(root, "init", "-q", "--bare", remote);
    fixtureGit(main, "init", "-q", "-b", "main");
    copyFileSync(".githooks/pre-push", join(main, ".githooks/pre-push"));
    writeFiles(main, { "tracked.txt": "x\n" });
    fixtureGit(main, "add", ".");
    fixtureGit(main, "commit", "-qm", "base");
    fixtureGit(main, "remote", "add", "origin", remote);
    fixtureGit(main, "config", "core.hooksPath", ".githooks");
    fixtureGit(main, "worktree", "add", "-q", "-b", "topic", linked);

    const push = async (refspecs, extraEnv = {}) => {
      rmSync(npmLog, { force: true });
      const env = { ...fixtureGitEnv, PATH: [join(root, "bin"), process.env.PATH].join(delimiter), ...extraEnv };
      const result = await runCommand("git", ["push", "--dry-run", "origin", ...refspecs], { cwd: linked, env });
      return { ...result, npm: existsSync(npmLog) ? readFileSync(npmLog, "utf8").trim() : null };
    };
    const changedGate = "run validate:changed -- --pre-push --remote origin GIT_DIR=unset";

    const feature = await push(["topic"]);
    assert.equal(feature.status, 0, feature.stderr);
    assert.equal(feature.npm, changedGate);
    assert.equal(feature.stderr.includes("warning"), false);
    assert.equal((await push(["topic:main"])).npm, "run validate:deploy-gate GIT_DIR=unset");

    const tag = await push(["HEAD:refs/tags/v1.2.3"]);
    assert.equal(tag.status, 1);
    assert.match(tag.stderr, /refs\/tags\/v1\.2\.3 is a release tag/);
    assert.equal((await push(["HEAD:refs/tags/v1.2.3"], { PHAROSVILLE_ALLOW_MANUAL_TAG_PUSH: "1" })).status, 0);
    assert.equal((await push(["HEAD:refs/tags/checkpoint"])).status, 0);

    writeFiles(linked, { "untracked.txt": "x\n" });
    assert.equal((await push(["topic:main"])).status, 0, "untracked files do not block");
    fixtureGit(linked, "commit", "-q", "--allow-empty", "-m", "ahead");
    const otherTip = await push(["topic~1:refs/heads/main"]);
    assert.equal(otherTip.status, 1);
    assert.match(otherTip.stderr, /refused: refs\/heads\/main receives [0-9a-f]{12}, but the gate validates HEAD/);
    assert.equal(otherTip.npm, null, "no gate runs for a refused push");

    writeFiles(linked, { "tracked.txt": "changed\n" });
    const dirtyMain = await push(["topic:main"]);
    assert.equal(dirtyMain.status, 1);
    assert.match(dirtyMain.stderr, /refused: tracked files are modified/);
    const dirtyFeature = await push(["topic"]);
    assert.equal(dirtyFeature.status, 0);
    assert.match(dirtyFeature.stderr, /warning: tracked files are modified/);
    assert.equal(dirtyFeature.npm, changedGate);

    const malformed = await runCommand(join(linked, ".githooks/pre-push"), ["origin"], {
      cwd: linked, env: fixtureGitEnv, input: "refs/heads/main nope refs/heads/main nope",
    });
    assert.equal(malformed.status, 1);
    assert.match(malformed.stderr, /cannot parse update/);

    // Git hands over the source expression as typed, spaces included.
    fixtureGit(linked, "checkout", "-q", "--", "tracked.txt");
    const spaced = await push(["HEAD^{/ahead}:refs/heads/feat"]);
    assert.equal(spaced.status, 0, spaced.stderr);
    assert.equal(spaced.npm, changedGate);
    const stdinLog = join(root, "stdin.log"), linkedTip = fixtureGit(linked, "rev-parse", "HEAD"), zero = "0".repeat(40);
    writeExecutable(join(root, "stdin-bin/npm"), ["#!/usr/bin/env bash", `{ echo "$*"; [[ "$*" == *--pre-push* ]] && cat; } > ${JSON.stringify(stdinLog)}`, "exit 0"]);
    const hook = async (input) => {
      rmSync(stdinLog, { force: true });
      const result = await runCommand(join(linked, ".githooks/pre-push"), ["origin"], {
        cwd: linked, input, env: { ...fixtureGitEnv, PATH: [join(root, "stdin-bin"), process.env.PATH].join(delimiter) },
      });
      return { ...result, npm: existsSync(stdinLog) ? readFileSync(stdinLog, "utf8") : null };
    };
    const update = `:/fix bug ${linkedTip} refs/heads/feat ${zero}\n`;
    const feat = await hook(update);
    assert.equal(feat.status, 0, feat.stderr);
    assert.equal(feat.npm, `run validate:changed -- --pre-push --remote origin\n${update}`, "the Node parser receives the same line");
    assert.equal(parsePrePushUpdates(update)[0].localRef, ":/fix bug");
    assert.equal((await hook(`:/fix bug ${linkedTip} refs/heads/main ${zero}`)).npm, "run validate:deploy-gate\n", "without a final newline");
    const releaseTag = await hook(`:/fix bug ${linkedTip} refs/tags/v9.9.9 ${zero}\n`);
    assert.equal(releaseTag.status, 1);
    assert.match(releaseTag.stderr, /refs\/tags\/v9\.9\.9 is a release tag/);
    assert.equal((await hook("\n")).status, 0, "blank input is no update");
  });
});

test("onboarding accepts exactly the supported Node versions", async () => {
  const { engines } = packageJson;
  for (const [version, supported] of [
    ["22.22.0", false], ["24.14.0", false], ["24.15.0", true], ["24.16.0", true], ["25.0.0", false], ["26.0.0", true], ["27.3.1", true],
  ]) assert.equal(nodeVersionSatisfies(version, engines.node), supported, version);
  for (const [version, range, supported] of [
    ["24.15.1", "^24.15.2", false], ["24.16.0", "^24.15.2", true], ["26.0.0", ">=26.0.1", false], ["24.0.0", "24.x", false],
  ]) assert.equal(nodeVersionSatisfies(version, range), supported, `${version} in ${range}`);
  // `.node-version` names a release line; its newest release must be supported.
  const pinned = readFileSync(".node-version", "utf8").trim().split(".");
  assert.equal(nodeVersionSatisfies([pinned[0], pinned[1] ?? 999, pinned[2] ?? 999].join("."), engines.node), true, ".node-version");

  await withTempDir(async (root) => {
    const onboard = async (node) => {
      writeFiles(root, { "package.json": JSON.stringify({ engines: { node } }) });
      return (await runScript("pharosville/onboard-agent.mjs", [], { cwd: root, env: fixtureGitEnv })).stdout;
    };
    const current = await onboard(`^${process.versions.node} || >=999.0.0`);
    assert.equal(current.includes(`- Node: v${process.versions.node} (supported: ^${process.versions.node} || >=999.0.0)\n`), true, current);
    assert.doesNotMatch(current, /Warning: Node/);
    assert.match(await onboard(">=999.0.0"), /- Warning: Node v\S+ is outside the supported range >=999\.0\.0\.\n/);
  });
});

test("worktree and agent-init arguments", () => {
  assert.equal(sanitizeSegment("  Feature Branch 42 "), "feature-branch-42");
  assert.deepEqual(
    parseWorktreeArgs(["new-branch", "--ref", "main", "--branch", "feat/new", "--install", "--skip-onboard"]),
    { name: "new-branch", ref: "main", branch: "feat/new", install: true, skipOnboard: true, help: false },
  );
  assert.equal(parseWorktreeArgs([]), null);
  assert.deepEqual(parseWorktreeArgs(["sandbox"]), {
    name: "sandbox",
    ref: "HEAD",
    branch: "",
    install: false,
    skipOnboard: false,
    help: false,
  });
  assert.equal(parseWorktreeArgs(["--help"]).help, true);
  assert.equal(parseWorktreeArgs(["--ref", "main"]), null);
  assert.equal(parseWorktreeArgs(["sandbox", "--ref", "--install"]), null);
  assert.equal(parseWorktreeArgs(["sandbox", "--branch", "-b"]), null);
  assert.equal(parseWorktreeArgs(["sandbox", "--ref"]), null);
  assert.equal(parseWorktreeArgs(["sandbox", "--branch"]), null);
  assert.equal(parseWorktreeArgs(["sandbox", "--bogus"]), null);

  assert.deepEqual(parseAgentInitArgs([]), {
    worktreeName: "",
    ref: "HEAD",
    branch: "",
    install: false,
    runSetupKey: true,
    runSmoke: true,
    runOnboard: true,
    help: false,
  });
  assert.deepEqual(parseAgentInitArgs(["sandbox", "--install"]), {
    worktreeName: "sandbox",
    ref: "HEAD",
    branch: "",
    install: true,
    runSetupKey: true,
    runSmoke: true,
    runOnboard: true,
    help: false,
  });
  assert.deepEqual(parseAgentInitArgs(["--worktree", "sandbox", "--skip-smoke"]), {
    worktreeName: "sandbox",
    ref: "HEAD",
    branch: "",
    install: false,
    runSetupKey: true,
    runSmoke: false,
    runOnboard: true,
    help: false,
  });
  assert.equal(parseAgentInitArgs(["--ref", "main"]), null);
  assert.equal(parseAgentInitArgs(["--worktree"]), null);
  assert.equal(parseAgentInitArgs(["--branch", "feat/test"]), null);
  assert.equal(parseAgentInitArgs(["--unknown"]), null);
  assert.equal(parseAgentInitArgs(["--worktree", "--install"]), null);
  assert.equal(parseAgentInitArgs(["sandbox", "--ref", "--skip-smoke"]), null);
  assert.equal(parseAgentInitArgs(["sandbox", "--branch", "--install"]), null);

  assert.equal(resolveWorktreePath("/repo", "Feature 42"), resolve("/repo/.worktrees/feature-42"));
  for (const name of [".", "..", "!!!", " .. ", "-..-"]) {
    assert.throws(() => resolveWorktreePath("/repo", name), /must name a directory inside \.worktrees/, name);
  }
});

test("worktree bootstrap", async () => {
  // Worktree bootstrap: the new checkout's own onboarding script runs, once, and the real branch is reported.
  await withTempDir(async (root) => {
    const log = join(root, "onboard.log");
    const onboard = (label) => `require("node:fs").appendFileSync(${JSON.stringify(log)}, "${label} " + process.cwd() + "\\n");\n`;
    const repo = join(root, "repo");
    const onboardPath = "scripts/pharosville/onboard-agent.mjs";
    writeFiles(repo, { [onboardPath]: `import { createRequire } from "node:module"; const require = createRequire(import.meta.url);\n${onboard("own")}` });
    copyFileSync("scripts/pharosville/new-worktree.mjs", join(repo, "scripts/pharosville/new-worktree.mjs"));
    fixtureGit(repo, "init", "-q", "-b", "main");
    fixtureGit(repo, "add", ".");
    fixtureGit(repo, "commit", "-qm", "base");
    fixtureGit(repo, "branch", "existing");
    writeFiles(repo, { [onboardPath]: "process.exit(9);\n" });

    const run = (script, ...args) => runScript(`pharosville/${script}.mjs`, args, { cwd: repo, env: fixtureGitEnv });
    const existing = await run("new-worktree", "one", "--ref", "existing");
    assert.equal(existing.status, 0, existing.stderr);
    assert.match(existing.stdout, /- branch: existing\n/);
    assert.equal(readFileSync(log, "utf8"), `own ${join(repo, ".worktrees/one")}\n`);
    const detached = await run("new-worktree", "two", "--ref", "HEAD~0", "--skip-onboard");
    assert.match(detached.stdout, /- branch: \(detached\)\n/);

    rmSync(log);
    const init = await run("agent-init", "three", "--branch", "feat/three", "--skip-setup-key", "--skip-smoke");
    assert.equal(init.status, 0, init.stderr);
    assert.equal(readFileSync(log, "utf8"), `own ${join(repo, ".worktrees/three")}\n`);

    const [traversal, worktreeHelp, initHelp, planHelp, planFlag, onboardCheck] = await Promise.all([
      run("new-worktree", ".."), run("new-worktree", "--help"), run("agent-init", "--help"), run("new-agent-plan", "--help"),
      run("new-agent-plan", "slug", "--bogus"),
      runScript("pharosville/onboard-agent.mjs", [], { cwd: root, env: { ...fixtureGitEnv, GIT_CEILING_DIRECTORIES: dirname(root) } }),
    ]);
    assert.equal(traversal.status, 1);
    for (const help of [worktreeHelp, initHelp, planHelp]) {
      assert.equal(help.status, 0);
      assert.match(help.stdout, /^Usage:/);
    }
    assert.equal(planFlag.status, 1);
    assert.equal(existsSync(join(repo, "agents")), false, "neither --help nor a bad flag creates a plan");
    assert.match(onboardCheck.stdout, /- Git worktree: unknown/);
    assert.match(onboardCheck.stdout, /- Git hooks: not installed \(run `npm run hooks:install`\)/);
    assert.match(onboardCheck.stdout, /- Dependencies: not installed \(run `npm ci`\)/);
    assert.match(onboardCheck.stdout, /1\. npm ci\n2\. npm run hooks:install\n/);

    writeFileSync(join(repo, "agents"), "not a directory\n");
    fixtureGit(repo, "config", "core.hooksPath", ".githooks");
    const blocked = await run("onboard-agent");
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /agents\/ cannot be used as a scratch directory: a non-directory is in the way/);
    assert.match(blocked.stdout, /- Git hooks: \.githooks \(installed\)/);
  });
});

test("plan files are never overwritten", async () => {
  await withTempDir((root) => {
    const first = writePlanFile(root, "2026-05-01-plan", "first");
    const second = writePlanFile(root, "2026-05-01-plan", "second");
    assert.deepEqual([first, second], ["2026-05-01-plan.md", "2026-05-01-plan-2.md"].map((name) => join(root, "agents", name)));
    assert.equal(readFileSync(first, "utf8"), "first");
  });
});

test("local API configuration", () => {
  const parsedLooseEnv = parseLoosePharosEnvFile("/definitely-missing/pharos.env.local");
  assert.deepEqual(parsedLooseEnv, {});

  const apiFixture = createApiConfigFixture();
  try {
    writeFileSync(
      apiFixture.worktreeEnvPath,
      "PHAROS_API_BASE=https://worktree.example\nPHAROS_API_KEY=worktree-key\n",
    );
    writeFileSync(
      apiFixture.mainEnvPath,
      "PHAROS_API_BASE=https://main.example\nPHAROS_API_KEY=main-key\n",
    );
    writeFileSync(
      apiFixture.sharedEnvPath,
      "PHAROS_API_BASE=https://shared.example\nPHAROS_API_KEY=shared-key\n",
    );

    const fakePath = [apiFixture.fakeBinDir, process.env.PATH || ""].join(delimiter);
    const envDiscovered = withEnvPatch({
      FAKE_GIT_COMMON_DIR: apiFixture.commonDir,
      FAKE_GIT_EXIT_CODE: undefined,
      PATH: fakePath,
      PHAROS_API_BASE: "https://env.example",
      PHAROS_API_KEY: "env-key",
    }, () => discoverPharosApiConfig(apiFixture.worktreeRoot));
    assert.equal(envDiscovered.source, "process.env");
    assert.equal(envDiscovered.apiBase, "https://env.example");
    assert.equal(envDiscovered.apiKey, "env-key");
    assert.deepEqual(envDiscovered.checkedPaths, []);

    const worktreeDiscovered = withEnvPatch({
      FAKE_GIT_COMMON_DIR: apiFixture.commonDir,
      FAKE_GIT_EXIT_CODE: undefined,
      PATH: fakePath,
      PHAROS_API_BASE: undefined,
      PHAROS_API_KEY: undefined,
    }, () => discoverPharosApiConfig(apiFixture.worktreeRoot));
    assert.equal(worktreeDiscovered.source, ".env.local (current worktree)");
    assert.equal(worktreeDiscovered.apiBase, "https://worktree.example");
    assert.equal(worktreeDiscovered.apiKey, "worktree-key");
    assert.deepEqual(worktreeDiscovered.checkedPaths, [apiFixture.worktreeEnvPath]);

    writeFileSync(apiFixture.worktreeEnvPath, "PHAROS_API_BASE=https://worktree.example\n");
    const mainDiscovered = withEnvPatch({
      FAKE_GIT_COMMON_DIR: apiFixture.commonDir,
      FAKE_GIT_EXIT_CODE: undefined,
      PATH: fakePath,
      PHAROS_API_BASE: undefined,
      PHAROS_API_KEY: undefined,
    }, () => discoverPharosApiConfig(apiFixture.worktreeRoot));
    assert.equal(mainDiscovered.source, ".env.local (main worktree)");
    assert.equal(mainDiscovered.apiBase, "https://main.example");
    assert.equal(mainDiscovered.apiKey, "main-key");
    assert.deepEqual(mainDiscovered.checkedPaths, [apiFixture.worktreeEnvPath, apiFixture.mainEnvPath]);

    writeFileSync(apiFixture.mainEnvPath, "PHAROS_API_BASE=https://main.example\n");
    const sharedDiscovered = withEnvPatch({
      FAKE_GIT_COMMON_DIR: apiFixture.commonDir,
      FAKE_GIT_EXIT_CODE: undefined,
      PATH: fakePath,
      PHAROS_API_BASE: undefined,
      PHAROS_API_KEY: undefined,
    }, () => discoverPharosApiConfig(apiFixture.worktreeRoot));
    assert.equal(sharedDiscovered.source, ".git/pharosville.env.local (existing shared file)");
    assert.equal(sharedDiscovered.apiBase, "https://shared.example");
    assert.equal(sharedDiscovered.apiKey, "shared-key");
    assert.deepEqual(sharedDiscovered.checkedPaths, [
      apiFixture.worktreeEnvPath,
      apiFixture.mainEnvPath,
      apiFixture.sharedEnvPath,
    ]);
    const sharedEnv = withEnvPatch({
      FAKE_GIT_COMMON_DIR: apiFixture.commonDir,
      FAKE_GIT_EXIT_CODE: undefined,
      PATH: fakePath,
      PHAROS_API_BASE: undefined,
      PHAROS_API_KEY: undefined,
    }, () => loadWorktreeSharedPharosEnv(apiFixture.worktreeRoot));
    assert.deepEqual(sharedEnv, {
      PHAROS_API_BASE: "https://main.example",
      PHAROS_API_KEY: "shared-key",
    });

    // Main `.env.local` beats the shared file, blank values never override, and later layers win.
    writeFileSync(apiFixture.mainEnvPath, "PHAROS_API_BASE=\nexport PHAROS_API_KEY=main-key # rotated in May\n");
    const resolveWith = (processEnv, loadedEnv) => withEnvPatch({
      FAKE_GIT_COMMON_DIR: apiFixture.commonDir,
      FAKE_GIT_EXIT_CODE: undefined,
      PATH: fakePath,
      PHAROS_API_BASE: undefined,
      PHAROS_API_KEY: undefined,
      ...processEnv,
    }, () => resolveLocalPharosEnv(apiFixture.worktreeRoot, loadedEnv));
    assert.deepEqual(resolveWith({ PHAROS_API_BASE: "", PHAROS_API_KEY: " " }, { PHAROS_API_BASE: "", PHAROS_API_KEY: "" }), {
      PHAROS_API_BASE: "https://worktree.example",
      PHAROS_API_KEY: "main-key",
    });
    assert.equal(resolveWith({}, { PHAROS_API_KEY: "loaded-key" }).PHAROS_API_KEY, "loaded-key");
    assert.equal(resolveWith({ PHAROS_API_KEY: "env-key" }, { PHAROS_API_KEY: "loaded-key" }).PHAROS_API_KEY, "env-key");
    rmSync(apiFixture.worktreeEnvPath);
    rmSync(apiFixture.sharedEnvPath);
    assert.equal(resolveWith({}).PHAROS_API_BASE, "https://api.pharos.watch");

    for (const [line, expected] of [
      ['export PHAROS_API_KEY="quoted # kept" # note', "quoted # kept"],
      ["PHAROS_API_KEY=bare#kept # note", "bare#kept"],
      ["PHAROS_API_KEY= # nothing yet", ""],
      ["PHAROS_API_KEY: 'yaml-ish'", "yaml-ish"],
    ]) {
      writeFileSync(apiFixture.mainEnvPath, `${line}\n`);
      assert.equal(parseLoosePharosEnvFile(apiFixture.mainEnvPath).PHAROS_API_KEY, expected, line);
    }

    for (const [base, key] of [["https://a.example\nPHAROS_API_KEY=x", "key"], ["https://a.example", "key\rx"]]) {
      assert.throws(() => writeSharedPharosEnv(apiFixture.sharedEnvPath, base, key), /must not contain line breaks/);
    }
    assert.equal(existsSync(apiFixture.sharedEnvPath), false);

    const noGitDiscovered = withEnvPatch({
      FAKE_GIT_COMMON_DIR: undefined,
      FAKE_GIT_EXIT_CODE: "1",
      PATH: fakePath,
      PHAROS_API_BASE: "https://env.example",
      PHAROS_API_KEY: "env-key",
    }, () => discoverPharosApiConfig(apiFixture.worktreeRoot));
    assert.equal(noGitDiscovered.apiBase, "https://api.pharos.watch");
    assert.equal(noGitDiscovered.apiKey, null);
    assert.equal(noGitDiscovered.source, null);
    assert.equal(noGitDiscovered.sharedEnvPath, null);
    assert.deepEqual(noGitDiscovered.checkedPaths, []);
  } finally {
    apiFixture.cleanup();
  }
});

test("smoke scripts", async () => {
  // Smoke scripts: a bad body or a stalled response fails, and a finished run leaves no timer holding the process open.
  await withTempDir(async (root) => {
    const server = createServer((request, response) => {
      if (request.url === "/plain") return void response.writeHead(200, { "content-type": "text/plain" }).end("hello");
      response.writeHead(200, { "content-type": "application/json" });
      if (request.url === "/ok") response.end("{}");
      else if (request.url === "/truncated") response.end('{"a":');
      else response.write('{"a":');
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const origin = `http://127.0.0.1:${server.address().port}`;
    try {
      await Promise.all([
        smokeEndpoint(origin, "key", "/ok").then((result) => assert.equal(result.status, 200)),
        assert.rejects(smokeEndpoint(origin, "key", "/truncated"), /invalid JSON body/),
        assert.rejects(smokeEndpoint(origin, "key", "/plain"), /text\/plain/),
        assert.rejects(smokeEndpoint(origin, "key", "/stalled", 100), { name: "TimeoutError" }),
        waitForHttp(`${origin}/ok`, { child: spawnedStub(), timeoutMs: 5_000 }),
        assert.rejects(waitForHttp("http://127.0.0.1:1/", { child: spawnedStub(), timeoutMs: 50 }), /within 50ms/),
        assert.rejects(
          waitForHttp("http://127.0.0.1:1/", { child: spawnedStub({ signalCode: "SIGKILL" }), timeoutMs: 5_000 }),
          /exited before ready \(code=null, signal=SIGKILL\)/,
        ),
        shutdownProcess(spawnedStub({ signalCode: "SIGTERM" })),
      ]);
    } finally {
      server.closeAllConnections();
      server.close();
    }

    const stubborn = spawn("bash", ["-c", "trap '' TERM; echo ready; sleep 30"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    await new Promise((ready) => stubborn.stdout.once("data", ready));
    await shutdownProcess(stubborn, 50);
    assert.equal(stubborn.signalCode, "SIGKILL");

    // The leader exits on SIGTERM without passing it on. Its child holds the pipe, so the pipe closes only once both are gone.
    const parent = spawn("bash", ["-c", "sleep 30 & echo ready; wait"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    try {
      const closed = new Promise((done) => parent.stdout.once("close", () => done(true)));
      await new Promise((ready) => parent.stdout.once("data", ready));
      parent.stdout.resume();
      await shutdownProcess(parent, 5_000);
      assert.equal(await Promise.race([closed, new Promise((done) => setTimeout(done, 2_000, false).unref())]), true, "no orphaned grandchild");
    } finally {
      try { process.kill(-parent.pid, "SIGKILL"); } catch { /* the whole group is gone */ }
    }

    // `npm run dev` stand-in: logs an unrelated URL first, then serves the port it was given.
    writeExecutable(join(root, "serve/npm"), [
      "#!/usr/bin/env node",
      'const port = Number(process.argv[process.argv.indexOf("--port") + 1]);',
      'console.log("see http://127.0.0.1:1/docs for help");',
      'require("node:http").createServer((_request, response) => response',
      '  .writeHead(200, { "content-type": "application/json", "x-pharosville-proxy": "1" }).end("{}")).listen(port, "127.0.0.1");',
    ]);
    writeExecutable(join(root, "crash/npm"), ["#!/usr/bin/env bash", "echo vite-config-error >&2", "exit 3"]);
    const smoke = (bin) => runScript("pharosville/smoke-dev-proxy.mjs", [], {
      env: { ...inheritedEnv, PATH: [join(root, bin), process.env.PATH].join(delimiter), PHAROS_API_KEY: "fixture" },
    });
    const startedAt = performance.now();
    const [served, crashed] = await Promise.all([smoke("serve"), smoke("crash")]);
    assert.equal(served.status, 0, served.stderr);
    assert.match(served.stdout, /\[smoke-dev-proxy\] OK/);
    assert.equal(crashed.status, 1);
    assert.match(crashed.stderr, /vite-config-error/);
    assert.match(crashed.stderr, /exited before ready \(code=3/);
    // The leaked startup timer used to hold a finished run for 30 s.
    assert.equal(performance.now() - startedAt < 15_000, true, "smoke-dev-proxy exits when it is done");
  });
});

test("no ignored file is tracked", () => {
  // `outputs/` is scratch: nothing under an ignored path may be tracked.
  assert.equal(
    execFileSync("git", ["-c", "core.excludesFile=/dev/null", "ls-files", "-ci", "--exclude-standard"], { encoding: "utf8" }),
    "",
  );
});

test("plan names", () => {
  assert.equal(sanitizeSlug("  My Plan / Scope "), "my-plan-scope");
  assert.equal(formatDate(new Date(2026, 4, 1)), "2026-05-01");
});

test("bundle budgets", () => {
  const passingBundle = evaluateBundleBudgets([
    { fileName: "index-a1.js", gzipBytes: 10, rawBytes: 100, type: "js" },
    { fileName: "pharosville-desktop-data-b2.js", gzipBytes: 20, rawBytes: 200, type: "js" },
    { fileName: "index-c3.css", gzipBytes: 5, rawBytes: 50, type: "css" },
  ], {
    aggregate: { maxJsGzipBytes: 100, maxJsRawBytes: 500 },
    budgets: {
      entry: { label: "entry chunk", maxGzipBytes: 15, maxRawBytes: 150, pattern: /^index-.*\.js$/, required: true },
      desktop: { label: "desktop chunk", maxGzipBytes: 25, maxRawBytes: 250, pattern: /^pharosville-desktop-data-.*\.js$/, required: true },
      css: { label: "entry CSS", maxGzipBytes: 10, maxRawBytes: 60, pattern: /^index-.*\.css$/, required: true },
    },
  });
  assert.deepEqual(passingBundle.errors, []);

  const forbiddenBundle = evaluateBundleBudgets([
    { fileName: "index-a1.js", gzipBytes: 10, rawBytes: 100, type: "js" },
    { fileName: "three.webgpu-deadbeef.js", gzipBytes: 10, rawBytes: 100, type: "js" },
  ], {
    aggregate: { maxJsGzipBytes: 100, maxJsRawBytes: 500 },
    budgets: {
      entry: { label: "entry chunk", maxGzipBytes: 15, maxRawBytes: 150, pattern: /^index-.*\.js$/, required: true },
    },
  });
  assert.equal(
    forbiddenBundle.errors.some((error) => error.includes("Forbidden WebGPU renderer chunk")),
    true,
  );

  const failingBundle = evaluateBundleBudgets([
    { fileName: "index-a1.js", gzipBytes: 30, rawBytes: 100, type: "js" },
    { fileName: "pharosville-desktop-data-b2.js", gzipBytes: 20, rawBytes: 200, type: "js" },
    { fileName: "index-c3.css", gzipBytes: 5, rawBytes: 50, type: "css" },
  ], {
    aggregate: { maxJsGzipBytes: 45, maxJsRawBytes: 500 },
    budgets: {
      entry: { label: "entry chunk", maxGzipBytes: 15, maxRawBytes: 150, pattern: /^index-.*\.js$/, required: true },
      desktop: { label: "desktop chunk", maxGzipBytes: 25, maxRawBytes: 250, pattern: /^pharosville-desktop-data-.*\.js$/, required: true },
      css: { label: "entry CSS", maxGzipBytes: 10, maxRawBytes: 60, pattern: /^index-.*\.css$/, required: true },
    },
  });
  assert.equal(failingBundle.errors.some((error) => error.includes("entry chunk")), true);
  assert.equal(failingBundle.errors.some((error) => error.includes("Total JS")), true);

  const oneByteOver = evaluateBundleBudgets([{ fileName: "index-a1.js", gzipBytes: 10, rawBytes: 10_241, type: "js" }], {
    aggregate: { maxJsGzipBytes: 100, maxJsRawBytes: 100_000 },
    budgets: { entry: { label: "entry chunk", maxGzipBytes: 15, maxRawBytes: 10_240, pattern: /^index-.*\.js$/, required: true } },
  });
  assert.deepEqual(oneByteOver.errors, ["entry chunk index-a1.js is 10.0 KiB raw; budget is 10.0 KiB (over by 1 B)."]);

  const mountCssBudgets = {
    css: sharedBundleBudgets.css,
    mountCss: sharedBundleBudgets.mountCss,
  };
  const mountCssAtCap = evaluateBundleBudgets([
    { fileName: "harbour-app-Cyh8rT5L.css", gzipBytes: 227, rawBytes: 274, type: "css" },
    { fileName: "mount-C9OfkCUK.css", gzipBytes: 11_833, rawBytes: 52_506, type: "css" },
  ], {
    aggregate: { maxJsGzipBytes: 100, maxJsRawBytes: 500, maxLazyCssGzipBytes: 800, maxLazyCssRawBytes: 2_048 },
    budgets: mountCssBudgets,
  });
  assert.deepEqual(mountCssAtCap.errors, []);
  assert.deepEqual(mountCssAtCap.lazyCss.chunks, []);

  const mountCssOverBudget = evaluateBundleBudgets([
    { fileName: "harbour-app-Cyh8rT5L.css", gzipBytes: 227, rawBytes: 274, type: "css" },
    { fileName: "mount-hot.css", gzipBytes: 12_138, rawBytes: 54_099, type: "css" },
  ], {
    aggregate: { maxJsGzipBytes: 100, maxJsRawBytes: 500, maxLazyCssGzipBytes: 800, maxLazyCssRawBytes: 2_048 },
    budgets: mountCssBudgets,
  });
  assert.equal(
    mountCssOverBudget.errors.some((error) => error.includes("Harbour mount CSS mount-hot.css") && error.includes("raw")),
    true,
  );
  assert.equal(
    mountCssOverBudget.errors.some((error) => error.includes("Harbour mount CSS mount-hot.css") && error.includes("gzip")),
    true,
  );
  assert.equal(
    mountCssOverBudget.errors.some((error) => error.includes("Lazy CSS")),
    false,
  );

  const lazyCssWithinCap = evaluateBundleBudgets([
    { fileName: "harbour-app-Cyh8rT5L.css", gzipBytes: 227, rawBytes: 274, type: "css" },
    { fileName: "mount-C9OfkCUK.css", gzipBytes: 11_833, rawBytes: 52_506, type: "css" },
    { fileName: "sound-popover-abc123.css", gzipBytes: 700, rawBytes: 1_900, type: "css" },
  ], {
    aggregate: { maxJsGzipBytes: 100, maxJsRawBytes: 500, maxLazyCssGzipBytes: 800, maxLazyCssRawBytes: 2_048 },
    budgets: mountCssBudgets,
  });
  assert.deepEqual(lazyCssWithinCap.errors, []);
  assert.deepEqual(lazyCssWithinCap.lazyCss.chunks, ["sound-popover-abc123.css"]);
  assert.equal(lazyCssWithinCap.lazyCss.rawBytes, 1_900);
  assert.equal(lazyCssWithinCap.lazyCss.gzipBytes, 700);

  const lazyCssOverCap = evaluateBundleBudgets([
    { fileName: "harbour-app-Cyh8rT5L.css", gzipBytes: 227, rawBytes: 274, type: "css" },
    { fileName: "mount-C9OfkCUK.css", gzipBytes: 11_833, rawBytes: 52_506, type: "css" },
    { fileName: "sound-popover-abc123.css", gzipBytes: 801, rawBytes: 2_049, type: "css" },
  ], {
    aggregate: { maxJsGzipBytes: 100, maxJsRawBytes: 500, maxLazyCssGzipBytes: 800, maxLazyCssRawBytes: 2_048 },
    budgets: mountCssBudgets,
  });
  assert.equal(
    lazyCssOverCap.errors.some((error) => error.includes("Lazy CSS") && error.includes("raw")),
    true,
  );
  assert.equal(
    lazyCssOverCap.errors.some((error) => error.includes("Lazy CSS") && error.includes("gzip")),
    true,
  );
  assert.equal(
    lazyCssOverCap.errors.some((error) => error.includes("Harbour mount CSS")),
    false,
  );

  const audioWorkletBudgets = {
    entry: sharedBundleBudgets.entry,
    audioWorklet: sharedBundleBudgets.audioWorklet,
    audioReverbWorklet: sharedBundleBudgets.audioReverbWorklet,
  };

  const audioWorkletPassing = evaluateBundleBudgets([
    { fileName: "index-a1.js", gzipBytes: 100, rawBytes: 1_000, type: "js" },
    { fileName: "ambience-abc.js", gzipBytes: 400, rawBytes: 1_000, type: "js" },
    { fileName: "music-def.js", gzipBytes: 400, rawBytes: 2_000, type: "js" },
    { fileName: "feed-ghi.js", gzipBytes: 200, rawBytes: 500, type: "js" },
    { fileName: "audio-shared-xyz.js", gzipBytes: 200, rawBytes: 500, type: "js" },
    { fileName: "audio-reverb.worklet-mno.js", gzipBytes: 300, rawBytes: 900, type: "js" },
    { fileName: "audio-limiter.worklet-jkl.js", gzipBytes: 200, rawBytes: 500, type: "js" },
    { fileName: "lamp-wave-light.js", gzipBytes: 900, rawBytes: 3_000, type: "js" },
  ], {
    aggregate: { maxAudioJsGzipBytes: 1_700, maxAudioJsRawBytes: 5_400, maxJsGzipBytes: 10_000, maxJsRawBytes: 100_000 },
    budgets: audioWorkletBudgets,
  });
  assert.deepEqual(audioWorkletPassing.errors, []);
  assert.deepEqual(audioWorkletPassing.audioJs.chunks, [
    "ambience-abc.js",
    "music-def.js",
    "feed-ghi.js",
    "audio-shared-xyz.js",
    "audio-reverb.worklet-mno.js",
    "audio-limiter.worklet-jkl.js",
  ]);
  assert.equal(audioWorkletPassing.audioJs.rawBytes, 5_400);
  assert.equal(audioWorkletPassing.audioJs.gzipBytes, 1_700);
  assert.equal(audioWorkletPassing.audioJs.maxRawBytes, 5_400);
  assert.equal(audioWorkletPassing.audioJs.maxGzipBytes, 1_700);

  const audioJsOverBudget = evaluateBundleBudgets([
    { fileName: "index-a1.js", gzipBytes: 100, rawBytes: 1_000, type: "js" },
    { fileName: "ambience-abc.js", gzipBytes: 400, rawBytes: 1_001, type: "js" },
    { fileName: "music-def.js", gzipBytes: 401, rawBytes: 2_000, type: "js" },
    { fileName: "feed-ghi.js", gzipBytes: 200, rawBytes: 500, type: "js" },
    { fileName: "audio-shared-xyz.js", gzipBytes: 200, rawBytes: 500, type: "js" },
    { fileName: "audio-reverb.worklet-mno.js", gzipBytes: 300, rawBytes: 900, type: "js" },
    { fileName: "audio-limiter.worklet-jkl.js", gzipBytes: 200, rawBytes: 500, type: "js" },
  ], {
    aggregate: { maxAudioJsGzipBytes: 1_200, maxAudioJsRawBytes: 4_000, maxJsGzipBytes: 10_000, maxJsRawBytes: 100_000 },
    budgets: audioWorkletBudgets,
  });
  assert.equal(
    audioJsOverBudget.errors.some((error) => error.includes("Audio JS") && error.includes("raw")),
    true,
  );
  assert.equal(
    audioJsOverBudget.errors.some((error) => error.includes("Audio JS") && error.includes("gzip")),
    true,
  );

  const audioWorkletOverBudget = evaluateBundleBudgets([
    { fileName: "index-a1.js", gzipBytes: 100, rawBytes: 1_000, type: "js" },
    { fileName: "audio-reverb.worklet-mno.js", gzipBytes: 5_121, rawBytes: 12_289, type: "js" },
    { fileName: "audio-limiter.worklet-jkl.js", gzipBytes: 2_049, rawBytes: 4_097, type: "js" },
  ], {
    aggregate: { maxJsGzipBytes: 10_000, maxJsRawBytes: 100_000 },
    budgets: audioWorkletBudgets,
  });
  assert.equal(
    audioWorkletOverBudget.errors.some((error) => error.includes("Audio limiter worklet chunk") && error.includes("raw")),
    true,
  );
  assert.equal(
    audioWorkletOverBudget.errors.some((error) => error.includes("Audio limiter worklet chunk") && error.includes("gzip")),
    true,
  );
  for (const size of ["raw", "gzip"]) {
    assert.ok(audioWorkletOverBudget.errors.some((error) => error.includes("Audio reverb worklet chunk") && error.includes(size)));
  }
  assert.equal(audioWorkletOverBudget.audioJs.maxRawBytes, null);
  assert.equal(audioWorkletOverBudget.audioJs.maxGzipBytes, null);
});

test("core audio isolation", () => {
  const cleanCoreIsolation = checkCoreAudioIsolation([
    { fileName: "index-a1.js", content: "console.log('shell')", type: "js" },
    { fileName: "harbour-app-b2.js", content: "export const app = 1;", type: "js" },
    { fileName: "KeyList-d6.js", content: "export const keys = 1;", type: "js" },
    { fileName: "PortolanStrip-f7.js", content: "export const strip = 1;", type: "js" },
    { fileName: "washi-g8.js", content: 'const t="rain-stone-garden";', type: "js" },
    { fileName: "mount-c3.js", content: "export const mount = 1;", type: "js" },
    { fileName: "music-d4.js", content: 'const t="rain-stone-garden"; registerProcessor("limiter", {});', type: "js" },
    { fileName: "synthetic-e5.js", path: "/definitely/missing/synthetic-e5.js", type: "js" },
    { fileName: "mount-c3.css", content: "registerProcessor", type: "css" },
  ], "/definitely/missing/dist");
  assert.deepEqual(cleanCoreIsolation.errors, []);
  assert.deepEqual(cleanCoreIsolation.checked, ["index-a1.js", "harbour-app-b2.js", "KeyList-d6.js", "PortolanStrip-f7.js", "mount-c3.js"]);

  const dirtyCoreIsolation = checkCoreAudioIsolation([
    { fileName: "index-a1.js", content: "import('audio-limiter.worklet-xyz.js');", type: "js" },
    { fileName: "harbour-app-b2.js", content: 'const t="rain-stone-garden";', type: "js" },
    { fileName: "KeyList-d6.js", content: 'const t="pine-wind-mole";', type: "js" },
    { fileName: "PortolanStrip-f7.js", content: 'const t="pine-wind-mole";', type: "js" },
    { fileName: "mount-c3.js", content: 'registerProcessor("limiter", {}); const t="layer-c-water";', type: "js" },
    { fileName: "ambience-d4.js", content: 'pharos-lookahead-limiter', type: "js" },
    { fileName: "other-e5.js", content: 'pine-wind-mole', type: "js" },
  ], "/definitely/missing/dist");
  assert.equal(dirtyCoreIsolation.errors.length, 6);
  assert.equal(dirtyCoreIsolation.errors.some((error) => error.includes("index-a1.js") && error.includes("audio-limiter.worklet")), true);
  assert.equal(dirtyCoreIsolation.errors.some((error) => error.includes("harbour-app-b2.js") && error.includes("rain-stone-garden")), true);
  assert.equal(dirtyCoreIsolation.errors.some((error) => error.includes("KeyList-d6.js") && error.includes("pine-wind-mole")), true);
  assert.equal(dirtyCoreIsolation.errors.some((error) => error.includes("PortolanStrip-f7.js") && error.includes("pine-wind-mole")), true);
  assert.equal(dirtyCoreIsolation.errors.some((error) => error.includes("mount-c3.js") && error.includes("registerProcessor")), true);
  assert.equal(dirtyCoreIsolation.errors.some((error) => error.includes("mount-c3.js") && error.includes("layer-c-water")), true);
  assert.deepEqual(dirtyCoreIsolation.checked, ["index-a1.js", "harbour-app-b2.js", "KeyList-d6.js", "PortolanStrip-f7.js", "mount-c3.js"]);

  // Every forbidden marker survives Terser as a string literal; minified core chunks (mangled identifiers,
  // unchanged strings) must still be rejected.
  for (const marker of forbiddenCoreAudioMarkers) {
    const minifiedLeak = checkCoreAudioIsolation([
      { fileName: "harbour-app-min.js", content: `const n=1,t=${JSON.stringify(marker)};function e(){return t}`, type: "js" },
    ], "/definitely/missing/dist");
    assert.equal(minifiedLeak.errors.length, 1, `minified core chunk must trip marker ${marker}`);
    assert.equal(minifiedLeak.errors[0].includes(marker), true);
  }

  // A core chunk on disk is read when present, and an unreadable/missing core chunk fails instead of
  // silently passing the isolation check.
  const coreIsolationTemp = mkdtempSync(join(tmpdir(), "pv-core-audio-"));
  try {
    const readableCorePath = join(coreIsolationTemp, "mount-hash.js");
    writeFileSync(readableCorePath, "export const ok = 1;");
    const pathOnlyIsolation = checkCoreAudioIsolation([
      { fileName: "mount-hash.js", path: readableCorePath, type: "js" },
    ], "/definitely/missing/dist");
    assert.deepEqual(pathOnlyIsolation.errors, []);
    assert.deepEqual(pathOnlyIsolation.checked, ["mount-hash.js"]);

    const blockedCorePath = join(coreIsolationTemp, "index-blocked.js");
    mkdirSync(blockedCorePath);
    const unreadableCoreIsolation = checkCoreAudioIsolation([
      { fileName: "index-blocked.js", path: blockedCorePath, type: "js" },
    ], "/definitely/missing/dist");
    assert.equal(unreadableCoreIsolation.errors.length, 1);
    assert.match(unreadableCoreIsolation.errors[0], /index-blocked\.js cannot be read/);
    assert.deepEqual(unreadableCoreIsolation.checked, []);
  } finally {
    rmSync(coreIsolationTemp, { recursive: true, force: true });
  }

  assert.deepEqual(checkCoreAudioIsolation([{ fileName: "renamed-core.js", content: "", type: "js" }], "/definitely/missing/dist"), {
    checked: [],
    errors: ["No core JS chunk (index, harbour-app, KeyList, PortolanStrip, mount) was found, so core audio isolation was not checked."],
  });
  const missingCorePathIsolation = checkCoreAudioIsolation([
    { fileName: "harbour-app-missing.js", path: "/definitely/missing/harbour-app-missing.js", type: "js" },
  ], "/definitely/missing/dist");
  assert.equal(missingCorePathIsolation.errors.length, 1);
  assert.match(missingCorePathIsolation.errors[0], /could not be read/);
});

test("media containers", () => {
  function buildPngChunk(type, data) {
    const chunk = Buffer.alloc(12 + data.length);
    chunk.writeUInt32BE(data.length, 0);
    chunk.write(type, 4, "latin1");
    data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
    return chunk;
  }

  function buildValidPng(side = 32) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(side, 0);
    header.writeUInt32BE(side, 4);
    header[8] = 8;
    header[9] = 6;
    // Deterministic noise: compressible pixels would leave an IDAT too short to truncate.
    const scanlines = Buffer.alloc(side * (side * 4 + 1));
    let seed = 1;
    for (let index = 0; index < scanlines.length; index += 1) {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      scanlines[index] = (seed >>> 16) % 256;
    }
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      buildPngChunk("IHDR", header),
      buildPngChunk("IDAT", deflateSync(scanlines)),
      buildPngChunk("IEND", Buffer.alloc(0)),
    ]);
  }

  const validPng = buildValidPng();
  assert.equal(validPng.length > 600, true, "the PNG fixture must survive being truncated to 600 bytes");
  assert.deepEqual(findMediaFileProblems("/logos/ok.png", validPng), []);

  // The shape of public/logos/340-rwausdi.png: an IDAT header promising bytes the file never delivers.
  const truncatedPngProblems = findMediaFileProblems("/logos/cut.png", validPng.subarray(0, 600));
  assert.equal(truncatedPngProblems.length, 1);
  assert.match(truncatedPngProblems[0], /PNG chunk IDAT declares \d+ bytes but only \d+ are present/);

  // Losing only the trailing IEND is still a truncation.
  assert.deepEqual(
    findMediaFileProblems("/logos/no-end.png", validPng.subarray(0, validPng.length - 12)),
    ["PNG is truncated: the stream never reaches IEND"],
  );

  assert.deepEqual(findMediaFileProblems("/logos/empty.png", Buffer.alloc(0)), ["file is empty"]);
  assert.deepEqual(findMediaFileProblems("/logos/stub.png", Buffer.alloc(32)), [
    "file is only 32 bytes, too small to hold an image",
  ]);
  assert.deepEqual(findMediaFileProblems("/logos/text.png", Buffer.from("not an image at all".repeat(8))), [
    "is not a recognizable image: no PNG, JPEG, WebP, or SVG container found",
  ]);

  // A PNG named .jpg still decodes everywhere, so it must not fail the guard.
  assert.deepEqual(findMediaFileProblems("/logos/306-gusd.jpg", validPng), []);
  // Swapping vector for raster does break, because the served media type is wrong.
  assert.match(
    findMediaFileProblems("/logos/fake.svg", validPng)[0],
    /is a PNG behind a \.svg extension/,
  );

  const validSvg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">',
    '<circle cx="12" cy="12" r="10" fill="#0b1d2a" />',
    "</svg>",
  ].join("\n");
  assert.deepEqual(findMediaFileProblems("/logos/ok.svg", Buffer.from(validSvg)), []);
  assert.deepEqual(
    findMediaFileProblems("/logos/cut.svg", Buffer.from(validSvg.slice(0, 90))),
    ["SVG is truncated: no closing </svg> tag"],
  );
  assert.deepEqual(
    findMediaFileProblems("/logos/sizeless.svg", Buffer.from(validSvg.replace(' viewBox="0 0 24 24"', ""))),
    ["SVG has neither a viewBox nor an intrinsic width/height, so it has no size to render at"],
  );

  const bitmapSvg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">',
    `<image href="data:image/png;base64,${validPng.toString("base64")}" width="24" height="24" />`,
    "</svg>",
  ].join("\n");
  assert.match(
    findMediaFileProblems("/logos/bitmap.svg", Buffer.from(bitmapSvg))[0],
    /is a bitmap wearing an \.svg extension: \d+% of the file is base64 raster data/,
  );
  assert.match(
    findMediaFileProblems("/logos/huge.svg", Buffer.from(validSvg.replace("</svg>", `<!--${"x".repeat(MAX_SVG_BYTES)}-->\n</svg>`)))[0],
    /far past the \d+ KB ceiling for vector art/,
  );

  // Rasters other than PNG get the same treatment: the container must match the bytes.
  function buildJpegSegment(marker, payload) {
    const head = Buffer.alloc(4);
    head[0] = 0xff;
    head[1] = marker;
    head.writeUInt16BE(payload.length + 2, 2);
    return Buffer.concat([head, payload]);
  }

  const jpegBody = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    buildJpegSegment(0xe0, Buffer.concat([Buffer.from("JFIF", "latin1"), Buffer.alloc(10)])),
    buildJpegSegment(0xc0, Buffer.from([0x08, 0x00, 0x20, 0x00, 0x20, 0x01, 0x01, 0x11, 0x00])),
    buildJpegSegment(0xda, Buffer.from([0x01, 0x01, 0x00, 0x00, 0x3f, 0x00])),
    Buffer.alloc(64, 0x7a),
  ]);
  assert.deepEqual(findMediaFileProblems("/logos/cut.jpg", jpegBody), [
    "JPEG is truncated: the scan never reaches an EOI marker",
  ]);
  assert.deepEqual(
    findMediaFileProblems("/logos/ok.jpg", Buffer.concat([jpegBody, Buffer.from([0xff, 0xd9])])),
    [],
  );

  const jpegHead = jpegBody.subarray(0, 20);
  assert.deepEqual(findMediaFileProblems("/logos/fill.jpg", Buffer.concat([jpegHead, Buffer.alloc(64, 0xff)])), [
    "JPEG ends in fill bytes at byte 83, before any marker",
  ]);
  assert.deepEqual(
    findMediaFileProblems("/logos/short-frame.jpg", Buffer.concat([jpegHead, buildJpegSegment(0xc0, Buffer.from([0x08])), Buffer.alloc(64)])),
    ["JPEG frame header 0xc0 is only 3 bytes, too short to hold dimensions"],
  );
  assert.deepEqual(
    findMediaFileProblems("/logos/short-ihdr.png", Buffer.concat([validPng.subarray(0, 8), buildPngChunk("IHDR", Buffer.alloc(8, 1)), validPng.subarray(33)])),
    ["PNG IHDR declares 8 bytes instead of 13"],
  );
  assert.deepEqual(findMediaFileProblems("/logos/noted.svg", Buffer.from(`${validSvg}\n<!-- exported by hand -->\n`)), []);
  assert.deepEqual(findMediaFileProblems("/logos/hidden-end.svg", Buffer.from(validSvg.replace("</svg>", "<!-- </svg> -->"))), [
    "SVG is truncated: no closing </svg> tag",
  ]);
  assert.deepEqual(findMediaFileProblems("/logos/open-comment.svg", Buffer.from(`${validSvg}\n<!-- unclosed`)), [
    "SVG is truncated: no closing </svg> tag",
  ]);

  const webpBody = Buffer.concat([
    Buffer.from("RIFF", "latin1"),
    Buffer.alloc(4),
    Buffer.from("WEBPVP8L", "latin1"),
    Buffer.alloc(4),
    Buffer.alloc(64, 0x2f),
  ]);
  webpBody.writeUInt32LE(webpBody.length - 8, 4);
  webpBody.writeUInt32LE(64, 16);
  assert.deepEqual(findMediaFileProblems("/logos/ok.webp", webpBody), []);
  webpBody.writeUInt32LE(4096, 16);
  assert.deepEqual(findMediaFileProblems("/logos/cut.webp", webpBody), [
    "WebP chunk VP8L declares 4096 bytes but only 64 are present",
  ]);
});

test("GPU launch flags", () => {
  // The local correctness lane must reach Metal on macOS while preserving Linux
  // Vulkan, the CI DOM fallback, and an explicit GPU opt-in. These are flags, not GPU metrics.
  {
    const previousCI = process.env.CI;
    const previousGpu = process.env.PHAROSVILLE_VISUAL_GPU;
    try {
      delete process.env.CI;
      delete process.env.PHAROSVILLE_VISUAL_GPU;
      assert.ok(hardwareGpuLaunchArgs("chromium", "darwin").includes("--use-angle=metal"));
      assert.ok(!hardwareGpuLaunchArgs("chromium", "darwin").includes("--use-angle=vulkan"));
      assert.ok(hardwareGpuLaunchArgs("chromium", "linux").includes("--use-angle=vulkan"));
      assert.deepEqual(hardwareGpuLaunchArgs("firefox", "darwin"), []);
      process.env.CI = "1";
      assert.deepEqual(hardwareGpuLaunchArgs("chromium", "darwin"), ["--disable-webgl"]);
      assert.deepEqual(hardwareGpuLaunchArgs("chromium", "linux"), ["--disable-webgl"]);
      assert.deepEqual(hardwareGpuLaunchArgs("firefox", "linux"), []);
      process.env.PHAROSVILLE_VISUAL_GPU = "1";
      assert.ok(hardwareGpuLaunchArgs("chromium", "darwin").includes("--use-angle=metal"));
      process.env.PHAROSVILLE_VISUAL_GPU = "0";
      assert.deepEqual(hardwareGpuLaunchArgs("chromium", "linux"), ["--disable-webgl"]);
      delete process.env.CI;
      assert.deepEqual(hardwareGpuLaunchArgs("chromium", "linux"), []);
    } finally {
      if (previousCI === undefined) delete process.env.CI; else process.env.CI = previousCI;
      if (previousGpu === undefined) delete process.env.PHAROSVILLE_VISUAL_GPU; else process.env.PHAROSVILLE_VISUAL_GPU = previousGpu;
    }
  }
});

test("vendored data checks reject broken catalogs", async () => {
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  // `--preserve-symlinks-main` makes a script in the overlay treat the overlay as its repository.
  const runIn = (script, files, ...args) => withTempDir((root) => {
    overlayCheckout(root, Object.fromEntries(Object.entries(files).map(([path, value]) => [path, JSON.stringify(value)])));
    return runCommand(process.execPath, ["--preserve-symlinks-main", join(root, script), ...args], { cwd: root });
  });
  const bookPath = "src/harbour/data/prelaunch.json", gravesPath = "src/harbour/model/cemetery-logos.json";
  const civicPath = "public/harbour/civic/manifest.json";
  const book = read(bookPath), civic = read(civicPath);
  const twice = { ...book, count: book.count + 1, coins: [...book.coins, book.coins[0]] };
  const badCivic = structuredClone(civic);
  delete badCivic.kinds["office-works"].anchors.flank.polygon;
  badCivic.kinds.customs.anchors.podium_y = "1.6";
  badCivic.kinds.registry.anchors.frieze.size = [17];
  const [traversal, sync, duplicate, same, malformed] = await Promise.all([
    runIn("scripts/harbour/sync-check.mjs", { [gravesPath]: { ...read(gravesPath), "lost-coin": "/../package.json" } }, "--docs"),
    runIn("scripts/harbour/sync-check.mjs", { [bookPath]: book, [gravesPath]: { ...read(gravesPath), "lost-coin": "/logos/cemetery/absent.png" } }, "--docs"),
    runIn("scripts/harbour/sync-check.mjs", { [bookPath]: twice }, "--docs"),
    runIn("scripts/harbour/check-civic-contract.mjs", { [civicPath]: civic }),
    runIn("scripts/harbour/check-civic-contract.mjs", { [civicPath]: badCivic }),
  ]);
  assert.equal(traversal.status, 1);
  assert.match(traversal.stderr, /lost-coin → \/\.\.\/package\.json does not exist in public\//);
  assert.equal(sync.status, 1);
  assert.match(sync.stderr, /failed:\n- src\/harbour\/model\/cemetery-logos\.json lost-coin → \/logos\/cemetery\/absent\.png does not exist in public\/\n$/);
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, new RegExp(`contains duplicate id: ${book.coins[0].id}`));
  assert.match(duplicate.stderr, /phases\.\S+ is \d+, but \d+ coins are in that phase/);
  assert.equal(same.status, 0, same.stderr);
  assert.equal(malformed.status, 1);
  for (const [kind, anchor] of [["office-works", "flank"], ["customs", "podium_y"], ["registry", "frieze"]]) {
    assert.match(malformed.stderr, new RegExp(`${kind}: manifest\\.json anchors missing or malformed: ${anchor}\\n`));
  }
});

test("only an uninstalled docs lane may skip the cemetery schema", async () => {
  await withTempDir(async (root) => {
    const script = "scripts/harbour/sync-check.mjs";
    overlayCheckout(root, { [script]: readFileSync(script, "utf8") });
    // the sibling modules resolve next to this copy; only node_modules is missing
    rmSync(join(root, "node_modules"), { force: true });
    const check = (args = [], env = {}) => runCommand(process.execPath, [join(root, script), ...args], {
      cwd: root, env: { ...inheritedEnv, CI: "", ...env },
    });
    const [docs, full, ci] = await Promise.all([check(["--docs"]), check(), check(["--docs"], { CI: "true" })]);
    assert.equal(docs.status, 0, docs.stderr);
    assert.match(docs.stdout, /^NOTICE cemetery schema check skipped: tsx is not installed/m);
    assert.match(docs.stdout, /^pharos-watch vendored data ok/m);
    for (const strict of [full, ci]) {
      assert.equal(strict.status, 1);
      assert.match(strict.stderr, /ERR_MODULE_NOT_FOUND[^]*tsx/);
    }
    // an installed tsx is always used, here one that refuses everything
    writeFiles(root, {
      "node_modules/tsx/package.json": JSON.stringify({ name: "tsx", type: "module", exports: "./index.js" }),
      "node_modules/tsx/index.js": 'console.error("the schema ran"); process.exit(1);\n',
    });
    const installed = await check(["--docs"]);
    assert.equal(installed.status, 1);
    assert.match(installed.stderr, /- the schema ran$/m);
    assert.doesNotMatch(installed.stdout, /NOTICE/);
  });
});

test("production asset delivery over plain HTTP", async () => {
  const file = (name) => ({
    url: `/harbour/_immutable/${name}.glb.br`, encoding: "br", type: "model/gltf-binary",
    decodedBytes: name.length, decodedHash: createHash("sha256").update(name).digest("hex"),
  });
  const good = { "content-encoding": "br", "content-type": "model/gltf-binary", "cache-control": "public, max-age=31536000, immutable" };
  const served = {
    ok: () => new Response("ok", { headers: good }),
    late: (attempt) => (attempt < 4 ? new Response("", { status: 404 }) : new Response("late", { headers: good })),
    identity: () => new Response("identity", { headers: { ...good, "content-encoding": "gzip" } }),
    short: () => new Response("sho", { headers: good }),
    brief: () => new Response("brief", { headers: { ...good, "cache-control": "public, max-age=60" } }),
    down: () => { throw new TypeError("fetch failed", { cause: new Error("ECONNRESET") }); },
  };
  const attempts = {}, waits = [];
  const failures = await checkHttpDelivery(Object.keys(served).map(file), "https://example.com", {
    sleep: async (ms) => { waits.push(ms); },
    fetchImpl: async (url, init) => {
      assert.equal(init.headers["accept-encoding"], "br");
      const name = /([a-z]+)\.glb\.br$/.exec(url.pathname)[1];
      attempts[name] = (attempts[name] ?? 0) + 1;
      return served[name](attempts[name]);
    },
  });
  assert.deepEqual(failures.map(({ url, problem }) => [/([a-z]+)\.glb/.exec(url)[1], problem.split(",")[0]]), [
    ["identity", "content-encoding gzip"],
    ["short", "3 decoded bytes do not match the build's 5"],
    ["brief", "cache-control public"],
    ["down", "request failed: ECONNRESET"],
  ]);
  assert.deepEqual(waits, [5_000, 15_000, 25_000], "four attempts, waiting between them");
  assert.deepEqual([attempts.ok, attempts.late], [1, 4], "only failed objects are fetched again");

  for (const [policy, accepted] of [
    ["public, max-age=31536000, immutable", true],
    ["public, Max-Age=31536000, Immutable", true],
    ["IMMUTABLE,PUBLIC,MAX-AGE=31536000", true],
    ["private, max-age=31536000, immutable", false],
    ["public, private, max-age=31536000, immutable", false],
    ["public, max-age=31536000, immutable, no-cache", false],
    ["public, max-age=31536000, immutable, No-Store", false],
    ['public, max-age=31536000, immutable, no-cache="set-cookie"', false],
    ["max-age=31536000, immutable", false],
    ["public, max-age=31536000", false],
    ["public, max-age=315360000, immutable", false],
    ["public, s-maxage=31536000, immutable", false],
    ["public, max-age=31536000, max-age=60, immutable", false],
    [null, false],
  ]) {
    assert.equal(isImmutableCachePolicy(policy), accepted, String(policy));
    const headers = { ...good };
    if (policy === null) delete headers["cache-control"]; else headers["cache-control"] = policy;
    const problems = await checkHttpDelivery([file("ok")], "https://example.com", { delays: [0], fetchImpl: async () => new Response("ok", { headers }) });
    assert.deepEqual(problems.map(({ problem }) => problem.split(" ")[0]), accepted ? [] : ["cache-control"], String(policy));
  }
});
