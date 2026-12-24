#!/usr/bin/env node
// 규칙 검사 명령줄.
//   node packages/config/guard/cli.js staged          커밋할(스테이징된) 내용의 금지 패턴 검사(커밋 전 훅)
//   node packages/config/guard/cli.js all             추적 중인 모든 파일 검사(pnpm guard:scan, CI)
//   node packages/config/guard/cli.js commit-msg FILE 커밋 메시지 검사(commit-msg 훅)
// 실패하면 1 로 끝난다. 결과에는 규칙·파일·줄만 나온다(비밀값은 찍지 않는다).
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { checkCommitMessage } from "./commit-msg.js";
import { formatFindings, scanText, shouldSkip } from "./patterns.js";

const MAX_BYTES = 5 * 1024 * 1024;

function git(args, cwd) {
  return execFileSync("git", args, { cwd, maxBuffer: 256 * 1024 * 1024 });
}

const isBinary = (buf) => buf.subarray(0, 8000).includes(0);
const listZ = (buf) => buf.toString("utf8").split("\0").filter(Boolean);

function scanFiles(files, read) {
  return files
    .filter((rel) => !shouldSkip(rel))
    .flatMap((rel) => {
      const buf = read(rel);
      const readable = buf !== null && buf.length <= MAX_BYTES && !isBinary(buf);
      return scanText(rel, readable ? buf.toString("utf8") : ""); // 못 읽어도 파일 이름 규칙은 본다
    });
}

function run([cmd, arg]) {
  if (cmd === "commit-msg") {
    const errors = checkCommitMessage(readFileSync(arg, "utf8"));
    if (errors.length === 0) return 0;
    console.error("커밋 메시지 규칙 위반:\n" + errors.map((e) => `  - ${e}`).join("\n"));
    console.error("예: feat(api): 로그인 잠금 추가");
    return 1;
  }

  const root = git(["rev-parse", "--show-toplevel"], process.cwd()).toString().trim();
  let findings;
  if (cmd === "staged") {
    const files = listZ(git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"], root));
    findings = scanFiles(files, (rel) => {
      try {
        return git(["show", `:${rel}`], root);
      } catch {
        return null;
      }
    });
  } else if (cmd === "all") {
    findings = scanFiles(listZ(git(["ls-files", "-z"], root)), (rel) => {
      const abs = path.join(root, rel);
      return existsSync(abs) ? readFileSync(abs) : null;
    });
  } else {
    console.error("사용법: cli.js staged | all | commit-msg <file>");
    return 2;
  }
  if (findings.length === 0) return 0;
  console.error(`금지 패턴 ${findings.length}건:\n${formatFindings(findings)}`);
  return 1;
}

process.exitCode = run(process.argv.slice(2));
