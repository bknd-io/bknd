import { isBun, isNode } from "bknd/utils";
import type { Connection } from "data/connection";

export async function sqlite(config: { url: string }): Promise<Connection> {
   if (isBun()) {
      const { sqlite } = await import("./bun");
      return sqlite(config);
   }
   if (isNode()) {
      const { sqlite } = await import("./node");
      return sqlite(config);
   }
   const { sqlite } = await import("./edge");
   return sqlite(config);
}
