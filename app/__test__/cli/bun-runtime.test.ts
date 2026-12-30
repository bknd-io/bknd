import { afterAll, describe, expect, it } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
   chmodSync,
   existsSync,
   mkdirSync,
   mkdtempSync,
   readFileSync,
   rmSync,
   writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isBunRuntimeError, reexecWithBun, resolveBunBinary } from "cli/utils/bun-runtime";

const nodeBin = Bun.which("node") ?? "node";
const helperPath = path.resolve(import.meta.dir, "../../src/cli/utils/bun-runtime.ts");
const helperUrl = pathToFileURL(helperPath).href;
const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "bknd-bun-reexec-test-"));

afterAll(() => {
   rmSync(tmpRoot, { recursive: true, force: true });
});

const fixturePath = path.join(tmpRoot, "fixture.mjs");
writeFileSync(
   fixturePath,
   `import { isBunRuntimeError, reexecWithBun } from ${JSON.stringify(helperUrl)};

async function loadConfig() {
   if (process.argv[2] === "ref-bun") {
      return { env: Bun.env.PATH };
   }
   if (process.argv[2] === "generic-error") {
      throw new Error("Failed to load config");
   }
   if (process.argv[2] === "module-not-found") {
      await import("nonexistent-package-xyz");
   }
   const mod = await import("bun:sqlite");
   return { database: typeof mod.Database };
}

try {
   const cfg = await loadConfig();
   console.log(
      "CONFIG_OK",
      JSON.stringify(cfg),
      "isBun=" + (typeof Bun !== "undefined"),
      "guard=" + (process.env.BKND_BUN_REEXEC ?? "unset"),
      "args=" + process.argv.slice(2).join(","),
   );
   process.exit(process.env.CHILD_EXIT_CODE ? Number(process.env.CHILD_EXIT_CODE) : 0);
} catch (err) {
   if (isBunRuntimeError(err)) {
      await reexecWithBun({
         extraArgs: process.env.FIXTURE_SERVER
            ? ["--server", process.env.FIXTURE_SERVER]
            : undefined,
      });
   }
   console.error("LOAD_FAILED", err?.code ?? err?.name, err?.message);
   process.exit(7);
}
`,
);

const signalFixturePath = path.join(tmpRoot, "signal-fixture.mjs");
writeFileSync(
   signalFixturePath,
   `import { writeFileSync } from "node:fs";
import { reexecWithBun } from ${JSON.stringify(helperUrl)};

if (typeof Bun !== "undefined") {
   writeFileSync(process.env.CHILD_PID_FILE, String(process.pid));
   setInterval(() => {}, 1000);
} else {
   await reexecWithBun();
   console.log("UNEXPECTED_RETURN");
   process.exit(99);
}
`,
);

function runNode(mode: string, env: NodeJS.ProcessEnv = {}) {
   return spawnSync(nodeBin, [fixturePath, mode], {
      encoding: "utf8",
      timeout: 15_000,
      env: {
         ...process.env,
         BUN_INSTALL: "",
         ...env,
      },
   });
}

function isPidAlive(pid: number): boolean {
   try {
      process.kill(pid, 0);
      return true;
   } catch (e) {
      return (e as NodeJS.ErrnoException)?.code !== "ESRCH";
   }
}

