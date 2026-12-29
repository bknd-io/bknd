import { parseArgs } from "./build/args";
import { cleanDist } from "./build/clean";
import type { BuildContext } from "./build/shared";
import { buildAdapters } from "./build/targets/adapters";
import { buildApi } from "./build/targets/api";
import { buildUiElements } from "./build/targets/elements";
import { buildUi } from "./build/targets/ui";
import { createTypesRunner } from "./build/types";
import { startWatcher } from "./build/watch";

const args = parseArgs();

if (args.clean) {
   cleanDist();
}

const types = createTypesRunner(args);
const ctx: BuildContext = { args, delayTypes: types.delay };

const buildPipeline = [
   () => buildApi(ctx),
   () => buildUi(ctx),
   () => buildUiElements(ctx),
   () => buildAdapters(ctx),
];

// Run type generation in parallel, since it can be slow and doesn't block the main build
if (args.types) {
   buildPipeline.push(() => types.run());
}

async function buildAll() {
   await Promise.all(buildPipeline.map((fn) => fn()));
}

// initial build
await buildAll();

// custom watcher since tsdown's watch was broken in v0.21.7
if (args.watch) {
   await startWatcher(buildAll);
}
