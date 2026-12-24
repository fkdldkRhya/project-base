// 선언 모델을 "이미 적용된 DB" 모양으로 바꾼다. 오프라인 비교(CI 의 기준 스냅샷)와 시험에 쓴다.
import { liveAccessFromModel, liveTableAccess } from "./access.js";
import { liveCollationsFromModel } from "./collations.js";
import { normalizeType } from "./column-type.js";
import { normalizedExpressionForms } from "./ddl.js";
import { whereText } from "./index-where.js";
import type { DesiredModel } from "./model.js";
import type { LiveSchema, LiveTable } from "./types.js";

/** rowCount 가 null 이면 행 수를 모른다는 뜻이고, 분류는 "행이 있다"로 보수적으로 한다. */
export function liveFromModel(
  model: DesiredModel,
  schema: string,
  rowCount: number | null = null,
): LiveSchema {
  const tables: LiveTable[] = model.tables.map((t) => {
    const nameOf = (key: string) => t.columns.find((c) => c.key === key)?.name ?? key;
    return {
      name: t.name,
      key: t.key,
      rowCount,
      primaryKey: (t.primaryKey ?? []).map(nameOf),
      appendOnly: t.appendOnly === true,
      ...liveTableAccess(model, t.key),
      columns: t.columns.map((c) => ({
        name: c.name,
        type: normalizeType(c.type),
        notNull: c.notNull === true || c.identity === true || (t.primaryKey ?? []).includes(c.key),
        default: c.default ?? null,
        identity: c.identity === true,
        key: c.key,
        stage: null,
      })),
      indexes: (t.indexes ?? []).map((i) => ({
        name: i.name,
        key: i.key,
        unique: i.unique === true,
        expression: i.expression !== undefined,
        method: i.method ?? "btree",
        expressionText: i.expression
          ? normalizedExpressionForms(nameOf(i.expression.column), i.expression)[0]!
          : null,
        columns: i.columns.map(nameOf),
        predicate: i.where ? whereText(i.where, nameOf) : null,
        refColumns: [
          ...i.columns,
          ...(i.expression ? [i.expression.column] : []),
          ...(i.where ?? []).map((c) => c.column),
        ].map(nameOf),
      })),
    };
  });
  const access = liveAccessFromModel(model);
  const collations = liveCollationsFromModel(model);
  return {
    schema,
    exists: true,
    tables,
    ...(collations.length ? { collations } : {}),
    ...(access ? { access } : {}),
  };
}
