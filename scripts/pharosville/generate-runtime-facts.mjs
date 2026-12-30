#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { aggregateBudgets, bundleBudgets } from "../bundle-budgets.mjs";
import { extractGateConstants } from "../check-viewport-gate.mjs";
import { parseChangelogReleases, parseVersionRegistry } from "./release-contract.mjs";

const OUTPUT_PATH = "docs/pharosville/RUNTIME_FACTS.md";
const USAGE = [
  "Usage: node scripts/pharosville/generate-runtime-facts.mjs [--check]",
  "",
  `Writes ${OUTPUT_PATH} from repository source.`,
  "",
  "  --check     write nothing; exit 1 with the first difference when the file is out of date",
  "  -h, --help  show this help",
].join("\n");

function readText(repoRoot, path) {
  return readFileSync(resolve(repoRoot, path), "utf8");
}

function listFiles(repoRoot, directory, pattern) {
  const files = readdirSync(resolve(repoRoot, directory)).filter((file) => pattern.test(file)).sort();
  if (files.length === 0) throw new Error(`No files matching ${pattern} in ${directory}.`);
  return files;
}

function formatHarbourUrls(files) {
  return files.map((file) => `\`/harbour/${file}\``).join(", ");
}

function formatPreciseBytes(bytes) {
  const kib = Math.ceil(bytes / 102.4) / 10;
  return `${kib.toFixed(1)} KiB (${bytes.toLocaleString("en-US")} B)`;
}

/** Removes comments but not `//` inside string literals. */
function stripComments(source) {
  return source.replace(
    /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (_match, literal) => literal ?? "",
  );
}

function matchRequired(source, pattern, label) {
  const match = source.match(pattern);
  if (!match) throw new Error(`Could not parse ${label}.`);
  return match;
}

