// 한 표 안의 칸 차이: 추가·이름 바꾸기(2단계 포함)·형식·NULL·기본값·삭제, 기본 키.
import { compareTypes, normalizeType } from "./column-type.js";
import {
  alterColumn,
  alterTable,
  columnSql,
  commentColumn,
  createIndexSql,
  createModelIndexSql,
  normalizedExpressionForms,
  effectiveNotNull,
} from "./ddl.js";
import { change, countSql, PHASED_RANK, type TableCtx } from "./diff-context.js";
import { losesUnique, sameShape } from "./diff-indexes.js";
import { ident, qualified } from "./markers.js";
import type { ColumnDef } from "./model.js";
import type { ChangeStep, LiveColumn } from "./types.js";

/** 기본값 식을 비교용으로 맞춘다: 끝의 형 변환(::type), 바깥 괄호, 따옴표 친 숫자. */
export function normalizeDefault(expr: string | null | undefined): string | null {
  if (expr === null || expr === undefined) return null;
  let s = expr.trim();
  for (;;) {
    const next = s
      .replace(/::[a-z_ ]+(\[\])?(\([0-9, ]+\))?$/i, "")
      .replace(/^\((.*)\)$/s, "$1")
      .trim();
    if (next === s) break;
    s = next;
  }
  const quotedNum = /^'(-?\d+(?:\.\d+)?)'$/.exec(s);
  if (quotedNum?.[1]) return quotedNum[1];
  return s.includes("'") ? s : s.toLowerCase();
}

export function diffColumns(ctx: TableCtx): void {
  const { t, lt } = ctx;
  const byKey = new Map<string, LiveColumn[]>();
  for (const c of lt.columns) {
    if (c.key) byKey.set(c.key, [...(byKey.get(c.key) ?? []), c]);
  }
  for (const c of t.columns) {
    const lives = byKey.get(c.key) ?? [];
    const pending = lives.find((x) => x.stage === "expand");
    const old = lives.find((x) => x.stage !== "expand");
    if (old && pending) {
      pushPhasedRename(ctx, c, old, pending.name, ["move", "contract"]);
      diffAttributes(ctx, c, old);
    } else if (old ?? pending) {
      const live = (old ?? pending)!;
      if (live.name !== c.name) pushRename(ctx, c, live);
      diffAttributes(ctx, c, live);
    } else {
      pushAdd(ctx, c);
    }
  }
  const wanted = new Set(t.columns.map((c) => c.key));
  for (const c of lt.columns) {
    if (!c.key || wanted.has(c.key)) continue;
    const q = qualified(ctx.schema, lt.name);
    ctx.push(
      change(
        {
          key: `drop-column:${t.key}.${c.key}`,
          kind: "drop-column",
          class: "danger",
          target: `${lt.name}.${c.name}`,
          summary: "Drop column — values will be lost",
          steps: [{ sql: [alterTable(ctx.schema, t.name, `DROP COLUMN ${ident(c.name)}`)] }],
          impactSql: countSql(q, `${ident(c.name)} IS NOT NULL`),
        },
        ctx.rows,
      ),
    );
  }
  diffPrimaryKey(ctx);
}

function pushAdd(ctx: TableCtx, c: ColumnDef): void {
  const { schema, t } = ctx;
  const notNull = effectiveNotNull(t, c);
  const risky = notNull && c.default === undefined && !c.identity && ctx.hasRows;
  ctx.push(
    change(
      {
        key: `add-column:${t.key}.${c.key}`,
        kind: "add-column",
        class: risky ? "caution" : "safe",
        target: `${t.name}.${c.name}`,
        summary: risky
          ? "Add NOT NULL column without default — fails if rows exist (split into add nullable -> backfill -> SET NOT NULL)"
          : "Add column",
        steps: [
          {
            sql: [
              alterTable(schema, t.name, `ADD COLUMN ${columnSql(t, c)}`),
              commentColumn(schema, t.name, c.name, c.key),
            ],
          },
        ],
      },
      ctx.rows,
    ),
  );
}

function pushRename(ctx: TableCtx, c: ColumnDef, live: LiveColumn): void {
  const { schema, t } = ctx;
  const inPk = (t.primaryKey ?? []).includes(c.key);
  if (ctx.rows === 0 || inPk || live.identity) {
    ctx.push(
      change(
        {
          key: `rename-column:${t.key}.${c.key}`,
          kind: "rename-column",
          class: "safe",
          target: `${t.name}.${live.name}`,
          summary: `Rename column ${live.name} -> ${c.name}`,
          steps: [
            {
              sql: [
                alterTable(schema, t.name, `RENAME COLUMN ${ident(live.name)} TO ${ident(c.name)}`),
              ],
            },
          ],
        },
        ctx.rows,
      ),
    );
    return;
  }
  pushPhasedRename(ctx, c, live, c.name, ["expand", "move", "contract"]);
}

