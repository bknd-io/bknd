import { constants } from "node:fs";
import { lstat, readFile, readdir, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, resolve, sep } from "node:path";
import type { FileBody, FileListObject, FileMeta, FileUploadPayload } from "bknd";
import { StorageAdapter, guessMimeType } from "bknd";
import { parse, s, isFile } from "bknd/utils";

export const localAdapterConfig = s.object(
   {
      path: s.string({ default: "./" }),
   },
   { title: "Local", description: "Local file system storage", additionalProperties: false },
);
export type LocalAdapterConfig = s.Static<typeof localAdapterConfig>;

export class StorageLocalAdapter extends StorageAdapter {
   private config: LocalAdapterConfig;
   private rootPath: string;
   private _rootRealpath?: string;

   constructor(config: Partial<LocalAdapterConfig> = {}) {
      super();
      this.config = parse(localAdapterConfig, config);
      this.rootPath = resolve(this.config.path);
   }

   private async getRootRealpath(): Promise<string> {
      if (this._rootRealpath) return this._rootRealpath;
      try {
         this._rootRealpath = await realpath(this.rootPath);
      } catch {
         // Do not cache a lexical fallback: the directory may be created
         // (or replaced by a symlink) later, so retry on the next call.
         return this.rootPath;
      }
      return this._rootRealpath;
   }

   private isWithinRoot(root: string, target: string): boolean {
      const prefix = root.endsWith(sep) ? root : root + sep;
      return target === root || target.startsWith(prefix);
   }

   private async getParentRealpath(root: string, resolved: string, key: string): Promise<string> {
      let parentReal: string;
      try {
         parentReal = await realpath(dirname(resolved));
      } catch (e: any) {
         // Preserve genuine ENOENT (missing directory) instead of masking it as traversal
         if (e?.code === "ENOENT") throw e;
         throw new Error(`Path traversal detected: ${key}`);
      }

      if (!this.isWithinRoot(root, parentReal)) {
         throw new Error(`Path traversal detected: ${key}`);
      }

      return parentReal;
   }

   private async resolveKey(key: string): Promise<string> {
      const root = await this.getRootRealpath();
      const resolved = resolve(root, key);

      // Lexical containment check (catches `..` traversal before symlink resolution)
      if (!this.isWithinRoot(root, resolved)) {
         throw new Error(`Path traversal detected: ${key}`);
      }

      // Inspect the final path without following symlinks
      let lst;
      try {
         lst = await lstat(resolved);
      } catch (e: any) {
         if (e?.code !== "ENOENT") throw e;
      }

      if (lst) {
         let resolvedReal: string;
         try {
            resolvedReal = await realpath(resolved);
         } catch {
            // Dangling symlink or otherwise unresolvable existing entry
            throw new Error(`Path traversal detected via symlink: ${key}`);
         }

         if (!this.isWithinRoot(root, resolvedReal)) {
            throw new Error(`Path traversal detected via symlink: ${key}`);
         }

         return resolvedReal;
      }

      // Path does not exist yet (new file upload). Verify the real parent is
      // inside the root and return the canonical parent + basename.
      const parentReal = await this.getParentRealpath(root, resolved, key);
      return resolve(parentReal, basename(resolved));
   }

   private async resolveKeyForDelete(key: string): Promise<string> {
      const root = await this.getRootRealpath();
      const resolved = resolve(root, key);

      if (!this.isWithinRoot(root, resolved)) {
         throw new Error(`Path traversal detected: ${key}`);
      }

      const parentReal = await this.getParentRealpath(root, resolved, key);
      // Return the lexical entry under the canonical parent so unlink removes
      // the symlink itself rather than the target it points to.
      return resolve(parentReal, basename(resolved));
   }

   getSchema() {
      return localAdapterConfig;
   }

   getName(): string {
      return "local";
   }

   async listObjects(prefix?: string): Promise<FileListObject[]> {
      const root = await this.getRootRealpath();
      const files = await readdir(root);
      const results = await Promise.all(
         files
            .filter((file) => !prefix || file.startsWith(prefix))
            .map(async (file) => {
               try {
                  const filePath = await this.resolveKey(file);
                  const stats = await stat(filePath);
                  return {
                     key: file,
                     last_modified: stats.mtime,
                     size: stats.size,
                  };
               } catch {
                  // Skip entries that escape containment (e.g. symlinks pointing outside root)
                  return null;
               }
            }),
      );
      return results.filter(Boolean) as FileListObject[];
   }

