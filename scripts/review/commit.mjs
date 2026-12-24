// 검토 커밋을 만든다(빈 커밋 — 규칙은 lib.mjs). /project-review 스킬이 검토를 끝낸 뒤 부른다.
//   node scripts/review/commit.mjs --summary "서버·화면 검토 — 막는 문제 0, 권고 2(고침 1·받아들임 1)" --record <파일> [--trailer "Co-Authored-By: …"]
//   --record: 검토 기록(영역·나온 것·처리)이 든 글 파일 — 그대로 커밋 본문이 된다
// 검토 범위는 스스로 계산한다: 시작 = 올리지 않은 커밋들 바로 앞(이미 원격에 있는 커밋), 끝 = 지금 HEAD.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, unpushedOf } from "./lib.mjs";

const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const summary = arg("--summary");
const recordPath = arg("--record");
if (!summary || !recordPath) {
  console.error(
    'Usage: node scripts/review/commit.mjs --summary "…" --record <review-record-file> [--trailer "…"]',
  );
  process.exit(2);
}
const stop = (why) => {
  console.error(why);
  process.exit(1);
};
const subject = `chore(review): ${summary}`;
// 커밋 훅(commit-msg)이 첫 줄을 100자까지·한글 있음으로 본다 — 훅에서 떨어지기 전에 여기서 알린다
if ([...subject].length > 100)
  stop(
    `Summary is too long (first line ${[...subject].length} characters, max 100). Shorten --summary`,
  );
if (/[\r\n]/.test(summary)) stop("--summary must be a single line");
if (!existsSync(recordPath)) stop(`Review record file not found: ${recordPath}`);
if (git(["status", "--porcelain", "--untracked-files=no"])) {
  console.error("Uncommitted changes found. Commit them first (the review commit must be empty)");
  process.exit(1);
}
const head = git(["rev-parse", "HEAD"]);
const unpushed = unpushedOf(head);
if (!unpushed.length) {
  console.error("No unpushed commits. A review commit is not needed");
  process.exit(1);
}
// 시작 = 올리지 않은 커밋들 바로 앞. 원격에 아무것도 없는 저장소(첫 커밋부터 올리지 않음)에는 그 앞이 없다
let from;
try {
  from = git(["rev-parse", "--verify", "--quiet", `${unpushed.at(-1)}^`], {
    stdio: ["ignore", "pipe", "ignore"],
  });
} catch {
  stop(
    "Cannot determine review range start: no commits exist on the remote. Push the first commit first",
  );
}
const message = [
  subject,
  "",
  readFileSync(recordPath, "utf8").trim(),
  "",
  `Review-Range: ${from}..${head}`,
  ...(arg("--trailer") ? [arg("--trailer")] : []),
  "",
].join("\n");
const dir = mkdtempSync(join(tmpdir(), "project-review-"));
const file = join(dir, "msg");
writeFileSync(file, message);
// 출력은 그대로 보인다(커밋 훅의 말) — git() 은 출력을 글자로 받아 다듬으므로 여기서는 쓰지 않는다
try {
  execFileSync("git", ["commit", "--allow-empty", "-F", file], {
    stdio: ["ignore", "inherit", "inherit"],
  });
} catch {
  stop("Failed to create review commit. Check the commit hook output above");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(
  `Created review commit: ${git(["rev-parse", "--short", "HEAD"])} (range ${from.slice(0, 8)}..${head.slice(0, 8)})`,
);
