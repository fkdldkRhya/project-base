// 규칙 강제 장치: 금지 패턴 커밋이 거부되고, git 훅·Claude Code 훅이 정해진 검사를 도는지 확인한다.
// 임시 git 저장소에 커밋 전 훅으로 검사기를 걸고 실제로 커밋해 본다.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkCommitMessage } from "../guard/commit-msg.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CLI = path.join(ROOT, "packages/config/guard/cli.js").split(path.sep).join("/");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

describe("커밋 전 훅", () => {
  let repo;
  // 훅 안에서 이 시험이 돌면 GIT_DIR 등이 진짜 저장소를 가리킨다 — 임시 저장소만 건드리게 걷어 낸다
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
  );
  const git = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8", env });
  const commit = (rel, text, msg = "feat: 시험 커밋") => {
    git("reset", "-q");
    mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    writeFileSync(path.join(repo, rel), text);
    git("add", rel);
    return git("commit", "-q", "-m", msg);
  };

  beforeAll(() => {
    repo = mkdtempSync(path.join(os.tmpdir(), "app-guard-"));
    git("init", "-q");
    git("config", "user.email", "guard@example.com");
    git("config", "user.name", "guard");
    git("config", "commit.gpgsign", "false");
    mkdirSync(path.join(repo, "hooks"));
    const hook = (name, args) =>
      writeFileSync(path.join(repo, "hooks", name), `#!/bin/sh\nexec node "${CLI}" ${args}\n`, {
        mode: 0o755,
      });
    hook("pre-commit", "staged");
    hook("commit-msg", 'commit-msg "$1"');
    git("config", "core.hooksPath", "hooks");
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("깨끗한 커밋은 통과한다", () => {
    expect(commit("apps/api/src/ok.ts", "export const ok = 1;\n").status).toBe(0);
  });
  it("ORM 자동 동기화를 켠 커밋은 거부된다", () => {
    const r = commit(
      "apps/api/src/orm.ts",
      ["export default { synchro", "nize: true };\n"].join(""),
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("orm-auto-sync");
  });
  it("비밀번호가 든 접속 문자열 커밋은 거부되고, 값은 출력되지 않는다", () => {
    const r = commit(
      "apps/api/src/db.ts",
      ['const u = "postgres://a:Hunter', '2Zq@db:5432/x";\n'].join(""),
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("secret");
    expect(r.stderr).not.toContain("Hunter2Zq");
  });
  it(".env.local 커밋은 거부된다", () => {
    expect(commit(".env.local", "X=1\n").status).not.toBe(0);
  });
  it("커밋 메시지 규칙을 어기면 거부된다", () => {
    expect(commit("a.ts", "export const b = 1;\n", "update stuff").status).not.toBe(0);
    expect(commit("a.ts", "export const b = 1;\n", "fix(api): 값 고침").status).toBe(0);
  });
});

describe("커밋 메시지 규칙", () => {
  const ko = { requireKoreanSummary: true };
  it.each([
    "feat(domain): 단가 계산",
    "fix(api)!: 응답 형식 바꿈\n\n본문",
    "Merge branch 'feature/a'",
  ])("%s 는 통과", (m) => expect(checkCommitMessage(m, ko)).toEqual([]));
  it.each(["", "update", "feat: add thing", "feature: 기능", "feat: 기능\n본문이 바로 옴"])(
    "%s 는 실패",
    (m) => expect(checkCommitMessage(m, ko).length).toBeGreaterThan(0),
  );
  it("한글 요약은 프로젝트 설정으로 끌 수 있다", () => {
    expect(checkCommitMessage("feat: add thing", { requireKoreanSummary: false })).toEqual([]);
  });
});

/** 주석(# …)과 빈 줄을 뺀 줄들 — 주석에 남은 글자로 검사가 통과하지 않게 */
const commands = (text) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));

describe("훅이 정해진 검사를 돈다", () => {
  it("커밋 전 훅: 금지 패턴·포맷·린트·타입 검사", () => {
    const hook = commands(read(".husky/pre-commit"));
    expect(hook[0]).toBe("set -e");
    const text = hook.join("\n");
    expect(text).toContain("packages/config/guard/cli.js staged");
    expect(text).toContain("prettier --check");
    expect(text).toMatch(/turbo run lint typecheck/);
  });
  it("커밋 메시지 훅과 올리기 전 훅(검토 커밋 확인 → 전체 검사)", () => {
    expect(commands(read(".husky/commit-msg")).join("\n")).toContain("guard/cli.js commit-msg");
    expect(commands(read(".husky/pre-push"))).toEqual([
      "set -e",
      "node scripts/review/check-push.mjs",
      "pnpm verify",
    ]);
  });
  it("pnpm verify 는 금지 패턴 전체 검사와 포맷·린트·타입·시험을 돈다", () => {
    const { scripts } = JSON.parse(read("package.json"));
    expect(scripts.verify).toBe("node scripts/heavy.mjs pnpm run verify:now");
    expect(scripts["verify:now"]).toContain("pnpm guard:scan");
    expect(scripts["verify:now"]).toMatch(/turbo run format:check lint typecheck test build/);
  });
  it("CI 는 main 으로 가는 PR 에서 커밋 메시지와 전체 검사를 돈다", () => {
    const ci = commands(read(".github/workflows/ci.yml")).join("\n");
    expect(ci).toContain("branches: [main]");
    expect(ci).toContain("guard/cli.js commit-msg");
    expect(ci).toContain("pnpm verify");
    expect(ci).not.toMatch(/continue-on-error:\s*true|if:\s*false/);
  });
  it("Claude Code 훅이 걸려 있다", () => {
    const { hooks } = JSON.parse(read(".claude/settings.json"));
    expect(JSON.stringify(hooks.PreToolUse)).toMatch(/Bash.*Edit.*pre-tool\.mjs/);
    expect(JSON.stringify(hooks.PostToolUse)).toContain("post-edit.mjs");
  });
});
