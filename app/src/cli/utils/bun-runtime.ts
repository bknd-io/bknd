import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import c from "picocolors";

export const BUN_REEXEC_ENV = "BKND_BUN_REEXEC";

/**
 * Detects errors caused by Bun-only runtime APIs or `bun:` module specifiers
 * that cannot be loaded in Node.js (e.g. `bun:sqlite` or `Bun.env`).
 */
export function isBunRuntimeError(err: unknown): boolean {
   if (!err || typeof err !== "object") {
      return false;
   }

   const code = (err as { code?: unknown }).code;
   const name = (err as { name?: unknown }).name;
   const message = (err as { message?: unknown }).message;
   if (typeof message !== "string") {
      return false;
   }

   if (code === "ERR_UNSUPPORTED_ESM_URL_SCHEME") {
      return message.includes("bun:");
   }

   if (code === "ERR_UNKNOWN_BUILTIN_MODULE" && message.includes("bun:")) {
      return true;
   }

   if (name === "ReferenceError" || err instanceof ReferenceError) {
      return message.includes("Bun is not defined");
   }

   if (
      code === "ERR_MODULE_NOT_FOUND" ||
      code === "ERR_UNKNOWN_MODULE" ||
      code === "MODULE_NOT_FOUND"
   ) {
      return /['"]bun:[^'"]*['"]/.test(message);
   }

   return false;
}

/**
 * Resolves the bun binary from BUN_INSTALL if available, otherwise from PATH.
 */
export function resolveBunBinary(env: NodeJS.ProcessEnv = process.env): string {
   if (env.BUN_INSTALL) {
      const bin = path.join(
         env.BUN_INSTALL,
         "bin",
         process.platform === "win32" ? "bun.exe" : "bun",
      );
      if (existsSync(bin)) {
         return bin;
      }
   }
   return process.platform === "win32" ? "bun.exe" : "bun";
}

export type ReexecWithBunOptions = {
   extraArgs?: string[];
};

/**
 * Re-executes the current CLI entrypoint with Bun and exits with the child's exit code.
 * Returns false without spawning when re-exec is not applicable (already Bun or guard env set).
 * When spawning, the returned promise never resolves — the process exits with the child.
 */
export async function reexecWithBun(options: ReexecWithBunOptions = {}): Promise<boolean> {
   if (typeof Bun !== "undefined" || process.env[BUN_REEXEC_ENV] || !process.argv[1]) {
      return false;
   }

   const cliPath = path.resolve(process.argv[1]);
   const args = [cliPath, ...process.argv.slice(2), ...(options.extraArgs ?? [])];
   const bunBin = resolveBunBinary();

   console.info(
      c.yellow("Config requires the Bun runtime, re-executing with"),
      c.cyan(`bun ${args.join(" ")}`),
   );

   return new Promise<boolean>(() => {
      const child = spawn(bunBin, args, {
         stdio: "inherit",
         env: { ...process.env, [BUN_REEXEC_ENV]: "1" },
      });

      let settled = false;
      const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
      const onSignal = (sig: NodeJS.Signals) => {
         if (!settled) {
            child.kill(sig);
         }
      };
      const cleanup = () => {
         for (const sig of signals) {
            process.off(sig, onSignal);
         }
      };

      for (const sig of signals) {
         process.on(sig, onSignal);
      }

      child.on("error", (err) => {
         if (settled) return;
         settled = true;
         cleanup();
         console.error(
            c.red("This configuration requires the Bun runtime, but Bun could not be started."),
         );
         console.error(c.dim(err.message));
         console.error(
            `Install Bun from ${c.cyan("https://bun.sh")} or switch your config to use ${c.cyan(
               "bknd/adapter/node",
            )} instead.`,
         );
         process.exit(1);
      });

      child.on("exit", (code, signal) => {
         if (settled) return;
         settled = true;
         cleanup();
         if (signal) {
            try {
               process.kill(process.pid, signal);
            } catch {
               // ignore and fall back to non-zero exit below
            }
            process.exit(1);
         }
         process.exit(code ?? 1);
      });
   });
}
