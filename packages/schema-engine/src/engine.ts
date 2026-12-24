// 엔진 진입점: 미리 실행(planSchema), 적용(applySchema), 여러 회사 차례 적용(applyAll).
import { randomUUID } from "node:crypto";
import { APPLY_LOG_OWNER_KEY, applyLogBlocker } from "./access.js";
import type { Approvals } from "./approvals.js";
import type { Db } from "./db.js";
import { diffSchema, unmanagedNotes, type DiffOptions } from "./diff.js";
import { introspectSchema } from "./introspect.js";
import { ensureLogTableSql, lastDangerApplied, writeLog } from "./log.js";
import { resolveModel, type ModelSource } from "./model.js";
import type { Change, ChangeClass, Phase } from "./types.js";

export interface SchemaPlan {
  readonly schema: string;
  readonly changes: readonly Change[];
  readonly notes: readonly string[];
  /** 바꿀 일이 있어도 적용하면 안 되는 까닭(적용 기록표를 쓸 수 없을 때). notes 에도 있다. */
  readonly blocker?: string;
}

/** 미리 실행: 무엇을 할지(DDL·분류·영향 행 수)만 돌려준다. 읽기 전용 트랜잭션 안에서 읽기만 한다. */
export async function planSchema(
  db: Db,
  schema: string,
  source: ModelSource,
  opts: DiffOptions = {},
): Promise<SchemaPlan> {
  const model = await resolveModel(source, schema);
  await db.query("BEGIN TRANSACTION READ ONLY");
  try {
    const live = await introspectSchema(
      db,
      schema,
      model.access,
      (model.collations ?? []).map((c) => c.name),
    );
    const changes: Change[] = [];
    for (const c of diffSchema(model, live, opts)) changes.push(await measure(db, c));
    const notes = unmanagedNotes(live, changes);
    const blocker = applyLogBlocker(model, live);
    if (!blocker) return { schema, changes, notes };
    return { schema, changes, notes: [...notes, blocker], blocker };
  } finally {
    await db.query("ROLLBACK");
  }
}

/** 영향 행 수를 센다. 세기 하나가 실패해도 그 앞으로만 되돌려, 같은 트랜잭션의 뒤 세기까지 실패하지 않게 한다 */
export async function measure(db: Db, c: Change): Promise<Change> {
  if (!c.impactSql) return c;
  await db.query("SAVEPOINT app_measure");
  try {
    const r = await db.query<{ n: string }>(c.impactSql);
    await db.query("RELEASE SAVEPOINT app_measure");
    const affected = Number(r[0]?.n ?? 0);
    const note =
      c.blockedByAffected && affected > 0
        ? { note: `${affected} rows have duplicate values — apply will stop until they are fixed` }
        : {};
    return { ...c, impact: { ...c.impact, affected, ...note } };
  } catch (e) {
    await db.query("ROLLBACK TO SAVEPOINT app_measure");
    await db.query("RELEASE SAVEPOINT app_measure");
    return {
      ...c,
      impact: { ...c.impact, affected: null, note: `Failed to count affected rows: ${errText(e)}` },
    };
  }
}

/** 겹친 값이 있거나 겹친 값을 세지 못해 만들면 안 되는 유일 색인(세지 못한 것은 「없음」이 아니다). 없으면 null */
export function duplicateConflict(
  changes: readonly Change[],
): { readonly error: string; readonly failedChange: string } | null {
  const conflicts = changes.filter((c) => c.blockedByAffected && c.impact.affected !== 0);
  const first = conflicts[0];
  if (!first) return null;
  const counted = conflicts.filter((c) => c.impact.affected);
  const failed = conflicts.filter((c) => !c.impact.affected);
  const parts = [
    ...(counted.length
      ? [
          `Duplicate values block unique index: ${counted
            .map((c) => `${c.target} (${c.impact.affected} rows)`)
            .join(", ")}`,
        ]
      : []),
    ...(failed.length
      ? [
          `Could not count duplicate values for unique index: ${failed
            .map((c) => `${c.target} (${c.impact.note ?? "unknown"})`)
            .join(", ")}`,
        ]
      : []),
  ];
  return { error: `${parts.join(". ")}. Nothing was applied`, failedChange: first.key };
}

export type SkipReason =
  "not-approved" | "approval-used" | "class-not-allowed" | "unsupported" | "stopped";

export interface ApplyOptions extends DiffOptions {
  /** 누가 적용했는지(기록표에 남는다). */
  readonly actor: string;
  /** 위험 변경 승인 기록. 여기 있는 위험 변경만 적용한다. 승인 하나는 스키마마다 한 번만 먹는다(그 뒤엔 다시 승인). */
  readonly approvals?: Approvals;
  /** 적용할 분류. 기본은 셋 다(위험은 승인된 것만). 감시는 ["safe"]. */
  readonly allow?: readonly ChangeClass[];
  /** 2단계 변경을 이 단계 앞에서 멈춘다(예: "contract" — 옛 칸을 남겨 두고 배포 뒤 다시 실행). */
  readonly stopBefore?: Phase;
}

export interface SchemaApplyResult {
  readonly schema: string;
  /** unchanged: 바꿀 것 없음 / applied / blocked: 일부를 승인·분류 때문에 건너뜀 / partial: stopBefore 에서 멈춤 / failed */
  readonly status: "unchanged" | "applied" | "blocked" | "partial" | "failed";
  readonly plan: SchemaPlan;
  readonly applied: readonly Change[];
  readonly skipped: ReadonlyArray<{ change: Change; reason: SkipReason }>;
  readonly error?: string;
  readonly failedChange?: string;
}

