// app-schema 명령줄. 엔티티 정의는 --model 파일로 주입받는다(실제 연결은 db 패키지 몫).
import { parseArgs } from "./cli-args.js";
import { COMMAND_HANDLERS, type CliDeps, type CliIo } from "./cli-commands.js";

export type { CliDeps, CliIo } from "./cli-commands.js";

export function usage(): string {
  return [
    "Usage: app-schema <command> [options]",
    "",
    "Commands:",
    "  preview   Show planned DDL, class (safe/caution/danger), and row impact without changing anything",
    "  apply     Apply schema changes per schema in order (danger requires approval)",
    "  watch     Watch model files and auto-apply safe changes to local dev DB (dev only)",
    "  approve   Write a danger change approval record",
    "  check     Fail if unapproved danger changes exist (for CI); list caution changes",
    "  snapshot  Write model as baseline snapshot JSON (for check --baseline)",
    "",
    "Options:",
    "  --model <file>        Model file (.json / .js / .mjs / .ts): DesiredModel or (schema) => DesiredModel",
    "  --schema <a,b>        Schema(s), repeatable or comma-separated",
    "  --db <url>            Database URL (defaults to DATABASE_URL)",
    "  --approvals <dir>     Approvals directory (default: db/approvals)",
    "  --actor <who>         Actor name (default: APP_SCHEMA_ACTOR or OS user)",
    "  --safe-only           apply: apply safe changes only",
    "  --stop-before <phase> apply: stop phased change before phase (move|contract)",
    "  --big-index-rows <n>  Treat add-index on tables with at least N rows as caution (default: 100000)",
    "  --watch <file>        watch: extra file to watch (default: --model file)",
    "  --baseline <file>     check: compare against baseline snapshot instead of DB (offline)",
    "  --key / --by / --reason   approve: change key, approver, reason",
    "  --out <file>          snapshot: output file path",
    "",
    "watch only starts when DB host is localhost/127.0.0.1 and APP_ENV=development",
  ].join("\n");
}

const defaultDeps = (): CliDeps => ({ env: process.env, cwd: process.cwd() });

/** CLI 진입점. 종료 코드를 돌려준다. */
export async function runCli(
  args: readonly string[],
  io: CliIo,
  deps: CliDeps = defaultDeps(),
): Promise<number> {
  const [command, ...rest] = args;
  if (command === undefined || command === "help" || command === "--help" || command === "-h") {
    io.out(usage());
    return 0;
  }
  const handler = COMMAND_HANDLERS[command];
  if (!handler) {
    io.err(`Unknown command: ${command}`);
    io.err(usage());
    return 1;
  }
  try {
    return await handler(parseArgs(rest), io, deps);
  } catch (e) {
    io.err(`app-schema ${command}: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
