import { defineConfig } from "vitest/config";

export default defineConfig({
  root: "static/app",
  base: "./",
  build: { sourcemap: false },
  test: {
    root: ".",
    include: ["tests/**/*.test.ts"],
    coverage: {
      include: [
        "src/services/parser/*.ts",
        "src/services/gs1/*.ts",
        "src/services/matcher/match.ts",
        "src/services/campaign/state.ts",
      ],
      thresholds: {
        lines: 85,
        branches: 85,
        functions: 85,
        statements: 85,
        perFile: true,
      },
    },
  },
});