   private async computeEtag(body: FileBody): Promise<string> {
      const content = isFile(body) ? body : new Response(body);
      const hashBuffer = await crypto.subtle.digest("SHA-256", await content.arrayBuffer());
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      const hashHex = hashArray.map((byte) => byte.toString(16).padStart(2, "0")).join("");

      // Wrap the hex string in quotes for ETag format
      return `"${hashHex}"`;
   }

   async putObject(key: string, body: FileBody): Promise<string | FileUploadPayload> {
      if (body === null) {
         throw new Error("Body is empty");
      }

      const filePath = await this.resolveKey(key);
      const writeFlags =
         constants.O_WRONLY |
         constants.O_CREAT |
         constants.O_TRUNC |
         ((constants as any).O_NOFOLLOW ?? 0);
      await writeFile(filePath, isFile(body) ? body.stream() : body, { flag: writeFlags });

      return await this.computeEtag(body);
   }

   async deleteObject(key: string): Promise<void> {
      try {
         const filePath = await this.resolveKeyForDelete(key);
         await unlink(filePath);
      } catch (_e) {}
   }

   async objectExists(key: string): Promise<boolean> {
      try {
         const filePath = await this.resolveKey(key);
         const stats = await stat(filePath);
         return stats.isFile();
      } catch (_error) {
         return false;
      }
   }

   private parseRangeHeader(
      rangeHeader: string,
      fileSize: number,
   ): { start: number; end: number } | null {
      // Parse "bytes=start-end" format
      const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
      if (!match) return null;

      const [, startStr, endStr] = match;
      let start = startStr ? Number.parseInt(startStr, 10) : 0;
      let end = endStr ? Number.parseInt(endStr, 10) : fileSize - 1;

      // Handle suffix-byte-range-spec (e.g., "bytes=-500")
      if (!startStr && endStr) {
         start = Math.max(0, fileSize - Number.parseInt(endStr, 10));
         end = fileSize - 1;
      }

      // Validate range
      if (start < 0 || end >= fileSize || start > end) {
         return null;
      }

      return { start, end };
   }

   async getObject(key: string, headers: Headers): Promise<Response> {
      try {
         const filePath = await this.resolveKey(key);
         const stats = await stat(filePath);
         const fileSize = stats.size;
         const mimeType = guessMimeType(key);

         const responseHeaders = new Headers({
            "Accept-Ranges": "bytes",
            "Content-Type": mimeType || "application/octet-stream",
         });

         const rangeHeader = headers.get("range");

         if (rangeHeader) {
            const range = this.parseRangeHeader(rangeHeader, fileSize);

            if (!range) {
               // Invalid range - return 416 Range Not Satisfiable
               responseHeaders.set("Content-Range", `bytes */${fileSize}`);
               return new Response("", {
                  status: 416,
                  headers: responseHeaders,
               });
            }

            const { start, end } = range;
            const content = await readFile(filePath, { encoding: null });
            const chunk = content.slice(start, end + 1);

            responseHeaders.set("Content-Range", `bytes ${start}-${end}/${fileSize}`);
            responseHeaders.set("Content-Length", chunk.length.toString());

            return new Response(chunk, {
               status: 206, // Partial Content
               headers: responseHeaders,
            });
         } else {
            // Normal request - return entire file
            const content = await readFile(filePath);
            responseHeaders.set("Content-Length", content.length.toString());

            return new Response(content, {
               status: 200,
               headers: responseHeaders,
            });
         }
      } catch (error) {
         // Handle file reading errors
         return new Response("", { status: 404 });
      }
   }

   getObjectUrl(key: string): string {
      throw new Error("Method not implemented.");
   }

   async getObjectMeta(key: string): Promise<FileMeta> {
      const filePath = await this.resolveKey(key);
      const stats = await stat(filePath);
      return {
         type: guessMimeType(key) || "application/octet-stream",
         size: stats.size,
      };
   }

   toJSON(secrets?: boolean) {
      return {
         type: this.getName(),
         config: this.config,
      };
   }
}