/** 값이 있는 칸의 이름 바꾸기: 넓히기(새 칸) → 옮기기(값 복사) → 좁히기(제약·색인 옮기고 옛 칸 제거). */
function pushPhasedRename(
  ctx: TableCtx,
  c: ColumnDef,
  old: LiveColumn,
  newName: string,
  phases: ReadonlyArray<"expand" | "move" | "contract">,
): void {
  const { schema, t, lt } = ctx;
  const n = ident(newName);
  const o = ident(old.name);
  const steps: ChangeStep[] = [];
  if (phases.includes("expand")) {
    steps.push({
      phase: "expand",
      sql: [
        alterTable(schema, t.name, `ADD COLUMN ${n} ${old.type}`),
        commentColumn(schema, t.name, newName, c.key, "expand"),
      ],
    });
  }
  steps.push({
    phase: "move",
    sql: [
      `UPDATE ${qualified(schema, t.name)} SET ${n} = ${o} WHERE ${n} IS NULL AND ${o} IS NOT NULL`,
    ],
  });
  const contract: string[] = [];
  if (old.notNull) contract.push(alterColumn(schema, t.name, newName, "SET NOT NULL"));
  if (old.default !== null)
    contract.push(alterColumn(schema, t.name, newName, `SET DEFAULT ${old.default}`));
  contract.push(alterTable(schema, t.name, `DROP COLUMN ${o}`));
  // 옛 칸을 지우면 그 칸에 기대는 색인도 PostgreSQL 이 같이 지운다 — 같은 꼴로 다시 만들 수 있는 것만 새 칸으로 다시 만든다
  const notes: string[] = [];
  // 옛 칸과 함께 유일이 사라지면 이름 바꾸기도 위험이다: 승인되지 않아 남은 유일 색인 지우기, 다시 만들지 못하는 키 없는 유일 색인, 유일 아님으로 다시 만들기
  let dropsUnique = false;
  for (const idx of lt.indexes) {
    if (!(idx.refColumns ?? idx.columns).includes(old.name) && !idx.columns.includes(old.name))
      continue;
    const want = idx.key ? t.indexes?.find((i) => i.key === idx.key) : undefined;
    // 정의에서 뺀 키 있는 색인은 이 계획의 색인 지우기(drop-index, 좁히기보다 먼저)가 지운다 — 다시 만들지 않는다
    if (idx.key && !want) {
      dropsUnique ||= idx.unique;
      continue;
    }
    // 부분 색인이 정의와 같으면 그대로 다시 만든다. 다른 칸은 지금 DB 이름이다(그 칸 이름은 자기 차례에 바뀐다)
    if (want?.where && sameShape(want, idx, lt)) {
      const nameOf = (key: string) => {
        if (key === c.key) return newName;
        const same = lt.columns.filter((x) => x.key === key);
        return (same.find((x) => x.stage !== "expand") ?? same[0]!).name;
      };
      contract.push(...createModelIndexSql(schema, t, want, nameOf));
      continue;
    }
    const extras = !!idx.predicate || (idx.includeCount ?? 0) > 0 || idx.customOpclass === true;
    if (!idx.expression && !extras) {
      const name = want?.name || idx.name;
      const cols = idx.columns.map((x) => (x === old.name ? newName : x));
      contract.push(
        ...createIndexSql(schema, t.name, name, cols, idx.unique, idx.key, { method: idx.method }),
      );
      continue;
    }
    // 여기부터는 정의대로 다시 만들거나(식 색인·recreate-index) 사라진다 — 정의가 유일이 아니거나 조건이 다르면 유일을 잃는다
    dropsUnique ||= want ? losesUnique(want, idx, lt) : idx.unique;
    const e = want?.expression;
    const text = idx.expressionText;
    if (want && e?.column === c.key && !extras && idx.columns.length === 0 && text !== null)
      if (normalizedExpressionForms(old.name, e).includes(text)) {
        contract.push(...createModelIndexSql(schema, t, want));
        continue;
      }
    notes.push(
      `Index ${idx.name} will be dropped with ${lt.name}.${old.name} and not recreated by this change ` +
        (idx.key
          ? "(will be recreated by recreate-index in this plan)"
          : `(unmanaged ${idx.unique ? "unique " : ""}index — recreate manually)`),
    );
  }
  contract.push(commentColumn(schema, t.name, newName, c.key));
  steps.push({ phase: "contract", sql: contract });
  ctx.push(
    change(
      {
        key: `rename-column:${t.key}.${c.key}`,
        kind: "rename-column",
        class: dropsUnique ? "danger" : "caution",
        target: `${lt.name}.${old.name}`,
        summary: `Rename populated column ${old.name} -> ${newName} (phased: ${phases.join(" -> ")})`,
        steps,
        impactSql: countSql(qualified(schema, lt.name), `${o} IS NOT NULL`),
        ...(notes.length ? { notes } : {}),
      },
      ctx.rows,
    ),
    PHASED_RANK,
  );
}

