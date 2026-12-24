// app-schema 명령 하나하나. 출력에 DB 주소(접속 정보)를 찍지 않는다.
import { writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { resolve } from "node:path";
import { DEFAULT_APPROVALS_DIR, loadApprovals, writeApproval } from "./approvals.js";
import { checkChanges } from "./check.js";
import type { ParsedArgs } from "./cli-args.js";
import { connectDb, type Db } from "./db.js";
import { diffSchema, type DiffOptions } from "./diff.js";
import { applyAll, planSchema, type ApplyOptions } from "./engine.js";
import { formatApplyResult, formatCheck, formatPlan } from "./format.js";
import { liveFromModel } from "./live.js";
import { loadModelFile } from "./load-model.js";
import { resolveModel, type ModelSource } from "./model.js";
import type { Change, Phase } from "./types.js";
import { startWatch } from "./watch.js";

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

export interface CliDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  /** watch 가 끝날 때를 정한다(기본: Ctrl+C). */
  readonly untilStopped?: () => Promise<void>;
}

type Handler = (a: ParsedArgs, io: CliIo, deps: CliDeps) => Promise<number>;

class UsageError extends Error {}

function need(a: ParsedArgs, name: string, hint = ""): string {
  const v = a.value(name);
  if (!v) throw new UsageError(`--${name} is required${hint}`);
  return v;
}

function schemas(a: ParsedArgs): string[] {
  const s = a.list("schema");
  if (s.length === 0) throw new UsageError("--schema is required");
  return s;
}

function dbUrl(a: ParsedArgs, deps: CliDeps): string {
  const url = a.value("db") ?? deps.env.DATABASE_URL;
  if (!url) throw new UsageError("Database URL is not set (use --db or DATABASE_URL)");
  return url;
}

function diffOpts(a: ParsedArgs): DiffOptions {
  const n = a.value("big-index-rows");
  return n ? { bigIndexRows: Number(n) } : {};
}

function actor(a: ParsedArgs, deps: CliDeps): string {
  return a.value("actor") ?? deps.env.APP_SCHEMA_ACTOR ?? userInfo().username;
}

async function model(a: ParsedArgs, deps: CliDeps): Promise<ModelSource> {
  return loadModelFile(resolve(deps.cwd, need(a, "model")));
}

async function withDb<T>(url: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const db = await connectDb(url);
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

const preview: Handler = async (a, io, deps) => {
  const url = dbUrl(a, deps);
  const list = schemas(a);
  const src = await model(a, deps);
  await withDb(url, async (db) => {
    for (const s of list) formatPlan(await planSchema(db, s, src, diffOpts(a))).forEach(io.out);
  });
  return 0;
};

const apply: Handler = async (a, io, deps) => {
  const url = dbUrl(a, deps);
  const list = schemas(a);
  const src = await model(a, deps);
  const stop = a.value("stop-before");
  if (stop && stop !== "move" && stop !== "contract")
    throw new UsageError("--stop-before must be move or contract");
  const opts: ApplyOptions = {
    ...diffOpts(a),
    actor: actor(a, deps),
    approvals: await loadApprovals(
      resolve(deps.cwd, a.value("approvals") ?? DEFAULT_APPROVALS_DIR),
    ),
    ...(a.flag("safe-only") ? { allow: ["safe"] as const } : {}),
    ...(stop ? { stopBefore: stop as Phase } : {}),
  };
  const r = await withDb(url, async (db) => {
    for (const s of list) formatPlan(await planSchema(db, s, src, opts)).forEach(io.out);
    return applyAll(db, list, src, opts);
  });
  r.results.flatMap(formatApplyResult).forEach(io.out);
  if (r.stoppedAt)
    io.err(`Stopped on failure at ${r.stoppedAt}. Not run: ${r.notRun.join(", ") || "none"}`);
  return r.ok ? 0 : 1;
};

const watch: Handler = async (a, io, deps) => {
  const file = resolve(deps.cwd, need(a, "model"));
  const files = [file, ...a.list("watch").map((f) => resolve(deps.cwd, f))];
  const handle = await startWatch({
    dbUrl: dbUrl(a, deps),
    env: deps.env,
    schemas: schemas(a),
    files,
    loadModel: () => loadModelFile(file),
    actor: `watch:${actor(a, deps)}`,
    ...diffOpts(a),
    onEvent: (e) => {
      if (e.type === "applied")
        e.changes.forEach((c) => io.out(`[${e.schema}] Auto-applied (safe): ${c.key}`));
      if (e.type === "pending")
        e.changes.forEach((c) =>
          io.err(
            `[${e.schema}] Not applied (${c.class === "danger" ? "danger — approval required" : c.class === "caution" ? "caution — run preview then apply" : "review required"}): ${c.key} ${c.summary}`,
          ),
        );
      if (e.type === "error") io.err(`[${e.schema ?? "-"}] Error: ${e.error}`);
    },
  });
  io.out(`Watching: ${files.join(", ")} (Ctrl+C to stop)`);
  await (
    deps.untilStopped ?? (() => new Promise<void>((r) => process.once("SIGINT", () => r())))
  )();
  await handle.close();
  return 0;
};

const approve: Handler = async (a, io, deps) => {
  const path = await writeApproval(
    resolve(deps.cwd, a.value("approvals") ?? DEFAULT_APPROVALS_DIR),
    {
      changeKey: need(a, "key"),
      approvedBy: need(a, "by"),
      reason: need(a, "reason"),
    },
  );
  io.out(`Wrote approval record: ${path}`);
  return 0;
};

const check: Handler = async (a, io, deps) => {
  const src = await model(a, deps);
  const approvals = await loadApprovals(
    resolve(deps.cwd, a.value("approvals") ?? DEFAULT_APPROVALS_DIR),
  );
  const changes: Change[] = [];
  const baseline = a.value("baseline");
  if (baseline) {
    const base = await loadModelFile(resolve(deps.cwd, baseline));
    for (const s of a.list("schema").length > 0 ? a.list("schema") : ["baseline"]) {
      const live = liveFromModel(await resolveModel(base, s), s, null);
      changes.push(...diffSchema(await resolveModel(src, s), live, diffOpts(a)));
    }
  } else {
    const list = schemas(a);
    await withDb(dbUrl(a, deps), async (db) => {
      for (const s of list) changes.push(...(await planSchema(db, s, src, diffOpts(a))).changes);
    });
  }
  const report = checkChanges(changes, approvals);
  formatCheck(report).forEach(report.ok ? io.out : io.err);
  return report.ok ? 0 : 1;
};

const snapshot: Handler = async (a, io, deps) => {
  const out = resolve(deps.cwd, need(a, "out"));
  const m = await resolveModel(await model(a, deps), a.value("schema") ?? "baseline");
  await writeFile(out, `${JSON.stringify(m, null, 2)}\n`, "utf8");
  io.out(`Wrote baseline snapshot: ${out}`);
  return 0;
};

export const COMMAND_HANDLERS: Readonly<Record<string, Handler>> = {
  preview,
  apply,
  watch,
  approve,
  check,
  snapshot,
};
