import { watch as fsWatch } from "node:fs";
import { join } from "node:path";
import c from "picocolors";
import { tagged } from "./logger";
import { APP_DIR } from "./shared";

const DEBOUNCE_MS = 100;

/**
 * Hand-rolled watcher (tsdown's own watch was broken in v0.21.7): 100ms debounce on
 * `src/`, `.ts` / `.tsx` / `.css` only, with a rebuild guard.
 */
export function startWatcher(buildAll: () => Promise<void>): Promise<never> {
   const log = tagged("Watch");
   log.log("watching for changes in src/...");

   let debounceTimer: ReturnType<typeof setTimeout> | null = null;
   let isBuilding = false;

   const rebuild = async () => {
      if (isBuilding) return;
      isBuilding = true;
      log.log("rebuilding...");
      try {
         await buildAll();
         log.log(c.green("done"));
      } catch (e) {
         log.warn(c.red("build failed"), e);
      }
      isBuilding = false;
   };

   const debouncedRebuild = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(rebuild, DEBOUNCE_MS);
   };

   // watch src directory recursively
   fsWatch(join(APP_DIR, "src"), { recursive: true }, (event, filename) => {
      if (!filename) return;
      // ignore non-source files
      if (!filename.endsWith(".ts") && !filename.endsWith(".tsx") && !filename.endsWith(".css"))
         return;
      log.log(c.dim(`${event}: ${filename}`));
      debouncedRebuild();
   });

   // keep process alive
   return new Promise<never>(() => {});
}
