import { parseArgs } from "./build/args";
import { cleanDist } from "./build/clean";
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

const buildPipeline = [
   () => buildApi(args),
   () => buildUi(args),
   () => buildUiElements(args),
   () => buildAdapters(args),
];

// Run type generation once per pipeline pass in parallel with bundles, since it can be slow;
// target onSuccess hooks do not schedule types builds
if (args.types) {
   buildPipeline.push(() => types.run());
}

async function buildAll() {
   await Promise.all(buildPipeline.map((fn) => fn()));
}

// initial build
await buildAll();

// Custom watcher kept for 100ms debounce, cross-target single-rebuild guard and unified logs
if (args.watch) {
   await startWatcher(buildAll);
}