describe("isBunRuntimeError", () => {
   it("detects Node ERR_UNSUPPORTED_ESM_URL_SCHEME for bun: protocol", () => {
      const err = Object.assign(
         new Error(
            "Only URLs with a scheme in: file, data, and node are supported by the default ESM loader. Received protocol 'bun:'",
         ),
         { code: "ERR_UNSUPPORTED_ESM_URL_SCHEME" },
      );
      expect(isBunRuntimeError(err)).toBe(true);
   });

   it("detects the real Node error thrown by importing bun:sqlite", () => {
      const result = spawnSync(
         nodeBin,
         [
            "--input-type=module",
            "-e",
            `import { isBunRuntimeError } from ${JSON.stringify(helperUrl)};
             try { await import("bun:sqlite"); } catch (e) { process.exit(isBunRuntimeError(e) ? 0 : 1); }
             process.exit(2);`,
         ],
         { encoding: "utf8", timeout: 15_000 },
      );
      expect(result.status).toBe(0);
   });

   it("detects ReferenceError('Bun is not defined')", () => {
      expect(isBunRuntimeError(new ReferenceError("Bun is not defined"))).toBe(true);
      const crossRealmLike = { name: "ReferenceError", message: "Bun is not defined" };
      expect(isBunRuntimeError(crossRealmLike)).toBe(true);
   });

   it("detects bun: scheme module resolution errors (ESM and CJS)", () => {
      const esmErr = Object.assign(
         new Error("Cannot find package 'bun:sqlite' imported from config.ts"),
         {
            code: "ERR_MODULE_NOT_FOUND",
         },
      );
      expect(isBunRuntimeError(esmErr)).toBe(true);

      const cjsErr = Object.assign(new Error("Cannot find module 'bun:sqlite'"), {
         code: "MODULE_NOT_FOUND",
      });
      expect(isBunRuntimeError(cjsErr)).toBe(true);
   });

   it("detects ERR_UNKNOWN_BUILTIN_MODULE for bun: builtins", () => {
      const err = Object.assign(new Error("No such built-in module: bun:sqlite"), {
         code: "ERR_UNKNOWN_BUILTIN_MODULE",
      });
      expect(isBunRuntimeError(err)).toBe(true);
   });

   it("does not misclassify ordinary errors or non-Error values", () => {
      expect(isBunRuntimeError(new Error("Failed to load config"))).toBe(false);
      expect(isBunRuntimeError(new SyntaxError("Unexpected token '}'"))).toBe(false);
      expect(isBunRuntimeError(new ReferenceError("foo is not defined"))).toBe(false);
      for (const code of ["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"]) {
         expect(
            isBunRuntimeError(
               Object.assign(new Error("Cannot find module 'bun-config-helper'"), { code }),
            ),
         ).toBe(false);
         expect(
            isBunRuntimeError(Object.assign(new Error("Cannot find package 'some-pkg'"), { code })),
         ).toBe(false);
         expect(
            isBunRuntimeError(
               Object.assign(new Error("Cannot find module '/app/bun-config.ts'"), { code }),
            ),
         ).toBe(false);
      }
      expect(
         isBunRuntimeError(
            Object.assign(new Error("No such built-in module: fs/promises"), {
               code: "ERR_UNKNOWN_BUILTIN_MODULE",
            }),
         ),
      ).toBe(false);
      expect(
         isBunRuntimeError(
            Object.assign(new Error("Received protocol 'https:'"), {
               code: "ERR_UNSUPPORTED_ESM_URL_SCHEME",
            }),
         ),
      ).toBe(false);
      expect(isBunRuntimeError("Bun is not defined")).toBe(false);
      expect(isBunRuntimeError(null)).toBe(false);
      expect(isBunRuntimeError(undefined)).toBe(false);
      expect(isBunRuntimeError(42)).toBe(false);
   });
});

describe("resolveBunBinary", () => {
   it("uses BUN_INSTALL/bin/bun when it exists and falls back to PATH otherwise", () => {
      const fakeInstall = path.join(tmpRoot, "bun-install");
      mkdirSync(path.join(fakeInstall, "bin"), { recursive: true });
      const fakeBin = path.join(
         fakeInstall,
         "bin",
         process.platform === "win32" ? "bun.exe" : "bun",
      );
      writeFileSync(fakeBin, "#!/bin/sh\necho fake-bun\n");
      chmodSync(fakeBin, 0o755);

      expect(resolveBunBinary({ BUN_INSTALL: fakeInstall })).toBe(fakeBin);
      expect(resolveBunBinary({ BUN_INSTALL: path.join(tmpRoot, "missing") })).toBe(
         process.platform === "win32" ? "bun.exe" : "bun",
      );
      expect(resolveBunBinary({})).toBe(process.platform === "win32" ? "bun.exe" : "bun");
   });
});

describe("reexecWithBun guards", () => {
   it("returns false without spawning when already running under Bun", async () => {
      const result = await reexecWithBun();
      expect(result).toBe(false);
   });

   it("returns false under Node when BKND_BUN_REEXEC is set or argv[1] is missing", () => {
      const envSet = spawnSync(
         nodeBin,
         [
            "--input-type=module",
            "-e",
            `import { reexecWithBun } from ${JSON.stringify(helperUrl)};
             const r = await reexecWithBun();
             console.log("GUARD_RESULT", r);`,
         ],
         {
            encoding: "utf8",
            timeout: 15_000,
            env: { ...process.env, BKND_BUN_REEXEC: "1" },
         },
      );
      expect(envSet.status).toBe(0);
      expect(envSet.stdout).toContain("GUARD_RESULT false");
      expect(envSet.stdout).not.toContain("re-executing");

      const noArgv = spawnSync(
         nodeBin,
         [
            "-e",
            `import(${JSON.stringify(helperUrl)}).then(async ({ reexecWithBun }) => {
                const r = await reexecWithBun();
                console.log("NO_ARGV_RESULT", r);
             });`,
         ],
         { encoding: "utf8", timeout: 15_000 },
      );
      expect(noArgv.status).toBe(0);
      expect(noArgv.stdout).toContain("NO_ARGV_RESULT false");
   });
});

