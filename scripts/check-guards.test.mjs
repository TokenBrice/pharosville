#!/usr/bin/env node
import "./check-request-classifier.test.mjs";
import "./check-scenario-replay.test.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";

import { hardwareGpuLaunchArgs } from "../tests/helpers/playwright-config.ts";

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
} from "./check-doc-paths-and-scripts.mjs";
import {
  aggregateBudgets as sharedAggregateBudgets,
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
} from "./pharosville/local-api-env.mjs";
import {
  changedValidationUpdatesFromPrePushInput,
  chooseValidationLane,
  collectPrePushChangedPaths,
  parseChangedPaths,
  parseGitNameStatusPaths,
  parsePrePushUpdates,
} from "./pharosville/validate-changed.mjs";
import {
  parseArgs as parseWorktreeArgs,
  sanitizeSegment,
} from "./pharosville/new-worktree.mjs";
import {
  formatDate,
  sanitizeSlug,
} from "./pharosville/new-agent-plan.mjs";
import {
  parseArgs as parseAgentInitArgs,
} from "./pharosville/agent-init.mjs";
import {
  buildRuntimeFactsMarkdown,
} from "./pharosville/generate-runtime-facts.mjs";
import {
  AUDIO_GATE_SCENES,
  evaluateHarbourLoad,
  formatGateVerdict,
  hasAudioChanges,
} from "./pharosville/validate-deploy-gate.mjs";
import {
  MAX_SVG_BYTES,
  findMediaFileProblems,
} from "./pharosville/validate-runtime-media.mjs";
import {
  checkViewportGate,
} from "./check-viewport-gate.mjs";
import {
  REQUIRED_PERMISSIONS_POLICY_FEATURES,
  SELF_ONLY_PERMISSIONS_POLICY_FEATURES,
  validateCsp,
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
  validateBranchProtection,
  validateBranchRulesetProtection,
} from "./pharosville/check-branch-protection.mjs";
import {
  RELEASE_ACTIONS_CREDENTIAL,
  RELEASE_DEPLOY_KEY_TITLE,
  validateReleaseCredentialState,
} from "./pharosville/check-release-credentials.mjs";
import {
  FRESHNESS_INTERVAL_MULTIPLIER,
  endpointChecks as smokeEndpointChecks,
  findFreshnessProblems,
  parseProducerIntervalsByKey,
  annotated,
  reportAvailabilityWarnings,
  reportFreshness,
  reportPayloadWarnings,
} from "./smoke-live.mjs";

const neutralValue = ["alpha", "beta", "gamma", "9876543210"].join("_");
const guardedEnvKeys = [
  "FAKE_GIT_COMMON_DIR",
  "FAKE_GIT_EXIT_CODE",
  "PATH",
  "PHAROS_API_BASE",
  "PHAROS_API_KEY",
];

export const CLAUDE_CANONICAL_GUIDANCE_LINE =
  "`AGENTS.md` is the canonical agent guidance for this repository; keep this file aligned with it.";

/**
 * AGENTS.md is canonical; CLAUDE.md must stay identical except for exactly
 * one canonical-guidance line. Returns [] when aligned, otherwise findings.
 */
export function findAgentGuideSyncProblems(agentsText, claudeText) {
  const normalize = (text) => text.replace(/\r\n/g, "\n");
  const agents = normalize(agentsText).split("\n");
  const claude = normalize(claudeText).split("\n");
  const canonicalCount = claude.filter((line) => line === CLAUDE_CANONICAL_GUIDANCE_LINE).length;
  if (canonicalCount !== 1) {
    return [{ id: "canonical-guidance-line-count", found: canonicalCount, expected: 1 }];
  }
  const claudeWithoutCanonical = claude.filter((line) => line !== CLAUDE_CANONICAL_GUIDANCE_LINE);
  const findings = [];
  if (agents.length !== claudeWithoutCanonical.length) {
    findings.push({
      id: "line-count-mismatch",
      agentsLines: agents.length,
      claudeLinesWithoutCanonical: claudeWithoutCanonical.length,
    });
  }
  const sharedLines = Math.min(agents.length, claudeWithoutCanonical.length);
  for (let index = 0; index < sharedLines; index += 1) {
    if (agents[index] !== claudeWithoutCanonical[index]) {
      findings.push({
        id: "line-mismatch",
        line: index + 1,
        agents: agents[index],
        claudeWithoutCanonical: claudeWithoutCanonical[index],
      });
    }
  }
  return findings;
}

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
  findSecretFindingsInText("src/example.ts", `PHAROS_API_KEY="${neutralValue}"`).length,
  1,
);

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

