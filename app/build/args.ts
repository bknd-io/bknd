/**
 * CLI flags of `build.ts`.
 *
 * The flag surface is unchanged: every flag is a bare `--flag` switch, unknown
 * arguments are ignored.
 */
export interface BuildArgs {
   watch: boolean;
   minify: boolean;
   types: boolean;
   sourcemap: boolean;
   clean: boolean;
   dev: boolean;
}

export function parseArgs(argv: string[] = process.argv.slice(2)): BuildArgs {
   const has = (flag: string) => argv.includes(`--${flag}`);

   return {
      watch: has("watch"),
      minify: has("minify"),
      types: has("types"),
      sourcemap: has("sourcemap"),
      clean: has("clean"),
      dev: has("dev"),
   };
}
