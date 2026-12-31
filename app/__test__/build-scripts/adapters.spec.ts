import { afterEach, describe, expect, it, jest, spyOn } from "bun:test";
import type { ResolvedConfig, UserConfig } from "tsdown";
import { parseArgs } from "../../build/args";
import { define, neverBundle } from "../../build/shared";
import {
   type AdapterOverrides,
   resolveAdapterConfig,
   resolveAdapterConfigs,
} from "../../build/targets/adapters";

const args = parseArgs([]);

const GOLDEN: Array<{
   entry: string[];
   outDir: string;
   platform: UserConfig["platform"];
   target?: string;
}> = [
   {
      entry: ["src/adapter/index.ts"],
      outDir: "dist/adapter",
      platform: "neutral",
      target: "esnext",
   },
   {
      entry: ["src/adapter/react-router/index.ts"],
      outDir: "dist/adapter/react-router",
      platform: "neutral",
   },
   {
      entry: ["src/adapter/browser/index.ts"],
      outDir: "dist/adapter/browser",
      platform: "neutral",
   },
   {
      entry: ["src/adapter/bun/index.ts"],
      outDir: "dist/adapter/bun",
      platform: "neutral",
   },
   {
      entry: ["src/adapter/astro/index.ts"],
      outDir: "dist/adapter/astro",
      platform: "neutral",
   },
   {
      entry: ["src/adapter/aws/index.ts"],
      outDir: "dist/adapter/aws",
      platform: "neutral",
   },
   {
      entry: ["src/adapter/cloudflare/index.ts"],
      outDir: "dist/adapter/cloudflare",
      platform: "neutral",
   },
   {
      entry: ["src/adapter/cloudflare/proxy.ts"],
      outDir: "dist/adapter/cloudflare",
      platform: "neutral",
      target: "esnext",
   },
   { entry: ["src/adapter/vite/index.ts"], outDir: "dist/adapter/vite", platform: "node" },
   { entry: ["src/adapter/nextjs/index.ts"], outDir: "dist/adapter/nextjs", platform: "node" },
   {
      entry: ["src/adapter/tanstack-start/index.ts"],
      outDir: "dist/adapter/tanstack-start",
      platform: "node",
   },
   {
      entry: ["src/adapter/solid-start/index.ts"],
      outDir: "dist/adapter/solid-start",
      platform: "node",
   },
   {
      entry: ["src/adapter/sveltekit/index.ts"],
      outDir: "dist/adapter/sveltekit",
      platform: "node",
   },
   { entry: ["src/adapter/nuxt/index.ts"], outDir: "dist/adapter/nuxt", platform: "node" },
   { entry: ["src/adapter/node/index.ts"], outDir: "dist/adapter/node", platform: "node" },
   {
      entry: ["src/adapter/sqlite/edge.ts"],
      outDir: "dist/adapter/sqlite",
      platform: "neutral",
   },
   {
      entry: ["src/adapter/sqlite/node.ts"],
      outDir: "dist/adapter/sqlite",
      platform: "node",
   },
   {
      entry: ["src/adapter/sqlite/bun.ts"],
      outDir: "dist/adapter/sqlite",
      platform: "neutral",
   },
];

function neverBundleList(config: UserConfig): Array<string | RegExp> {
   const list = config.deps?.neverBundle;
   if (!Array.isArray(list)) throw new Error("expected neverBundle array");
   return list as Array<string | RegExp>;
}

function expectHasNeverBundle(list: Array<string | RegExp>, expected: string | RegExp) {
   if (typeof expected === "string") {
      expect(list).toContain(expected);
   } else {
      expect(list.some((item) => item instanceof RegExp && item.source === expected.source)).toBe(
         true,
      );
   }
}

async function runOnSuccess(
   config: UserConfig,
   signal: AbortSignal = new AbortController().signal,
   resolved: ResolvedConfig = {} as ResolvedConfig,
): Promise<void> {
   const hook = config.onSuccess;
   if (typeof hook !== "function") throw new Error("expected function onSuccess");
   await hook(resolved, signal);
}

afterEach(() => {
   jest.restoreAllMocks();
});

