// Claude Code 훅 판정(.claude/hooks/*.mjs 가 부른다). 순수 함수만 둔다.
//
// 막는 것:
//   - 생성물 수정(project.config.js 의 generatedPaths)
//   - 규칙 설정 파일 수정: 린트·포맷·tsconfig 공용 설정, 검사기, git 훅, Claude Code 훅, CI 설정
//   - 위험한 git 명령: push --force, reset --hard, clean -f, branch -D, 훅 건너뛰기(--no-verify, core.hooksPath 바꾸기)
//   - ORM 자동 동기화 명령, 고친 내용에 든 금지 패턴(patterns.js)
//   - 읽으면 안 되는 파일(unreadableFiles) 읽기·출력
//   - 한꺼번에 담기: git add -A/./-u, git commit -a (같은 폴더의 다른 세션이 고치던 파일까지 담긴다)
//   - 자물쇠 밖에서 바로 돌리는 무거운 시험
// 사용자에게 묻는 것(askBashCommand): git push, 위험 DB 변경 승인(db:approve).
// 규칙 설정 파일은 사람이 고친다. Claude 에게 맡기려면 사람이 APP_RULES_UNLOCK=1 을 켠 환경에서
// Claude Code 를 띄운다(Claude 가 Bash 로 켤 수 없다: 훅은 Claude Code 프로세스 환경을 본다).
import project from "../project.config.js";

export const RULE_CONFIG_PATHS = [
  /^packages\/config\/(eslint[^/]*|prettier[^/]*|tsconfig\/.*|eslint-rules\/.*|guard\/.*|test\/.*|vitest\.config\.\w+|project\.config\.js|package\.json)$/i,
  /(^|\/)eslint\.config\.\w+$/i,
  /^prettier\.config\.\w+$/i,
  /^\.prettierignore$/i,
  /^\.ignore$/i,
  /^\.husky\//i,
  /^\.claude\/(settings\.json|hooks\/.*)$/i,
  /^\.github\/workflows\//i,
];

const matchesPath = (target, relPath) => {
  const t = target.toLowerCase();
  const p = relPath.toLowerCase();
  return t.endsWith("/") ? p.startsWith(t) : p === t;
};

/** 수정하려는 경로를 판정한다. 막으면 사유 문자열, 아니면 null. */
export function checkEditPath(relPath, env = {}, config = project) {
  if (relPath === null) return null; // 저장소 밖
  const generated = config.generatedPaths.find((g) => matchesPath(g.path, relPath));
  if (generated) {
    return `${relPath} 는 생성물이다. 직접 고치지 말고 \`${generated.how}\` 로 다시 만든다.`;
  }
  if (env.APP_RULES_UNLOCK !== "1" && RULE_CONFIG_PATHS.some((re) => re.test(relPath))) {
    return `${relPath} 는 규칙 설정 파일이다. 사람이 고친다(필요하면 사람에게 요청한다).`;
  }
  return null;
}

/** 읽으면 안 되는 파일인지(Read·Grep 도구). 저장소 밖 경로도 이름으로 막는다. */
export function checkReadPath(filePath, config = project) {
  const lower = String(filePath ?? "").toLowerCase();
  const hit = config.unreadableFiles.find((n) => lower.includes(n.toLowerCase()));
  return hit ? `${hit} 의 내용은 읽거나 출력하지 않는다.` : null;
}

