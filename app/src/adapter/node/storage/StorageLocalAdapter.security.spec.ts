import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StorageLocalAdapter } from "./StorageLocalAdapter";

describe("StorageLocalAdapter security", () => {
   let base: string;
   let root: string;
   let outside: string;
   let adapter: StorageLocalAdapter;

   beforeEach(async () => {
      base = await mkdtemp(join(tmpdir(), "bknd-storage-sec-"));
      root = join(base, "root");
      outside = join(base, "outside");
      await mkdir(root);
      await mkdir(outside);
      adapter = new StorageLocalAdapter({ path: root });
   });

   afterEach(async () => {
      await rm(base, { recursive: true, force: true });
   });

   test("rejects escaping symlinks and skips them in listObjects", async () => {
      await writeFile(join(outside, "secret.txt"), "secret");
      await writeFile(join(root, "ok.txt"), "ok");
      await symlink(join(outside, "secret.txt"), join(root, "escape.txt"));

      const res = await adapter.getObject("escape.txt", new Headers());
      expect(res.status).toBe(404);
      expect(await adapter.objectExists("escape.txt")).toBe(false);
      await expect(adapter.getObjectMeta("escape.txt")).rejects.toThrow();

      const list = await adapter.listObjects();
      expect(list.map((l) => l.key)).toEqual(["ok.txt"]);
   });

   test("rejects dangling symlink writes", async () => {
      const target = join(outside, "created.txt");
      await symlink(target, join(root, "dangling.txt"));

      await expect(
         adapter.putObject("dangling.txt", new File(["PWNED"], "dangling.txt")),
      ).rejects.toThrow(/traversal|symlink/i);
      await expect(lstat(target)).rejects.toMatchObject({ code: "ENOENT" });
   });

   test("deleteObject removes internal symlink, not its target", async () => {
      await writeFile(join(root, "normal.txt"), "normal");
      await symlink(join(root, "normal.txt"), join(root, "link.txt"));

      await adapter.deleteObject("link.txt");

      await expect(lstat(join(root, "link.txt"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(join(root, "normal.txt"), "utf8")).toBe("normal");
   });

   test("missing nested directory reports ENOENT rather than path traversal", async () => {
      await expect(
         adapter.putObject("newdir/file.txt", new File(["x"], "file.txt")),
      ).rejects.toMatchObject({ code: "ENOENT" });
   });
});
