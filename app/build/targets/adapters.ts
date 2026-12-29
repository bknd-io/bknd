import { build, type UserConfig } from "tsdown";
import c from "picocolors";
import { tagged } from "../logger";
import { type BuildContext, commonOptions, define, depsConfig, neverBundle } from "../shared";

const log = tagged("Adapter");

interface AdapterTarget {
   /** Adapter name: drives the default entry/outDir and the `[Adapter] <name> built` line. */
   name: string;
   /** Merged by `baseConfig()`: spread first, then `define` is merged and `deps` recomputed. */
   overrides?: Partial<UserConfig>;
   /** Spread over the resolved base config, so it wins over everything. */
   post?: Partial<UserConfig>;
}

/** Adapter table (data). Empty name = the base adapter. */
const ADAPTERS: AdapterTarget[] = [
   // base adapter handles
   {
      name: "",
      post: {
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

   { name: "vite", post: { platform: "node" } },
   { name: "nextjs", post: { platform: "node" } },
   { name: "tanstack-start", post: { platform: "node" } },
   { name: "solid-start", post: { platform: "node" } },
   { name: "sveltekit", post: { platform: "node" } },
   { name: "nuxt", post: { platform: "node" } },
   { name: "node", post: { platform: "node" } },

   {
      name: "sqlite/edge",
      post: {
         entry: ["src/adapter/sqlite/edge.ts"],
         outDir: "dist/adapter/sqlite",
         devtools: false,
      },
   },
   {
      name: "sqlite/node",
      post: {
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
 * Building adapters
 */
function baseConfig(
   { args, delayTypes }: BuildContext,
   adapter: string,
   overrides: Partial<UserConfig> = {},
): UserConfig {
   return {
      ...commonOptions(args),
      entry: [`src/adapter/${adapter}/index.ts`],
      format: "esm",
      platform: "neutral",
      outDir: `dist/adapter/${adapter}`,
      devtools: args.dev,
      nodeProtocol: true,
      onSuccess: async () => {
         delayTypes();
         log.log(adapter || "base", c.green("built"));
      },
      ...overrides,
      define: {
         ...define,
         ...overrides.define,
      },
      deps: depsConfig([
         /^cloudflare*/,
         /^@?hono.*?/,
         /^(bknd|react|next|node).*?/,
         /.*\.(html)$/,
         ...neverBundle,
         ...(Array.isArray(overrides.deps?.neverBundle) ? overrides.deps.neverBundle : []),
      ]),
   };
}

export async function buildAdapters(ctx: BuildContext) {
   await Promise.all(
      ADAPTERS.map(({ name, overrides, post }) =>
         build({
            ...baseConfig(ctx, name, overrides),
            ...post,
         }),
      ),
   );
}
