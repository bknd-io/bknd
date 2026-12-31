import { build, type DepsConfig, type UserConfig } from "tsdown";
import c from "picocolors";
import type { BuildArgs } from "../args";
import { tagged } from "../logger";
import { commonOptions, define, depsConfig, neverBundle } from "../shared";

const log = tagged("Adapter");

export type AdapterOverrides = Omit<Partial<UserConfig>, "deps" | "onSuccess"> & {
   /** `neverBundle` entries are appended to base externals; other `deps` keys override base. */
   deps?: Omit<DepsConfig, "neverBundle"> & {
      neverBundle?: Array<string | RegExp>;
   };
   /** Runs before the base built log; errors are logged and never replace the base hook. */
   onSuccess?: Exclude<UserConfig["onSuccess"], string | undefined>;
};

interface AdapterTarget {
   /** Adapter name: drives the default entry/outDir and the `[Adapter] <name> built` line. */
   name: string;
   /** Merged by `resolveAdapterConfig()` per `AdapterOverrides` rules. */
   overrides?: AdapterOverrides;
}

/** Drops keys with an explicit `undefined` value so they cannot clobber base defaults. */
function withoutUndefined<T extends object>(obj: T): T {
   return Object.fromEntries(
      Object.entries(obj).filter(([, value]) => value !== undefined),
   ) as T;
}

/** Adapter table (data). Empty name = the base adapter. */
const ADAPTERS: AdapterTarget[] = [
   // base adapter handles
   {
      name: "",
      overrides: {
         target: "esnext",
         platform: "neutral",
         entry: ["src/adapter/index.ts"],
         outDir: "dist/adapter",
         // only way to keep @vite-ignore comments
         minify: false,
         dts: false,
      },
   },

   // specific adapters
   { name: "react-router" },
   {
      name: "browser",
      overrides: {
         deps: {
            neverBundle: [/^sqlocal\/?.*?/, "wouter"],
         },
      },
   },
   {
      name: "bun",
      overrides: {
         deps: {
            neverBundle: [/^bun:.*/],
         },
      },
   },
   { name: "astro" },
   { name: "aws" },
   {
      name: "cloudflare",
      overrides: {
         deps: {
            neverBundle: ["wrangler", "node:process", "miniflare"],
         },
      },
   },
   {
      name: "cloudflare/proxy",
      overrides: {
         target: "esnext",
         entry: ["src/adapter/cloudflare/proxy.ts"],
         outDir: "dist/adapter/cloudflare",
         devtools: false,
         deps: {
            neverBundle: [/bknd/, "wrangler", "node:process", "miniflare"],
         },
      },
   },

   { name: "vite", overrides: { platform: "node" } },
   { name: "nextjs", overrides: { platform: "node" } },
   { name: "tanstack-start", overrides: { platform: "node" } },
   { name: "solid-start", overrides: { platform: "node" } },
   { name: "sveltekit", overrides: { platform: "node" } },
   { name: "nuxt", overrides: { platform: "node" } },
   { name: "node", overrides: { platform: "node" } },

   {
      name: "sqlite/edge",
      overrides: {
         entry: ["src/adapter/sqlite/edge.ts"],
         outDir: "dist/adapter/sqlite",
         devtools: false,
      },
   },
   {
      name: "sqlite/node",
      overrides: {
         entry: ["src/adapter/sqlite/node.ts"],
         outDir: "dist/adapter/sqlite",
         platform: "node",
         devtools: false,
      },
   },
   {
      name: "sqlite/bun",
      overrides: {
         entry: ["src/adapter/sqlite/bun.ts"],
         outDir: "dist/adapter/sqlite",
         devtools: false,
         deps: {
            neverBundle: [/^bun:.*/],
         },
      },
   },
];

/**
 * Resolves one adapter config. Top-level keys override base defaults; `define` is merged
 * per key, `deps.neverBundle` is appended to base externals, other `deps` keys override
 * base, and a function `onSuccess` runs (with errors caught) before the base built log.
 */
export function resolveAdapterConfig(
   args: BuildArgs,
   adapter: string,
   overrides: AdapterOverrides = {},
): UserConfig {
   const label = adapter || "<base>";
   const {
      deps: depsOverride,
      define: defineOverride,
      onSuccess: overrideOnSuccess,
      ...rest
   } = overrides;
   const { neverBundle: extraNeverBundle, ...rawOtherDeps } = depsOverride ?? {};
   const otherDeps = withoutUndefined(rawOtherDeps);

   if (extraNeverBundle !== undefined && !Array.isArray(extraNeverBundle)) {
      throw new Error(
         `[Adapter] ${label} overrides.deps.neverBundle must be an array of extra externals`,
      );
   }
   if (overrideOnSuccess !== undefined && typeof overrideOnSuccess !== "function") {
      throw new Error(`[Adapter] ${label} overrides.onSuccess must be a function`);
   }

   return {
      ...commonOptions(args),
      entry: [`src/adapter/${adapter}/index.ts`],
      format: "esm",
      platform: "neutral",
      outDir: `dist/adapter/${adapter}`,
      devtools: args.dev,
      nodeProtocol: true,
      ...rest,
      define: {
         ...define,
         ...withoutUndefined(defineOverride ?? {}),
      },
      deps: {
         ...depsConfig([
            /^cloudflare*/,
            /^@?hono.*?/,
            /^(bknd|react|next|node).*?/,
            /.*\.(html)$/,
            ...neverBundle,
            ...(extraNeverBundle ?? []),
         ]),
         ...otherDeps,
      },
      onSuccess: (config, signal) => {
         return Promise.resolve()
            .then(() => overrideOnSuccess?.(config, signal))
            .catch((error) => {
               try {
                  log.warn(adapter || "base", c.red("onSuccess failed"), error);
               } catch {
                  // Never reject into tsdown's unawaited onSuccess path.
               }
            })
            .then(() => {
               log.log(adapter || "base", c.green("built"));
            })
            .catch(() => {
               // Swallow even logging failures so tsdown never sees a rejection.
            });
      },
   };
}

export function resolveAdapterConfigs(args: BuildArgs): UserConfig[] {
   return ADAPTERS.map(({ name, overrides }) =>
      resolveAdapterConfig(args, name, overrides),
   );
}

/**
 * Building adapters
 */
export async function buildAdapters(args: BuildArgs) {
   await Promise.all(resolveAdapterConfigs(args).map((config) => build(config)));
}