assert.deepEqual(
  parseChangedPaths(" M README.md\n?? docs/pharosville/AGENT_ONBOARDING.md\nR  docs/a.md -> docs/b.md\n"),
  ["README.md", "docs/pharosville/AGENT_ONBOARDING.md", "docs/a.md", "docs/b.md"],
);
assert.deepEqual(
  parseGitNameStatusPaths("A\tdocs/a.md\nD\tsrc/old.ts\nR100\tdocs/old.md\tdocs/new.md\n"),
  ["docs/a.md", "src/old.ts", "docs/old.md", "docs/new.md"],
);
assert.equal(chooseValidationLane(["README.md", "docs/pharosville/CURRENT.md"]), "docs");
assert.equal(chooseValidationLane(["README.md", "src/main.tsx"]), "full");
assert.equal(chooseValidationLane([]), "none");
assert.equal(chooseValidationLane(["AGENTS.md", "CLAUDE.md", "agents/new-plan.md"]), "docs");
assert.equal(chooseValidationLane(["docs/pharosville/CURRENT.md", "functions/api/[[path]].ts"]), "full");
assert.equal(chooseValidationLane(parseGitNameStatusPaths("D\tdocs/old.md\n")), "docs");
assert.equal(chooseValidationLane(parseGitNameStatusPaths("R100\tsrc/old.ts\tdocs/old.md\n")), "full");

