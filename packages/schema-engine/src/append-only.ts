// 더하기만 하는 표(TableDef.appendOnly). 변경 기록처럼 고칠 수 없어야 하는 표에 DB 가 직접 거부하는 장치를 둔다.
//
// 장치: 스키마마다 함수 `_app_append_only()`(예외를 낸다) + 표마다 트리거 둘
//   - app_append_only           BEFORE UPDATE OR DELETE, 행마다
//   - app_append_only_truncate  BEFORE TRUNCATE, 문장마다
// 트리거 이름이 엔진의 표식이다(이름이 app_ 로 시작하는 트리거는 엔진 것). 둘 다 있어야 "걸려 있음"으로 본다.
// 더하기 = 안전(데이터를 바꾸지 않는다), 빼기 = 위험(기록을 고칠 수 있게 된다, 승인 필요).
// 주의: 걸린 표는 엔진의 2단계 변경 "옮기기"(UPDATE)도 거부된다 — 그런 변경은 장치를 빼는 승인과 함께 한다.
import { change, type TableCtx } from "./diff-context.js";
import { ident, qualified } from "./markers.js";
import type { TableDef } from "./model.js";
import type { Change } from "./types.js";

export const APPEND_ONLY_FUNCTION = "_app_append_only";
export const APPEND_ONLY_TRIGGERS = ["app_append_only", "app_append_only_truncate"] as const;

export function addAppendOnlySql(schema: string, table: string): string[] {
  const fn = qualified(schema, APPEND_ONLY_FUNCTION);
  const t = qualified(schema, table);
  const [row, trunc] = APPEND_ONLY_TRIGGERS;
  return [
    `CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $app$
BEGIN
  RAISE EXCEPTION 'append-only table %.%: % refused (변경 기록은 고칠 수 없습니다)', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = '42501';
END
$app$`,
    `DROP TRIGGER IF EXISTS ${ident(row)} ON ${t}`,
    `CREATE TRIGGER ${ident(row)} BEFORE UPDATE OR DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
    `DROP TRIGGER IF EXISTS ${ident(trunc)} ON ${t}`,
    `CREATE TRIGGER ${ident(trunc)} BEFORE TRUNCATE ON ${t} FOR EACH STATEMENT EXECUTE FUNCTION ${fn}()`,
  ];
}

export function addAppendOnlyChange(schema: string, t: TableDef, rows: number | null): Change {
  return change(
    {
      key: `add-append-only:${t.key}`,
      kind: "add-append-only",
      class: "safe",
      target: t.name,
      summary: "Add append-only triggers (block UPDATE, DELETE, TRUNCATE)",
      steps: [{ sql: addAppendOnlySql(schema, t.name) }],
    },
    rows,
  );
}

/** 이미 있는 표의 더하기 전용 장치 비교. */
export function diffAppendOnly(ctx: TableCtx): void {
  const want = ctx.t.appendOnly === true;
  const have = ctx.lt.appendOnly === true;
  if (want && !have) ctx.push(addAppendOnlyChange(ctx.schema, ctx.t, ctx.rows));
  if (!want && have) {
    const t = qualified(ctx.schema, ctx.t.name);
    ctx.push(
      change(
        {
          key: `drop-append-only:${ctx.t.key}`,
          kind: "drop-append-only",
          class: "danger",
          target: ctx.t.name,
          summary: "Drop append-only triggers — allows modifying or deleting audit rows",
          steps: [
            { sql: APPEND_ONLY_TRIGGERS.map((n) => `DROP TRIGGER IF EXISTS ${ident(n)} ON ${t}`) },
          ],
        },
        ctx.rows,
      ),
    );
  }
}