describe("reexecWithBun (via Node fixture)", () => {
   it("re-executes under Bun when config imports bun:sqlite and propagates success", () => {
      const res = runNode("import-bun");
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("Config requires the Bun runtime, re-executing with");
      expect(res.stdout).toContain('"database":"function"');
      expect(res.stdout).toContain("isBun=true");
      expect(res.stdout).toContain("guard=1");
   }, 30_000);

   it("re-executes under Bun when config references Bun global", () => {
      const res = runNode("ref-bun");
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("isBun=true");
   }, 30_000);

   it("forwards extraArgs to the Bun child command", () => {
      const res = runNode("import-bun", { FIXTURE_SERVER: "node" });
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("args=import-bun,--server,node");
   }, 30_000);

   it("propagates non-zero exit codes from the Bun child process", () => {
      const res = runNode("import-bun", { CHILD_EXIT_CODE: "42" });
      expect(res.status).toBe(42);
      expect(res.stdout).toContain("CONFIG_OK");
   }, 30_000);

   it("does not re-execute when the re-exec guard env var is already set", () => {
      const res = runNode("ref-bun", { BKND_BUN_REEXEC: "1" });
      expect(res.status).toBe(7);
      expect(res.stdout).not.toContain("CONFIG_OK");
      expect(res.stderr).toContain("LOAD_FAILED ReferenceError Bun is not defined");
   }, 30_000);

   it("does not re-execute for ordinary config errors", () => {
      const res = runNode("generic-error");
      expect(res.status).toBe(7);
      expect(res.stdout).not.toContain("re-executing");
      expect(res.stderr).toContain("LOAD_FAILED Error Failed to load config");
   }, 30_000);

   it("does not re-execute for ERR_MODULE_NOT_FOUND of non-bun packages", () => {
      const res = runNode("module-not-found");
      expect(res.status).toBe(7);
      expect(res.stdout).not.toContain("re-executing");
      expect(res.stderr).toContain("ERR_MODULE_NOT_FOUND");
   }, 30_000);

   it("prints a friendly error and exits 1 when Bun cannot be found", () => {
      const emptyBin = path.join(tmpRoot, "empty-bin");
      mkdirSync(emptyBin, { recursive: true });
      const res = runNode("ref-bun", { PATH: emptyBin, BUN_INSTALL: "" });
      expect(res.status).toBe(1);
      expect(res.stdout).toContain("re-executing");
      expect(res.stderr).toContain("Bun could not be started");
      expect(res.stderr).toContain("https://bun.sh");
      expect(res.stderr).toContain("bknd/adapter/node");
   }, 30_000);

   it("forwards parent-only SIGTERM to the Bun child so neither process is orphaned", async () => {
      const pidFile = path.join(tmpRoot, `child-pid-${Date.now()}.txt`);
      const env: NodeJS.ProcessEnv = { ...process.env, CHILD_PID_FILE: pidFile, BUN_INSTALL: "" };
      delete env.BKND_BUN_REEXEC;

      const parent = spawn(nodeBin, [signalFixturePath], {
         stdio: ["ignore", "pipe", "pipe"],
         env,
      });
      let parentOutput = "";
      parent.stdout?.on("data", (d) => {
         parentOutput += d.toString();
      });
      parent.stderr?.on("data", (d) => {
         parentOutput += d.toString();
      });

      let childPid: number | undefined;
      try {
         const deadline = Date.now() + 10_000;
         while (Date.now() < deadline) {
            if (existsSync(pidFile)) {
               const raw = readFileSync(pidFile, "utf8").trim();
               const parsed = Number(raw);
               if (Number.isInteger(parsed) && parsed > 0) {
                  childPid = parsed;
                  break;
               }
            }
            if (parent.exitCode !== null || parent.signalCode !== null) {
               throw new Error(`Parent exited early: ${parentOutput}`);
            }
            await Bun.sleep(50);
         }
         expect(childPid, `timed out waiting for child pid: ${parentOutput}`).toBeDefined();
         expect(childPid).not.toBe(parent.pid);
         expect(isPidAlive(childPid as number)).toBe(true);

         // signal ONLY the parent Node process
         process.kill(parent.pid as number, "SIGTERM");

         const parentExit = await Promise.race([
            new Promise<{
               code: number | null;
               signal: NodeJS.Signals | null;
            }>((resolve) => {
               parent.once("exit", (code, signal) => resolve({ code, signal }));
            }),
            Bun.sleep(5_000).then(() => "timeout" as const),
         ]);
         expect(parentExit).not.toBe("timeout");
         if (parentExit !== "timeout") {
            expect(parentExit.signal).toBe("SIGTERM");
         }

         const childDeadline = Date.now() + 5_000;
         while (Date.now() < childDeadline && isPidAlive(childPid as number)) {
            await Bun.sleep(50);
         }
         expect(isPidAlive(childPid as number)).toBe(false);
      } finally {
         if (parent.exitCode === null && parent.signalCode === null) {
            parent.kill("SIGKILL");
         }
         if (childPid && isPidAlive(childPid)) {
            try {
               process.kill(childPid, "SIGKILL");
            } catch {
               // already dead
            }
         }
      }
   }, 30_000);
});