// 셸 명령을 단순 명령 단위로 쪼갠다(&&, ||, ;, |, 줄바꿈).
function segments(command) {
  return command
    .split(/&&|\|\||;|\||\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function tokens(segment) {
  return segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
}

// `git -C dir push ...` 의 하위 명령과 나머지 인자를 꺼낸다.
function gitInvocation(segment) {
  const t = tokens(segment).map((x) => x.replace(/^["']|["']$/g, ""));
  let i = 0;
  while (i < t.length && (/^\w+=/.test(t[i]) || t[i] === "sudo" || t[i] === "command")) i++;
  if (t[i] !== "git") return null;
  i++;
  while (i < t.length && t[i].startsWith("-")) {
    if (t[i] === "-C" || t[i] === "-c") i += 2;
    else i++;
  }
  if (t[i] === undefined) return null;
  return { sub: t[i], args: t.slice(i + 1), pre: t.slice(0, i) };
}

const shortFlag = (args, letter) => args.some((a) => /^-[a-zA-Z]+$/.test(a) && a.includes(letter));

function checkGit({ sub, args, pre }) {
  // 값을 보기만 하는 것(git config --get core.hooksPath)은 막지 않는다
  const readsConfig =
    sub === "config" && (args[0] === "get" || args.some((a) => /^--get(-all)?$/.test(a)));
  const hooksPath = (a) => /core\.hooksPath/i.test(a);
  if (pre.some(hooksPath) || (args.some(hooksPath) && !readsConfig)) {
    return "git 훅 경로(core.hooksPath)를 바꾸지 않는다.";
  }
  if (args.includes("--no-verify")) return "git 훅을 건너뛰지 않는다(--no-verify).";
  if (sub === "commit" && shortFlag(args, "n")) return "git 훅을 건너뛰지 않는다(commit -n).";
  if (sub === "commit" && (args.includes("--all") || shortFlag(args, "a"))) {
    return "git commit -a 는 하지 않는다. 내 파일만 이름으로 담는다(git add <파일>).";
  }
  if (
    sub === "add" &&
    args.some((a) => ["-A", "--all", ".", ":/", "-u", "--update", "*"].includes(a))
  ) {
    return "git add -A/./-u 는 하지 않는다. 내 파일만 이름으로 담는다 — 다른 세션이 고치던 파일이 섞인다.";
  }
  if (sub === "push") {
    if (
      args.some((a) => /^--force(-with-lease|-if-includes)?(=.*)?$/.test(a)) ||
      shortFlag(args, "f") ||
      args.some((a) => /^\+/.test(a))
    ) {
      return "강제 push 는 하지 않는다.";
    }
  }
  if (sub === "reset" && args.includes("--hard")) return "git reset --hard 는 하지 않는다.";
  if (sub === "clean" && (args.includes("--force") || shortFlag(args, "f"))) {
    return "git clean -f 는 하지 않는다.";
  }
  if (
    sub === "branch" &&
    (args.includes("-D") || (args.includes("--delete") && args.includes("--force")))
  ) {
    return "git branch -D 는 하지 않는다.";
  }
  if (sub === "checkout" && (args.includes("-f") || args.includes("--force"))) {
    return "git checkout --force 는 하지 않는다.";
  }
  return null;
}

const RULES_IN_SHELL = [
  ".claude/settings.json",
  ".claude/hooks",
  ".husky",
  ".github/workflows",
  "eslint.config",
  "packages/config/",
];
const SHELL_WRITE =
  /(^|\s)(rm|mv|cp|tee|truncate|ln|install|rsync)\s|\bsed\s+(-\w+\s+)*-i|\bperl\s+-\w*i|>/;
// 파일을 바꾸지 않는 리다이렉트(2>/dev/null, >/dev/null, 2>&1)는 쓰기로 보지 않는다
const withoutHarmlessRedirects = (seg) =>
  seg.replace(/(\d|&)?>>?\s*\/dev\/null(?=\s|$)|\d?>&\d/g, "");

const WRAPPED =
  /^(\w+=\S+\s+)*(pnpm\s+(run\s+)?(heavy|verify)(\s|$)|node\s+(\S*\/)?scripts\/heavy\.mjs\b)/;
// 시험을 돌리는 조각: vitest, 또는 pnpm·npm·yarn 의 test 스크립트
const runsTests = (seg) =>
  /\bvitest\b/.test(seg) ||
  (/^(\w+=\S+\s+)*(pnpm|npm|yarn|npx)\s/.test(seg) && /\s(run\s+)?test(\s|$)/.test(seg));

function unwrappedHeavy(seg, cwdPackage, config) {
  if (WRAPPED.test(seg) || gitInvocation(seg)) return false;
  if (/\bplaywright\s+test\b/.test(seg)) return true;
  if (/\bverify:now\b/.test(seg)) return true;
  if (/\bturbo\s+run\s+.*\btest\b/.test(seg)) return true;
  if (cwdPackage === null && /^pnpm\s+(run\s+)?test(\s|$)/.test(seg)) return true; // 뿌리의 pnpm test
  if (!runsTests(seg)) return false;
  if (/\.int\.test\b/.test(seg)) return true;
  return config.heavyPackages.some(
    (name) => cwdPackage === name || new RegExp(`@app/${name}(?![\\w-])`).test(seg),
  );
}

/** Bash 명령을 판정한다. 막으면 사유, 아니면 null. */
export function checkBashCommand(command, env = {}, config = project) {
  let cwdPackage = null;
  for (const seg of segments(command)) {
    const cd = /^cd\s+["']?([^"'\s]+)/.exec(seg);
    if (cd) cwdPackage = cd[1].replace(/\/$/, "").split("/").pop() ?? null;
    if (unwrappedHeavy(seg, cwdPackage, config)) {
      return "무거운 시험(통합 시험·화면 시험·전체 검사)은 자물쇠 안에서만 돈다: `pnpm heavy <명령>`(또는 pnpm verify).";
    }
    const g = gitInvocation(seg);
    const reason = g && checkGit(g);
    if (reason) return reason;
    if (/\bmikro-orm(-esm)?\s+schema:(update|create|fresh|drop)\b/.test(seg)) {
      return "ORM 자동 동기화는 쓰지 않는다. DB 변경 엔진(pnpm db:plan/db:apply)을 쓴다.";
    }
    if (/\bprisma\s+db\s+push\b|\btypeorm\s+schema:sync\b|\bdrizzle-kit\s+push\b/.test(seg)) {
      return "ORM 자동 동기화는 쓰지 않는다. DB 변경 엔진(pnpm db:plan/db:apply)을 쓴다.";
    }
    if (/^(\w+=\S+\s+)*HUSKY=0\b/.test(seg) || /\bexport\s+HUSKY=0\b/.test(seg)) {
      return "git 훅을 끄지 않는다(HUSKY=0).";
    }
    if (
      /\b(cat|head|tail|less|more|bat|strings|xxd|od|hexdump|base64|grep|rg|sed|awk|nl|cut|diff|git\s+(show|diff|log\s+-p))\b/.test(
        seg,
      )
    ) {
      const blocked = checkReadPath(seg, config);
      if (blocked) return blocked;
    }
    if (SHELL_WRITE.test(withoutHarmlessRedirects(seg))) {
      const generated = config.generatedPaths.find((p) => seg.includes(p.path));
      if (generated) return `생성물(${generated.path})을 셸로 고치지 않는다: \`${generated.how}\`.`;
      const rule = RULES_IN_SHELL.find((p) => seg.includes(p));
      if (rule && env.APP_RULES_UNLOCK !== "1") return `보호된 파일(${rule})을 셸로 고치지 않는다.`;
    }
  }
  return null;
}

/** 사용자에게 물을 Bash 명령인지. 물으면 사유, 아니면 null. checkBashCommand 가 통과시킨 뒤에 본다. */
export function askBashCommand(command) {
  for (const seg of segments(command)) {
    if (gitInvocation(seg)?.sub === "push") {
      return "git push 는 사용자가 이번 메시지에서 푸시하라고 했을 때만 한다(푸시 훅이 전체 검사를 돈다).";
    }
    if (/\bdb:approve\b|\bdb\.mjs\s+approve\b|\bapp-schema(\.js)?\s+approve\b/.test(seg)) {
      return "위험 DB 변경(데이터가 사라질 수 있음)의 승인은 사람이 정한다.";
    }
  }
  return null;
}

/**
 * 담거나 커밋하려는 명령이면 그 대상을 돌려준다(다른 세션이 막 고친 파일인지 pre-tool.mjs 가 본다).
 *   { sub: "add" | "commit", paths: 이름으로 준 경로 } — commit 은 담긴 파일(git diff --cached)도 본다.
 */
export function stagingTargets(command) {
  const out = [];
  for (const seg of segments(command)) {
    const g = gitInvocation(seg);
    if (!g || (g.sub !== "add" && g.sub !== "commit")) continue;
    const paths = [];
    let afterDashes = false;
    for (let i = 0; i < g.args.length; i++) {
      const a = g.args[i];
      if (a === "--") afterDashes = true;
      else if (!afterDashes && /^-(m|F|C|c|-message|-file|-author|-date|-fixup|-squash)$/.test(a))
        i++;
      else if (afterDashes || !a.startsWith("-")) paths.push(a);
    }
    out.push({ sub: g.sub, paths });
  }
  return out;
}

/** 편집 도구 입력에서 새로 쓰는 내용을 모은다. */
export function newContentOf(toolName, input) {
  if (toolName === "Write") return input.content ?? "";
  if (toolName === "Edit") return input.new_string ?? "";
  if (toolName === "MultiEdit")
    return (input.edits ?? []).map((e) => e.new_string ?? "").join("\n");
  if (toolName === "NotebookEdit") return input.new_source ?? "";
  return "";
}
