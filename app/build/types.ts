import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import c from "picocolors";
import { build } from "tsdown";
import type { BuildArgs } from "./args";
import { tagged } from "./logger";
import { APP_DIR } from "./shared";

const TSCONFIG_PATH = join(APP_DIR, "tsconfig.json");
const SRC_DIR = join(APP_DIR, "src");
const TYPES_OUT_DIR = join(APP_DIR, "dist/types");

/** String literals (kept) vs `//` and block comments (dropped). */
const RE_STRINGS_AND_COMMENTS =
   /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

/** String literals (kept) vs trailing commas (dropped) — legal in tsconfig, not in JSON. */
const RE_STRINGS_AND_TRAILING_COMMAS = /("(?:\\.|[^"\\])*")|,(\s*[}\]])/g;

/** Static import/export specifiers, after comments have been stripped. */
const RE_IMPORT_SPECIFIERS = [
   /(?:^|[\s;}])(?:import|export)\b[^"'`;]*?\bfrom\s*["']([^"']+)["']/g,
   /(?:^|[\s;}])import\s*["']([^"']+)["']/g,
   /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
   /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
];

function stripComments(code: string): string {
   return code.replace(RE_STRINGS_AND_COMMENTS, (_match, str?: string) => str ?? "");
}

function escapeRegExp(value: string): string {
   return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** `compilerOptions.paths` of `app/tsconfig.json` (tsconfig allows comments/trailing commas). */
function readTsconfigPaths(): Record<string, string[]> {
   const raw = readFileSync(TSCONFIG_PATH, "utf8");
   const json = raw
      .replace(RE_STRINGS_AND_COMMENTS, (_match, str?: string) => str ?? "")
      .replace(
         RE_STRINGS_AND_TRAILING_COMMAS,
         (match, str?: string, trailing?: string) => str ?? trailing ?? match,
      );
   const parsed = JSON.parse(json) as {
      compilerOptions?: { paths?: Record<string, string[]> };
   };

   return parsed.compilerOptions?.paths ?? {};
}

/** Top-level entries of `app/src`, without extension for files. */
function srcTopLevelNames(): string[] {
   return readdirSync(SRC_DIR).map((entry) =>
      statSync(join(SRC_DIR, entry)).isDirectory()
         ? entry
         : entry.replace(/\.(?:tsx?|mts|cts)$/, ""),
   );
}

/**
 * Specifiers that must stay bundled in the d.ts build.
 *
 * `deps.neverBundle: true` externalizes every npm-convention specifier *as written*, which
 * would also swallow this repo's tsconfig path aliases (~774 alias imports) and emit broken
 * declarations like `import { x } from "bknd/utils"`. `deps.alwaysBundle` is evaluated
 * before `neverBundle`, so listing the aliases here wins.
 *
 * Sources of aliases:
 * 1. every explicit `paths` key — exact string, or `/^prefix\//` for `prefix/*` keys;
 * 2. every top-level entry of `app/src` — exact name + `/^name\//`, because `paths` contains
 *    the catch-all `"*": ["./src/*"]`.
 *
 * `bknd/dist/*` is deliberately absent: it is not an alias but a published subpath (see
 * `exports` in package.json) that points at build output, so it stays external as written.
 */
function deriveAliases(): (string | RegExp)[] {
   const aliases = new Map<string, string | RegExp>();
   const add = (key: string, value: string | RegExp) => {
      if (!aliases.has(key)) aliases.set(key, value);
   };

   for (const key of Object.keys(readTsconfigPaths())) {
      // the catch-all is covered by the src top-level entries below
      if (key === "*") continue;
      if (key.endsWith("/*")) {
         const prefix = key.slice(0, -2);
         add(`re:${prefix}/`, new RegExp(`^${escapeRegExp(prefix)}/`));
      } else if (key.includes("*")) {
         throw new Error(
            `[Types] unsupported tsconfig paths pattern "${key}": ` +
               `only exact keys and trailing "/*" are supported`,
         );
      } else {
         add(`str:${key}`, key);
      }
   }

   for (const name of srcTopLevelNames()) {
      add(`str:${name}`, name);
      add(`re:${name}/`, new RegExp(`^${escapeRegExp(name)}/`));
   }

   return [...aliases.values()];
}

/**
 * Guard against the class of breakage `deps.neverBundle: true` can cause: an aliased
 * specifier (or a leaked `node_modules`) in the emitted declarations means consumers get
 * unresolvable imports. Throws instead of shipping silently broken types.
 *
 * Exported so the guard can be exercised against a fixture directory.
 */
export function assertNoAliasImports(outDir: string = TYPES_OUT_DIR): void {
   if (!existsSync(outDir)) {
      throw new Error(`[Types] ${outDir} does not exist: the d.ts build produced no output`);
   }

   const leaked = join(outDir, "node_modules");
   if (existsSync(leaked)) {
      throw new Error(`[Types] ${leaked} exists: node_modules leaked into the d.ts output`);
   }

   // first segments that identify an alias: `bknd`, every top-level `src` entry and every
   // explicit `paths` key (so a future key such as `foo/bar` is covered as well)
   const aliasFirstSegments = new Set<string>(["bknd", ...srcTopLevelNames()]);
   for (const key of Object.keys(readTsconfigPaths())) {
      const first = key.split("/")[0];
      if (first && first !== "*") aliasFirstSegments.add(first);
   }

   const offenders: string[] = [];

   const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
         const path = join(dir, entry);
         if (statSync(path).isDirectory()) {
            walk(path);
            continue;
         }
         if (!entry.endsWith(".d.mts")) continue;

         const code = stripComments(readFileSync(path, "utf8"));
         for (const re of RE_IMPORT_SPECIFIERS) {
            for (const match of code.matchAll(re)) {
               const spec = match[1];
               if (!spec || spec.startsWith(".") || spec.startsWith("/")) continue;
               // `bknd/dist/*` is a published subpath (build output), not an alias
               if (spec.startsWith("bknd/dist/")) continue;
               const first = spec.split("/")[0] ?? "";
               if (aliasFirstSegments.has(first)) {
                  offenders.push(`${relative(APP_DIR, path)}: ${spec}`);
               }
            }
         }
      }
   };
   walk(outDir);

   if (offenders.length) {
      throw new Error(
         `[Types] ${offenders.length} aliased import(s) leaked into the d.ts output:\n${offenders.join("\n")}`,
      );
   }
}

