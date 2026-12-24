import { describe, expect, it } from "vitest";
import { diffSchema, unmanagedNotes } from "./diff.js";
import { liveFromModel } from "./live.js";
import type { DesiredModel, IndexDef, TableDef } from "./model.js";
import type { Change, LiveIndex } from "./types.js";

const orders: TableDef = {
  key: "orders",
  name: "orders",
  primaryKey: ["id"],
  columns: [
    { key: "id", name: "id", type: "uuid", notNull: true },
    { key: "memo", name: "memo", type: "varchar(100)" },
    { key: "qty", name: "qty", type: "integer" },
  ],
  indexes: [{ key: "by_memo", name: "orders_memo_idx", columns: ["memo"] }],
};
const base: DesiredModel = { tables: [orders] };

function withOrders(patch: Partial<TableDef>): DesiredModel {
  return { tables: [{ ...orders, ...patch }] };
}

function diff(desired: DesiredModel, rows: number | null = 10, bigIndexRows = 1000): Change[] {
  return diffSchema(desired, liveFromModel(base, "t1", rows), { bigIndexRows });
}

function only(changes: Change[]): Change {
  expect(changes).toHaveLength(1);
  return changes[0]!;
}

describe("diffSchema", () => {
  it("finds nothing when model equals DB", () => {
    expect(diff(base)).toEqual([]);
  });

  it("creates schema and tables for an empty schema", () => {
    const live = { schema: "t1", exists: false, tables: [] };
    const changes = diffSchema(base, live, {});
    expect(changes.map((c) => c.kind)).toEqual(["create-schema", "create-table", "add-index"]);
    expect(changes.every((c) => c.class === "safe")).toBe(true);
  });

  it("adding a nullable column is safe", () => {
    const c = only(
      diff(
        withOrders({ columns: [...orders.columns, { key: "note", name: "note", type: "text" }] }),
      ),
    );
    expect(c).toMatchObject({ kind: "add-column", class: "safe", key: "add-column:orders.note" });
    expect(c.steps[0]!.sql.join(";")).toContain('ADD COLUMN "note" text');
  });

  it("adding NOT NULL column without default on a table with rows is caution", () => {
    const c = only(
      diff(
        withOrders({
          columns: [...orders.columns, { key: "x", name: "x", type: "integer", notNull: true }],
        }),
      ),
    );
    expect(c).toMatchObject({ kind: "add-column", class: "caution" });
    expect(c.impact.rows).toBe(10);
  });

  it("detects a column rename by key (empty table → single RENAME, safe)", () => {
    const cols = orders.columns.map((c) => (c.key === "memo" ? { ...c, name: "remark" } : c));
    const c = only(diff(withOrders({ columns: cols }), 0));
    expect(c).toMatchObject({ kind: "rename-column", class: "safe" });
    expect(c.steps).toHaveLength(1);
    expect(c.steps[0]!.sql[0]).toContain('RENAME COLUMN "memo" TO "remark"');
  });

  it("splits a data-bearing column rename into expand → move → contract (caution)", () => {
    const cols = orders.columns.map((c) => (c.key === "memo" ? { ...c, name: "remark" } : c));
    const c = only(diff(withOrders({ columns: cols }), 10));
    expect(c).toMatchObject({ kind: "rename-column", class: "caution" });
    expect(c.steps.map((s) => s.phase)).toEqual(["expand", "move", "contract"]);
    expect(c.steps.some((s) => s.sql.some((q) => q.includes("DROP COLUMN")))).toBe(true);
    expect(c.steps.every((s) => s.sql.every((q) => !q.includes("RENAME")))).toBe(true);
  });

  it("a phased rename does not recreate a keyed index that the same plan drops", () => {
    const cols = orders.columns.map((c) => (c.key === "memo" ? { ...c, name: "remark" } : c));
    const changes = diff(withOrders({ columns: cols, indexes: [] }), 10);
    expect(changes.map((c) => c.kind)).toEqual(["drop-index", "rename-column"]);
    const sql = changes[1]!.steps.flatMap((s) => s.sql).join("\n");
    expect(sql).not.toContain("orders_memo_idx");
    expect(changes[1]!.notes ?? []).toEqual([]);
  });

  it("detects table rename by key", () => {
    const c = only(diff({ tables: [{ ...orders, name: "sales_orders" }] }));
    expect(c).toMatchObject({ kind: "rename-table", class: "safe" });
  });

  it("dropping a column is danger with a stable key", () => {
    const c = only(diff(withOrders({ columns: orders.columns.filter((x) => x.key !== "qty") })));
    expect(c).toMatchObject({
      kind: "drop-column",
      class: "danger",
      key: "drop-column:orders.qty",
    });
  });

  it("dropping a table is danger", () => {
    const c = only(diff({ tables: [] }));
    expect(c).toMatchObject({ kind: "drop-table", class: "danger", key: "drop-table:orders" });
  });

  it("narrowing a type is danger, widening is caution", () => {
    const narrow = only(
      diff(
        withOrders({
          columns: orders.columns.map((c) =>
            c.key === "memo" ? { ...c, type: "varchar(10)" } : c,
          ),
        }),
      ),
    );
    expect(narrow).toMatchObject({ kind: "change-type", class: "danger" });
    expect(narrow.key).toBe("change-type:orders.memo:varchar(100)->varchar(10)");
    const widen = only(
      diff(
        withOrders({
          columns: orders.columns.map((c) => (c.key === "qty" ? { ...c, type: "bigint" } : c)),
        }),
      ),
    );
    expect(widen).toMatchObject({ kind: "change-type", class: "caution" });
  });

  it("NOT NULL on a table with rows is caution, on an empty table safe", () => {
    const cols = orders.columns.map((c) => (c.key === "qty" ? { ...c, notNull: true } : c));
    expect(only(diff(withOrders({ columns: cols }), 10)).class).toBe("caution");
    expect(only(diff(withOrders({ columns: cols }), 0)).class).toBe("safe");
  });

  it("unknown row count (offline) is treated conservatively as having rows", () => {
    const cols = orders.columns.map((c) => (c.key === "qty" ? { ...c, notNull: true } : c));
    expect(only(diff(withOrders({ columns: cols }), null)).class).toBe("caution");
  });

  it("setting a default is safe", () => {
    const cols = orders.columns.map((c) => (c.key === "qty" ? { ...c, default: "0" } : c));
    expect(only(diff(withOrders({ columns: cols }))).kind).toBe("set-default");
    expect(only(diff(withOrders({ columns: cols }))).class).toBe("safe");
  });

  it("an index on a big table is caution, on a small table safe", () => {
    const idx = [
      ...(orders.indexes ?? []),
      { key: "by_qty", name: "orders_qty_idx", columns: ["qty"] },
    ];
    expect(only(diff(withOrders({ indexes: idx }), 10)).class).toBe("safe");
    expect(only(diff(withOrders({ indexes: idx }), 5000)).class).toBe("caution");
  });

  it("dropping a unique index is danger, dropping a plain index caution", () => {
    const uq = { key: "uq_memo", name: "orders_memo_uq", columns: ["memo"], unique: true };
    const live = liveFromModel(withOrders({ indexes: [...orders.indexes!, uq] }), "t1", 10);
    expect(only(diffSchema(base, live))).toMatchObject({
      key: "drop-index:orders.uq_memo",
      kind: "drop-index",
      class: "danger",
    });
    expect(only(diff(withOrders({ indexes: [] })))).toMatchObject({
      key: "drop-index:orders.by_memo",
      kind: "drop-index",
      class: "caution",
    });
  });

  it("recreating a unique index as non-unique is danger, other recreations caution", () => {
    const uq = { key: "uq_memo", name: "orders_memo_uq", columns: ["memo"], unique: true };
    const plain = { ...uq, unique: false };
    const run = (from: typeof uq, to: typeof uq) =>
      only(
        diffSchema(
          withOrders({ indexes: [to] }),
          liveFromModel(withOrders({ indexes: [from] }), "t1", 10),
        ),
      );
    expect(run(uq, plain)).toMatchObject({
      key: "recreate-index:orders.uq_memo",
      kind: "recreate-index",
      class: "danger",
    });
    expect(run(plain, uq)).toMatchObject({ kind: "recreate-index", class: "caution" });
    expect(run(uq, { ...uq, columns: ["memo", "qty"] })).toMatchObject({
      kind: "recreate-index",
      class: "caution",
    });
  });

  it("a phased rename that would take an undeclared unique index with the old column is danger", () => {
    const uq = { key: "uq_memo", name: "orders_memo_uq", columns: ["memo"], unique: true };
    const live = liveFromModel(withOrders({ indexes: [uq] }), "t1", 10);
    const cols = orders.columns.map((c) => (c.key === "memo" ? { ...c, name: "remark" } : c));
    const classes = (m: DesiredModel) => diffSchema(m, live).map((c) => [c.kind, c.class]);
    expect(classes(withOrders({ columns: cols, indexes: [] }))).toEqual([
      ["drop-index", "danger"],
      ["rename-column", "danger"],
    ]);
    expect(classes(withOrders({ columns: cols, indexes: [uq] }))).toEqual([
      ["rename-column", "caution"],
    ]);
  });

  it("index rename is detected by key", () => {
    const idx = [{ key: "by_memo", name: "orders_remark_idx", columns: ["memo"] }];
    expect(only(diff(withOrders({ indexes: idx }))).kind).toBe("rename-index");
  });

  it("ignores tables and columns without a stable key", () => {
    const live = liveFromModel(base, "t1", 1);
    const t = live.tables[0]!;
    const withUnmanaged = {
      ...live,
      tables: [
        { ...t, columns: [...t.columns, { ...t.columns[1]!, name: "legacy", key: null }] },
        { ...t, name: "other", key: null },
      ],
    };
    expect(diffSchema(base, withUnmanaged, {})).toEqual([]);
  });
});

