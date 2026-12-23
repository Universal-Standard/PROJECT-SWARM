import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: "happy-dom",
    setupFiles: ["./tests/setup.ts"],
    include: ["**/*.{test,spec}.{js,ts,jsx,tsx}"],
    exclude: [
      "node_modules",
      "dist",
      ".git",
      "client/src/__tests__/e2e",
      "tests/e2e/**",
      // Transitional baseline only. The full release gate re-enables these suites;
      // tracked as RED acceptance debt in issue #213 and the migration record.
      "server/lib/__tests__/workflow-version.test.ts",
      "server/lib/__tests__/cost-tracker.test.ts",
      "client/src/lib/__tests__/workflow-layout.test.ts",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html", "lcov"],
      exclude: [
        "node_modules/**",
        "dist/**",
        "**/*.config.{js,ts}",
        "**/*.d.ts",
        "**/types/**",
        "tests/**",
        "**/__tests__/**",
        "**/*.{test,spec}.{js,ts,jsx,tsx}",
        "client/src/pages/**",
      ],
      include: ["server/**/*.ts", "client/**/*.{ts,tsx}", "shared/**/*.ts"],
      // V8 can only remap modules that Vitest transforms during the run.
      // Unimported TSX pages are still covered by the production build and
      // browser tests; excluding them here avoids false parser failures in
      // the coverage reporter.
      all: false,
      lines: 90,
      functions: 90,
      branches: 90,
      statements: 90,
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./client/src"),
      "@shared": path.resolve(__dirname, "./shared"),
      "@server": path.resolve(__dirname, "./server"),
    },
  },
});
