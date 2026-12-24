// DB 구조 바꾸기 명령(pnpm db:*). DB 변경 엔진(packages/schema-engine)에 표 정의와 승인 기록 자리를 넘긴다.
//   plan 미리보기 · apply 적용 · watch 안전 변경 자동 적용(개발만) · approve 위험 변경 승인 기록
//   check 승인 없는 위험 변경이 있으면 실패(DB 없이 baseline.json 과 비교, CI) · snapshot baseline.json 다시 쓰기
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MODEL = ["--model", "packages/db/src/model.ts"];
const SCHEMA = ["--schema", "app"];
const APPROVALS = ["--approvals", "packages/db/schema-changes/approvals"];
const BASELINE = "packages/db/schema-changes/baseline.json";

const COMMANDS = {
  plan: ["preview", ...MODEL, ...SCHEMA],
  apply: ["apply", ...MODEL, ...SCHEMA, ...APPROVALS],
  watch: ["watch", ...MODEL, ...SCHEMA],
  approve: ["approve", ...APPROVALS],
  check: ["check", ...MODEL, ...SCHEMA, ...APPROVALS, "--baseline", BASELINE],
  snapshot: ["snapshot", ...MODEL, ...SCHEMA, "--out", BASELINE],
};

const [command, ...rest] = process.argv.slice(2);
if (!Object.hasOwn(COMMANDS, command ?? "")) {
  console.error(`Usage: node scripts/db.mjs <${Object.keys(COMMANDS).join("|")}> [options]`);
  process.exit(2);
}

function run(cmd, args, shell = false) {
  const { status, error } = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", shell });
  if (error) console.error(error.message);
  if (status !== 0) process.exit(status ?? 1);
}
const engine = (args) =>
  run(process.execPath, [
    "--env-file-if-exists=.env.local",
    "packages/schema-engine/bin/app-schema.js",
    ...args,
  ]);

run("pnpm exec turbo run build --filter=@app/schema-engine --output-logs=errors-only", [], true);
// 기준을 새로 쓰면 그 전의 차이가 사라진다 — 승인 없는 위험 변경이 묻히지 않게 먼저 검사한다
if (command === "snapshot") engine(COMMANDS.check);
engine([...COMMANDS[command], ...rest]);