const runtimeFactsMarkdown = buildRuntimeFactsMarkdown();
assert.match(runtimeFactsMarkdown, /^# PharosVille Runtime Facts/);
assert.match(runtimeFactsMarkdown, /## API Allowlist/);
assert.match(runtimeFactsMarkdown, /## Bundle Budgets/);
assert.match(runtimeFactsMarkdown, /- Audio JS: raw <= /);
assert.match(runtimeFactsMarkdown, /- Lazy CSS: raw <= /);
assert.match(runtimeFactsMarkdown, /- Audio JS: raw <= \d+\.\d KiB \([\d,]+ B\), gzip <= \d+\.\d KiB \([\d,]+ B\)/);
assert.match(runtimeFactsMarkdown, /- Lazy CSS: raw <= \d+\.\d KiB \([\d,]+ B\), gzip <= \d+\.\d KiB \([\d,]+ B\)/);
assert.match(runtimeFactsMarkdown, /- Audio JS: raw <= 256\.5 KiB \(262,646 B\), gzip <= 91\.2 KiB \(93,348 B\)/);
assert.equal(sharedBundleBudgets.desktop.label, "Harbour lazy chunk");
assert.equal(sharedBundleBudgets.renderer.label, "Three.js renderer chunk");
assert.equal(sharedBundleBudgets.renderer.required, true);
assert.equal(sharedBundleBudgets.mountCss.label, "Harbour mount CSS");
assert.equal(sharedBundleBudgets.mountCss.pattern.test("mount-C9OfkCUK.css"), true);
assert.equal(sharedBundleBudgets.mountCss.pattern.test("sound-popover-C9OfkCUK.css"), false);
assert.equal(sharedBundleBudgets.audioReverbWorklet.label, "Audio reverb worklet chunk");
assert.equal(sharedBundleBudgets.audioReverbWorklet.required, true);
assert.equal(sharedBundleBudgets.audioReverbWorklet.maxRawBytes, 12_288);
assert.equal(sharedBundleBudgets.audioReverbWorklet.maxGzipBytes, 5_120);
assert.equal(sharedBundleBudgets.audioReverbWorklet.pattern.test("audio-reverb.worklet-D3k38M1f.js"), true);
assert.equal(sharedBundleBudgets.audioReverbWorklet.pattern.test("audio-limiter.worklet-D3k38M1f.js"), false);
assert.equal(audioJsChunkPattern.test("audio-reverb.worklet-D3k38M1f.js"), true);
assert.equal(sharedBundleBudgets.audioWorklet.label, "Audio limiter worklet chunk");
assert.equal(sharedBundleBudgets.audioWorklet.required, true);
assert.equal(sharedBundleBudgets.audioWorklet.maxRawBytes, 4_096);
assert.equal(sharedBundleBudgets.audioWorklet.maxGzipBytes, 2_048);
assert.equal(sharedBundleBudgets.audioWorklet.pattern.test("audio-limiter.worklet-D3k38M1f.js"), true);
assert.equal(sharedBundleBudgets.audioWorklet.pattern.test("ambience--SybS837.js"), false);
assert.equal(sharedAggregateBudgets.maxLazyCssRawBytes, 2_048);
assert.equal(sharedAggregateBudgets.maxLazyCssGzipBytes, 800);
assert.equal(sharedAggregateBudgets.maxAudioJsRawBytes, 262_646);
assert.equal(sharedAggregateBudgets.maxAudioJsGzipBytes, 93_348);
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
}
assert.deepEqual(validateStaticHeadersText(readFileSync(resolve("public/_headers"), "utf8")), []);

const viewportGateSource = [
  "export const MIN_LONG_SIDE_PX = 720;",
  "export const MIN_SHORT_SIDE_PX = 600;",
].join("\n");
const viewportGateEntry = [
  'import { canViewportShowMap, isWidescreenViewport } from "./systems/viewport-gate";',
  'import { dismissPoster } from "./harbour/app/poster";',
  "const screenCapable = isWidescreenViewport(window.screen.width, window.screen.height);",
  "const next = screenCapable && canViewportShowMap(window.innerWidth, window.innerHeight);",
  'if (!next) { void import("./welcome-handoff"); }',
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
// The guard reads the real admission owner, src/main.tsx (S08-I6), not the React client.
assert.deepEqual(checkViewportGate().errors, []);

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
  entrySource: viewportGateEntry.replace('if (!next) { void import("./welcome-handoff"); }\n', "").replace("void import", 'if (!next) return;\nvoid import'),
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

const packageJson = JSON.parse(readFileSync(resolve("package.json"), "utf8"));
assert.equal(
  packageJson.scripts["check:security-headers:static"],
  "node scripts/pharosville/check-security-headers.mjs --static",
);
assert.match(packageJson.scripts["validate:docs"], /check:security-headers:static/);
assert.doesNotMatch(packageJson.scripts["validate:docs"], /check:security-headers(?!:static)/);
assert.match(packageJson.scripts["validate"], /npm run test:script-tests/);
for (const scriptTest of [
  "scripts/harbour/analyze-frame.test.mjs",
  "scripts/harbour/capture-hooks.test.mjs",
  "scripts/harbour/capture-provenance.test.mjs",
  "scripts/perf/first-frame-bytes.test.mjs",
  "scripts/smoke-live.test.mjs",
  "scripts/check-request-classifier.test.mjs",
  "scripts/check-scenario-replay.test.mjs",
]) {
  assert.equal(packageJson.scripts["test:script-tests"].includes(scriptTest), true, scriptTest);
}

const deployGateSource = readFileSync(resolve("scripts/pharosville/validate-deploy-gate.mjs"), "utf8");
assert.match(deployGateSource, /check:security-headers:static/);
assert.doesNotMatch(deployGateSource, /check:security-headers(?!:static)/);
assert.match(deployGateSource, /check:pharos-watch-sync/);
assert.match(deployGateSource, /test:script-tests/);
assert.ok(deployGateSource.includes(
  "const AUDIO_CHANGE_PATTERN = /^(?:src\\/harbour\\/audio\\/|scripts\\/audio\\/|vite\\.config\\.ts|public\\/_headers|scripts\\/bundle-budgets\\.mjs|src\\/harbour\\/ui\\/KeyList\\.tsx|src\\/harbour\\/ui\\/Slip\\.tsx|src\\/harbour\\/ui\\/CornerMark\\.tsx|scripts\\/harbour\\/arrival-smoke\\.mjs|scripts\\/harbour\\/links-smoke\\.mjs|scripts\\/perf\\/soak-scenarios\\.mjs)/;",
));
assert.match(deployGateSource, /SKIP_AUDIO_UNCHANGED/);
assert.match(deployGateSource, /SKIP_AUDIO_NO_CHROME/);
assert.match(deployGateSource, /SKIP_AUDIO_CI/);
assert.match(deployGateSource, /"scripts\/audio\/mix-report\.mjs"/);
assert.match(deployGateSource, /"audio-only": \{ type: "boolean" \}/);
assert.match(deployGateSource, /audio: \{ type: "boolean" \}/);
assert.deepEqual(AUDIO_GATE_SCENES, [
  "calm", "music-on", "music-alone", "unavailable", "stale-kento", "recovery-one-third", "lamp-wave",
  "storm", "storm-music", "first10s-with-music", "stroll-garden", "night-summer",
]);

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
  } finally {
    rmSync(mainRepo, { recursive: true, force: true });
  }

  // (d) A committed branch with no main/origin/main ref fails closed to true.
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

// A skipped perf tripwire still exits 0 — CI has no GPU to measure — but the
// run must never read as if the frame time had been checked.
assert.notEqual(formatGateVerdict("skipped"), formatGateVerdict("measured"));
assert.match(formatGateVerdict("skipped"), /^PHAROSVILLE_DEPLOY_GATE: PASS_PERF_SKIPPED\b/);
assert.match(formatGateVerdict("measured"), /^PHAROSVILLE_DEPLOY_GATE: PASS\b/);
assert.doesNotMatch(formatGateVerdict("measured"), /SKIP/);
assert.equal(formatGateVerdict("skipped").includes("NOT measured"), true);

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

const deployWorkflowSource = readFileSync(resolve(".github/workflows/deploy-cloudflare.yml"), "utf8");
assert.match(deployWorkflowSource, /npm run validate/);
assert.match(deployWorkflowSource, /glslang-tools/);
assert.match(deployWorkflowSource, /command -v glslangValidator/);
assert.match(deployWorkflowSource, /check-security-headers\.mjs --url "\$SMOKE_UI_URL"/);
assert.match(deployWorkflowSource, /npm run smoke:live -- --url "\$SMOKE_UI_URL"/);
assert.match(deployWorkflowSource, /cloudflare\/wrangler-action@ebbaa1584979971c8614a24965b4405ff95890e0/);
assert.match(deployWorkflowSource, /wranglerVersion: "4\.134\.0"/);
assert.match(deployWorkflowSource, /steps\.pages\.outputs\.deployment-url/);
assert.match(deployWorkflowSource, /npm run test:visual:dist:dom:firefox/);
assert.match(deployWorkflowSource, /npm run test:visual:dist:accessibility/);
assert.match(deployWorkflowSource, /for delay in 0 5 10 15/);
assert.doesNotMatch(deployWorkflowSource, /pages deployment list/);

const syncWorkflowSource = readFileSync(resolve(".github/workflows/sync-pharos-data.yml"), "utf8");
assert.equal((syncWorkflowSource.match(/persist-credentials: false/g) ?? []).length, 2);
assert.match(syncWorkflowSource, /x-access-token:\$\{GH_TOKEN\}/);

const releaseWorkflowSource = readFileSync(resolve(".github/workflows/release.yml"), "utf8");
assert.match(releaseWorkflowSource, /workflow_run:/);
assert.match(releaseWorkflowSource, /Deploy to Cloudflare Pages/);
assert.match(releaseWorkflowSource, /historical-backfill/);
assert.match(releaseWorkflowSource, /gh release create/);
assert.match(releaseWorkflowSource, /ssh-key: \$\{\{ secrets\.RELEASE_TAG_SSH_KEY \}\}/);
assert.match(releaseWorkflowSource, /git tag -a "\$RELEASE_TAG" "\$TARGET_SHA"/);
assert.match(releaseWorkflowSource, /git push origin "refs\/tags\/\$RELEASE_TAG"/);
assert.match(releaseWorkflowSource, /--verify-tag/);
assert.match(releaseWorkflowSource, /audit-github/);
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
    contexts: ["validate", "visual"],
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
    required_pull_request_reviews: { required_approving_review_count: 1 },
  }, "main", soloApprovalPolicy).failures.join("\n"),
  /authors cannot self-approve/,
);
const rulesetFixture = {
  conditions: { ref_name: { include: ["main"] } },
  name: "Protect main",
  rules: [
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
        ],
        strict_required_status_checks_policy: true,
      },
      type: "required_status_checks",
    },
  ],
  target: "branch",
};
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

