#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const DEFAULT_PHAROS_API_BASE = "https://api.pharos.watch";
export const PHAROS_SHARED_ENV_FILE = "pharosville.env.local";

/** Unwraps a quoted value, or drops an unquoted trailing `# comment`; a `#` inside a value is kept. */
function parseEnvValue(raw) {
  const quoted = raw.match(/^([`'"])(.*?)\1\s*(?:#.*)?$/);
  return (quoted ? quoted[2] : raw.replace(/(?:^|\s)#.*$/, "")).trim();
}

export function parseLoosePharosEnvFile(filePath) {
  try {
    const file = readFileSync(filePath, "utf8");
    return Object.fromEntries(file.split(/\r?\n/).flatMap((line) => {
      const match = line.match(/^\s*(?:export\s+)?(PHAROS_API_(?:BASE|KEY))\s*(?:=|:)\s*(.*?)\s*$/);
      return match ? [[match[1], parseEnvValue(match[2])]] : [];
    }));
  } catch {
    return {};
  }
}

export function resolveGitCommonDir(repoRoot = process.cwd()) {
  try {
    const rawPath = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: repoRoot })
      .toString("utf8")
      .trim();
    if (!rawPath) return null;
    return isAbsolute(rawPath) ? rawPath : resolve(repoRoot, rawPath);
  } catch {
    return null;
  }
}

export function pharosApiEnvPaths(repoRoot = process.cwd(), commonDir = resolveGitCommonDir(repoRoot)) {
  if (!commonDir) {
    return {
      mainEnvPath: null,
      sharedEnvPath: null,
      worktreeEnvPath: resolve(repoRoot, ".env.local"),
    };
  }

  const mainRoot = dirname(commonDir);
  return {
    mainEnvPath: join(mainRoot, ".env.local"),
    sharedEnvPath: join(commonDir, PHAROS_SHARED_ENV_FILE),
    worktreeEnvPath: resolve(repoRoot, ".env.local"),
  };
}

export function discoverPharosApiConfig(repoRoot = process.cwd()) {
  const commonDir = resolveGitCommonDir(repoRoot);
  if (!commonDir) {
    return {
      apiBase: DEFAULT_PHAROS_API_BASE,
      apiKey: null,
      source: null,
      sourcePath: null,
      sharedEnvPath: null,
      checkedPaths: [],
    };
  }

  const checkedPaths = [];
  const {
    mainEnvPath,
    sharedEnvPath,
    worktreeEnvPath,
  } = pharosApiEnvPaths(repoRoot, commonDir);

  const envApiKey = process.env.PHAROS_API_KEY?.trim() ?? "";
  const envApiBase = process.env.PHAROS_API_BASE?.trim() ?? "";
  if (envApiKey) {
    return {
      apiBase: envApiBase || DEFAULT_PHAROS_API_BASE,
      apiKey: envApiKey,
      source: "process.env",
      sourcePath: null,
      sharedEnvPath,
      checkedPaths,
    };
  }

  checkedPaths.push(worktreeEnvPath);
  const worktreeEnv = parseLoosePharosEnvFile(worktreeEnvPath);
  if (worktreeEnv.PHAROS_API_KEY?.trim()) {
    return {
      apiBase: worktreeEnv.PHAROS_API_BASE?.trim() || DEFAULT_PHAROS_API_BASE,
      apiKey: worktreeEnv.PHAROS_API_KEY.trim(),
      source: ".env.local (current worktree)",
      sourcePath: worktreeEnvPath,
      sharedEnvPath,
      checkedPaths,
    };
  }

  if (mainEnvPath !== worktreeEnvPath) {
    checkedPaths.push(mainEnvPath);
    const mainEnv = parseLoosePharosEnvFile(mainEnvPath);
    if (mainEnv.PHAROS_API_KEY?.trim()) {
      return {
        apiBase: mainEnv.PHAROS_API_BASE?.trim() || DEFAULT_PHAROS_API_BASE,
        apiKey: mainEnv.PHAROS_API_KEY.trim(),
        source: ".env.local (main worktree)",
        sourcePath: mainEnvPath,
        sharedEnvPath,
        checkedPaths,
      };
    }
  }

  checkedPaths.push(sharedEnvPath);
  const sharedEnv = parseLoosePharosEnvFile(sharedEnvPath);
  if (sharedEnv.PHAROS_API_KEY?.trim()) {
    return {
      apiBase: sharedEnv.PHAROS_API_BASE?.trim() || DEFAULT_PHAROS_API_BASE,
      apiKey: sharedEnv.PHAROS_API_KEY.trim(),
      source: ".git/pharosville.env.local (existing shared file)",
      sourcePath: sharedEnvPath,
      sharedEnvPath,
      checkedPaths,
    };
  }

  return {
    apiBase: DEFAULT_PHAROS_API_BASE,
    apiKey: null,
    source: null,
    sourcePath: null,
    sharedEnvPath,
    checkedPaths,
  };
}

export function discoverLocalPharosApiKey(repoRoot = process.cwd()) {
  const discovered = discoverPharosApiConfig(repoRoot);
  if (discovered.apiKey) {
    return {
      keyFound: true,
      source: formatLocalApiKeySource(discovered),
    };
  }

  return {
    keyFound: false,
    source: null,
    hints: discovered.checkedPaths,
  };
}

/** Merges PHAROS_API_* layers, last one wins; blank values never override a set one. */
function mergePharosEnv(...layers) {
  const merged = {};
  for (const layer of layers) {
    for (const name of ["PHAROS_API_BASE", "PHAROS_API_KEY"]) {
      const value = layer?.[name]?.trim();
      if (value) merged[name] = value;
    }
  }
  return merged;
}

/** Values from outside the current worktree: the main checkout's `.env.local` overrides the shared git-dir file. */
export function loadWorktreeSharedPharosEnv(repoRoot = process.cwd()) {
  const commonDir = resolveGitCommonDir(repoRoot);
  if (!commonDir) return {};

  const { mainEnvPath, sharedEnvPath, worktreeEnvPath } = pharosApiEnvPaths(repoRoot, commonDir);
  return mergePharosEnv(
    parseLoosePharosEnvFile(sharedEnvPath),
    mainEnvPath !== worktreeEnvPath ? parseLoosePharosEnvFile(mainEnvPath) : null,
  );
}

/**
 * The local API config for a server started from `repoRoot`: shared file < main `.env.local` < worktree `.env.local`
 * < `loadedEnv` (Vite's `loadEnv()`) < `process.env`. The worktree file is read here as well because `loadEnv()` lets a
 * blank shell export mask it.
 */
export function resolveLocalPharosEnv(repoRoot = process.cwd(), loadedEnv = {}) {
  return mergePharosEnv(
    { PHAROS_API_BASE: DEFAULT_PHAROS_API_BASE },
    loadWorktreeSharedPharosEnv(repoRoot),
    parseLoosePharosEnvFile(resolve(repoRoot, ".env.local")),
    loadedEnv,
    process.env,
  );
}

function formatLocalApiKeySource(discovered) {
  if (discovered.source === "process.env") return "process.env.PHAROS_API_KEY";
  if (discovered.source === ".env.local (current worktree)") return ".env.local";
  if (discovered.source === ".env.local (main worktree)" && discovered.sourcePath) {
    return `${discovered.sourcePath} (main worktree)`;
  }
  if (discovered.source === ".git/pharosville.env.local (existing shared file)" && discovered.sourcePath) {
    return `${discovered.sourcePath} (shared git env)`;
  }
  return discovered.source;
}
