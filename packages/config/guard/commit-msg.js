// 커밋 메시지 검사. 첫 줄은 `종류(범위): 요약` 꼴이다(예: `feat(api): 로그인 잠금`).
// 조정 가능(tunable): 종류 목록, 첫 줄 길이 상한. 요약의 한글 여부는 project.config.js 가 정한다.
import project from "../project.config.js";

export const COMMIT_TYPES = [
  "feat",
  "fix",
  "chore",
  "docs",
  "refactor",
  "test",
  "style",
  "perf",
  "build",
  "ci",
  "revert",
  "vendor",
  "design",
  "reference",
];
export const MAX_SUBJECT_LENGTH = 100;

const HEADER = new RegExp(`^(${COMMIT_TYPES.join("|")})(\\([\\w./@-]+\\))?!?: (.+)$`);
const HANGUL = /[가-힣]/;
// git 이 만드는 메시지는 통과시킨다.
const GIT_GENERATED = /^(Merge |Revert "|fixup! |squash! |amend! )/;

/** @returns {string[]} 위반 사유(없으면 빈 배열) */
export function checkCommitMessage(raw, config = project) {
  const lines = raw
    .split(/\r?\n/)
    .filter((l) => !l.startsWith("#"))
    .map((l) => l.trimEnd());
  const subject = lines.find((l) => l.trim() !== "") ?? "";
  if (subject === "") return ["커밋 메시지가 비어 있다"];
  if (GIT_GENERATED.test(subject)) return [];

  const errors = [];
  const m = HEADER.exec(subject);
  if (!m) {
    errors.push(
      `첫 줄은 '종류(범위): 요약' 꼴이어야 한다. 종류: ${COMMIT_TYPES.join(", ")} (받은 값: '${subject}')`,
    );
  } else if (config.requireKoreanSummary && !HANGUL.test(m[3])) {
    errors.push("요약은 한국어로 쓴다");
  }
  if ([...subject].length > MAX_SUBJECT_LENGTH) {
    errors.push(`첫 줄은 ${MAX_SUBJECT_LENGTH}자를 넘지 않는다`);
  }
  const idx = lines.indexOf(subject);
  if (lines[idx + 1] !== undefined && lines[idx + 1].trim() !== "") {
    errors.push("첫 줄 다음은 빈 줄이어야 한다");
  }
  return errors;
}