function parseQuotedArray(source, pattern, label) {
  const block = matchRequired(source, pattern, label)[1];
  return [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

function parseReleaseFacts(repoRoot) {
  const { latestKey, latestVersion } = parseVersionRegistry(
    readText(repoRoot, "src/content/pharosville-version.ts"),
  );
  const [changelog] = parseChangelogReleases(readText(repoRoot, "CHANGELOG.md"));
  if (changelog?.version !== latestVersion) {
    throw new Error(
      `CHANGELOG.md's newest release is ${changelog?.version ?? "missing"}, but PHAROSVILLE_LATEST_VERSION is ${latestVersion}.`,
    );
  }
  return { changelog, latestKey, latestVersion };
}

function parseViewportFacts(repoRoot) {
  return extractGateConstants(readText(repoRoot, "src/systems/viewport-gate.ts"));
}

function parseApiFacts(repoRoot) {
  const registrySource = readText(repoRoot, "shared/lib/pharosville-endpoint-registry.ts");
  const apiPathsSource = readText(repoRoot, "shared/lib/api-endpoints/paths.ts");
  const smokeMatrixSource = readText(repoRoot, "shared/lib/pharosville-smoke-matrix.ts");
  const pathExpressions = [...registrySource.matchAll(/path:\s*(API_PATHS\.[A-Za-z0-9_]+\([^)]*\))/g)]
    .map((match) => match[1]);
  if (pathExpressions.length === 0) throw new Error("Could not parse PharosVille endpoint registry paths.");
  const allowlist = pathExpressions.map((expression) => resolveApiPathExpression(apiPathsSource, expression));
  assertSameOrderedValues(
    "PHAROSVILLE_SMOKE_ALLOWLIST_ENDPOINTS",
    parseQuotedArray(
      smokeMatrixSource,
      /PHAROSVILLE_SMOKE_ALLOWLIST_ENDPOINTS\s*=\s*\[([\s\S]*?)]\s*as const/,
      "smoke allowlist endpoints",
    ),
    allowlist,
  );
  return {
    allowlist,
    panelAllowlist: parseQuotedArray(
      smokeMatrixSource,
      /PHAROSVILLE_SMOKE_PANEL_ENDPOINTS\s*=\s*\[([\s\S]*?)]\s*as const/,
      "on-demand panel canary endpoints",
    ),
  };
}

function assertSameOrderedValues(label, actual, expected) {
  if (
    actual.length === expected.length
    && actual.every((value, index) => value === expected[index])
  ) {
    return;
  }
  throw new Error(`${label} must match the PharosVille endpoint registry.`);
}

function resolveApiPathExpression(apiPathsSource, expression) {
  const match = expression.match(/^API_PATHS\.([A-Za-z0-9_]+)\((.*?)\)$/);
  if (!match) throw new Error(`Could not parse API path expression: ${expression}`);
  const [, method, args] = match;
  const basePath = resolveApiPathBase(apiPathsSource, method);
  if (method === "stabilityIndex" && args.trim() === "true") {
    return `${basePath}?detail=true`;
  }
  if (args.trim()) throw new Error(`Unhandled API path arguments: ${expression}`);
  return basePath;
}

function resolveApiPathBase(apiPathsSource, method) {
  const pattern = new RegExp(`${method}:\\s*\\([^)]*\\)\\s*=>\\s*(?:"([^"]+)"|buildQueryPath\\("([^"]+)")`);
  const match = apiPathsSource.match(pattern);
  if (!match) throw new Error(`Could not resolve API_PATHS.${method} base path.`);
  return match[1] ?? match[2];
}

function parseBundleFacts() {
  return {
    audioJs: {
      maxGzipBytes: aggregateBudgets.maxAudioJsGzipBytes,
      maxRawBytes: aggregateBudgets.maxAudioJsRawBytes,
    },
    chunks: Object.keys(bundleBudgets).map((key) => {
      const budget = bundleBudgets[key];
      return {
        key,
        label: budget.label,
        maxGzipBytes: budget.maxGzipBytes,
        maxRawBytes: budget.maxRawBytes,
      };
    }),
    lazyCss: {
      maxGzipBytes: aggregateBudgets.maxLazyCssGzipBytes,
      maxRawBytes: aggregateBudgets.maxLazyCssRawBytes,
    },
    totalJs: {
      maxGzipBytes: aggregateBudgets.maxJsGzipBytes,
      maxRawBytes: aggregateBudgets.maxJsRawBytes,
    },
  };
}

function parseHarbourFacts(repoRoot) {
  const systemsSource = stripComments(readText(repoRoot, "src/harbour/systems.ts"));
  const registry = matchRequired(systemsSource, /export const SYSTEMS[\s\S]*?=\s*\[([\s\S]*?)\];/, "harbour system registry")[1];
  const systems = [...registry.matchAll(/new\s+([A-Za-z0-9]+)\(/g)].map((match) => match[1]);
  const factoryCount = [...registry.matchAll(/=>/g)].length;
  if (systems.length === 0 || systems.length !== factoryCount) {
    throw new Error(`Could not parse the Harbour system registry: ${factoryCount} factories, ${systems.length} constructor names.`);
  }
  const glbs = [
    matchRequired(
      readText(repoRoot, "src/harbour/world/lighthouse-system.ts"),
      /"(\/harbour\/[a-z0-9-]+\.glb)"/,
      "src/harbour/world/lighthouse-system.ts GLB URL",
    )[1],
  ];
  // Layout v3 (Archipelago): the compiled cell GLBs + occlusion BVH replace the v2 island as the world ground.
  const layout = JSON.parse(readText(repoRoot, "src/harbour/data/layout.json"));
  const archipelago = layout.version === 3 ? {
    cells: layout.archipelago?.cells ?? [],
    occlusionBvh: layout.archipelago?.occlusionBvh ?? null,
    fairways: layout.sea?.fairways ?? null,
    seaMask: layout.sea?.sdf ?? null,
    portMonuments: listFiles(repoRoot, "public/harbour/ports", /\.glb$/).map((file) => file.replace(/\.glb$/, "")),
  } : null;
  if (archipelago && archipelago.cells.length === 0) throw new Error("Layout v3 declares no archipelago cells.");
  const posters = listFiles(repoRoot, "public/harbour", /^poster-.*\.(?:avif|webp)$/);
  return {
    archipelago,
    dayPosters: posters.filter((file) => !file.startsWith("poster-night-")),
    glbs,
    layoutVersion: layout.version,
    nightPosters: posters.filter((file) => file.startsWith("poster-night-")),
    systems,
  };
}

function parseWorkflowFacts(repoRoot) {
  const deploySource = readText(repoRoot, ".github/workflows/deploy-cloudflare.yml");
  const releaseSource = readText(repoRoot, ".github/workflows/release.yml");
  const cron = (file) => matchRequired(readText(repoRoot, `.github/workflows/${file}`), /cron:\s*"([^"]+)"/, `${file} cron`)[1];
  const deployJobsBlock = matchRequired(deploySource, /\njobs:\n([\s\S]*)/, "deploy workflow jobs")[1];
  return {
    canaryCron: cron("canary-smoke.yml"),
    codeqlCron: cron("codeql.yml"),
    deployJobs: [...deployJobsBlock.matchAll(/^\s{2}([A-Za-z0-9_-]+):/gm)].map((match) => match[1]),
    releaseAuditCron: cron("release.yml"),
    releaseDeployDependency: matchRequired(
      releaseSource,
      /workflows:\s*\n\s*- ([^\n]+)/,
      "release deploy workflow dependency",
    )[1].trim(),
    syncCron: cron("sync-pharos-data.yml"),
    workflows: listFiles(repoRoot, ".github/workflows", /\.ya?ml$/).map((file) => ({
      file,
      name: matchRequired(readText(repoRoot, `.github/workflows/${file}`), /^name:\s*(.+)$/m, `${file} name`)[1].trim(),
    })),
  };
}

export function buildRuntimeFactsMarkdown({ repoRoot = process.cwd() } = {}) {
  const release = parseReleaseFacts(repoRoot);
  const viewport = parseViewportFacts(repoRoot);
  const api = parseApiFacts(repoRoot);
  const bundle = parseBundleFacts();
  const harbour = parseHarbourFacts(repoRoot);
  const workflows = parseWorkflowFacts(repoRoot);

  return `${[
    "# PharosVille Runtime Facts",
    "",
    "Generated from repository source. Do not edit by hand.",
    "",
    "Regenerate with `npm run docs:runtime-facts`; verify with `npm run check:runtime-facts`.",
    "",
    "## App And Routes",
    "",
    "- Canonical app URL: `https://pharosville.pharos.watch/`",
    "- World: The Harbour, one three.js WebGL2 Engine (`src/harbour/engine/`) mounted by `src/harbour/app/harbour-app.tsx`",
    "- Renderer failure fallback: the first-paint poster stays up with the arrival guide and Pharos links; no alternate renderer",
    "- Runtime media namespace: `/harbour/`",
    `- Latest app version: \`${release.latestVersion}\` (\`${release.latestKey}\`)`,
    `- Latest changelog entry: \`${release.changelog.version}\` / ${release.changelog.date} / ${release.changelog.title}`,
    "",
    "## Viewport Gate",
    "",
    `- Size profile: \`${viewport.longSide}×${viewport.shortSide}px\` (long side × short side)`,
    "- Device capability and current-viewport readiness independently sort their own dimensions and must satisfy that profile. It admits desktop and laptop windows, unfolded foldables and tablets either way up; phones and folded foldables get the welcome page.",
    "- Orientation and aspect ratio are not gates: an 832×680 unfolded foldable, a 744×1133 portrait tablet, a 1200×640 laptop viewport, and a 2560×720 ultrawide viewport all pass.",
    "- `src/main.tsx` evaluates the gate before importing React; only an admitted viewport imports `src/harbour/app/react-entry.tsx` and, through `src/client.tsx`, lazy-loads the Harbour chunk (`src/harbour/app/harbour-app.tsx`: Engine, systems, data feed); `npm run check:viewport-gate` guards the boundary.",
    "",
    "## API Allowlist",
    "",
    ...api.allowlist.map((path) => `- \`${path}\``),
    "",
    "### On-demand panel readings",
    "",
    "Coin panel only, above the size gate; never requested by the world feed. Canary paths below use one runtime-active id; other ids must be in `RUNTIME_ACTIVE_IDS`, with the exact same path/query shape.",
    ...api.panelAllowlist.map((path) => `- \`${path}\``),
    "",
    "## Runtime Media",
    "",
    "- Stablecoin emblems: one atlas, `/harbour/emblems.avif` (`/harbour/emblems.webp` when AVIF fails) + `/harbour/emblems.json`; panel and search medallions load same-origin `/logos/` and `/chains/` marks.",
    "- Chain crests: one atlas, `/harbour/crests.webp` (lossless) + `/harbour/crests.json`, decoded once for the office crests and the movers' flags.",
    `- Harbour layout: v${harbour.layoutVersion} (\`src/harbour/data/layout.json\`)`,
    ...(harbour.archipelago ? [
      ...harbour.archipelago.cells.map((url) => `- Archipelago cell GLB (\`ArchipelagoSystem\`): \`${url}\``),
      ...(harbour.archipelago.occlusionBvh ? [`- Occlusion BVH (picking/camera occlusion): \`${harbour.archipelago.occlusionBvh}\` (production: Brotli \`.bvh.bin.br\` under \`/harbour/_immutable/\`)`] : []),
      ...(harbour.archipelago.fairways ? [`- Sea fairways map: \`${harbour.archipelago.fairways}\``] : []),
      `- First-frame preloads (\`vite.config.ts\`, \`scripts/harbour/build-asset-registry.mjs\`): \`layout.json\`, \`${harbour.archipelago.seaMask}\`, the civic and kit manifests, \`civic.pack\` and \`kit-lod.pack\` at default priority; fairways, archipelago cells, occlusion BVH and the Pharos at \`fetchpriority=low\`.`,
      "- After the first fleet frame (`AssetStore.decorationsReady`): `/harbour/archipelago-flora.bin` with `/harbour/flora/vegetation.glb`, and `/harbour/archipelago-groundcover.bin`.",
      `- Port monuments, also after the first fleet frame: \`/harbour/ports/{${harbour.archipelago.portMonuments.join(",")}}.glb\``,
    ] : []),
    ...harbour.glbs.map((url) => `- Static world GLB: \`${url}\``),
    "- Boat hull kit: `/harbour/kit/manifest.json` and its GLBs; sea mask: `/harbour/sea-sdf.webp` (lossless, shipped as an exact planar-delta transport). Production builds publish first-view media under content-hashed `/harbour/_immutable/` paths (`scripts/harbour/build-asset-registry.mjs`): three indexed packs (eager `kit-lod.pack` and `civic.pack`, deferred `kit-full.pack`), Brotli-encoded over HTTP, cached immutable, with the previous release's files retained.",
    `- First paint, day: ${formatHarbourUrls(harbour.dayPosters)} (an illustration, no live numbers), crossfaded into the first live frame.`,
    `- First paint, night: ${formatHarbourUrls(harbour.nightPosters)}, chosen at the edge by \`functions/index.ts\`.`,
    "",
    "## World Systems",
    "",
    `- Registration (= update) order: ${harbour.systems.map((name) => `\`${name}\``).join(" → ")}`,
    "",
    "## Bundle Budgets",
    "",
    ...bundle.chunks.map((chunk) => `- ${chunk.label}: raw <= ${formatPreciseBytes(chunk.maxRawBytes)}, gzip <= ${formatPreciseBytes(chunk.maxGzipBytes)}`),
    `- Total JS: raw <= ${formatPreciseBytes(bundle.totalJs.maxRawBytes)}, gzip <= ${formatPreciseBytes(bundle.totalJs.maxGzipBytes)}`,
    `- Audio JS: raw <= ${formatPreciseBytes(bundle.audioJs.maxRawBytes)}, gzip <= ${formatPreciseBytes(bundle.audioJs.maxGzipBytes)}`,
    `- Lazy CSS: raw <= ${formatPreciseBytes(bundle.lazyCss.maxRawBytes)}, gzip <= ${formatPreciseBytes(bundle.lazyCss.maxGzipBytes)}`,
    "",
    "## Workflow Gates",
    "",
    `- Workflows: ${workflows.workflows.map(({ file, name }) => `\`${file}\` (${name})`).join(", ")}`,
    `- Deploy workflow jobs: ${workflows.deployJobs.map((job) => `\`${job}\``).join(", ")}`,
    `- Canary smoke cron: \`${workflows.canaryCron}\``,
    `- GitHub Release publication follows successful \`${workflows.releaseDeployDependency}\` runs on \`main\``,
    `- GitHub Release audit cron: \`${workflows.releaseAuditCron}\``,
    `- pharos-watch data sync cron: \`${workflows.syncCron}\``,
    `- CodeQL cron: \`${workflows.codeqlCron}\`, plus pushes and pull requests to \`main\``,
    "",
  ].join("\n")}\n`;
}

function describeFirstMismatch(current, next) {
  const currentLines = current.split("\n");
  const nextLines = next.split("\n");
  const index = nextLines.findIndex((line, lineIndex) => line !== currentLines[lineIndex]);
  const line = index === -1 ? nextLines.length : index;
  const show = (value) => (value === undefined ? "<end of file>" : value);
  return [`First difference, line ${line + 1}:`, `- ${show(currentLines[line])}`, `+ ${show(nextLines[line])}`].join("\n");
}

function main() {
  const { values } = parseArgs({
    strict: true,
    allowPositionals: false,
    options: { check: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }

  const repoRoot = process.cwd();
  const outputPath = resolve(repoRoot, OUTPUT_PATH);
  const next = buildRuntimeFactsMarkdown({ repoRoot });

  if (!values.check) {
    writeFileSync(outputPath, next);
    console.log(`Wrote ${OUTPUT_PATH}.`);
    return;
  }

  const current = existsSync(outputPath) ? readFileSync(outputPath, "utf8") : "";
  if (current !== next) {
    console.error(`${OUTPUT_PATH} is out of date. Run npm run docs:runtime-facts.`);
    console.error(describeFirstMismatch(current, next));
    process.exitCode = 1;
    return;
  }
  console.log(`${OUTPUT_PATH} is up to date.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
