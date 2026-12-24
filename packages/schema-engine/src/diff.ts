// 원하는 상태와 DB 현재 상태를 안정 키로 비교해 변경 목록을 만든다. DB 를 읽지 않는 순수 함수다.
import { createModelIndexSql, createTableSql } from "./ddl.js";
import { diffColumns } from "./diff-columns.js";
import { change, countSql, RANK, type TableCtx } from "./diff-context.js";
import { diffIndexes } from "./diff-indexes.js";
import { diffAccess } from "./access.js";
import { addAppendOnlyChange, diffAppendOnly } from "./append-only.js";
import { diffCollations } from "./collations.js";
import { ident, LOG_TABLE, qualified } from "./markers.js";
import { validateModel, type DesiredModel } from "./model.js";
import type { Change, LiveSchema, LiveTable } from "./types.js";

export interface DiffOptions {
  /** 이 행 수 이상인 표에 색인을 더하면 주의로 본다. 기본 100,000. */
  readonly bigIndexRows?: number;
}

export const DEFAULT_BIG_INDEX_ROWS = 100_000;

export function diffSchema(
  model: DesiredModel,
  live: LiveSchema,
  opts: DiffOptions = {},
): Change[] {
  validateModel(model);
  const schema = live.schema;
  const bigIndexRows = opts.bigIndexRows ?? DEFAULT_BIG_INDEX_ROWS;
  const ranked: Array<{ rank: number; seq: number; change: Change }> = [];
  const push = (c: Change, rank = RANK[c.kind]) =>
    ranked.push({ rank, seq: ranked.length, change: c });

  if (!live.exists) {
    push(
      change(
        {
          key: "create-schema",
          kind: "create-schema",
          class: "safe",
          target: schema,
          summary: "Create schema",
          steps: [{ sql: [`CREATE SCHEMA ${ident(schema)}`] }],
        },
        0,
      ),
    );
  }
  diffCollations(model, live, (c) => push(c));
  const liveByKey = new Map<string, LiveTable>();
  for (const lt of live.tables) if (lt.key && !liveByKey.has(lt.key)) liveByKey.set(lt.key, lt);

  for (const t of model.tables) {
    const lt = liveByKey.get(t.key);
    if (!lt) {
      push(
        change(
          {
            key: `create-table:${t.key}`,
            kind: "create-table",
            class: "safe",
            target: t.name,
            summary: "Create table",
            steps: [{ sql: createTableSql(schema, t) }],
          },
          0,
        ),
      );
      for (const i of t.indexes ?? []) {
        push(
          change(
            {
              key: `add-index:${t.key}.${i.key}`,
              kind: "add-index",
              class: "safe",
              target: i.name,
              summary: "Add index",
              steps: [{ sql: createModelIndexSql(schema, t, i) }],
            },
            0,
          ),
        );
      }
      if (t.appendOnly) push(addAppendOnlyChange(schema, t, 0));
      continue;
    }
    if (lt.name !== t.name) {
      push(
        change(
          {
            key: `rename-table:${t.key}`,
            kind: "rename-table",
            class: "safe",
            target: lt.name,
            summary: `Rename table ${lt.name} -> ${t.name}`,
            steps: [
              { sql: [`ALTER TABLE ${qualified(schema, lt.name)} RENAME TO ${ident(t.name)}`] },
            ],
          },
          lt.rowCount,
        ),
      );
    }
    const ctx: TableCtx = {
      schema,
      t,
      lt,
      rows: lt.rowCount,
      hasRows: lt.rowCount === null || lt.rowCount > 0,
      bigIndexRows,
      push,
    };
    diffColumns(ctx);
    diffIndexes(ctx);
    diffAppendOnly(ctx);
  }

  const wanted = new Set(model.tables.map((t) => t.key));
  for (const lt of liveByKey.values()) {
    if (wanted.has(lt.key!)) continue;
    push(
      change(
        {
          key: `drop-table:${lt.key}`,
          kind: "drop-table",
          class: "danger",
          target: lt.name,
          summary: "Drop table — all rows will be lost",
          steps: [{ sql: [`DROP TABLE ${qualified(schema, lt.name)}`] }],
          impactSql: countSql(qualified(schema, lt.name)),
        },
        lt.rowCount,
      ),
    );
  }
  diffAccess(model, live, (c) => push(c));
  return ranked.sort((a, b) => a.rank - b.rank || a.seq - b.seq).map((r) => r.change);
}

/** 엔진이 관리하지 않는(안정 키 표식이 없는) 표·칸 알림과 변경이 단 알림(Change.notes). 건드리지 않는다. */
export function unmanagedNotes(live: LiveSchema, changes: readonly Change[] = []): string[] {
  const notes: string[] = [];
  for (const lt of live.tables) {
    if (lt.name === LOG_TABLE) continue;
    if (!lt.key) {
      notes.push(`Unmanaged table (no stable key): ${lt.name}`);
      continue;
    }
    for (const c of lt.columns) {
      if (!c.key) notes.push(`Unmanaged column (no stable key): ${lt.name}.${c.name}`);
    }
  }
  for (const c of changes) notes.push(...(c.notes ?? []));
  return notes;
}
