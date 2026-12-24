// 한 표의 색인 차이: 추가(큰 표면 주의)·이름 바꾸기·다시 만들기·삭제.
// 유일 색인을 지우거나, 유일 아님으로 또는 다른 조건의 부분 색인으로 다시 만드는 것은 위험이다 — 승인 없이 중복 방지가 사라지지 않게 한다.
// 유일 색인을 만드는 변경은 지금 겹친 행을 센다(duplicateRowsSql) — 있으면 적용이 아무것도 하기 전에 멈춘다(engine.ts).
import { createModelIndexSql, indexExpressionSql, normalizedExpressionForms } from "./ddl.js";
import { change, type TableCtx } from "./diff-context.js";
import { conditionSql, sameWhere } from "./index-where.js";
import { ident, qualified } from "./markers.js";
import type { IndexDef } from "./model.js";
import type { Change, LiveIndex, LiveTable } from "./types.js";

export function diffIndexes(ctx: TableCtx): void {
  const { schema, t, lt } = ctx;
  const liveByKey = new Map<string, LiveIndex>();
  for (const i of lt.indexes) if (i.key) liveByKey.set(i.key, i);
  const big = ctx.rows === null || ctx.rows >= ctx.bigIndexRows;
  for (const i of t.indexes ?? []) {
    const live = liveByKey.get(i.key);
    const id = `${t.key}.${i.key}`;
    if (!live) {
      ctx.push(
        change(
          {
            key: `add-index:${id}`,
            kind: "add-index",
            class: big ? "caution" : "safe",
            target: i.name,
            summary: big ? "Add index on large table — blocks writes while building" : "Add index",
            steps: [{ sql: createModelIndexSql(schema, t, i) }],
            ...duplicateCheck(ctx, i),
          },
          ctx.rows,
        ),
      );
      continue;
    }
    if (!sameShape(i, live, lt)) {
      const danger = losesUnique(i, live, lt);
      ctx.push(
        change(
          {
            key: `recreate-index:${id}`,
            kind: "recreate-index",
            class: danger ? "danger" : "caution",
            target: i.name,
            summary: !danger
              ? "Recreate index due to definition change"
              : i.unique
                ? "Recreate unique index with a different condition — duplicate values outside it will no longer be blocked"
                : "Recreate unique index as non-unique — duplicate values will no longer be blocked",
            steps: [
              {
                sql: [
                  `DROP INDEX IF EXISTS ${qualified(schema, live.name)}`,
                  ...(live.name !== i.name
                    ? [`DROP INDEX IF EXISTS ${qualified(schema, i.name)}`]
                    : []),
                  ...createModelIndexSql(schema, t, i),
                ],
              },
            ],
            ...duplicateCheck(ctx, i),
          },
          ctx.rows,
        ),
      );
    } else if (live.name !== i.name) {
      ctx.push(
        change(
          {
            key: `rename-index:${id}`,
            kind: "rename-index",
            class: "safe",
            target: live.name,
            summary: `Rename index ${live.name} -> ${i.name}`,
            steps: [
              {
                sql: [`ALTER INDEX ${qualified(schema, live.name)} RENAME TO ${ident(i.name)}`],
              },
            ],
          },
          ctx.rows,
        ),
      );
    }
  }
  const wanted = new Set((t.indexes ?? []).map((i) => i.key));
  for (const live of lt.indexes) {
    if (!live.key || wanted.has(live.key)) continue;
    ctx.push(
      change(
        {
          key: `drop-index:${t.key}.${live.key}`,
          kind: "drop-index",
          class: live.unique ? "danger" : "caution",
          target: live.name,
          summary: live.unique
            ? "Drop unique index — duplicate values will no longer be blocked"
            : "Drop index — may slow queries",
          steps: [{ sql: [`DROP INDEX ${qualified(schema, live.name)}`] }],
        },
        ctx.rows,
      ),
    );
  }
}

/** 키로 DB 칸 이름 찾기 — 2단계 이름 바꾸기 중에는 옛 칸·새 칸이 같은 키라 여럿일 수 있다 */
const namesIn = (lt: LiveTable) => (key: string) =>
  lt.columns.filter((c) => c.key === key).map((c) => c.name);

