// Next.js 앱용 ESLint flat config (공용 설정 + Next 규칙).
import nextPlugin from "@next/eslint-plugin-next";
import globals from "globals";
import base from "./eslint.config.base.js";

export default [
  ...base,
  {
    plugins: { "@next/next": nextPlugin },
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs["core-web-vitals"].rules,
    },
  },
];
