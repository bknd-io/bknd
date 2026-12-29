import { resolve } from "node:path";
import { build } from "tsdown";
import c from "picocolors";
import { tagged } from "../logger";
import {
   APP_DIR,
   type BuildContext,
   commonOptions,
   define,
   depsConfig,
   rewriteClient,
} from "../shared";

const log = tagged("UI");

/**
 * Building UI Elements
 * - tailwind-merge is mocked, no exclude
 * - ui/client is external, and after built replaced with "bknd/client"
 */
export async function buildUiElements({ args, delayTypes }: BuildContext) {
   await build({
      ...commonOptions(args),
      define,
      entry: ["src/ui/elements/index.ts"],
      outDir: "dist/ui/elements",
      deps: depsConfig([
         "ui/client",
         "bknd",
         /^bknd\/.*/,
         "wouter",
         "react",
         "react-dom",
         "react/jsx-runtime",
         "react/jsx-dev-runtime",
         "use-sync-external-store",
      ]),
      platform: "browser",
      format: "esm",
      treeshake: true,
      loader: {
         ".svg": "dataurl",
      },
      alias: {
         // not important for elements, mock to reduce bundle
         "tailwind-merge": resolve(APP_DIR, "src/ui/elements/mocks/tailwind-merge.ts"),
      },

      onSuccess: async () => {
         await rewriteClient("./dist/ui/elements/index.js");
         delayTypes();
         log.log("Elements", c.green("built"));
      },
   });
}