export async function applySchema(
  db: Db,
  schema: string,
  source: ModelSource,
  opts: ApplyOptions,
): Promise<SchemaApplyResult> {
  if (!opts.actor.trim()) throw new Error("Actor is required");
  const lockKey = `app-schema:${schema}`;
  await db.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [lockKey]);
  try {
    return await applyLocked(db, schema, source, opts);
  } finally {
    await db.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [lockKey]);
  }
}

async function applyLocked(
  db: Db,
  schema: string,
  source: ModelSource,
  opts: ApplyOptions,
): Promise<SchemaApplyResult> {
  const plan = await planSchema(db, schema, source, opts);
  const allow = new Set<ChangeClass>(opts.allow ?? ["safe", "caution", "danger"]);
  const applied: Change[] = [];
  const skipped: Array<{ change: Change; reason: SkipReason }> = [];
  const runId = randomUUID();
  let logReady = false;
  const result = (status: SchemaApplyResult["status"], extra: Partial<SchemaApplyResult> = {}) => ({
    schema,
    status,
    plan,
    applied,
    skipped,
    ...extra,
  });
  if (plan.changes.length === 0) return result("unchanged");
  if (plan.blocker) {
    return result("failed", { error: plan.blocker, failedChange: APPLY_LOG_OWNER_KEY });
  }

  const usedAt = opts.approvals?.size ? await lastDangerApplied(db, schema) : new Map();
  const skipOf = (c: Change) => skipReason(c, allow, opts.approvals, usedAt);
  // 겹친 값이 있거나 세지 못한 유일 색인은 앞 변경이 커밋되기 전에 알린다(단계마다 커밋이라 도중에 알면 늦다)
  const conflict = duplicateConflict(plan.changes.filter((c) => !skipOf(c)));
  if (conflict) return result("failed", conflict);

  const queue = [...plan.changes];
  while (queue.length > 0) {
    const c = queue.shift()!;
    const reason = skipOf(c);
    if (reason) {
      skipped.push({ change: c, reason });
      continue;
    }
    for (const step of c.steps) {
      if (opts.stopBefore && step.phase === opts.stopBefore) {
        skipped.push({ change: c, reason: "stopped" });
        for (const rest of queue) skipped.push({ change: rest, reason: "stopped" });
        return result("partial");
      }
      if (!logReady && c.kind !== "create-schema") {
        await db.query(ensureLogTableSql(schema));
        logReady = true;
      }
      const entry = {
        runId,
        actor: opts.actor,
        changeKey: c.key,
        changeKind: c.kind,
        changeClass: c.class,
        phase: step.phase ?? null,
        ddl: step.sql.join(";\n"),
      };
      try {
        await db.query("BEGIN");
        for (const sql of step.sql) await db.query(sql);
        if (c.kind === "create-schema") {
          await db.query(ensureLogTableSql(schema));
          logReady = true;
        }
        await writeLog(db, schema, { ...entry, result: "applied", error: null });
        await db.query("COMMIT");
      } catch (e) {
        await db.query("ROLLBACK");
        const error = errText(e);
        // 실패 기록을 못 남겨도 실패의 진짜 까닭을 돌려준다
        if (logReady) {
          await writeLog(db, schema, { ...entry, result: "failed", error }).catch(() => undefined);
        }
        return result("failed", { error, failedChange: c.key });
      }
    }
    applied.push(c);
  }
  return result(skipped.length > 0 ? "blocked" : "applied");
}

function skipReason(
  c: Change,
  allow: ReadonlySet<ChangeClass>,
  approvals: Approvals | undefined,
  usedAt: ReadonlyMap<string, Date>,
): SkipReason | null {
  if (!c.applicable) return "unsupported";
  if (!allow.has(c.class)) return "class-not-allowed";
  if (c.class !== "danger") return null;
  const approval = approvals?.get(c.key);
  if (!approval) return "not-approved";
  const used = usedAt.get(c.key);
  return used && used.getTime() > Date.parse(approval.approvedAt) ? "approval-used" : null;
}

export interface MultiApplyResult {
  /** 모든 회사가 applied/unchanged 면 true. */
  readonly ok: boolean;
  readonly results: readonly SchemaApplyResult[];
  /** 실패해서 멈춘 스키마. */
  readonly stoppedAt?: string;
  /** 실패 때문에 돌지 않은 스키마. */
  readonly notRun: readonly string[];
}

/** 모든 스키마에 차례로 적용한다. 한 회사가 실패하면 멈추고 보고한다. */
export async function applyAll(
  db: Db,
  schemas: readonly string[],
  source: ModelSource,
  opts: ApplyOptions,
): Promise<MultiApplyResult> {
  const results: SchemaApplyResult[] = [];
  for (const [i, schema] of schemas.entries()) {
    const r = await applySchema(db, schema, source, opts);
    results.push(r);
    if (r.status === "failed") {
      return { ok: false, results, stoppedAt: schema, notRun: schemas.slice(i + 1) };
    }
  }
  const ok = results.every((r) => r.status === "applied" || r.status === "unchanged");
  return { ok, results, notRun: [] };
}

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
