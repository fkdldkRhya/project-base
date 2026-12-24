import { defineConfig } from "vitest/config";

// 단위 시험: src/**/*.test.ts, 통합 시험(실제 PostgreSQL 컨테이너): test/**/*.int.test.ts — 둘 다 `pnpm verify` 에서 돈다.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    globalSetup: ["test/global-setup.ts"],
    hookTimeout: 120_000,
    testTimeout: 60_000,
  },
});
