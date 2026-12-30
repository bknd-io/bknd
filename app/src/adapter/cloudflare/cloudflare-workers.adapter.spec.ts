import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { fileURLToPath } from "node:url";
import { makeConfig, type CloudflareContext } from "./config";
import { disableConsoleLog, enableConsoleLog } from "core/utils";
import { adapterTestSuite } from "adapter/adapter-test-suite";
import { bunTestRunner } from "adapter/bun/test";
import { type CloudflareBkndConfig, createApp } from "./cloudflare-workers.adapter";

beforeAll(disableConsoleLog);
afterAll(enableConsoleLog);

describe("cf adapter", () => {
   it("keeps the JSON import attribute for the admin UI manifest when bundled", async () => {
      const result = await Bun.build({
         entrypoints: [fileURLToPath(new URL("./cloudflare-workers.adapter.ts", import.meta.url))],
         target: "node",
         format: "esm",
         external: ["bknd", "bknd/*", "hono", "hono/*", "node:*"],
      });

      expect(result.success).toBe(true);
      const output = await result.outputs[0]!.text();
      const manifestImport = output
         .split("\n")
         .find((line) => line.includes("bknd/dist/manifest.json"));
      expect(manifestImport).toContain('with { type: "json" }');
   });

   const DB_URL = ":memory:";
   const $ctx = (env?: any, request?: Request, ctx?: ExecutionContext) => ({
      request: request ?? (null as any),
      env: env ?? { url: DB_URL },
      ctx: ctx ?? (null as any),
   });

   it("makes config", async () => {
      const staticConfig = await makeConfig(
         {
            connection: { url: DB_URL },
            config: { data: { basepath: DB_URL } },
         },
         $ctx({ DB_URL }),
      );
      expect(staticConfig.config).toEqual({ data: { basepath: DB_URL } });
      expect(staticConfig.connection).toBeDefined();

      const dynamicConfig = await makeConfig(
         {
            app: (env) => ({
               config: { data: { basepath: env.DB_URL } },
               connection: { url: env.DB_URL },
            }),
         },
         $ctx({ DB_URL }),
      );
      expect(dynamicConfig.config).toEqual({ data: { basepath: DB_URL } });
      expect(dynamicConfig.connection).toBeDefined();
   });

   adapterTestSuite<CloudflareBkndConfig, CloudflareContext<any>>(bunTestRunner, {
      makeApp: async (c, a) => {
         return await createApp(c, { env: a } as any);
      },
      makeHandler: (c, a) => {
         console.log("args", a);
         return async (request: any) => {
            const app = await createApp(
               // needs a fallback, otherwise tries to launch D1
               c ?? {
                  connection: { url: DB_URL },
               },
               a as any,
            );
            return app.fetch(request);
         };
      },
   });
});
