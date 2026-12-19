import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

export default defineConfig({
   plugins: [
      cloudflareTest({
         miniflare: {
            compatibilityDate: "2025-06-04",
         },
      }),
   ],
   test: {
      include: ["**/*.vi-test.ts", "**/*.vitest.ts"],
   },
});
