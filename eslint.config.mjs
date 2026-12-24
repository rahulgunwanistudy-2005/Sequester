import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["static/app/dist/**", "coverage/**"] },
  eslint.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,mjs}"],
    rules: { "no-console": ["error", { allow: ["error", "warn", "info"] }] },
    languageOptions: { globals: { process: "readonly" } },
  },
);