function sameCondition(i: IndexDef, live: LiveIndex, lt: LiveTable): boolean {
  if (!i.where) return !live.predicate;
  return !!live.predicate && sameWhere(live.predicate, i.where, namesIn(lt));
}

/** 정의대로 다시 만들면 지금 막던 겹침이 풀리나: 유일이 빠지거나, 조건이 생기거나 달라진다(조건을 없애는 것은 더 막는 쪽) */
export function losesUnique(i: IndexDef, live: LiveIndex, lt: LiveTable): boolean {
  if (!live.unique) return false;
  return i.unique !== true || (i.where !== undefined && !sameCondition(i, live, lt));
}

function duplicateCheck(
  ctx: TableCtx,
  i: IndexDef,
): Partial<Pick<Change, "impactSql" | "blockedByAffected">> {
  const impactSql = i.unique ? duplicateRowsSql(ctx, i) : undefined;
  return impactSql ? { impactSql, blockedByAffected: true } : {};
}

/**
 * 이 유일 색인에 걸릴 겹친 행 수를 지금 DB 이름으로 센다. 키에 NULL 이 있는 행은 서로 다르므로 빼고, 부분 색인이면 조건에 맞는 행만.
 * 이 계획에서 새로 더하는 칸은 기존 행에서 NULL 이다. 그 칸에 기본값·identity 가 있으면 미리 셀 수 없어 undefined.
 */
function duplicateRowsSql(ctx: TableCtx, i: IndexDef): string | undefined {
  const { t, lt } = ctx;
  const live = (key: string) => {
    const same = lt.columns.filter((c) => c.key === key);
    return (same.find((c) => c.stage !== "expand") ?? same[0])?.name;
  };
  const keys: string[] = [];
  for (const k of i.expression ? [i.expression.column] : i.columns) {
    const name = live(k);
    if (name === undefined) return undefined; // 새 칸: 모두 NULL 이라 겹치지 않거나, 기본값이라 셀 수 없다
    keys.push(i.expression ? `(${indexExpressionSql(name, i.expression)})` : ident(name));
  }
  const conditions = keys.map((k) => `${k} IS NOT NULL`);
  for (const c of i.where ?? []) {
    const name = live(c.column);
    if (name !== undefined) conditions.push(conditionSql(ident(name), c));
    else {
      const def = t.columns.find((x) => x.key === c.column)!;
      const allNull = def.default === undefined && def.identity !== true;
      if (!allNull || c.kind !== "is-null") return undefined;
    }
  }
  return (
    `SELECT coalesce(sum(d.n), 0)::bigint AS n FROM (SELECT count(*) AS n FROM ${qualified(ctx.schema, lt.name)}` +
    ` WHERE ${conditions.join(" AND ")} GROUP BY ${keys.join(", ")} HAVING count(*) > 1) d`
  );
}

/** DB 의 색인이 정의와 같은 꼴인가(이름은 보지 않는다) */
export function sameShape(i: IndexDef, live: LiveIndex, lt: LiveTable): boolean {
  const colKeyOf = (name: string) => lt.columns.find((c) => c.name === name)?.key ?? `?${name}`;
  if ((i.unique === true) !== live.unique || (i.method ?? "btree") !== live.method) return false;
  if (!sameCondition(i, live, lt)) return false;
  // 엔진 정의는 INCLUDE 칸·기본 밖 연산자 클래스를 선언하지 않는다 — DB 에 있으면 다르다
  if ((live.includeCount ?? 0) > 0 || live.customOpclass === true) return false;
  const e = i.expression;
  if (e) {
    const text = live.expressionText;
    // 칸과 식이 섞인 색인은 칸이 남는다(introspect) — 식 하나 꼴이 아니다
    if (!live.expression || live.columns.length > 0 || text === null) return false;
    // 이름이 아니라 키로 견준다: DB 식이 가리키는 칸(지금 DB 이름)이 원하는 칸 키의 칸이면 같다
    return namesIn(lt)(e.column).some((n) => normalizedExpressionForms(n, e).includes(text));
  }
  if (live.expression) return false;
  const liveKeys = live.columns.map(colKeyOf);
  return liveKeys.length === i.columns.length && liveKeys.every((k, n) => k === i.columns[n]);
}
