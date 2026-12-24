// Claude Code 훅 판정(guard/claude.js)과 훅 스크립트(.claude/hooks/pre-tool.mjs) 시험.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  askBashCommand,
  checkBashCommand,
  checkEditPath,
  checkReadPath,
  stagingTargets,
} from "../guard/claude.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

// 프로젝트 설정을 바꿔도 시험이 흔들리지 않게 견본 설정으로 본다
const config = {
  generatedPaths: [
    { path: "apps/web/src/api/generated/", how: "pnpm gen:api" },
    { path: "apps/api/openapi.json", how: "pnpm gen:api" },
  ],
  unreadableFiles: ["VendorLicense.js"],
  heavyPackages: ["schema-engine", "api"],
};
const bash = (cmd, env = {}) => checkBashCommand(cmd, env, config);
const edit = (p, env = {}) => checkEditPath(p, env, config);

describe("편집 대상 판정", () => {
  it.each([
    "apps/web/src/api/generated/schema.ts",
    "apps/api/openapi.json",
    "Apps/Api/OpenAPI.json",
    "packages/config/eslint.config.base.js",
    "packages/config/eslint-rules/package-boundaries.js",
    "packages/config/guard/patterns.js",
    "packages/config/project.config.js",
    "packages/config/tsconfig/base.json",
    "packages/domain/eslint.config.js",
    "prettier.config.js",
    ".husky/pre-commit",
    ".claude/settings.json",
    ".claude/hooks/pre-tool.mjs",
    ".github/workflows/ci.yml",
  ])("%s 는 막는다", (p) => {
    expect(edit(p)).not.toBeNull();
  });
  it.each(["packages/domain/src/a.ts", "apps/web/src/api/client.ts", "README.md", null])(
    "%s 는 허용한다",
    (p) => {
      expect(edit(p)).toBeNull();
    },
  );
  it("APP_RULES_UNLOCK=1 은 규칙 설정만 풀고 생성물은 그대로 막는다", () => {
    const env = { APP_RULES_UNLOCK: "1" };
    expect(edit(".github/workflows/ci.yml", env)).toBeNull();
    expect(edit("apps/api/openapi.json", env)).not.toBeNull();
  });
  it("읽으면 안 되는 파일은 대소문자를 바꿔도 막는다", () => {
    expect(checkReadPath("vendor/x/VendorLicense.js", config)).not.toBeNull();
    expect(checkReadPath("/tmp/vendorlicense.js", config)).not.toBeNull();
    expect(checkReadPath("vendor/x/Vendor.js", config)).toBeNull();
    expect(checkReadPath(undefined, config)).toBeNull();
  });
});

describe("Bash 명령 판정", () => {
  it.each([
    "git push --force origin main",
    "git push -f",
    "git push --force-with-lease",
    "git push origin +main",
    "git -C /tmp/x push --force",
    "git reset --hard HEAD~1",
    "cd x && git reset --hard",
    "git clean -fd",
    "git branch -D feature",
    "git checkout --force main",
    "git commit --no-verify -m x",
    "git commit -nm x",
    "git -c core.hooksPath=/dev/null commit -m x",
    "git config core.hooksPath x",
    "git config --unset core.hooksPath",
    "HUSKY=0 git commit -m x",
    "npx mikro-orm schema:update --run",
    "npx prisma db push",
    "cat vendor/x/VendorLicense.js",
    "echo x > apps/api/openapi.json",
    "sed -i '' 's/a/b/' apps/web/src/api/generated/schema.ts",
    "cp /tmp/x .husky/pre-commit",
    "echo x > .husky/pre-commit 2>/dev/null",
    "git add -A",
    "git add .",
    "git commit -am x",
    "pnpm --filter @app/api test",
    "cd apps/api && pnpm test",
    "pnpm --filter @app/web exec playwright test e2e/a.spec.ts",
    "pnpm run verify:now",
    "turbo run test",
    "pnpm test",
  ])("%s 는 막는다", (cmd) => {
    expect(bash(cmd)).not.toBeNull();
  });
  it.each([
    "git push origin feature/a",
    "git reset --soft HEAD~1",
    "git clean -n",
    "git branch -d merged",
    "git commit -m 'feat: 기능'",
    "pnpm verify 2>&1 | tail -5",
    "git diff apps/api/openapi.json",
    "ls vendor/x/VendorLicense.js",
    "git add apps/api/src/a.ts docs/x.md",
    "pnpm heavy pnpm --filter @app/api test",
    "pnpm --filter @app/api-client test",
    "pnpm --filter @app/domain test",
    "cd packages/domain && pnpm test",
    // 읽기만 하는 명령은 막지 않는다
    "git config --get core.hooksPath",
    "ls .husky .claude/hooks 2>/dev/null",
    "grep -rn x packages/config/ 2>&1",
  ])("%s 는 허용한다", (cmd) => {
    expect(bash(cmd)).toBeNull();
  });
  it("APP_RULES_UNLOCK=1 이면 규칙 설정은 셸로도 고치지만 생성물은 막는다", () => {
    const env = { APP_RULES_UNLOCK: "1" };
    expect(bash("cp /tmp/x .husky/pre-commit", env)).toBeNull();
    expect(bash("echo x > apps/api/openapi.json", env)).not.toBeNull();
  });
  it.each(["git push", "cd x && git push", "pnpm db:approve --key a --by b --reason c"])(
    "%s 는 사용자에게 묻는다",
    (cmd) => {
      expect(askBashCommand(cmd)).not.toBeNull();
    },
  );
  it.each(["git status", "git commit -m x", "pnpm verify", "pnpm db:apply"])(
    "%s 는 묻지 않는다",
    (cmd) => {
      expect(askBashCommand(cmd)).toBeNull();
    },
  );
  it("담거나 커밋하는 대상 경로를 꺼낸다(메시지는 빼고)", () => {
    expect(stagingTargets('git add a.ts b.ts && git commit -m "x y" -- c.ts')).toEqual([
      { sub: "add", paths: ["a.ts", "b.ts"] },
      { sub: "commit", paths: ["c.ts"] },
    ]);
  });
});

describe("훅 스크립트", () => {
  const hook = path.join(ROOT, ".claude/hooks/pre-tool.mjs");
  const call = (tool_name, tool_input) =>
    spawnSync(process.execPath, [hook], {
      input: JSON.stringify({ tool_name, tool_input }),
      encoding: "utf8",
      env: {},
    });

  it("규칙 설정 편집을 exit 2 로 거부한다", () => {
    const r = call("Edit", { file_path: path.join(ROOT, ".husky/pre-push"), new_string: "" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("규칙 설정 파일");
  });
  it("금지 패턴이 든 내용을 거부한다", () => {
    const r = call("Write", {
      file_path: path.join(ROOT, "apps/api/src/orm.ts"),
      content: ["export default { synchro", "nize: true };"].join(""),
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("orm-auto-sync");
  });
  it("위험한 git 명령을 거부하고 평범한 명령은 통과시킨다", () => {
    expect(call("Bash", { command: "git reset --hard" }).status).toBe(2);
    expect(call("Bash", { command: "git status" }).status).toBe(0);
    expect(call("Read", { file_path: "README.md" }).status).toBe(0);
    expect(call("Grep", { pattern: "x" }).status).toBe(0);
  });
  it("git push 는 사용자에게 묻는다(permissionDecision ask)", () => {
    const r = call("Bash", { command: "git push" });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("ask");
  });
});
