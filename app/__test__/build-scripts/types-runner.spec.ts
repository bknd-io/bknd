import { afterEach, beforeEach, describe, expect, it, jest, spyOn } from "bun:test";
import { parseArgs } from "../../build/args";
import { createTypesRunner } from "../../build/types";

let typeLogs = 0;

function deferred() {
   let resolve!: () => void;
   let reject!: (error: unknown) => void;
   const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
   });
   return { promise, resolve, reject };
}

beforeEach(() => {
   typeLogs = 0;
   spyOn(console, "log").mockImplementation(() => {
      typeLogs++;
   });
});

afterEach(() => {
   jest.restoreAllMocks();
});

describe("createTypesRunner", () => {
   it("no-ops and resolves cleanly when types is false (with or without watch)", async () => {
      let calls = 0;
      const fake = () => {
         calls++;
         return Promise.resolve();
      };

      for (const argv of [[], ["--watch"]]) {
         const runner = createTypesRunner(parseArgs(argv), fake);
         await expect(runner.run()).resolves.toBeUndefined();
         await Promise.all([runner.run(), runner.run()]);
      }

      expect(calls).toBe(0);
      expect(typeLogs).toBe(0);
   });

   for (const argv of [["--types"], ["--watch", "--types"]]) {
      it(`builds once per run and resolves after completion for ${argv.join(" ")}`, async () => {
         const gate = deferred();
         let calls = 0;
         const runner = createTypesRunner(parseArgs(argv), () => {
            calls++;
            return gate.promise;
         });

         let settled = false;
         const runPromise = runner.run().then(() => {
            settled = true;
         });

         await Promise.resolve();
         expect(calls).toBe(1);
         expect(settled).toBe(false);
         expect(typeLogs).toBe(0);

         gate.resolve();
         await runPromise;
         expect(settled).toBe(true);
         expect(calls).toBe(1);
         expect(typeLogs).toBe(1);
         expect("delay" in runner).toBe(false);
      });
   }

   it("shares the in-flight promise for concurrent callers and never overlaps builds", async () => {
      const gates: Array<ReturnType<typeof deferred>> = [];
      let calls = 0;
      let active = 0;
      let maxActive = 0;

      const runner = createTypesRunner(parseArgs(["--watch", "--types"]), () => {
         calls++;
         active++;
         maxActive = Math.max(maxActive, active);
         const gate = deferred();
         gates.push(gate);
         return gate.promise.finally(() => {
            active--;
         });
      });

      const first = runner.run();
      const second = runner.run();
      const third = runner.run();
      expect(first).toBe(second);
      expect(second).toBe(third);
      expect(calls).toBe(0);

      await Promise.resolve();
      expect(calls).toBe(1);
      expect(active).toBe(1);

      gates[0]!.resolve();
      await Promise.all([first, second, third]);
      expect(active).toBe(0);

      const nextPass = runner.run();
      expect(nextPass).not.toBe(first);
      await Promise.resolve();
      expect(calls).toBe(2);
      gates[1]!.resolve();
      await nextPass;
      expect(maxActive).toBe(1);
   });

   it("rejects concurrent callers on failure and resets state for subsequent runs", async () => {
      let calls = 0;
      const runner = createTypesRunner(parseArgs(["--types"]), async () => {
         calls++;
         if (calls === 1) throw new Error("types failed");
      });

      const first = runner.run();
      const second = runner.run();
      await Promise.all([
         expect(first).rejects.toThrow("types failed"),
         expect(second).rejects.toThrow("types failed"),
      ]);
      expect(calls).toBe(1);

      await expect(runner.run()).resolves.toBeUndefined();
      expect(calls).toBe(2);

      await expect(runner.run()).resolves.toBeUndefined();
      expect(calls).toBe(3);
   });

   it("handles a synchronous runTypes throw without caching a stuck rejected promise", async () => {
      let calls = 0;
      const runner = createTypesRunner(parseArgs(["--types"]), () => {
         calls++;
         if (calls === 1) throw new Error("sync types failed");
         return Promise.resolve();
      });

      const first = runner.run();
      const second = runner.run();
      expect(second).toBe(first);
      await Promise.all([
         expect(first).rejects.toThrow("sync types failed"),
         expect(second).rejects.toThrow("sync types failed"),
      ]);
      expect(calls).toBe(1);

      const retry = runner.run();
      expect(retry).not.toBe(first);
      await Promise.resolve();
      expect(calls).toBe(2);
      await expect(retry).resolves.toBeUndefined();
   });
});
