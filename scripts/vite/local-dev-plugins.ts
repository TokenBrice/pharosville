import { loadEnv, type Plugin } from "vite";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { URL } from "node:url";
import { onRequest as pharosVilleApiProxy } from "../../functions/api/[[path]]";
import { resolveLocalPharosEnv } from "../pharosville/local-api-env.mjs";
import { glslComments } from "./glsl-comments";
import { staticDataProjections } from "./static-data-plugin";
import { posterVariantDev } from "./poster-variant-plugin";

/** Register the project transforms in both modes. Each serve-only plugin opts out of builds. */
export function localProjectPlugins(root: string, mode: string): Plugin[] {
  const env = resolveLocalPharosEnv(root, loadEnv(mode, root, "PHAROS_API_"));
  return [
    staticDataProjections(root),
    glslComments(),
    posterVariantDev(),
    localCheckoutIdentity(root),
    localPharosVilleApiProxy(env),
  ];
}

function localPharosVilleApiProxy(env: { PHAROS_API_BASE?: string; PHAROS_API_KEY?: string }): Plugin {
  return {
    name: "local-pharosville-api-proxy",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api/")) {
          next();
          return;
        }

        try {
          const host = req.headers.host ?? "localhost";
          const validator = req.headers["if-none-match"];
          const request = new Request(new URL(req.url, `http://${host}`), {
            ...(validator ? { headers: { "if-none-match": validator } } : {}),
            ...(req.method !== undefined ? { method: req.method } : {}),
          });
          const response = await pharosVilleApiProxy({
            request,
            env,
            params: { path: req.url.split("?")[0].split("/").slice(2) },
          });

          res.statusCode = response.status;
          res.statusMessage = response.statusText;
          response.headers.forEach((value, key) => res.setHeader(key, value));
          // Preserve the Pages Function's 404/405 checks before giving local setup advice.
          if (response.status === 500 && !env.PHAROS_API_KEY?.trim()) {
            res.end(JSON.stringify({
              error: "Local PharosVille API proxy is not configured",
              hint: "Set PHAROS_API_KEY in .env.local, main worktree .env.local, or .git/pharosville.env.local.",
            }));
            return;
          }
          res.end(Buffer.from(await response.arrayBuffer()));
        } catch (error) {
          server.config.logger.error(error instanceof Error ? error.stack ?? error.message : String(error));
          res.statusCode = 500;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ error: "Local PharosVille API proxy failed" }));
        }
      });
    },
  };
}

/** Identity comes from the serving process, never a preview CLI label or another checkout. */
function localCheckoutIdentity(root: string): Plugin {
  return {
    name: "local-pharosville-checkout-identity",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] !== "/__pharosville/checkout") { next(); return; }
        res.setHeader("content-type", "application/json");
        res.setHeader("cache-control", "no-store");
        if (req.method !== "GET") { res.statusCode = 405; res.end(); return; }
        try {
          const servingRoot = realpathSync(root);
          const git = (args: string[]) => execFileSync("git", args, { cwd: servingRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
          const allowed = (path: string) => !path.split("/").some((part) => part.startsWith(".env"));
          const entries = git(["status", "--porcelain", "-z"]).split("\0");
          const dirtyPaths: string[] = [];
          for (let index = 0; index < entries.length; index++) {
            const entry = entries[index];
            if (!entry) continue;
            const path = entry.slice(3);
            if (allowed(path)) dirtyPaths.push(path);
            if (/[RC]/.test(entry.slice(0, 2))) {
              const previous = entries[++index];
              if (previous && allowed(previous)) dirtyPaths.push(previous);
            }
          }
          const sources = git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).split("\0")
            .filter((path) => path && allowed(path) && (/^(src|shared|public|functions|scripts\/vite)\//.test(path)
              || ["data/brand-colors.json", "data/logos.json", "index.html", "vite.config.ts", "package.json", "package-lock.json"].includes(path))).sort();
          const digest = createHash("sha256");
          for (const path of sources) {
            try {
              const bytes = readFileSync(resolve(servingRoot, path));
              digest.update(`${path}\0${bytes.byteLength}\0`); digest.update(bytes);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
              digest.update(`${path}\0missing\0`);
            }
          }
          res.end(JSON.stringify({ root: servingRoot, commit: git(["rev-parse", "HEAD"]).trim(),
            dirtyPaths: [...new Set(dirtyPaths)].sort(), sourceHash: digest.digest("hex") }));
        } catch {
          res.statusCode = 503; res.end(JSON.stringify({ error: "Serving checkout identity unavailable." }));
        }
      });
    },
  };
}
