// 규칙 강제 장치: 파일 줄 수 초과·패키지 경계 위반이 린트 실패인지 확인한다.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Linter, RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";
import base from "../eslint.config.base.js";
import structure, { MAX_LINES_SOURCE, MAX_LINES_TEST } from "../eslint.config.structure.js";
import boundaries from "../eslint-rules/package-boundaries.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const at = (rel) => path.join(ROOT, rel);

const linter = new Linter({ cwd: ROOT });
const config = [{ languageOptions: { parser: tseslint.parser } }, ...structure];
const lint = (rel, code) => linter.verify(code, config, at(rel)).map((m) => m.ruleId);
const lines = (n) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join("\n");

describe("파일 줄 수 상한", () => {
  it(`원본은 ${MAX_LINES_SOURCE}줄까지(빈 줄·주석은 세지 않음)`, () => {
    expect(lint("packages/a/src/big.ts", lines(MAX_LINES_SOURCE + 1))).toContain("max-lines");
    expect(lint("packages/a/src/ok.ts", `${lines(MAX_LINES_SOURCE)}\n\n// 주석\n`)).toEqual([]);
  });
  it(`시험은 ${MAX_LINES_TEST}줄까지, 생성물은 세지 않는다`, () => {
    expect(lint("apps/a/src/a.test.ts", lines(MAX_LINES_SOURCE + 1))).toEqual([]);
    expect(lint("apps/a/src/a.test.ts", lines(MAX_LINES_TEST + 1))).toContain("max-lines");
    expect(lint("apps/a/src/generated/x.ts", lines(MAX_LINES_TEST + 1))).toEqual([]);
  });
  it("공용 설정(base)에 구조 규칙이 들어 있다", () => {
    const rules = Object.assign({}, ...base.map((c) => c.rules ?? {}));
    expect(rules["max-lines"]).toBeDefined();
    expect(rules["app/package-boundaries"]).toBe("error");
    expect(rules["@typescript-eslint/no-explicit-any"]).toBe("error");
  });
});

RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester({ languageOptions: { parser: tseslint.parser } });
const options = [
  { apps: ["api", "web", "worker"], tools: ["importer"], webApiClient: { web: "src/api/" } },
];
const valid = (file, code) => ({ filename: at(file), code, options });
const invalid = (file, code, ...ids) => ({
  filename: at(file),
  code,
  options,
  errors: ids.map((messageId) => ({ messageId })),
});

tester.run("app/package-boundaries", boundaries, {
  valid: [
    valid("packages/domain/src/a.ts", `import { x } from "./b"; import y from "@app/metadata";`),
    valid("packages/db/src/a.ts", `import { Kysely } from "kysely";`),
    valid("apps/api/src/a.ts", `import x from "@app/db"; import y from "../test/support";`),
    valid("apps/web/src/api/client.ts", `import c from "openapi-fetch"; fetch("/x");`),
    valid("apps/web/src/page.tsx", `import { c } from "./api/client"; c.fetch("/x");`),
    valid("apps/web/e2e/a.spec.ts", `await fetch("http://localhost:3001/health");`),
    valid("apps/api/src/a.ts", `await fetch("https://example.com");`),
    valid("tools/importer/src/a.ts", `import "@app/api";`),
    valid("scripts/x.ts", `import "@app/api";`),
  ],
  invalid: [
    ...["@app/db", "@app/schema-engine", "kysely", "pg", "@nestjs/common", "next/server", "react"]
      .map((s) => `import x from "${s}";`)
      .map((code) => invalid("packages/domain/src/a.ts", code, "domainImport")),
    invalid(
      "packages/domain/src/a.ts",
      `export * from "kysely"; const p = import("pg"); const q = require("react");`,
      "domainImport",
      "domainImport",
      "domainImport",
    ),
    invalid("apps/web/src/page.tsx", `import { A } from "@app/api";`, "crossApp"),
    invalid("apps/api/src/a.ts", `import { x } from "../../worker/src/w";`, "crossApp"),
    invalid("packages/ui/src/a.ts", `import { x } from "@app/web";`, "packageImportsApp"),
    invalid(
      "packages/db/src/a.ts",
      `import { x } from "../../../apps/api/m";`,
      "packageImportsApp",
    ),
    invalid(
      "apps/api/src/a.ts",
      `import { x } from "@app/importer"; import { y } from "../../../tools/importer/src/cli";`,
      "productImportsTool",
      "productImportsTool",
    ),
    invalid(
      "apps/web/src/page.tsx",
      `import axios from "axios"; await fetch("/x"); await window.fetch("/y");`,
      "webHttp",
      "webHttp",
      "webHttp",
    ),
  ],
});
