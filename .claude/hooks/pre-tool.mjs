#!/usr/bin/env node
// Claude Code PreToolUse 훅: 막아야 할 수정·명령이면 사유를 stderr 에 쓰고 2 로 끝낸다(도구 실행 거부).
// 사용자에게 물을 명령(push·위험 DB 변경 승인·다른 세션이 막 고친 파일 커밋)이면 permissionDecision "ask" 를 낸다.
// 판정 규칙은 packages/config/guard/claude.js 에 있다.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  askBashCommand,
  checkBashCommand,
  checkEditPath,
  checkReadPath,
  newContentOf,
  stagingTargets,
} from "../../packages/config/guard/claude.js";
import { formatFindings, scanText } from "../../packages/config/guard/patterns.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// 심볼릭 링크를 풀어 실제 경로로 본다(새 파일이면 있는 가장 가까운 상위 폴더를 푼다).
function realOrNearest(abs) {
  let cur = abs;
  const rest = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return abs;
    rest.unshift(path.basename(cur));
    cur = parent;
  }
  return path.join(fs.realpathSync(cur), ...rest);
}

function relToRoot(p) {
  if (!p) return null;
  const rel = path.relative(fs.realpathSync(ROOT), realOrNearest(path.resolve(ROOT, p)));
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/");
}

async function readStdin() {
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

function decide(event) {
  const tool = event.tool_name;
  const input = event.tool_input ?? {};
  if (tool === "Bash") return checkBashCommand(input.command ?? "", process.env);
  if (tool === "Read") return checkReadPath(input.file_path);
  // 읽으면 안 되는 파일을 콕 집은 검색도 막는다. 저장소 전체 검색에서는 뿌리의 .ignore 에 적어 뺀다(ripgrep 규칙).
  if (tool === "Grep") return checkReadPath(input.path) ?? checkReadPath(input.glob);
  if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(tool)) {
    const rel = relToRoot(input.file_path ?? input.notebook_path);
    const blocked = checkEditPath(rel, process.env);
    if (blocked) return blocked;
    if (rel) {
      const findings = scanText(rel, newContentOf(tool, input));
      if (findings.length > 0) return `금지 패턴이 들어 있다:\n${formatFindings(findings)}`;
    }
  }
  return null;
}

/** 이 세션이 고친 파일 기록(post-edit.mjs 가 쓴다): git 공용 폴더의 app-claude-edits/<세션>.log */
function editLogPath(sessionId) {
  const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
    cwd: ROOT,
    encoding: "utf8",
  }).trim();
  return path.join(path.resolve(ROOT, common), "app-claude-edits", `${sessionId}.log`);
}

/** 다른 세션이 고치는 중일 수 있는 파일 간주 시간 */
const RECENT_MS = 15 * 60_000;

// 담거나 커밋하려는 파일 가운데 최근에 바뀌었는데 이 세션이 고친 기록이 없는 것
function foreignRecentFiles(command, sessionId) {
  const targets = stagingTargets(command);
  if (targets.length === 0 || !sessionId) return [];
  const git = (args) =>
    execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
  const files = new Set();
  for (const t of targets) {
    if (t.sub === "commit") git(["diff", "--cached", "--name-only"]).forEach((f) => files.add(f));
    if (t.paths.length > 0) {
      git(["ls-files", "-m", "-o", "--exclude-standard", "--", ...t.paths]).forEach((f) =>
        files.add(f),
      );
    }
  }
  let mine = new Set();
  try {
    mine = new Set(fs.readFileSync(editLogPath(sessionId), "utf8").split("\n").filter(Boolean));
  } catch {
    // 기록이 없으면 이 세션이 고친 파일이 없다
  }
  const now = Date.now();
  return [...files].filter((f) => {
    const abs = path.join(ROOT, f);
    // 생성물과 잠금 파일은 명령이 고치므로 기록이 없다
    if (mine.has(abs) || f === "pnpm-lock.yaml" || checkEditPath(f, { APP_RULES_UNLOCK: "1" }))
      return false;
    try {
      return now - fs.statSync(abs).mtimeMs < RECENT_MS;
    } catch {
      return false; // 지운 파일
    }
  });
}

function askReason(event) {
  if (event.tool_name !== "Bash") return null;
  const command = String(event.tool_input?.command ?? "");
  const reason = askBashCommand(command);
  if (reason) return reason;
  const foreign = foreignRecentFiles(command, event.session_id);
  if (foreign.length > 0) {
    return `이 세션이 고친 기록이 없는데 최근 15분 안에 바뀐 파일이 있다(다른 세션이 고치는 중일 수 있다): ${foreign.slice(0, 10).join(", ")}${foreign.length > 10 ? ` 외 ${foreign.length - 10}개` : ""}. 사용자에게 함께 커밋해도 되는지 묻는다.`;
  }
  return null;
}

try {
  const event = JSON.parse(await readStdin());
  const reason = decide(event);
  if (reason) {
    process.stderr.write(`[프로젝트 규칙] ${reason}\n`);
    process.exit(2);
  }
  const ask = askReason(event);
  if (ask) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "ask",
          permissionDecisionReason: `[프로젝트 규칙] ${ask}`,
        },
      }),
    );
  }
} catch (err) {
  // 훅 자체 오류로 작업을 막지는 않되, 알린다.
  process.stderr.write(`[프로젝트 규칙] 훅 오류: ${String(err)}\n`);
}