assert.match(packageJson.scripts["test:visual:dist:dom"], /harbour-dom\.spec\.ts .*--grep @visual-dom/);
assert.match(packageJson.scripts["test:visual:dist:dom"], /subject-links\.spec\.ts/);
assert.match(packageJson.scripts["test:visual:dist:dom:firefox"], /subject-links\.spec\.ts/);
assert.match(packageJson.scripts["test:visual:dist"], /overlay-accessibility\.spec\.ts/);
assert.match(packageJson.scripts["test:visual:dist"], /subject-links\.spec\.ts/);
assert.match(packageJson.scripts["test:visual:dist:accessibility"], /overlay-accessibility\.spec\.ts/);
assert.match(packageJson.scripts["test:visual:dist:accessibility:firefox"], /overlay-accessibility\.spec\.ts/);

assert.deepEqual(
  findAgentGuideSyncProblems(
    "# Agent Guide\n\nRule one.\n",
    `# Agent Guide\n${CLAUDE_CANONICAL_GUIDANCE_LINE}\n\nRule one.\n`,
  ),
  [],
);
assert.equal(
  findAgentGuideSyncProblems("# Agent Guide\n\nRule one.\n", "# Agent Guide\n\nRule one.\n")[0]?.id,
  "canonical-guidance-line-count",
);
assert.equal(
  findAgentGuideSyncProblems(
    "# Agent Guide\n\nRule one.\n",
    `# Agent Guide\n${CLAUDE_CANONICAL_GUIDANCE_LINE}\n${CLAUDE_CANONICAL_GUIDANCE_LINE}\n\nRule one.\n`,
  )[0]?.id,
  "canonical-guidance-line-count",
);
assert.deepEqual(
  findAgentGuideSyncProblems(
    "# Agent Guide\n\nRule one.\n",
    `# Agent Guide\n${CLAUDE_CANONICAL_GUIDANCE_LINE}\n\nRule two.\n`,
  ).map((finding) => finding.id),
  ["line-mismatch"],
);
const agentGuideProblems = findAgentGuideSyncProblems(
  readFileSync(resolve("AGENTS.md"), "utf8"),
  readFileSync(resolve("CLAUDE.md"), "utf8"),
);
assert.deepEqual(
  agentGuideProblems,
  [],
  `AGENTS.md and CLAUDE.md must stay identical except for the canonical-guidance line: ${JSON.stringify(agentGuideProblems)}`,
);

