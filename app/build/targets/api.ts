import { build } from "tsdown";
import c from "picocolors";
import { tagged } from "../logger";
import {
   type BuildContext,
   commonOptions,
   define,
   depsConfig,
   neverBundle,
} from "../shared";

const log = tagged("API");

/**
 * Building backend and general API
 */
export async function buildApi({ args, delayTypes }: BuildContext) {
   await build({
      ...commonOptions(args),
      define,
      entry: [
         "src/index.ts",
         "src/core/utils/index.ts",
         "src/plugins/index.ts",
         "src/modes/index.ts",
      ],
      unbundle: false,
      outDir: "dist",
      deps: depsConfig([...neverBundle]),

      target: "esnext",
      platform: "browser",
      nodeProtocol: true,
      format: "esm",

      loader: {
         ".svg": "dataurl",
      },
      onSuccess: async () => {
         delayTypes();
         log.log(c.green("built"));
      },
   });
}
