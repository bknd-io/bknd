import { $ } from "bun";
import path from "node:path";
import c from "picocolors";

const basePath = new URL(import.meta.resolve("../../")).pathname.slice(0, -1);
type RunOptions = Omit<Bun.SpawnOptions.SpawnOptions<"ignore", "pipe", "pipe">, "stdout" | "stderr">;

async function run(
   cmd: string[] | string,
   opts: RunOptions,
   onChunk: (chunk: string, resolve: (data: any) => void, reject: (err: Error) => void) => void,
): Promise<{ proc: Bun.Subprocess; data: any }> {
   return new Promise((resolve, reject) => {
      const proc = Bun.spawn(Array.isArray(cmd) ? cmd : cmd.split(" "), {
         ...opts,
         stdout: "pipe",
         stderr: "pipe",
      });

      // Read from stdout
      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();

      // Function to read chunks
      let resolveCalled = false;
      (async () => {
         try {
            while (true) {
               const { done, value } = await reader.read();
               if (done) break;

               const text = decoder.decode(value);
               if (!resolveCalled) {
                  console.info(c.dim(text.replace(/\n$/, "")));
               }
               onChunk(
                  text,
                  (data) => {
                     resolve({ proc, data });
                     resolveCalled = true;
                  },
                  reject,
               );
            }
         } catch (err) {
            reject(err);
         }
      })();

      proc.exited.then((code) => {
         if (!resolveCalled) {
            // don't wait for output that will never arrive
            const signal = proc.signalCode ? ` (${proc.signalCode})` : "";
            reject(new Error(`Process exited with code ${code}${signal} before it was ready`));
         } else if (code !== 0 && !proc.signalCode) {
            throw new Error(`Process exited with code ${code}`);
         }
      });
   });
}

function childPids(pid: number): number[] {
   try {
      const { stdout, exitCode } = Bun.spawnSync(["pgrep", "-P", String(pid)]);
      if (exitCode !== 0) return [];
      return stdout
         .toString()
         .split("\n")
         .map((line) => Number.parseInt(line.trim(), 10))
         .filter((child) => Number.isInteger(child) && child > 0);
   } catch {
      // `pgrep` is not available
      return [];
   }
}

/** all descendants of `pid`, deepest first */
function treePids(pid: number): number[] {
   return childPids(pid).flatMap((child) => [...treePids(child), child]);
}

/**
 * Stops the dev server. Signals have to be sent to the whole process tree,
 * wrappers like `npm run` don't forward them to the actual server.
 */
async function stop(proc: Bun.Subprocess, timeout = 5000) {
   if (proc.exitCode !== null || proc.signalCode !== null) return;

   for (const signal of ["SIGINT", "SIGTERM", "SIGKILL"] as const) {
      for (const pid of [...treePids(proc.pid), proc.pid]) {
         try {
            process.kill(pid, signal);
         } catch {
            // process is already gone
         }
      }

      const exited = await Promise.race([
         proc.exited.then(() => true),
         Bun.sleep(timeout).then(() => false),
      ]);
      if (exited) return;

      console.info(c.yellow(`process ${proc.pid} did not exit after ${signal}`));
   }

   await proc.exited;
}