assert.deepEqual(parseChangedPaths("AM src/index.ts\n D docs/pharosville/AGENT_ONBOARDING.md\n"), [
  "src/index.ts",
  "docs/pharosville/AGENT_ONBOARDING.md",
]);
assert.deepEqual(parseChangedPaths(""), []);
assert.deepEqual(parseChangedPaths("?? docs/new guide.md\n"), ["docs/new guide.md"]);

const zeroSha = "0000000000000000000000000000000000000000";
const prePushInput = [
  "refs/heads/feature aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa refs/heads/feature bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  `refs/heads/new cccccccccccccccccccccccccccccccccccccccc refs/heads/new ${zeroSha}`,
  "refs/heads/main dddddddddddddddddddddddddddddddddddddddd refs/heads/main eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
  `refs/heads/delete ${zeroSha} refs/heads/delete ffffffffffffffffffffffffffffffffffffffff`,
  `refs/tags/v1 gggggggggggggggggggggggggggggggggggggggg refs/tags/v1 ${zeroSha}`,
].join("\n");
assert.equal(parsePrePushUpdates(prePushInput).length, 5);
assert.deepEqual(
  changedValidationUpdatesFromPrePushInput(prePushInput).map((update) => update.remoteRef),
  ["refs/heads/feature", "refs/heads/new"],
);

