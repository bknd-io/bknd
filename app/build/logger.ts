import c from "picocolors";

type Args = unknown[];

/**
 * Logger for the build's own output.
 *
 * The global `console.log` / `console.warn` are intentionally NOT stubbed: tsdown's own
 * info/warn output is silenced per build via `logLevel: "error"`, while errors stay visible.
 */
export const logger = {
   info: (...args: Args) => console.info(...args),
   log: (...args: Args) => console.log(...args),
   warn: (...args: Args) => console.warn(...args),
};

/** `[Tag]` prefixed logger (tag in cyan), e.g. `[API] built`. */
export function tagged(tag: string) {
   const prefix = c.cyan(`[${tag}]`);

   return {
      log: (...args: Args) => logger.log(prefix, ...args),
      warn: (...args: Args) => logger.warn(prefix, ...args),
   };
}
