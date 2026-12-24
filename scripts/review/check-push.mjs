// 올리기 전 훅이 부른다: 올리는 가지마다 맨 끝 커밋이 검토 커밋인지 본다(규칙은 lib.mjs).
//   git 이 훅에 주는 줄: <local ref> <local sha> <remote ref> <remote sha>
import { readFileSync } from "node:fs";
import { checkTip, git } from "./lib.mjs";

const ZERO = /^0+$/;
const MAIN = "refs/heads/main";
// 훅이 넘기는 줄을 못 읽으면 통과시키지 않는다(읽지 못한 채 「볼 것 없음」으로 넘어가면 확인이 조용히 빠진다)
let input;
try {
  input = readFileSync(0, "utf8");
} catch (e) {
  console.error(
    `[review] Failed to read refs being pushed: ${e instanceof Error ? e.message : String(e)}`,
  );
  process.exit(1);
}
// 원격에 아직 아무것도 없으면(새 프로젝트의 첫 푸시) 견줄 기준이 없다 — main 과 dev 의 바탕을 만드는 푸시라 통과시킨다
if (!git(["for-each-ref", "--count=1", "refs/remotes"])) {
  console.error("[review] First push to an empty remote: review check skipped");
  process.exit(0);
}
let bad = false;
let mainBlocked = false;
let reviewBlocked = false;
for (const line of input.split("\n").filter(Boolean)) {
  const [localRef, localSha, remoteRef] = line.split(" ");
  // main 에는 바로 올리지 않는다 — dev 에 올리고 PR 로 합친다(GitHub 의 가지 보호를 켜지 않아 여기서 막는다). 지우기도 막는다
  if (remoteRef === MAIN) {
    bad = true;
    mainBlocked = true;
    console.error(`\n[branch] Cannot push ${localRef} directly to main`);
    continue;
  }
  // 지우기·꼬리표(tag)는 보지 않는다
  if (!localSha || ZERO.test(localSha) || !remoteRef?.startsWith("refs/heads/")) continue;
  const r = checkTip(localSha);
  if (r.ok) continue;
  bad = true;
  reviewBlocked = true;
  console.error(`\n[review] Cannot push ${localRef}: ${r.why}`);
}
if (mainBlocked)
  console.error(
    "\nmain only changes through PRs: push to dev, then open and merge a dev -> main PR\nRules: docs/development.md\n",
  );
if (reviewBlocked) {
  console.error(
    [
      "",
      "Run a code review and create a review commit before pushing:",
      "  1. In Claude, run /project-review (reviews the changes being pushed by area)",
      "  2. Fix the findings or record how they were handled (commit any fixes)",
      '  3. node scripts/review/commit.mjs --summary "…" --record <review-record-file>',
      "Rules: docs/development.md",
      "",
    ].join("\n"),
  );
}
if (bad) process.exit(1);