const diffCalls = [];
const prePushPaths = collectPrePushChangedPaths(prePushInput, {
  remoteName: "upstream",
  exec(_command, args) {
    if (args[0] === "merge-base") {
      assert.equal(args[2], "upstream/main");
      return "main-base\n";
    }
    if (args[0] === "diff") {
      diffCalls.push(args.slice(3));
      if (args[3] === "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb") {
        return "A\tdocs/range.md\nR100\tdocs/old.md\tdocs/new.md\n";
      }
      if (args[3] === "main-base") {
        return "D\tsrc/deleted.ts\n";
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

assert.equal(sanitizeSegment("  Feature Branch 42 "), "feature-branch-42");
assert.deepEqual(
  parseWorktreeArgs(["new-branch", "--ref", "main", "--branch", "feat/new", "--install"]),
  { name: "new-branch", ref: "main", branch: "feat/new", install: true },
);
assert.equal(parseWorktreeArgs([]), null);
assert.deepEqual(parseWorktreeArgs(["sandbox"]), {
  name: "sandbox",
  ref: "HEAD",
  branch: "",
  install: false,
});
assert.equal(parseWorktreeArgs(["--ref", "main"]), null);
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
    PHAROS_API_BASE: "https://shared.example",
    PHAROS_API_KEY: "shared-key",
  });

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

assert.equal(sanitizeSlug("  My Plan / Scope "), "my-plan-scope");
assert.equal(formatDate(new Date(Date.UTC(2026, 4, 1))), "2026-05-01");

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

const mountCssBudgets = {
  css: {
    label: "Harbour CSS",
    maxGzipBytes: 12_137,
    maxRawBytes: 54_098,
    pattern: /^harbour-app-.*\.css$/,
    required: true,
  },
  mountCss: {
    label: "Harbour mount CSS",
    maxGzipBytes: 12_137,
    maxRawBytes: 54_098,
    pattern: /^mount-.*\.css$/,
    required: true,
  },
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
  entry: {
    label: "entry chunk",
    maxGzipBytes: 1_000,
    maxRawBytes: 10_000,
    pattern: /^index-.*\.js$/,
    required: true,
  },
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
assert.equal(sharedAggregateBudgets.maxAudioJsRawBytes, Math.ceil(250_139 * 1.05));
assert.equal(sharedAggregateBudgets.maxAudioJsGzipBytes, Math.ceil(88_902 * 1.05));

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

const cleanCoreIsolation = checkCoreAudioIsolation([
  { fileName: "index-a1.js", content: "console.log('shell')", type: "js" },
  { fileName: "harbour-app-b2.js", content: "export const app = 1;", type: "js" },
  { fileName: "KeyList-d6.js", content: "export const keys = 1;", type: "js" },
  { fileName: "mount-c3.js", content: "export const mount = 1;", type: "js" },
  { fileName: "music-d4.js", content: 'const t="rain-stone-garden"; registerProcessor("limiter", {});', type: "js" },
  { fileName: "synthetic-e5.js", path: "/definitely/missing/synthetic-e5.js", type: "js" },
  { fileName: "mount-c3.css", content: "registerProcessor", type: "css" },
], "/definitely/missing/dist");
assert.deepEqual(cleanCoreIsolation.errors, []);
assert.deepEqual(cleanCoreIsolation.checked, ["index-a1.js", "harbour-app-b2.js", "KeyList-d6.js", "mount-c3.js"]);

const dirtyCoreIsolation = checkCoreAudioIsolation([
  { fileName: "index-a1.js", content: "import('audio-limiter.worklet-xyz.js');", type: "js" },
  { fileName: "harbour-app-b2.js", content: 'const t="rain-stone-garden";', type: "js" },
  { fileName: "KeyList-d6.js", content: 'const t="pine-wind-mole";', type: "js" },
  { fileName: "mount-c3.js", content: 'registerProcessor("limiter", {}); const t="layer-c-water";', type: "js" },
  { fileName: "ambience-d4.js", content: 'pharos-lookahead-limiter', type: "js" },
  { fileName: "other-e5.js", content: 'pine-wind-mole', type: "js" },
], "/definitely/missing/dist");
assert.equal(dirtyCoreIsolation.errors.length, 5);
assert.equal(dirtyCoreIsolation.errors.some((error) => error.includes("index-a1.js") && error.includes("audio-limiter.worklet")), true);
assert.equal(dirtyCoreIsolation.errors.some((error) => error.includes("harbour-app-b2.js") && error.includes("rain-stone-garden")), true);
assert.equal(dirtyCoreIsolation.errors.some((error) => error.includes("KeyList-d6.js") && error.includes("pine-wind-mole")), true);
assert.equal(dirtyCoreIsolation.errors.some((error) => error.includes("mount-c3.js") && error.includes("registerProcessor")), true);
assert.equal(dirtyCoreIsolation.errors.some((error) => error.includes("mount-c3.js") && error.includes("layer-c-water")), true);
assert.deepEqual(dirtyCoreIsolation.checked, ["index-a1.js", "harbour-app-b2.js", "KeyList-d6.js", "mount-c3.js"]);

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

const missingCorePathIsolation = checkCoreAudioIsolation([
  { fileName: "harbour-app-missing.js", path: "/definitely/missing/harbour-app-missing.js", type: "js" },
], "/definitely/missing/dist");
assert.equal(missingCorePathIsolation.errors.length, 1);
assert.match(missingCorePathIsolation.errors[0], /could not be read/);

const freshnessSource = {
  producerIntervalSec: 900,
  readUpdatedAt: (json) => json.updatedAt,
};
const freshNow = 1_785_060_000;

assert.deepEqual(
  findFreshnessProblems("/api/chains", { updatedAt: freshNow - 600 }, freshnessSource, freshNow),
  [],
);
assert.deepEqual(
  findFreshnessProblems("/api/chains", { updatedAt: freshNow - 2700 }, freshnessSource, freshNow),
  [],
  "exactly the budget still passes",
);

const stalePayload = findFreshnessProblems(
  "/api/chains",
  { updatedAt: freshNow - 86_400 },
  freshnessSource,
  freshNow,
);
assert.equal(stalePayload.length, 1);
assert.equal(stalePayload[0].includes("over the 2700s budget"), true);

assert.equal(
  findFreshnessProblems("/api/chains", {}, freshnessSource, freshNow)[0].includes("no publication timestamp"),
  true,
);

const staleMeta = findFreshnessProblems(
  "/api/stablecoins",
  { updatedAt: freshNow - 60, _meta: { status: "stale", ageSeconds: 90_000 } },
  freshnessSource,
  freshNow,
);
assert.equal(staleMeta.length, 2);
assert.equal(staleMeta.some((problem) => problem.includes('_meta.status "stale"')), true);
assert.equal(staleMeta.some((problem) => problem.includes("_meta.ageSeconds 90000")), true);

assert.deepEqual(
  findFreshnessProblems(
    "/api/stablecoins",
    { updatedAt: freshNow - 60, _meta: { status: "degraded", ageSeconds: 60 } },
    freshnessSource,
    freshNow,
  ),
  [],
  "degraded within budget is not a canary finding",
);

assert.equal(FRESHNESS_INTERVAL_MULTIPLIER, 3);

assert.deepEqual(
  parseProducerIntervalsByKey(
    [
      "export const REGISTRY = {",
      '  alpha: { key: "alpha", queryKey: ["alpha"], producerIntervalSec: CRON_INTERVALS["sync-alpha"] },',
      '  beta: { key: "beta", queryKey: ["beta"], producerIntervalSec: CRON_INTERVALS["sync-beta"] },',
      "};",
    ].join("\n"),
    { "sync-alpha": 900, "sync-beta": 1800 },
  ),
  { alpha: 900, beta: 1800 },
);

assert.throws(
  () => parseProducerIntervalsByKey(
    '  alpha: { producerIntervalSec: CRON_INTERVALS["sync-alpha"] },',
    {},
  ),
  /unknown cron job: sync-alpha/,
);
assert.throws(
  () => parseProducerIntervalsByKey("export const REGISTRY = {};", {}),
  /Could not parse producer intervals/,
);

// `annotated` switches format on GITHUB_ACTIONS, so these assertions set it
// explicitly rather than inheriting it: the ambient value differs between a
// developer's shell and a runner, and a guard that only holds in one of them is
// not a guard. Both formats are pinned here.
const withGithubActions = (value, run) => {
  const previous = process.env.GITHUB_ACTIONS;
  if (value === undefined) delete process.env.GITHUB_ACTIONS;
  else process.env.GITHUB_ACTIONS = value;
  try {
    run();
  } finally {
    if (previous === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = previous;
  }
};

const freshnessLog = [];
assert.equal(reportFreshness([], false, (line) => freshnessLog.push(line)), "fresh");
assert.deepEqual(freshnessLog, [], "a clean run stays quiet");

withGithubActions(undefined, () => {
  assert.equal(
    reportFreshness(["/api/chains is stale"], false, (line) => freshnessLog.push(line)),
    "1 freshness warning(s)",
    "warning tier reports without failing",
  );
  assert.equal(freshnessLog.some((line) => line.includes("WARNING (1)")), true);
  assert.equal(freshnessLog.includes("- /api/chains is stale"), true);

  assert.throws(
    () => reportFreshness(["/api/chains is stale"], true, (line) => freshnessLog.push(line)),
    /1 stale endpoint\(s\) under --strict-freshness/,
    "strict tier fails the canary",
  );
  assert.equal(freshnessLog.some((line) => line.includes("FAILED (1)")), true);
});

// On a runner the same findings must become workflow commands, or a green
// scheduled run hides them in a log tail nobody reads.
withGithubActions("true", () => {
  const annotatedLog = [];
  reportFreshness(["/api/chains is stale"], false, (line) => annotatedLog.push(line));
  assert.equal(annotatedLog.includes("::warning::/api/chains is stale"), true);
  assert.throws(
    () => reportFreshness(["/api/chains is stale"], true, (line) => annotatedLog.push(line)),
    /1 stale endpoint\(s\) under --strict-freshness/,
  );
  assert.equal(annotatedLog.includes("::error::/api/chains is stale"), true);
});

// The standalone projected contract keeps hourly flows and per-coin panel
// readings; scope is optional and coins has no minimum. Legal empty coverage
// remains a warning, never an outage caused by dropped upstream-only fields.
const mintBurnCheck = smokeEndpointChecks.find((check) => check.path === "/api/mint-burn-flows");
assert.ok(mintBurnCheck, "the smoke allowlist must still cover /api/mint-burn-flows");
assert.deepEqual(
  mintBurnCheck.validate({
    hourly: [{ hourTs: 1_785_060_000, netFlowUsd: null, mintVolumeUsd: 4, burnVolumeUsd: 0 }],
    coins: [{ stablecoinId: "usdc-circle", mintVolume24hUsd: 4, burnVolume24hUsd: 0, netFlow24hUsd: null, netFlow7dUsd: 4, coverage: { status: "partial-history" } }],
    scope: { chainIds: ["1"] },
  }),
  [],
);

const mintBurnWarnings = mintBurnCheck.validate({ hourly: [], coins: [] });
assert.equal(mintBurnWarnings.length, 2);
assert.equal(mintBurnWarnings.some((warning) => warning.includes("no coins")), true);
assert.equal(mintBurnWarnings.some((warning) => warning.includes("scope.chainIds")), true);

// What the schema does guarantee stays a hard failure.
assert.throws(
  () => mintBurnCheck.validate({ coins: [] }),
  /hourly must be an array/,
);
assert.throws(
  () => mintBurnCheck.validate({ hourly: [] }),
  /coins must be an array/,
);

const payloadWarningLog = [];
assert.equal(reportPayloadWarnings([], false, (line) => payloadWarningLog.push(line)), "payloads clean");
assert.deepEqual(payloadWarningLog, [], "a clean run stays quiet");
assert.equal(
  reportPayloadWarnings(mintBurnWarnings, false, (line) => payloadWarningLog.push(line)),
  "2 payload warning(s)",
  "contract-legal findings report without failing",
);
assert.equal(payloadWarningLog.some((line) => line.includes("payload WARNING (2)")), true);

// A warning tier nothing can escalate is decoration: an empty scope.chainIds
// marks every harbour untracked and would otherwise deploy green and silent.
assert.throws(
  () => reportPayloadWarnings(mintBurnWarnings, true, (line) => payloadWarningLog.push(line)),
  /2 payload warning\(s\) under --strict-freshness/,
  "the strict flag enforces payload findings too",
);
assert.equal(payloadWarningLog.some((line) => line.includes("payload FAILED (2)")), true);

const safetyGradesCheck = smokeEndpointChecks.find((check) => check.path === "/api/safety-grades");
assert.equal(safetyGradesCheck?.warningOnly, true, "safety grades stay probed as warning-tier enrichment");
assert.equal(
  smokeEndpointChecks.find((check) => check.path === "/api/chains")?.warningOnly,
  false,
  "essential feeds remain hard failures",
);
const availabilityWarningLog = [];
assert.equal(
  reportAvailabilityWarnings(["/api/safety-grades is unavailable"], false, (line) => availabilityWarningLog.push(line)),
  "1 availability warning(s)",
);
assert.equal(availabilityWarningLog.some((line) => line.includes("enrichment availability WARNING (1)")), true);
assert.throws(
  () => reportAvailabilityWarnings(["/api/safety-grades is unavailable"], true, (line) => availabilityWarningLog.push(line)),
  /1 unavailable enrichment feed\(s\) under --strict-freshness/,
);

// The other escalation path: on GitHub Actions each finding becomes a run
// annotation, so a green canary still surfaces them somewhere a human looks.
const previousGithubActions = process.env.GITHUB_ACTIONS;
process.env.GITHUB_ACTIONS = "true";
assert.equal(annotated("/api/chains is stale", false), "::warning::/api/chains is stale");
assert.equal(annotated("/api/chains is stale", true), "::error::/api/chains is stale");
delete process.env.GITHUB_ACTIONS;
assert.equal(annotated("/api/chains is stale", false), "- /api/chains is stale");
if (previousGithubActions !== undefined) process.env.GITHUB_ACTIONS = previousGithubActions;

// The live registry must still resolve a producer interval for every smoke endpoint.
for (const check of smokeEndpointChecks) {
  assert.equal(
    Number.isFinite(check.freshness.producerIntervalSec),
    true,
    `${check.path} has no producer interval`,
  );
}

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

console.log("Guard script self-tests passed.");
