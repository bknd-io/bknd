import { build, type UserConfig } from "tsdown";
import c from "picocolors";
import { tagged } from "../logger";
import {
   type BuildContext,
   commonOptions,
   define,
   depsConfig,
   neverBundle,
   rewriteClient,
} from "../shared";

const log = tagged("UI");

/**
 * Building UI for direct imports
 */
export async function buildUi({ args, delayTypes }: BuildContext) {
   const base: UserConfig = {
      ...commonOptions(args),
      define,
      css: {
         transformer: "postcss",
         postcss: "postcss.config.js",
         minify: true,
         splitting: false,
      },
      deps: depsConfig([
         ...neverBundle,
         "react",
         "react-dom",
         "react/jsx-runtime",
         "react/jsx-dev-runtime",
         "use-sync-external-store",
         /codemirror/,
         "@xyflow/react",
         "@mantine/core",
      ]),
      devtools: args.dev,
      platform: "browser",
      format: "esm",
      unbundle: false,
      treeshake: true,
      loader: {
         ".svg": "dataurl",
      },
   };

   await Promise.all([
      build({
         ...base,
         entry: ["src/ui/index.ts", "src/ui/main.css", "src/ui/styles.css"],
         outDir: "dist/ui",
         onSuccess: async () => {
            await rewriteClient("./dist/ui/index.js");
            delayTypes();
            log.log(c.green("built"));
         },
      }),

      build({
         ...base,
         entry: ["src/ui/client/index.ts"],
         outDir: "dist/ui/client",
         onSuccess: async () => {
            await rewriteClient("./dist/ui/client/index.js");
            delayTypes();
            log.log("Client", c.green("built"));
         },
      }),
   ]);
}