describe("resolveAdapterConfigs (adapter table parity)", () => {
   it("resolves all 18 adapters with identical entries, outDirs and core defaults", () => {
      const configs = resolveAdapterConfigs(args);

      expect(GOLDEN).toHaveLength(18);
      expect(configs).toHaveLength(18);

      configs.forEach((config, index) => {
         const expected = GOLDEN[index]!;
         expect(config.entry).toEqual(expected.entry);
         expect(config.outDir).toBe(expected.outDir);
         expect(config.platform).toBe(expected.platform);
         expect(config.target).toBe(expected.target);
         expect(config.minify).toBe(false);
         expect(config.devtools).toBe(false);
         expect(config.dts).toBe(false);
         expect(config.watch).toBe(false);
         expect(config.format).toBe("esm");
         expect(config.define).toEqual(define);
         expect(config.deps?.resolveDepSubpath).toBe(true);

         const list = neverBundleList(config);
         expect(list.length).toBeGreaterThan(neverBundle.length);
         for (const baseDep of ["hono", "bknd", "jsonv-ts", "bun:test", "node:test"]) {
            expect(list).toContain(baseDep);
         }
         expectHasNeverBundle(list, /^bknd\/.*/);
      });
   });

   it("keeps folded table externals for specific adapters", () => {
      const configs = resolveAdapterConfigs(args);
      const byEntry = (entry: string) => configs.find((config) => config.entry?.[0] === entry)!;

      const browser = neverBundleList(byEntry("src/adapter/browser/index.ts"));
      expectHasNeverBundle(browser, /^sqlocal\/?.*?/);
      expect(browser).toContain("wouter");

      const bun = neverBundleList(byEntry("src/adapter/bun/index.ts"));
      expectHasNeverBundle(bun, /^bun:.*/);

      const cloudflare = neverBundleList(byEntry("src/adapter/cloudflare/index.ts"));
      for (const dep of ["wrangler", "node:process", "miniflare"]) {
         expect(cloudflare).toContain(dep);
      }

      const cloudflareProxy = neverBundleList(byEntry("src/adapter/cloudflare/proxy.ts"));
      for (const dep of ["wrangler", "node:process", "miniflare", "bknd"]) {
         expect(cloudflareProxy).toContain(dep);
      }

      const sqliteBun = neverBundleList(byEntry("src/adapter/sqlite/bun.ts"));
      expectHasNeverBundle(sqliteBun, /^bun:.*/);
   });
});

describe("resolveAdapterConfig overrides", () => {
   it("appends neverBundle extras without mutating shared or caller arrays", () => {
      const extra = ["adapter-extra"];
      const sharedLength = neverBundle.length;
      const first = resolveAdapterConfig(args, "bun", {
         deps: { neverBundle: extra },
      });
      const second = resolveAdapterConfig(args, "bun", {
         deps: { neverBundle: extra },
      });

      const firstList = neverBundleList(first);
      const secondList = neverBundleList(second);
      expect(firstList).not.toBe(secondList);
      expect(firstList).not.toBe(extra);
      expect(firstList).toContain("adapter-extra");
      expectHasNeverBundle(firstList, /^bknd\/.*/);
      expect(firstList).toContain("bknd");

      firstList.push("mutated-only-here");
      expect(secondList).not.toContain("mutated-only-here");
      expect(extra).toEqual(["adapter-extra"]);
      expect(neverBundle.length).toBe(sharedLength);
   });

   it("keeps all other deps keys and explicit resolveDepSubpath: false", () => {
      const config = resolveAdapterConfig(args, "browser", {
         deps: {
            neverBundle: ["extra-dep"],
            alwaysBundle: ["bundled-dep"],
            onlyBundle: false,
            onlyImport: ["allowed-dep"],
            resolveDepSubpath: false,
            dts: { neverBundle: ["dts-only"] },
         },
      });

      expect(config.deps?.neverBundle).toContain("extra-dep");
      expect(config.deps?.neverBundle).toContain("hono");
      expect(config.deps?.alwaysBundle).toEqual(["bundled-dep"]);
      expect(config.deps?.onlyBundle).toBe(false);
      expect(config.deps?.onlyImport).toEqual(["allowed-dep"]);
      expect(config.deps?.resolveDepSubpath).toBe(false);
      expect(config.deps?.dts).toEqual({ neverBundle: ["dts-only"] });
   });

   it("ignores explicit undefined define/deps keys while keeping false and other values", () => {
      const config = resolveAdapterConfig(args, "browser", {
         define: { __version: undefined, __isDev: "1" } as unknown as NonNullable<
            UserConfig["define"]
         >,
         deps: { resolveDepSubpath: undefined, alwaysBundle: ["keep-dep"] },
      });

      expect(config.deps?.resolveDepSubpath).toBe(true);
      expect(config.deps?.alwaysBundle).toEqual(["keep-dep"]);
      expect(config.define?.__version).toBe(define.__version);
      expect(config.define?.__isDev).toBe("1");

      const explicitFalse = resolveAdapterConfig(args, "browser", {
         deps: { resolveDepSubpath: false },
      });
      expect(explicitFalse.deps?.resolveDepSubpath).toBe(false);
   });

   it("merges define per key and applies plain overrides in a single channel", () => {
      const config = resolveAdapterConfig(args, "vite", {
         entry: ["src/custom.ts"],
         outDir: "dist/custom",
         platform: "browser",
         minify: true,
         target: "es2022",
         define: { __isDev: "1", __custom: "true" },
      });

      expect(config.entry).toEqual(["src/custom.ts"]);
      expect(config.outDir).toBe("dist/custom");
      expect(config.platform).toBe("browser");
      expect(config.minify).toBe(true);
      expect(config.target).toBe("es2022");
      expect(config.define).toEqual({
         ...define,
         __isDev: "1",
         __custom: "true",
      });
      expect(config.deps?.resolveDepSubpath).toBe(true);
      expect(config.watch).toBe(false);
      expect(config.clean).toBe(false);
   });

   it("throws descriptive errors for non-array neverBundle and non-function onSuccess", () => {
      expect(() =>
         resolveAdapterConfig(args, "browser", {
            deps: { neverBundle: "not-an-array" } as unknown as AdapterOverrides["deps"],
         }),
      ).toThrow(/\[Adapter\] browser .*neverBundle/);

      expect(() =>
         resolveAdapterConfig(args, "", {
            deps: { neverBundle: true } as unknown as AdapterOverrides["deps"],
         }),
      ).toThrow(/\[Adapter\] <base> .*neverBundle/);

      expect(() =>
         resolveAdapterConfig(args, "bun", {
            onSuccess: "echo built",
         } as unknown as AdapterOverrides),
      ).toThrow(/\[Adapter\] bun overrides\.onSuccess must be a function/);
   });
});

