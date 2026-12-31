import { build } from "tsdown";
import c from "picocolors";
import type { BuildArgs } from "../args";
import { tagged } from "../logger";
import { commonOptions, define, depsConfig, neverBundle } from "../shared";

const log = tagged("API");

/**
 * Building backend and general API
 */
export async function buildApi(args: BuildArgs) {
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
         log.log(c.green("built"));
      },
   });
}