/** Builds `dist/types` (declarations only) and verifies the result. */
export async function buildTypes() {
   await build({
      // anchor every relative path (tsconfig, root, entry, outDir) to the app package, so the
      // build and the absolute-path guard below agree regardless of process.cwd()
      cwd: APP_DIR,
      tsconfig: "tsconfig.build.json",
      watch: false,
      clean: true,
      logLevel: "silent",
      unbundle: true,
      root: "src",
      outDir: "dist/types",
      entry: ["./src/**/*.ts", "./src/**/*.tsx"],
      format: "esm",
      dts: {
         dtsOnly: true,
         resolver: "oxc",
         tsc: {
            eager: true,
            incremental: true,
         },
      },
      deps: {
         // externalize node_modules as written, but never the repo's own aliases
         neverBundle: true,
         alwaysBundle: deriveAliases(),
         resolveDepSubpath: true,
      },
   });

   assertNoAliasImports();
}

/**
 * Types runner used by `build.ts`: guards against concurrent runs and schedules the
 * debounced rebuild the targets request from their `onSuccess` in watch mode.
 */
export function createTypesRunner(args: BuildArgs) {
   const log = tagged("Types");
   let running = false;
   let timeout: ReturnType<typeof setTimeout> | undefined;

   async function run() {
      if (running || !args.types) return;
      running = true;

      try {
         await buildTypes();
         log.log(c.green("built"));
      } finally {
         running = false;
      }
   }

   function delay(delayTime = 1000) {
      if (!args.watch || !args.types) return;
      if (timeout) {
         clearTimeout(timeout);
      }
      timeout = setTimeout(() => {
         void run().catch((error) => {
            log.warn(c.red("build failed"), error);
         });
      }, delayTime);
   }

   return { run, delay };
}

if (import.meta.main) {
   try {
      await buildTypes();
      console.log(c.cyan("[Types]"), c.green("built"));
   } catch (error) {
      console.error(c.cyan("[Types]"), c.red("build failed"), error);
      process.exitCode = 1;
   }
}
