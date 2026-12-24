// 스키마마다 두는 적용 기록표(무엇을, 언제, 누가, 결과).
// 엔진 자신의 표라 안정 키 표식이 없고 비교 대상에서 빠진다.
import type { Db } from "./db.js";
import { LOG_TABLE, qualified } from "./markers.js";

export interface LogEntry {
  readonly id: number;
  readonly runId: string;
  readonly appliedAt: Date;
  readonly actor: string;
  readonly changeKey: string;
  readonly changeKind: string;
  readonly changeClass: string;
  readonly phase: string | null;
  readonly ddl: string;
  readonly result: "applied" | "failed";
  readonly error: string | null;
}

export type NewLogEntry = Omit<LogEntry, "id" | "appliedAt">;

export function ensureLogTableSql(schema: string): string {
  return `CREATE TABLE IF NOT EXISTS ${qualified(schema, LOG_TABLE)} (
  id bigserial PRIMARY KEY,
  run_id text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL,
  change_key text NOT NULL,
  change_kind text NOT NULL,
  change_class text NOT NULL,
  phase text,
  ddl text NOT NULL,
  result text NOT NULL CHECK (result IN ('applied', 'failed')),
  error text
)`;
}

export async function writeLog(db: Db, schema: string, e: NewLogEntry): Promise<void> {
  await db.query(
    `INSERT INTO ${qualified(schema, LOG_TABLE)}
       (run_id, actor, change_key, change_kind, change_class, phase, ddl, result, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [e.runId, e.actor, e.changeKey, e.changeKind, e.changeClass, e.phase, e.ddl, e.result, e.error],
  );
}

/**
 * 위험 변경마다 마지막으로 끝까지 적용한 때(변경 키 → 시각). 승인이 이미 쓰였는지 가른다.
 * 2단계 변경은 좁히기까지 돌아야 끝이다 — 좁히기 앞에서 멈춘 것은 같은 승인으로 잇는다.
 */
export async function lastDangerApplied(db: Db, schema: string): Promise<Map<string, Date>> {
  const [log] = await db.query<{ t: string | null }>(`SELECT to_regclass($1)::text AS t`, [
    qualified(schema, LOG_TABLE),
  ]);
  if (!log?.t) return new Map();
  const rows = await db.query<{ change_key: string; at: Date }>(
    `SELECT change_key, max(applied_at) AS at FROM ${qualified(schema, LOG_TABLE)}
      WHERE result = 'applied' AND change_class = 'danger' AND (phase IS NULL OR phase = 'contract')
      GROUP BY change_key`,
  );
  return new Map(rows.map((r) => [r.change_key, r.at]));
}

interface Row {
  id: string;
  run_id: string;
  applied_at: Date;
  actor: string;
  change_key: string;
  change_kind: string;
  change_class: string;
  phase: string | null;
  ddl: string;
  result: "applied" | "failed";
  error: string | null;
}

/** 기록표를 읽는다. 기록표가 없으면 빈 목록(읽기만 하고 만들지 않는다). */
export async function readApplyLog(db: Db, schema: string): Promise<LogEntry[]> {
  const exists = await db.query(
    `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2`,
    [schema, LOG_TABLE],
  );
  if (exists.length === 0) return [];
  const rows = await db.query<Row>(`SELECT * FROM ${qualified(schema, LOG_TABLE)} ORDER BY id`);
  return rows.map((r) => ({
    id: Number(r.id),
    runId: r.run_id,
    appliedAt: r.applied_at,
    actor: r.actor,
    changeKey: r.change_key,
    changeKind: r.change_kind,
    changeClass: r.change_class,
    phase: r.phase,
    ddl: r.ddl,
    result: r.result,
    error: r.error,
  }));
}
