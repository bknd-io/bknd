import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { logger } from "./logger";
import { APP_DIR } from "./shared";

/** Removes everything in `dist` except `dist/static` (cross-platform). */
export function cleanDist() {
   logger.info("Cleaning dist (w/o static)");

   const distPath = join(APP_DIR, "dist");
   try {
      const entries = readdirSync(distPath);
      for (const entry of entries) {
         if (entry === "static") continue;
         const entryPath = join(distPath, entry);
         rmSync(entryPath, { recursive: true, force: true });
      }
   } catch {
      // dist may not exist yet, ignore
   }
}
