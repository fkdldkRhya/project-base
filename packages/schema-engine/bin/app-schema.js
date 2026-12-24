#!/usr/bin/env node
// app-schema bin 진입점. 빌드된 dist 를 부른다(`pnpm --filter @app/schema-engine build` 필요).
import { runCli } from "../dist/cli.js";

process.exitCode = await runCli(process.argv.slice(2), {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});