const adapters = {
   node: {
      dir: path.join(basePath, "examples/node"),
      clean: async function () {
         const cwd = path.relative(process.cwd(), this.dir);
         await $`cd ${cwd} && rm -rf uploads data.db && mkdir -p uploads`;
      },
      start: async function () {
         return await run(
            "npm run start",
            {
               cwd: this.dir,
            },
            (chunk, resolve, reject) => {
               const regex = /running on (http:\/\/.*)\n/;
               if (regex.test(chunk)) {
                  resolve(chunk.match(regex)?.[1]);
               }
            },
         );
      },
   },
   bun: {
      dir: path.join(basePath, "examples/bun"),
      clean: async function () {
         const cwd = path.relative(process.cwd(), this.dir);
         await $`cd ${cwd} && rm -rf uploads data.db && mkdir -p uploads`;
      },
      start: async function () {
         return await run(
            "npm run start",
            {
               cwd: this.dir,
            },
            (chunk, resolve, reject) => {
               const regex = /running on (http:\/\/.*)\n/;
               if (regex.test(chunk)) {
                  resolve(chunk.match(regex)?.[1]);
               }
            },
         );
      },
   },
   cloudflare: {
      dir: path.join(basePath, "examples/cloudflare-worker"),
      clean: async function () {
         const cwd = path.relative(process.cwd(), this.dir);
         await $`cd ${cwd} && rm -rf .wrangler node_modules/.cache node_modules/.mf`;
      },
      start: async function () {
         return await run(
            "npm run dev",
            {
               cwd: this.dir,
            },
            (chunk, resolve, reject) => {
               const regex = /Ready on (http:\/\/.*)/;
               if (regex.test(chunk)) {
                  resolve(chunk.match(regex)?.[1]);
               }
            },
         );
      },
   },
   "react-router": {
      dir: path.join(basePath, "examples/react-router"),
      clean: async function () {
         const cwd = path.relative(process.cwd(), this.dir);
         await $`cd ${cwd} && rm -rf .react-router data.db`;
         await $`cd ${cwd} && rm -rf public/uploads && mkdir -p public/uploads`;
      },
      start: async function () {
         return await run(
            "npm run dev",
            {
               cwd: this.dir,
            },
            (chunk, resolve, reject) => {
               const regex = /Local.*?(http:\/\/.*)\//;
               if (regex.test(chunk)) {
                  resolve(chunk.match(regex)?.[1]);
               }
            },
         );
      },
   },
   nextjs: {
      dir: path.join(basePath, "examples/nextjs"),
      env: "TEST_TIMEOUT=20000",
      clean: async function () {
         const cwd = path.relative(process.cwd(), this.dir);
         await $`cd ${cwd} && rm -rf .nextjs data.db`;
         await $`cd ${cwd} && rm -rf public/uploads && mkdir -p public/uploads`;
      },
      start: async function () {
         return await run(
            "npm run dev",
            {
               cwd: this.dir,
            },
            (chunk, resolve, reject) => {
               const regex = /Local.*?(http:\/\/.*)\n/;
               if (regex.test(chunk)) {
                  resolve(chunk.match(regex)?.[1]);
               }
            },
         );
      },
   },
   astro: {
      dir: path.join(basePath, "examples/astro"),
      clean: async function () {
         const cwd = path.relative(process.cwd(), this.dir);
         await $`cd ${cwd} && rm -rf .astro data.db`;
         await $`cd ${cwd} && rm -rf public/uploads && mkdir -p public/uploads`;
      },
      start: async function () {
         return await run(
            "npm run dev",
            {
               cwd: this.dir,
            },
            (chunk, resolve, reject) => {
               const regex = /Local.*?(http:\/\/.*)\//;
               if (regex.test(chunk)) {
                  resolve(chunk.match(regex)?.[1]);
               }
            },
         );
      },
   },
} as const;

async function testAdapter(name: keyof typeof adapters) {
   const config = adapters[name];
   console.info("adapter", c.cyan(name));
   await config.clean();

   const { proc, data } = await config.start();
   console.info("proc:", proc.pid, "data:", c.cyan(data));
   //proc.kill();process.exit(0);

   const env: Record<string, string> = {
      TEST_URL: data,
      TEST_ADAPTER: name,
   };
   if ("env" in config && config.env) {
      for (const assignment of config.env.split(/\s+/).filter(Boolean)) {
         const index = assignment.indexOf("=");
         if (index > 0) env[assignment.slice(0, index)] = assignment.slice(index + 1);
      }
   }

   // note: an empty interpolation before the command turns `$` into a no-op
   try {
      await $`bun run test:e2e`.env({ ...process.env, ...env });
      console.info("DONE!");
   } finally {
      await stop(proc);
   }
}

// run with: TEST_ADAPTER=astro bun run e2e/adapters.ts
// (modify `test:e2e` to `test:e2e:ui` to see the UI)
if (process.env.TEST_ADAPTER) {
   await testAdapter(process.env.TEST_ADAPTER as any);
} else {
   for (const [name] of Object.entries(adapters)) {
      await testAdapter(name as any);
   }
}