describe("adapter onSuccess composition", () => {
   it("forwards (config, signal), runs override before base built log", async () => {
      const events: string[] = [];
      const logSpy = spyOn(console, "log").mockImplementation(() => {
         events.push("log");
      });
      const signal = new AbortController().signal;
      const resolved = { marker: true } as unknown as ResolvedConfig;
      let received: unknown[] = [];

      const config = resolveAdapterConfig(args, "browser", {
         onSuccess: (hookConfig, hookSignal) => {
            events.push("override");
            received = [hookConfig, hookSignal];
         },
      });

      await expect(runOnSuccess(config, signal, resolved)).resolves.toBeUndefined();
      expect(received).toEqual([resolved, signal]);
      expect(events).toEqual(["override", "log"]);
      expect(logSpy).toHaveBeenCalledTimes(1);
      const logArgs = logSpy.mock.calls[0]!;
      expect(logArgs).toContain("browser");
      expect(logArgs.some((arg) => String(arg).includes("built"))).toBe(true);
   });

   it("keeps base log and composition when no override hook is set", async () => {
      const logSpy = spyOn(console, "log").mockImplementation(() => {});
      const config = resolveAdapterConfig(args, "");

      await expect(runOnSuccess(config)).resolves.toBeUndefined();
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(logSpy.mock.calls[0]).toContain("base");
   });

   it("catches override rejection, warns, still logs built and resolves", async () => {
      const events: string[] = [];
      const warnSpy = spyOn(console, "warn").mockImplementation(() => {
         events.push("warn");
      });
      const logSpy = spyOn(console, "log").mockImplementation(() => {
         events.push("log");
      });

      const config = resolveAdapterConfig(args, "cloudflare", {
         onSuccess: async () => {
            events.push("override");
            throw new Error("override boom");
         },
      });

      await expect(runOnSuccess(config)).resolves.toBeUndefined();
      expect(events).toEqual(["override", "warn", "log"]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledTimes(1);
   });

   it("catches synchronous override throws and still logs built", async () => {
      const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
      const logSpy = spyOn(console, "log").mockImplementation(() => {});
      const config = resolveAdapterConfig(args, "bun", {
         onSuccess: () => {
            throw new Error("sync boom");
         },
      });

      await expect(runOnSuccess(config)).resolves.toBeUndefined();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(logSpy.mock.calls[0]).toContain("bun");
   });

   it("never rejects into an unawaited tsdown-style caller on override rejection", async () => {
      const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
      const logSpy = spyOn(console, "log").mockImplementation(() => {});
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
         unhandled.push(reason);
      };
      process.on("unhandledRejection", onUnhandled);

      try {
         const config = resolveAdapterConfig(args, "bun", {
            onSuccess: () => Promise.reject(new Error("async override failure")),
         });
         const hook = config.onSuccess;
         if (typeof hook !== "function") throw new Error("expected function onSuccess");

         // Simulate tsdown's executeOnSuccess: call without awaiting.
         const returned = hook({} as ResolvedConfig, new AbortController().signal);
         await new Promise((resolve) => setTimeout(resolve, 25));
         await expect(returned).resolves.toBeUndefined();

         expect(unhandled).toEqual([]);
         expect(warnSpy).toHaveBeenCalledTimes(1);
         expect(logSpy).toHaveBeenCalledTimes(1);
         expect(logSpy.mock.calls[0]).toContain("bun");
      } finally {
         process.off("unhandledRejection", onUnhandled);
      }
   });

   it("still resolves and logs built if warn/log themselves throw", async () => {
      const warnSpy = spyOn(console, "warn").mockImplementation(() => {
         throw new Error("warn failed");
      });
      const logSpy = spyOn(console, "log").mockImplementation(() => {
         throw new Error("log failed");
      });
      const config = resolveAdapterConfig(args, "bun", {
         onSuccess: () => {
            throw new Error("override failed");
         },
      });

      await expect(runOnSuccess(config)).resolves.toBeUndefined();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledTimes(1);
   });
});
