// 「검토 커밋」 규칙(올리기 전 훅 .husky/pre-push 가 check-push.mjs 로 확인한다 — docs/development.md 「검토 커밋」).
//
// 올리려는 가지의 맨 끝 커밋은 검토 커밋이어야 한다:
//   - 첫 줄이 `chore(review): …`
//   - 코드를 바꾸지 않는다(빈 커밋 — 부모와 트리가 같다). 검토 안 한 코드를 검토 커밋에 끼워 넣지 못하게.
//   - 본문 꼬리표 `Review-Range: <시작>..<끝>` 이 이번에 올리는 커밋 전부를 덮는다:
//       <끝> = 검토 커밋의 부모, <시작> = 이미 원격에 있는 커밋이면서 <끝> 의 조상.
//       (원격에 있는 커밋에서 <끝> 까지의 차이를 검토했으면 올리지 않은 변경은 모두 그 안에 든다)
//   - 병합 커밋이 아니다(병합으로 만든 「빈」 커밋은 둘째 부모의 커밋을 싣고 들어올 수 있다).
// 검토 뒤에 커밋이 더 생기면 맨 끝이 검토 커밋이 아니게 되어 다시 검토해야 한다.
// 이미 원격 어느 가지에 있는 커밋은 검토된 것으로 본다(dev 에서 검토하고 올린 것을 다른 가지로 올릴 때 다시 묻지 않는다).
// main 에 바로 올리는 것은 check-push.mjs 가 따로 막는다(main 은 PR 로만).
// 실수·건너뛰기를 막는 장치다 — 손으로 흉내 낸 검토 커밋까지 가려내지는 못한다.
import { execFileSync } from "node:child_process";

export const REVIEW_SUBJECT = /^chore\(review\): .+/;
export const RANGE_TRAILER = /^Review-Range: ([0-9a-f]{7,40})\.\.([0-9a-f]{7,40})$/gm;

export function git(args, opts = {}) {
  return execFileSync("git", args, { encoding: "utf8", ...opts }).trim();
}
const lines = (s) => s.split("\n").filter(Boolean);

/** 그 커밋까지에서 아직 어느 원격 가지에도 없는 커밋(새것부터) */
export function unpushedOf(tip, cwd) {
  return lines(git(["rev-list", tip, "--not", "--remotes"], { cwd }));
}

/** 본문에서 검토 범위 꼬리표(맨 마지막 것 — 검토 기록 글에 같은 꼴 줄이 있어도 꼬리표를 읽는다) */
export function rangeOf(body) {
  const m = [...body.matchAll(RANGE_TRAILER)].at(-1);
  return m ? { from: m[1], to: m[2] } : null;
}

/**
 * 판정(순수 함수 — git 은 부르는 쪽이 읽어 준다).
 * @param {{ unpushed: number, subject?: string, merge?: boolean, emptyCommit?: boolean,
 *           range?: {from:string,to:string}|null, parent?: string|null, fromPushed?: boolean, fromIsAncestor?: boolean }} f
 *   unpushed: 올리지 않은 커밋 수 · merge: 맨 끝이 병합 커밋인가 · parent: 맨 끝 커밋의 부모 ·
 *   fromPushed: 범위 시작이 이미 원격에 있는가 · fromIsAncestor: 범위 시작이 범위 끝의 조상인가
 * @returns {{ ok: boolean, why: string }}
 */
export function judgePush(f) {
  if (f.unpushed === 0) return { ok: true, why: "no new commits to push" };
  if (!REVIEW_SUBJECT.test(f.subject ?? ""))
    return { ok: false, why: "last commit is not a review commit (chore(review): …)" };
  if (f.merge)
    return {
      ok: false,
      why: "review commit is a merge commit (it must be an empty commit with one parent)",
    };
  if (!f.emptyCommit)
    return { ok: false, why: "review commit changes files (it must be an empty commit)" };
  if (!f.range)
    return { ok: false, why: "review commit has no Review-Range: <from>..<to> trailer" };
  if (!f.parent || !f.parent.startsWith(f.range.to))
    return {
      ok: false,
      why: "review range does not end at the commit before the review commit (commits were added after review)",
    };
  if (!f.fromPushed) return { ok: false, why: "review range start is not a commit on the remote" };
  if (!f.fromIsAncestor)
    return { ok: false, why: "review range start is not an ancestor of its end" };
  return { ok: true, why: "review commit covers all pushed commits" };
}

const succeeds = (args, cwd) => {
  try {
    git(args, { cwd, stdio: ["ignore", "pipe", "ignore"] });
    return true;
  } catch {
    return false;
  }
};

/** 그 커밋을 올려도 되는지(git 을 읽어 judgePush 에 넘긴다). cwd = 저장소 폴더(없으면 지금 폴더) */
export function checkTip(tip, cwd) {
  const g = (args) => git(args, { cwd });
  const unpushed = unpushedOf(tip, cwd);
  if (!unpushed.length) return judgePush({ unpushed: 0 });
  const subject = g(["log", "-1", "--format=%s", tip]);
  const body = g(["log", "-1", "--format=%B", tip]);
  const parents = g(["log", "-1", "--format=%P", tip]).split(" ").filter(Boolean);
  const parent = parents[0] ?? null;
  const emptyCommit =
    parent !== null && g(["rev-parse", `${tip}^{tree}`]) === g(["rev-parse", `${parent}^{tree}`]);
  const range = rangeOf(body);
  let fromPushed = false;
  let fromIsAncestor = false;
  if (
    range &&
    parent &&
    succeeds(["rev-parse", "--verify", "--quiet", `${range.from}^{commit}`], cwd)
  ) {
    const from = g(["rev-parse", "--verify", `${range.from}^{commit}`]);
    fromPushed = lines(g(["branch", "-r", "--contains", from])).length > 0;
    fromIsAncestor = succeeds(["merge-base", "--is-ancestor", from, parent], cwd);
  }
  return judgePush({
    unpushed: unpushed.length,
    subject,
    merge: parents.length > 1,
    emptyCommit,
    range,
    parent,
    fromPushed,
    fromIsAncestor,
  });
}
