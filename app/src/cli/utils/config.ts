import { readFile } from "node:fs/promises";

/**
 * Loads a config file from its absolute path.
 * JSON configs are read and parsed directly because ESM `import()` of `.json`
 * requires import attributes in Node (`with { type: "json" }`).
 */
export async function loadConfigFile<T = unknown>(configFilePath: string): Promise<T> {
   if (configFilePath.toLowerCase().endsWith(".json")) {
      const content = await readFile(configFilePath, "utf-8");
      return JSON.parse(content) as T;
   }
   return import(configFilePath).then((m) => m.default as T);
}
