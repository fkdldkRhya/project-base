// 부분 색인의 조건(IndexDef.where): 정의 → SQL, 그리고 PostgreSQL 이 정규화해 돌려주는 글자(pg_get_expr)와 견주기.
// 아무 SQL 이 아니라 정해진 꼴만 받으므로 두 쪽을 글자로 맞출 수 있다. 칸은 키로 받고 이름은 부르는 쪽이 푼다.
import { ident, literal } from "./markers.js";
import type { IndexCondition } from "./model.js";

const NULL_TEST = { "is-null": "IS NULL", "is-not-null": "IS NOT NULL" } as const;

/** 조건 하나의 SQL. column 은 감싼 이름(또는 식) */
export function conditionSql(column: string, c: IndexCondition): string {
  if (c.kind !== "equals") return `${column} ${NULL_TEST[c.kind]}`;
  return `${column} = ${typeof c.value === "boolean" ? String(c.value) : literal(c.value)}`;
}

/** 조건 전체의 SQL(모두 맞아야 한다) */
export function whereSql(
  where: readonly IndexCondition[],
  nameOf: (columnKey: string) => string,
): string {
  return where.map((c) => conditionSql(ident(nameOf(c.column)), c)).join(" AND ");
}

/**
 * 조건 하나가 DB 에서 돌아올 수 있는 글자. 칸 이름은 예약어면 큰따옴표가 붙고, 글자 값은 칸이 varchar 면 칸에 ::text 가 붙는다.
 * 예: `(revoked_at IS NULL)`, `(kind = 'a'::text)`, `((kind)::text = 'a'::text)`, `(active = true)`.
 */
function conditionForms(name: string, c: IndexCondition): string[] {
  return [name, ident(name)].flatMap((n) => {
    if (c.kind !== "equals" || typeof c.value === "boolean") return [`(${conditionSql(n, c)})`];
    const value = `${literal(c.value)}::text`;
    return [`(${n} = ${value})`, `((${n})::text = ${value})`];
  });
}

/** 이미 적용된 색인의 조건 글자(오프라인 비교 — live.ts) */
export function whereText(
  where: readonly IndexCondition[],
  nameOf: (columnKey: string) => string,
): string {
  const parts = where.map((c) => conditionForms(nameOf(c.column), c)[0]!);
  return parts.length === 1 ? parts[0]! : `(${parts.join(" AND ")})`;
}

/** DB 의 조건 글자가 이 조건들(차례는 보지 않는다)과 같은가. namesOf: 칸 키 → 지금 DB 이름(2단계 이름 바꾸기 중이면 둘) */
export function sameWhere(
  text: string,
  where: readonly IndexCondition[],
  namesOf: (columnKey: string) => readonly string[],
): boolean {
  const left = where.map((c) => namesOf(c.column).flatMap((n) => conditionForms(n, c)));
  if (left.length === 1) return left[0]!.includes(text);
  if (!text.startsWith("(")) return false;
  let rest = text.slice(1);
  while (left.length > 0) {
    const end = left.length === 1 ? ")" : " AND ";
    const at = left.findIndex((forms) => forms.some((f) => rest.startsWith(f + end)));
    if (at < 0) return false;
    const form = left[at]!.find((f) => rest.startsWith(f + end))!;
    rest = rest.slice(form.length + end.length);
    left.splice(at, 1);
  }
  return rest === "";
}