function diffAttributes(ctx: TableCtx, c: ColumnDef, live: LiveColumn): void {
  const { schema, t, lt } = ctx;
  const id = `${t.key}.${c.key}`;
  const target = `${t.name}.${c.name}`;
  const liveQ = qualified(schema, lt.name);
  const liveCol = ident(live.name);
  const want = normalizeType(c.type);
  const cmp = compareTypes(live.type, want);
  if (cmp !== "same") {
    const widen = cmp === "widen";
    const lenMatch = /^(?:varchar|char)\((\d+)\)$/.exec(want);
    const lossWhere = lenMatch ? `length(${liveCol}) > ${lenMatch[1]}` : `${liveCol} IS NOT NULL`;
    ctx.push(
      change(
        {
          key: `change-type:${id}:${live.type}->${want}`,
          kind: "change-type",
          class: widen ? "caution" : "danger",
          target,
          summary: widen
            ? `Widen type ${live.type} -> ${want}`
            : `${cmp === "narrow" ? "Narrow" : "Change"} type ${live.type} -> ${want} — potential data loss`,
          steps: [
            {
              sql: [
                alterColumn(schema, t.name, c.name, `TYPE ${want} USING ${ident(c.name)}::${want}`),
              ],
            },
          ],
          impactSql: countSql(liveQ, lossWhere),
        },
        ctx.rows,
      ),
    );
  }
  if ((c.identity === true) !== live.identity) {
    ctx.push(
      change(
        {
          key: `unsupported:identity:${id}`,
          kind: "unsupported",
          class: "danger",
          target,
          summary: "Changing identity is not automated — write a manual phased migration",
          steps: [],
          applicable: false,
        },
        ctx.rows,
      ),
    );
  }
  const wantDefault = normalizeDefault(c.default);
  if (!live.identity && wantDefault !== normalizeDefault(live.default)) {
    const set = c.default !== undefined;
    ctx.push(
      change(
        {
          key: `${set ? "set" : "drop"}-default:${id}`,
          kind: set ? "set-default" : "drop-default",
          class: "safe",
          target,
          summary: set ? `Set default ${c.default}` : "Drop default",
          steps: [
            {
              sql: [
                alterColumn(
                  schema,
                  t.name,
                  c.name,
                  set ? `SET DEFAULT ${c.default}` : "DROP DEFAULT",
                ),
              ],
            },
          ],
        },
        ctx.rows,
      ),
    );
  }
  const wantNotNull = effectiveNotNull(t, c);
  if (wantNotNull !== live.notNull && !live.identity) {
    ctx.push(
      change(
        {
          key: `${wantNotNull ? "set" : "drop"}-not-null:${id}`,
          kind: wantNotNull ? "set-not-null" : "drop-not-null",
          class: wantNotNull && ctx.hasRows ? "caution" : "safe",
          target,
          summary: wantNotNull ? "Set NOT NULL — fails if NULL rows exist" : "Drop NOT NULL",
          steps: [
            {
              sql: [
                alterColumn(schema, t.name, c.name, wantNotNull ? "SET NOT NULL" : "DROP NOT NULL"),
              ],
            },
          ],
          ...(wantNotNull ? { impactSql: countSql(liveQ, `${liveCol} IS NULL`) } : {}),
        },
        ctx.rows,
      ),
    );
  }
}

function diffPrimaryKey(ctx: TableCtx): void {
  const { t, lt } = ctx;
  const keyOf = (name: string) => lt.columns.find((c) => c.name === name)?.key ?? `?${name}`;
  const live = lt.primaryKey.map(keyOf).join(",");
  const want = (t.primaryKey ?? []).join(",");
  if (live === want) return;
  ctx.push(
    change(
      {
        key: `unsupported:primary-key:${t.key}`,
        kind: "unsupported",
        class: "danger",
        target: t.name,
        summary: `Changing primary key (${live || "none"} -> ${want || "none"}) is not automated`,
        steps: [],
        applicable: false,
      },
      ctx.rows,
    ),
  );
}
