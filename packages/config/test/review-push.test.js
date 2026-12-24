// 「검토 커밋」 규칙(scripts/review — 올리기 전 훅이 쓴다): 맨 끝 커밋이 이번에 올리는 커밋 전부를 덮는
// 빈 검토 커밋일 때만 올린다. 판정 함수와, 실제 git 저장소에서 돌린 스크립트를 함께 본다.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { judgePush, rangeOf } from "../../../scripts/review/lib.mjs";

const A = "a".repeat(40);
const B = "b".repeat(40);

describe("검토 커밋 판정", () => {
  const good = {
    unpushed: 3,
    subject: "chore(review): 서버 검토 — 막는 문제 0",
    emptyCommit: true,
    range: { from: A, to: B },
    parent: B,
    fromPushed: true,
    fromIsAncestor: true,
  };
  it("올릴 커밋이 없거나 맨 끝이 범위를 다 덮는 빈 검토 커밋이면 통과", () => {
    expect(judgePush({ unpushed: 0 }).ok).toBe(true);
    expect(judgePush(good).ok).toBe(true);
    expect(judgePush({ ...good, range: { from: A, to: B.slice(0, 12) } }).ok).toBe(true);
  });
  it.each([
    ["검토 커밋이 아님", { subject: "fix(web): 메뉴 잘림" }],
    ["파일을 바꿈", { emptyCommit: false }],
    ["범위 없음", { range: null }],
    ["검토 뒤 커밋이 더 있음", { parent: "c".repeat(40) }],
    ["시작이 원격에 없음", { fromPushed: false }],
    ["시작이 끝의 조상이 아님", { fromIsAncestor: false }],
    ["병합 커밋", { merge: true }],
  ])("%s → 막는다", (_, change) => {
    expect(judgePush({ ...good, ...change }).ok).toBe(false);
  });
  it("범위 꼬리표는 맨 마지막 것을 읽는다", () => {
    expect(rangeOf(`Review-Range: ${B}..${A}\n\nReview-Range: ${A}..${B}`)).toEqual({
      from: A,
      to: B,
    });
    expect(rangeOf("Review-Range: 여기..저기")).toBeNull();
  });
});

describe("검토 커밋 스크립트(실제 git 저장소)", () => {
  // 훅 안에서 돌면 GIT_DIR 이 진짜 저장소를 가리키고, 전역 설정(서명·훅)에 따라 결과가 달라진다 — 물려받지 않는다
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))),
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const ZERO = "0".repeat(40);
  let dir = "";
  let work = "";
  let n = 0;
  const git = (cwd, ...args) =>
    execFileSync("git", args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  const g = (...args) => git(work, ...args);
  const node = (name, args, input = "") => {
    const script = fileURLToPath(new URL(`../../../scripts/review/${name}`, import.meta.url));
    const r = spawnSync(process.execPath, [script, ...args], {
      cwd: work,
      env,
      encoding: "utf8",
      input,
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const change = (subject) => {
    writeFileSync(join(work, `f${++n}.txt`), String(n));
    g("add", "-A");
    g("commit", "-q", "-m", subject);
    return g("rev-parse", "HEAD");
  };
  const record = () => {
    const p = join(dir, "record.txt");
    writeFileSync(p, "범위: 시험\n\n막는 문제 (0)\n");
    return p;
  };
  const commit = (...extra) =>
    node("commit.mjs", ["--summary", "시험 검토", "--record", record(), ...extra]);
  /** 훅이 받는 줄: <local ref> <local sha> <remote ref> <remote sha> */
  const push = (branch, sha = g("rev-parse", "HEAD")) =>
    node("check-push.mjs", [], `refs/heads/dev ${sha} refs/heads/${branch} ${ZERO}\n`);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "app-review-"));
    work = join(dir, "work");
    git(dir, "init", "-q", "--bare", join(dir, "remote.git"));
    git(dir, "init", "-q", "-b", "dev", work);
    g("config", "user.email", "t@example.com");
    g("config", "user.name", "t");
    g("remote", "add", "origin", join(dir, "remote.git"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("원격이 비어 있으면 첫 푸시를 통과시키고, 검토 커밋은 만들지 않는다", () => {
    const first = change("feat(a): 처음");
    expect(push("main").code).toBe(0);
    expect(commit().out).toContain("no commits exist on the remote");
    expect(g("rev-parse", "HEAD")).toBe(first);
    g("push", "-q", "origin", "dev");
  });

  it("commit.mjs 는 올릴 커밋이 없거나 커밋 안 한 변경이 있으면 멈춘다", () => {
    expect(node("commit.mjs", []).code).toBe(2);
    expect(commit().out).toContain("No unpushed commits");
    change("fix(a): 둘째");
    writeFileSync(join(work, "f1.txt"), "고침");
    expect(commit().out).toContain("Uncommitted changes");
    g("checkout", "--", "f1.txt");
  });

  it("검토 커밋이 없으면 막고, 만든 뒤에는 통과하고, 커밋을 더하면 다시 막는다", () => {
    expect(push("dev").out).toContain("[review]");
    const base = g("rev-parse", "origin/dev");
    const head = g("rev-parse", "HEAD");
    const made = commit("--trailer", "Co-Authored-By: t <t@example.com>");
    expect(made.code, made.out).toBe(0);
    expect(g("log", "-1", "--format=%B")).toContain(`Review-Range: ${base}..${head}`);
    expect(push("dev").code).toBe(0);
    change("fix(a): 검토 뒤");
    expect(push("dev").code).toBe(1);
  });

  it("main 에는 바로 올리지 못하고 지우지도 못한다. 꼬리표와 다른 가지 지우기는 보지 않는다", () => {
    expect(push("main").out).toContain("directly to main");
    const line = (text) => node("check-push.mjs", [], text).code;
    expect(line(`(delete) ${ZERO} refs/heads/main ${ZERO}\n`)).toBe(1);
    expect(line(`(delete) ${ZERO} refs/heads/old ${ZERO}\n`)).toBe(0);
    expect(line(`refs/tags/v1 ${g("rev-parse", "HEAD")} refs/tags/v1 ${ZERO}\n`)).toBe(0);
  });
});
