import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfigFile } from "../../src/cli/utils/config";

const tmpDir = mkdtempSync(path.join(os.tmpdir(), "bknd-config-loader-"));

afterAll(() => {
   rmSync(tmpDir, { recursive: true, force: true });
});

describe("loadConfigFile", () => {
   test("loads .json config without ESM import attributes", async () => {
      const file = path.join(tmpDir, "bknd.config.json");
      writeFileSync(file, JSON.stringify({ connection: { url: ":memory:" } }));
      const config = await loadConfigFile<{ connection: { url: string } }>(file);
      expect(config).toEqual({ connection: { url: ":memory:" } });
   });

   test("handles uppercase .JSON extension", async () => {
      const file = path.join(tmpDir, "bknd.config.JSON");
      writeFileSync(file, JSON.stringify({ connection: { url: "file:test.db" } }));
      const config = await loadConfigFile<{ connection: { url: string } }>(file);
      expect(config.connection.url).toBe("file:test.db");
   });

   test("throws SyntaxError on invalid .json config", async () => {
      const file = path.join(tmpDir, "invalid.config.json");
      writeFileSync(file, "{ not valid json ");
      expect(loadConfigFile(file)).rejects.toThrow(SyntaxError);
   });

   test("loads ESM TypeScript config default export", async () => {
      const file = path.join(tmpDir, "esm.config.mts");
      writeFileSync(file, "export default { connection: { url: ':memory:' } };\n");
      const config = await loadConfigFile<{ connection: { url: string } }>(file);
      expect(config.connection.url).toBe(":memory:");
   });
});