describe("appendOnly (offline)", () => {
  it("더하기는 안전, 빼기는 위험, 같으면 없음", () => {
    const on = withOrders({ appendOnly: true });
    expect(only(diff(on))).toMatchObject({ kind: "add-append-only", class: "safe" });
    const live = liveFromModel(on, "t1", 10);
    expect(diffSchema(on, live)).toEqual([]);
    expect(only(diffSchema(base, live))).toMatchObject({
      key: "drop-append-only:orders",
      class: "danger",
    });
  });
});

describe("diffSchema gin·식 색인", () => {
  const cards: TableDef = {
    key: "cards",
    name: "cards",
    primaryKey: ["id"],
    columns: [
      { key: "id", name: "id", type: "uuid", notNull: true },
      { key: "snap", name: "snapshot", type: "jsonb", notNull: true },
      { key: "memo", name: "memo", type: "text" },
    ],
    indexes: [{ key: "memo", name: "cards_memo_ix", columns: ["memo"] }],
  };
  const lines = {
    key: "lines",
    name: "cards_lines_gin",
    columns: [],
    method: "gin",
    expression: { kind: "jsonb-field", column: "snap", field: "lineIds" },
  } as const;
  const model = (t: Partial<TableDef>): DesiredModel => ({ tables: [{ ...cards, ...t }] });
  const withLines = model({ indexes: [...cards.indexes!, lines] });
  const run = (desired: DesiredModel, live: DesiredModel) =>
    diffSchema(desired, liveFromModel(live, "t1", 10), { bigIndexRows: 1000 });

  it("gin 식 색인 추가는 USING gin ((칸 -> '키')) 이고 btree 색인 SQL 은 그대로다", () => {
    const c = only(run(withLines, model({})));
    expect(c).toMatchObject({ kind: "add-index", class: "safe", key: "add-index:cards.lines" });
    expect(c.steps[0]!.sql[0]).toBe(
      `CREATE INDEX "cards_lines_gin" ON "t1"."cards" USING gin (("snapshot" -> 'lineIds'))`,
    );
    const empty = { schema: "t1", exists: false, tables: [] };
    const sql = diffSchema(withLines, empty, {}).flatMap((x) => x.steps.flatMap((s) => s.sql));
    expect(sql).toContain(`CREATE INDEX "cards_memo_ix" ON "t1"."cards" ("memo")`);
  });

  it("큰 표의 gin 색인 추가는 btree 와 같이 주의, 지우기도 주의", () => {
    const big = diffSchema(withLines, liveFromModel(model({}), "t1", 5000), { bigIndexRows: 1000 });
    expect(only(big).class).toBe("caution");
    expect(only(run(model({}), withLines))).toMatchObject({ kind: "drop-index", class: "caution" });
  });

  it("같은 정의면 바꿀 것이 없다 — PostgreSQL 이 정규화한 식 글자(감싼 꼴 포함)와 견준다", () => {
    expect(run(withLines, withLines)).toEqual([]);
    const live = liveFromModel(withLines, "t1", 10);
    const t = live.tables[0]!;
    expect(t.indexes.find((i) => i.key === "lines")?.expressionText).toBe(
      "(snapshot -> 'lineIds'::text)",
    );
    const quoted = {
      ...live,
      tables: [
        {
          ...t,
          indexes: t.indexes.map((i) =>
            i.key === "lines" ? { ...i, expressionText: `("snapshot" -> 'lineIds'::text)` } : i,
          ),
        },
      ],
    };
    expect(diffSchema(withLines, quoted, {})).toEqual([]);
  });

  it("식·접근 방식이 바뀌면 다시 만든다", () => {
    const otherField = model({
      indexes: [...cards.indexes!, { ...lines, expression: { ...lines.expression, field: "x" } }],
    });
    const c = only(run(otherField, withLines));
    expect(c).toMatchObject({ kind: "recreate-index", class: "caution" });
    expect(c.steps[0]!.sql.join("\n")).toContain(`USING gin (("snapshot" -> 'x'))`);
    const btree = model({ indexes: [...cards.indexes!, { ...lines, method: "btree" }] });
    expect(only(run(btree, withLines)).kind).toBe("recreate-index");
    const gin = model({ indexes: [{ ...cards.indexes![0]!, method: "gin" }] });
    expect(only(run(model({}), gin)).kind).toBe("recreate-index");
  });

  it("DB 색인에 부분 조건·INCLUDE 칸·기본 밖 연산자 클래스·칸 섞인 식이 있으면 다시 만든다", () => {
    const live = liveFromModel(withLines, "t1", 10);
    const t = live.tables[0]!;
    const patched = (key: string, patch: object) => ({
      ...live,
      tables: [{ ...t, indexes: t.indexes.map((i) => (i.key === key ? { ...i, ...patch } : i)) }],
    });
    for (const [key, patch] of [
      ["lines", { customOpclass: true }],
      ["lines", { predicate: "(snapshot IS NOT NULL)" }],
      ["lines", { columns: ["memo"] }],
      ["memo", { includeCount: 1 }],
      ["memo", { predicate: "(memo IS NOT NULL)" }],
      ["memo", { customOpclass: true }],
    ] as const) {
      const c = only(diffSchema(withLines, patched(key, patch), {}));
      expect(c, `${key} ${JSON.stringify(patch)}`).toMatchObject({
        kind: "recreate-index",
        class: "caution",
      });
    }
  });

  it("2단계 이름 바꾸기로 사라지는 키 없는 식 색인은 미리보기에 알린다", () => {
    const renamed = model({
      columns: cards.columns.map((c) => (c.key === "snap" ? { ...c, name: "snap_v2" } : c)),
      indexes: [...cards.indexes!, lines],
    });
    const live = liveFromModel(withLines, "t1", 10);
    const t = live.tables[0]!;
    const manual = {
      name: "cards_manual_ix",
      key: null,
      unique: false,
      expression: true,
      method: "btree",
      expressionText: "(snapshot -> 'x'::text)",
      columns: [],
      refColumns: ["snapshot"],
    };
    const withManual = { ...live, tables: [{ ...t, indexes: [...t.indexes, manual] }] };
    const changes = diffSchema(renamed, withManual, {});
    expect(changes.map((x) => x.kind)).toEqual(["rename-column"]);
    const contract = changes[0]!.steps.find((s) => s.phase === "contract")!.sql.join("\n");
    expect(contract).not.toContain("cards_manual_ix");
    expect(unmanagedNotes(withManual, changes).some((n) => n.includes("cards_manual_ix"))).toBe(
      true,
    );
  });

  it("2단계 이름 바꾸기로 유일 색인이 사라지거나 유일 아님이 되면 위험이다", () => {
    const col = (name: string) => cards.columns.map((c) => (c.key === "snap" ? { ...c, name } : c));
    const classOf = (indexes: IndexDef[], extra: Partial<LiveIndex>, before: IndexDef[] = []) => {
      const live = liveFromModel(model({ indexes: before }), "t1", 10);
      const t = live.tables[0]!;
      const manual: LiveIndex = {
        name: "cards_manual_uq",
        key: null,
        unique: true,
        expression: false,
        method: "btree",
        expressionText: null,
        columns: ["snapshot"],
        refColumns: ["snapshot"],
        ...extra,
      };
      const tables = [{ ...t, indexes: before.length ? t.indexes : [manual] }];
      const changes = diffSchema(model({ columns: col("snap_v2"), indexes }), { ...live, tables });
      return changes.find((c) => c.kind === "rename-column")!.class;
    };
    // 키 없는 색인: 다시 만들지 못하는 꼴이면 옛 칸과 함께 사라진다
    const shapes: Partial<LiveIndex>[] = [
      { predicate: "(snapshot IS NOT NULL)" },
      { includeCount: 1 },
      { customOpclass: true },
      { expression: true, expressionText: "(snapshot -> 'x'::text)", columns: [] },
    ];
    for (const shape of shapes) {
      expect(classOf([], shape), JSON.stringify(shape)).toBe("danger");
      expect(classOf([], { ...shape, unique: false }), JSON.stringify(shape)).toBe("caution");
    }
    // 보통 칸 색인은 유일을 지켜 새 칸으로 다시 만든다
    expect(classOf([], {})).toBe("caution");
    // 키 있는 식 색인: 식이 같아도 정의가 유일 아님이면 좁히기가 유일 아님으로 다시 만든다
    const uq: IndexDef = { ...lines, method: "btree", unique: true };
    expect(classOf([uq], {}, [uq])).toBe("caution");
    expect(classOf([{ ...uq, unique: false }], {}, [uq])).toBe("danger");
  });

  it("값 있는 jsonb 칸 이름 바꾸기(2단계)는 따로 다시 만들지 않고 좁히기에서 식 색인을 새 칸으로 다시 만든다", () => {
    const renamed = model({
      columns: cards.columns.map((c) => (c.key === "snap" ? { ...c, name: "snap_v2" } : c)),
      indexes: [...cards.indexes!, lines],
    });
    const changes = run(renamed, withLines);
    expect(changes.map((x) => x.kind)).toEqual(["rename-column"]);
    const contract = changes[0]!.steps.find((s) => s.phase === "contract")!.sql;
    expect(contract).toContain(
      `CREATE INDEX "cards_lines_gin" ON "t1"."cards" USING gin (("snap_v2" -> 'lineIds'))`,
    );
  });
});

