import { defineConfig } from "vitest/config";
import baseline from "./vitest.config";

// Production release verification includes every unit/integration suite.
// Browser end-to-end suites remain in the separate Playwright gate.
export default defineConfig({
  ...baseline,
  test: {
    ...baseline.test,
    exclude: ["node_modules", "dist", ".git", "client/src/__tests__/e2e", "tests/e2e/**"],
  },
});
