import { resolve } from "node:path";
import type { UserConfig } from "tsdown";
import pkg from "../package.json" with { type: "json" };
import type { BuildArgs } from "./args";

/** Absolute path of the `app` package root (this file lives in `app/build`). */
export const APP_DIR = resolve(import.meta.dir, "..");

/** Shared across every target, mirrors the previous single-script build. */
export const define = {
   __isDev: "0",
   __version: JSON.stringify(pkg.version),
};

const dependencies = Object.keys(pkg.dependencies);

/** collection of always-neverBundle packages */
export const neverBundle = [
   ...dependencies,
   "bun:test",
   "node:test",
   "node:assert/strict",
   "@libsql/client",
   "bknd",
   /^bknd\/.*/,
   "jsonv-ts",
   /^jsonv-ts\/.*/,
] as const;

type Deps = NonNullable<UserConfig["deps"]>;

/**
 * `deps` block of every target: the target's own external list plus
 * `resolveDepSubpath`, whose default flipped from `true` to `false` in tsdown 0.23.
 */
export function depsConfig(neverBundleList: Deps["neverBundle"]): Deps {
   return {
      neverBundle: neverBundleList,
      resolveDepSubpath: true,
   };
}

/** Options every target shares. */
export function commonOptions(args: BuildArgs): UserConfig {
   return {
      minify: args.minify,
      sourcemap: args.sourcemap,
      // don't use tsdown's watch, build/watch.ts handles rebuilds
      watch: false,
      // cleaning is handled manually (--clean) to preserve dist/static
      clean: false,
      dts: false,
      // silence tsdown's info/warn output per build (the global console is left untouched);
      // errors stay visible, matching the previous global console.log/warn stub
      logLevel: "error",
   };
}

/** Context handed to every target builder. */
export interface BuildContext {
   args: BuildArgs;
   /** Schedules a debounced types rebuild. No-op unless `--watch --types`. */
   delayTypes: (delayTime?: number) => void;
}

/**
 * Prefixes a UI bundle with `"use client";` and rewrites the external `ui/client`
 * specifier to the published `bknd/client` one.
 */
export async function rewriteClient(path: string) {
   const bundle = await Bun.file(path).text();
   await Bun.write(path, '"use client";\n' + bundle.replaceAll("ui/client", "bknd/client"));
}