describe("부분 유일 색인(오프라인)", () => {
  const uq = (patch: Partial<IndexDef> = {}): IndexDef => ({
    key: "memoUq",
    name: "orders_memo_uq",
    columns: ["memo"],
    unique: true,
    where: [
      { kind: "is-null", column: "qty" },
      { kind: "is-not-null", column: "memo" },
    ],
    ...patch,
  });
  const model = (index: IndexDef) => withOrders({ indexes: [index] });
  const between = (from: IndexDef, to: IndexDef) =>
    diffSchema(model(to), liveFromModel(model(from), "t1", 10));
  const { where: _where, ...full } = uq();

  it("적용된 정의와 같으면 바꿀 것이 없다(조건 차례는 보지 않는다)", () => {
    expect(between(uq(), uq())).toEqual([]);
    expect(between(uq(), uq({ where: [...uq().where!].reverse() }))).toEqual([]);
  });

  it("조건이 생기거나 달라지면 막던 겹침이 풀리므로 위험, 조건을 없애면 주의", () => {
    const other: IndexDef = uq({ where: [{ kind: "is-not-null", column: "qty" }] });
    expect(only(between(full, uq()))).toMatchObject({ kind: "recreate-index", class: "danger" });
    expect(only(between(uq(), other))).toMatchObject({ kind: "recreate-index", class: "danger" });
    expect(only(between(uq(), full))).toMatchObject({ kind: "recreate-index", class: "caution" });
    // 유일이 아닌 색인은 잃을 것이 없다
    const plain = { ...full, unique: false };
    expect(only(between(plain, uq({ unique: false })))).toMatchObject({ class: "caution" });
  });

  it("조건 칸의 이름을 바꾸면 좁히기가 새 칸 조건으로 다시 만든다", () => {
    const columns = orders.columns.map((c) => (c.key === "qty" ? { ...c, name: "quantity" } : c));
    const changes = diffSchema(
      withOrders({ columns, indexes: [uq()] }),
      liveFromModel(model(uq()), "t1", 10),
    );
    expect(changes.map((c) => [c.kind, c.class])).toEqual([["rename-column", "caution"]]);
    expect(changes[0]!.steps.at(-1)!.sql).toContain(
      `CREATE UNIQUE INDEX "orders_memo_uq" ON "t1"."orders" ("memo") WHERE "quantity" IS NULL AND "memo" IS NOT NULL`,
    );
    // 조건까지 바뀌면 다시 만들기(위험)가 승인되지 않아도 이름 바꾸기로 유일이 사라지지 않게 위험이다
    const both = diffSchema(
      withOrders({ columns, indexes: [uq({ where: [{ kind: "is-not-null", column: "qty" }] })] }),
      liveFromModel(model(uq()), "t1", 10),
    );
    expect(both.map((c) => [c.kind, c.class])).toEqual([
      ["rename-column", "danger"],
      ["recreate-index", "danger"],
    ]);
  });
});
