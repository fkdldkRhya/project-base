#!/usr/bin/env node
// Claude Code PostToolUse 훅: 고친 파일을 바로 검사한다(금지 패턴, 포맷, 그 워크스페이스 린트).
// 문제가 있으면 stderr 에 쓰고 2 로 끝내 Claude 에게 알린다.
// 고친 파일을 세션별 기록에 더한다(커밋 때 다른 세션 파일을 가려내는 데 쓴다 — pre-tool.mjs).
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatFindings, scanText } from "../../packages/config/guard/patterns.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LINTABLE = /\.(c|m)?(j|t)sx?$/;

async function readStdin() {
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 90_000 });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

const event = JSON.parse(await readStdin());
const file = event.tool_input?.file_path;
const abs = file ? path.resolve(ROOT, file) : null;
const rel = abs ? path.relative(ROOT, abs).split(path.sep).join("/") : null;

if (abs && rel && !rel.startsWith("..") && event.session_id) {
  try {
    const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: ROOT,
      encoding: "utf8",
    }).trim();
    const dir = path.join(path.resolve(ROOT, common), "app-claude-edits");
    mkdirSync(dir, { recursive: true });
    appendFileSync(path.join(dir, `${event.session_id}.log`), `${abs}\n`);
  } catch {
    // 기록을 못 남겨도 검사는 한다(커밋 때 한 번 더 물을 뿐이다)
  }
}

if (abs && rel && !rel.startsWith("..") && existsSync(abs)) {
  const problems = [];

  const findings = scanText(rel, readFileSync(abs, "utf8"));
  if (findings.length > 0) problems.push(`금지 패턴:\n${formatFindings(findings)}`);

  const prettier = run(
    "pnpm",
    ["exec", "prettier", "--check", "--ignore-unknown", "--log-level", "warn", rel],
    ROOT,
  );
  if (!prettier.ok) problems.push(`포맷(prettier --write 로 고친다):\n${prettier.out}`);

  const ws = /^(apps|packages)\/[^/]+/.exec(rel);
  if (ws && LINTABLE.test(rel)) {
    const wsDir = path.join(ROOT, ws[0]);
    const lint = run("pnpm", ["exec", "eslint", path.relative(wsDir, abs)], wsDir);
    if (!lint.ok) problems.push(`린트:\n${lint.out}`);
  }

  if (problems.length > 0) {
    process.stderr.write(`[프로젝트 검사] ${rel}\n${problems.join("\n\n")}\n`);
    process.exit(2);
  }
}
