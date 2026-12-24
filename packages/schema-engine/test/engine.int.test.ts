// DB 변경 엔진 통합 시험: 실제 PostgreSQL 컨테이너.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { applyAll, applySchema, planSchema } from "../src/engine.js";
import { readApplyLog } from "../src/log.js";
import type { Approval } from "../src/approvals.js";
import {
  baseModel,
  catalogSnapshot,
  freshSchema,
  openDb,
  ordersTable,
  patchOrders,
  q,
} from "./helpers.js";

let db: Db;
beforeAll(async () => {
  db = await openDb();
});
afterAll(async () => {
  await db.end();
});

const actor = "시험 담당";

async function seeded(rows = 3): Promise<string> {
  const s = freshSchema();
  const r = await applySchema(db, s, baseModel, { actor });
  expect(r.status).toBe("applied");
  for (let i = 1; i <= rows; i++) {
    await db.query(`INSERT INTO ${q(s, "orders")} (id, memo, qty) VALUES ($1, $2, $3)`, [
      i,
      `메모${i}`,
      i === 1 ? null : i,
    ]);
  }
  return s;
}

function approval(changeKey: string): Map<string, Approval> {
  return new Map([
    [
      changeKey,
      { changeKey, approvedBy: "구축사", approvedAt: new Date().toISOString(), reason: "시험" },
    ],
  ]);
}

describe("classification on a live DB", () => {
  it("classifies safe / caution / danger and shows impact row counts", async () => {
    const s = await seeded(3);
    const model = patchOrders({
      columns: [
        { key: "id", name: "id", type: "integer", notNull: true },
        { key: "memo", name: "memo", type: "varchar(2)" }, // 좁히기 → 위험
        { key: "qty", name: "qty", type: "bigint", notNull: true }, // 넓히기·NOT NULL → 주의
        { key: "note", name: "note", type: "text" }, // 추가 → 안전
      ],
    });
    const plan = await planSchema(db, s, model);
    const byKind = Object.fromEntries(plan.changes.map((c) => [c.kind, c]));
    expect(byKind["add-column"]?.class).toBe("safe");
    expect(byKind["change-type"]).toBeDefined();
    const types = plan.changes.filter((c) => c.kind === "change-type");
    expect(types.find((c) => c.target.endsWith("memo"))?.class).toBe("danger");
    expect(types.find((c) => c.target.endsWith("memo"))?.impact.affected).toBe(3);
    expect(types.find((c) => c.target.endsWith("qty"))?.class).toBe("caution");
    const nn = byKind["set-not-null"]!;
    expect(nn.class).toBe("caution");
    expect(nn.impact).toMatchObject({ rows: 3, affected: 1 });
  });
});

describe("danger changes need approval", () => {
  it("does not apply a danger change without approval, applies it with one", async () => {
    const s = await seeded(2);
    const model = patchOrders({
      columns: ordersTable.columns.filter((c) => c.key !== "qty"),
      indexes: ordersTable.indexes,
    });
    const blocked = await applySchema(db, s, model, { actor });
    expect(blocked.status).toBe("blocked");
    expect(blocked.skipped.map((x) => [x.change.key, x.reason])).toEqual([
      ["drop-column:orders.qty", "not-approved"],
    ]);
    const cols = await db.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema=$1 AND column_name='qty'`,
      [s],
    );
    expect(cols).toHaveLength(1);

    const ok = await applySchema(db, s, model, {
      actor,
      approvals: approval("drop-column:orders.qty"),
    });
    expect(ok.status).toBe("applied");
    const after = await db.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema=$1 AND column_name='qty'`,
      [s],
    );
    expect(after).toHaveLength(0);
  });
});

describe("dropping a unique index needs approval", () => {
  const uq = { key: "memoUq", name: "orders_memo_uq", columns: ["memo"], unique: true };
  const start = async () => {
    const s = freshSchema();
    expect((await applySchema(db, s, patchOrders({ indexes: [uq] }), { actor })).status).toBe(
      "applied",
    );
    await db.query(`INSERT INTO ${q(s, "orders")} (id, memo) VALUES (1, '메모1')`);
    return s;
  };
  const isUnique = async (s: string) => {
    const r = await db.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname=$1 AND indexname='orders_memo_uq'`,
      [s],
    );
    return r[0]?.indexdef.startsWith("CREATE UNIQUE INDEX");
  };

  it("drop and unique → non-unique are not applied without approval, applied with one", async () => {
    for (const [indexes, key, after] of [
      [[], "drop-index:orders.memoUq", undefined],
      [[{ ...uq, unique: false }], "recreate-index:orders.memoUq", false],
    ] as const) {
      const s = await start();
      const model = patchOrders({ indexes });
      const blocked = await applySchema(db, s, model, { actor });
      expect(blocked.status).toBe("blocked");
      expect(blocked.skipped.map((x) => [x.change.key, x.reason])).toEqual([[key, "not-approved"]]);
      expect(await isUnique(s)).toBe(true);
      const ok = await applySchema(db, s, model, { actor, approvals: approval(key) });
      expect(ok.status).toBe("applied");
      expect(await isUnique(s)).toBe(after);
      expect((await planSchema(db, s, model)).changes).toEqual([]);
    }
  });

  it("a column rename that would drop an unmanaged partial unique index needs approval", async () => {
    const s = await start();
    await db.query(`DROP INDEX ${q(s, "orders_memo_uq")}`);
    await db.query(
      `CREATE UNIQUE INDEX orders_memo_uq ON ${q(s, "orders")} (memo) WHERE qty IS NULL`,
    );
    const model = patchOrders({
      columns: ordersTable.columns.map((c) => (c.key === "memo" ? { ...c, name: "remark" } : c)),
      indexes: [],
    });
    const key = "rename-column:orders.memo";
    const blocked = await applySchema(db, s, model, { actor });
    expect(blocked.status).toBe("blocked");
    expect(blocked.applied).toEqual([]);
    expect(blocked.skipped.map((x) => [x.change.key, x.reason])).toEqual([[key, "not-approved"]]);
    expect(await isUnique(s)).toBe(true);
    const ok = await applySchema(db, s, model, { actor, approvals: approval(key) });
    expect(ok.status).toBe("applied");
    expect(await isUnique(s)).toBeUndefined();
    expect((await planSchema(db, s, model)).changes).toEqual([]);
  });

  it("a column rename in the same plan does not remove the index; it follows once the drop is approved", async () => {
    const s = await start();
    const model = patchOrders({
      columns: ordersTable.columns.map((c) => (c.key === "memo" ? { ...c, name: "remark" } : c)),
      indexes: [],
    });
    const blocked = await applySchema(db, s, model, { actor });
    expect(blocked.applied).toEqual([]);
    expect(await isUnique(s)).toBe(true);
    const approvals = approval("drop-index:orders.memoUq");
    const first = await applySchema(db, s, model, { actor, approvals });
    expect(first.applied.map((c) => c.key)).toEqual(["drop-index:orders.memoUq"]);
    expect((await applySchema(db, s, model, { actor, approvals })).status).toBe("applied");
    expect((await planSchema(db, s, model)).changes).toEqual([]);
  });
});

describe("rename detection", () => {
  it("renames table and column by key without losing data (two-phase when rows exist)", async () => {
    const s = await seeded(3);
    const model: typeof baseModel = {
      tables: [
        {
          ...ordersTable,
          name: "sales_orders",
          columns: ordersTable.columns.map((c) =>
            c.key === "memo" ? { ...c, name: "remark" } : c,
          ),
        },
      ],
    };
    const plan = await planSchema(db, s, model);
    expect(plan.changes.map((c) => c.kind).sort()).toEqual(["rename-column", "rename-table"]);
    expect(plan.changes.some((c) => c.kind === "drop-column" || c.kind === "add-column")).toBe(
      false,
    );

    const r = await applySchema(db, s, model, { actor });
    expect(r.status).toBe("applied");
    const rows = await db.query<{ remark: string }>(
      `SELECT remark FROM ${q(s, "sales_orders")} ORDER BY id`,
    );
    expect(rows.map((x) => x.remark)).toEqual(["메모1", "메모2", "메모3"]);
    // 색인도 새 칸으로 살아 있다.
    const idx = await db.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname=$1 AND indexname='orders_memo_idx'`,
      [s],
    );
    expect(idx[0]?.indexdef).toContain("(remark)");
    expect((await planSchema(db, s, model)).changes).toEqual([]);
  });

  it("two-phase rename can stop before contract and resume later", async () => {
    const s = await seeded(2);
    const model = patchOrders({
      columns: ordersTable.columns.map((c) => (c.key === "memo" ? { ...c, name: "remark" } : c)),
    });
    const first = await applySchema(db, s, model, { actor, stopBefore: "contract" });
    expect(first.status).toBe("partial");
    const both = await db.query<{ memo: string; remark: string }>(
      `SELECT memo, remark FROM ${q(s, "orders")} ORDER BY id`,
    );
    expect(both).toEqual([
      { memo: "메모1", remark: "메모1" },
      { memo: "메모2", remark: "메모2" },
    ]);
    const remaining = await planSchema(db, s, model);
    expect(remaining.changes).toHaveLength(1);
    expect(remaining.changes[0]!.steps.map((x) => x.phase)).toEqual(["move", "contract"]);
    const second = await applySchema(db, s, model, { actor });
    expect(second.status).toBe("applied");
    expect((await planSchema(db, s, model)).changes).toEqual([]);
  });

  it("still matches by key after someone renamed a column by hand", async () => {
    const s = await seeded(1);
    await db.query(`ALTER TABLE ${q(s, "orders")} RENAME COLUMN qty TO quantity`);
    const plan = await planSchema(db, s, baseModel);
    expect(plan.changes.map((c) => c.kind)).toEqual(["rename-column"]);
  });
});

describe("dry-run", () => {
  it("preview changes nothing (not even the log table or the schema)", async () => {
    const empty = freshSchema();
    const before = await catalogSnapshot(db, empty);
    const plan = await planSchema(db, empty, baseModel);
    expect(plan.changes.length).toBeGreaterThan(0);
    expect(await catalogSnapshot(db, empty)).toBe(before);

    const s = await seeded(2);
    const snap = await catalogSnapshot(db, s);
    const logBefore = await readApplyLog(db, s);
    await planSchema(db, s, patchOrders({ columns: ordersTable.columns.slice(0, 1), indexes: [] }));
    expect(await catalogSnapshot(db, s)).toBe(snap);
    expect(await readApplyLog(db, s)).toEqual(logBefore);
  });
});

describe("apply log", () => {
  it("records what, when, who and result per schema", async () => {
    const s = freshSchema();
    await applySchema(db, s, baseModel, { actor: "김개발" });
    const log = await readApplyLog(db, s);
    expect(log.length).toBeGreaterThan(0);
    expect(log.every((e) => e.actor === "김개발" && e.result === "applied")).toBe(true);
    expect(log.map((e) => e.changeKey)).toContain("create-table:orders");
    expect(log[0]!.appliedAt).toBeInstanceOf(Date);
    expect(log.find((e) => e.changeKey === "create-table:orders")?.ddl).toContain("CREATE TABLE");
  });

  it("records a failure with the error", async () => {
    const s = await seeded(2); // id 1 의 qty 가 NULL 이라 NOT NULL 이 실패한다
    const model = patchOrders({
      columns: ordersTable.columns.map((c) => (c.key === "qty" ? { ...c, notNull: true } : c)),
    });
    const r = await applySchema(db, s, model, { actor });
    expect(r.status).toBe("failed");
    expect(r.error).toBeTruthy();
    const log = await readApplyLog(db, s);
    const fail = log.find((e) => e.result === "failed");
    expect(fail?.changeKey).toBe("set-not-null:orders.qty");
    expect(fail?.error).toBeTruthy();
  });
});

describe("multi-schema apply", () => {
  it("applies to every schema in order and stops at the first failure", async () => {
    const a = freshSchema("a");
    const b = await seeded(2);
    const c = freshSchema("c");
    const model = patchOrders({
      columns: ordersTable.columns.map((x) => (x.key === "qty" ? { ...x, notNull: true } : x)),
    });
    const r = await applyAll(db, [a, b, c], model, { actor });
    expect(r.ok).toBe(false);
    expect(r.results.map((x) => [x.schema, x.status])).toEqual([
      [a, "applied"],
      [b, "failed"],
    ]);
    expect(r.stoppedAt).toBe(b);
    expect(r.notRun).toEqual([c]);
    expect(await catalogSnapshot(db, c)).toContain('"exists":false');
  });

  it("succeeds across all schemas", async () => {
    const schemas = [freshSchema("m"), freshSchema("m"), freshSchema("m")];
    const r = await applyAll(db, schemas, baseModel, { actor });
    expect(r.ok).toBe(true);
    expect(r.results.every((x) => x.status === "applied")).toBe(true);
  });
});

describe("idempotent re-run", () => {
  it("running apply again gives the same DB and no changes", async () => {
    const schemas = [freshSchema("i"), freshSchema("i")];
    const model = patchOrders({
      columns: [
        ...ordersTable.columns,
        {
          key: "created",
          name: "created_at",
          type: "timestamptz",
          notNull: true,
          default: "now()",
        },
        { key: "code", name: "code", type: "varchar(20)", default: "'A'" },
        { key: "amount", name: "amount", type: "numeric(12,3)" },
        { key: "seq", name: "seq", type: "bigint", identity: true, notNull: true },
      ],
      indexes: [
        ...(ordersTable.indexes ?? []),
        { key: "uq_code", name: "orders_code_uq", columns: ["code", "qty"], unique: true },
      ],
    });
    await applyAll(db, schemas, model, { actor });
    const snaps = await Promise.all(schemas.map((s) => catalogSnapshot(db, s)));
    const again = await applyAll(db, schemas, model, { actor });
    expect(again.results.map((x) => x.status)).toEqual(["unchanged", "unchanged"]);
    expect(await Promise.all(schemas.map((s) => catalogSnapshot(db, s)))).toEqual(snaps);
  });
});

describe("gin·식 색인", () => {
  type Opts = { field?: string; snapName?: string; dropOrder?: boolean };
  const cards = ({ field = "lineIds", snapName = "snapshot", dropOrder = false }: Opts = {}) => ({
    tables: [
      {
        key: "cards",
        name: "cards",
        primaryKey: ["id"],
        columns: [
          { key: "id", name: "id", type: "integer", notNull: true },
          { key: "line", name: "order_line_id", type: "uuid" },
          { key: "snap", name: snapName, type: "jsonb", notNull: true },
          ...(dropOrder ? [] : [{ key: "order", name: "order", type: "jsonb" }]),
        ],
        indexes: [
          { key: "line", name: "cards_line_ix", columns: ["line"] },
          {
            key: "lines",
            name: "cards_lines_gin",
            columns: [],
            method: "gin" as const,
            expression: { kind: "jsonb-field" as const, column: "snap", field },
          },
          // 예약어 칸 이름: PostgreSQL 이 감싼 꼴로 돌려줘도 같은 것으로 본다
          ...(dropOrder
            ? []
            : [
                {
                  key: "orderItems",
                  name: "cards_order_items_gin",
                  columns: [],
                  method: "gin" as const,
                  expression: { kind: "jsonb-field" as const, column: "order", field: "items" },
                },
              ]),
          { key: "snapAll", name: "cards_snap_gin", columns: ["snap"], method: "gin" as const },
        ],
      },
    ],
  });
  const defOf = async (s: string, name: string) =>
    (
      await db.query<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname=$1 AND indexname=$2`,
        [s, name],
      )
    )[0]?.indexdef;
  const fresh = async (rows = 0): Promise<string> => {
    const s = freshSchema();
    expect((await applySchema(db, s, cards(), { actor })).status).toBe("applied");
    if (rows > 0)
      await db.query(
        `INSERT INTO ${q(s, "cards")} (id, order_line_id, snapshot)
         SELECT g, gen_random_uuid(), jsonb_build_object('lineIds', jsonb_build_array('l' || g))
           FROM generate_series(1, ${rows}) g`,
      );
    return s;
  };

  it("실제 DB 에서 만들기 → 다시 계획하면 바꿀 것 없음 → 식이 바뀌면 다시 만들기", async () => {
    const s = await fresh();
    expect(await defOf(s, "cards_lines_gin")).toContain(
      "USING gin (((snapshot -> 'lineIds'::text)))",
    );
    expect(await defOf(s, "cards_order_items_gin")).toContain(
      `USING gin ((("order" -> 'items'::text)))`,
    );
    expect(await defOf(s, "cards_snap_gin")).toContain("USING gin (snapshot)");
    expect(await defOf(s, "cards_line_ix")).toContain("USING btree (order_line_id)");
    expect((await planSchema(db, s, cards())).changes).toEqual([]);

    await db.query(
      `INSERT INTO ${q(s, "cards")} (id, snapshot) VALUES (1, '{"lineIds":["a","b"]}'), (2, '{"lineIds":["c"]}')`,
    );
    const next = cards({ field: "lineRefs" });
    const plan = await planSchema(db, s, next);
    expect(plan.changes.map((c) => [c.kind, c.key, c.class])).toEqual([
      ["recreate-index", "recreate-index:cards.lines", "caution"],
    ]);
    expect((await applySchema(db, s, next, { actor })).status).toBe("applied");
    expect(await defOf(s, "cards_lines_gin")).toContain("(snapshot -> 'lineRefs'::text)");
    expect((await planSchema(db, s, next)).changes).toEqual([]);
  });

  it("같은 이름·키라도 jsonb_path_ops·부분 조건·INCLUDE 로 만든 색인은 다시 만든다", async () => {
    const s = await fresh();
    const hand = async (name: string, key: string, sql: string) => {
      await db.query(`DROP INDEX ${q(s, name)}`);
      await db.query(sql);
      await db.query(`COMMENT ON INDEX ${q(s, name)} IS 'app:key=${key}'`);
    };
    await hand(
      "cards_lines_gin",
      "lines",
      `CREATE INDEX cards_lines_gin ON ${q(s, "cards")} USING gin ((snapshot -> 'lineIds') jsonb_path_ops)`,
    );
    await hand(
      "cards_line_ix",
      "line",
      `CREATE INDEX cards_line_ix ON ${q(s, "cards")} (order_line_id) WHERE order_line_id IS NOT NULL`,
    );
    await hand(
      "cards_snap_gin",
      "snapAll",
      `CREATE INDEX cards_snap_gin ON ${q(s, "cards")} USING gin (snapshot jsonb_path_ops)`,
    );
    const plan = await planSchema(db, s, cards());
    expect(plan.changes.map((c) => [c.key, c.class]).sort()).toEqual([
      ["recreate-index:cards.line", "caution"],
      ["recreate-index:cards.lines", "caution"],
      ["recreate-index:cards.snapAll", "caution"],
    ]);
    expect((await applySchema(db, s, cards(), { actor })).status).toBe("applied");
    expect(await defOf(s, "cards_lines_gin")).not.toContain("jsonb_path_ops");
    expect(await defOf(s, "cards_line_ix")).not.toContain("WHERE");
    expect((await planSchema(db, s, cards())).changes).toEqual([]);

    await hand(
      "cards_line_ix",
      "line",
      `CREATE INDEX cards_line_ix ON ${q(s, "cards")} (order_line_id) INCLUDE (id)`,
    );
    expect((await planSchema(db, s, cards())).changes.map((c) => c.key)).toEqual([
      "recreate-index:cards.line",
    ]);
  });

  it("값 있는 jsonb 칸 이름 바꾸기는 좁히기까지 돈 뒤 다시 계획하면 0 — 키 없는 식 색인은 알린다", async () => {
    const s = await fresh(3);
    await db.query(`CREATE INDEX cards_manual_ix ON ${q(s, "cards")} ((snapshot -> 'x'))`);
    const renamed = cards({ snapName: "snap_v2" });
    const plan = await planSchema(db, s, renamed);
    expect(plan.changes.map((c) => c.kind)).toEqual(["rename-column"]);
    expect(plan.notes.some((n) => n.includes("cards_manual_ix"))).toBe(true);
    expect((await applySchema(db, s, renamed, { actor })).status).toBe("applied");
    expect(await defOf(s, "cards_lines_gin")).toContain("(snap_v2 -> 'lineIds'::text)");
    expect(await defOf(s, "cards_snap_gin")).toContain("USING gin (snap_v2)");
    expect(await defOf(s, "cards_manual_ix")).toBeUndefined();
    const rows = await db.query(`SELECT 1 FROM ${q(s, "cards")} WHERE snap_v2 ? 'lineIds'`);
    expect(rows).toHaveLength(3);
    expect((await planSchema(db, s, renamed)).changes).toEqual([]);
  });

  it("식 색인이 걸린 칸과 그 색인을 함께 빼면 색인 지우기(주의) → 칸 지우기(위험, 승인)", async () => {
    const s = await fresh(2);
    const model = cards({ dropOrder: true });
    const plan = await planSchema(db, s, model);
    expect(plan.changes.map((c) => [c.key, c.class])).toEqual([
      ["drop-index:cards.orderItems", "caution"],
      ["drop-column:cards.order", "danger"],
    ]);
    const r = await applySchema(db, s, model, {
      actor,
      approvals: approval("drop-column:cards.order"),
    });
    expect(r.status).toBe("applied");
    expect(await defOf(s, "cards_order_items_gin")).toBeUndefined();
    expect((await planSchema(db, s, model)).changes).toEqual([]);
  });

  it("실제 질의 꼴(order_line_id = ANY(…) OR snapshot->'lineIds' ?| …)이 두 색인을 탄다", async () => {
    const s = await fresh(2000);
    await db.query(`ANALYZE ${q(s, "cards")}`);
    await db.query("BEGIN");
    try {
      await db.query("SET LOCAL enable_seqscan = off");
      // apps/api/src/work-orders/production-windows.ts 의 cardIdsOfOrderLines 와 같은 꼴
      const plan = await db.query<{ "QUERY PLAN": string }>(
        `EXPLAIN SELECT id FROM ${q(s, "cards")}
          WHERE order_line_id = ANY(CAST($1 AS uuid[])) OR snapshot->'lineIds' ?| $2::text[]
          ORDER BY id`,
        [["00000000-0000-0000-0000-000000000007"], ["l7"]],
      );
      const text = plan.map((r) => r["QUERY PLAN"]).join("\n");
      expect(text).toContain("BitmapOr");
      expect(text).toContain("cards_line_ix");
      expect(text).toContain("cards_lines_gin");
      expect(text).not.toContain("Seq Scan");
    } finally {
      await db.query("ROLLBACK");
    }
  });
});

describe("값 있는 칸 이름 바꾸기(2단계)와 색인", () => {
  type Idx = NonNullable<typeof ordersTable.indexes>[number];
  const withIndexes = (indexes: readonly Idx[], memoName = "memo") =>
    patchOrders({
      columns: ordersTable.columns.map((c) => (c.key === "memo" ? { ...c, name: memoName } : c)),
      indexes,
    });
  const start = async (indexes: readonly Idx[]): Promise<string> => {
    const s = freshSchema();
    expect((await applySchema(db, s, withIndexes(indexes), { actor })).status).toBe("applied");
    for (let i = 1; i <= 3; i++)
      await db.query(`INSERT INTO ${q(s, "orders")} (id, memo, qty) VALUES ($1, $2, $3)`, [
        i,
        `메모${i}`,
        i,
      ]);
    return s;
  };
  const indexdefs = async (s: string) =>
    (
      await db.query<{ indexname: string; indexdef: string }>(
        `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname=$1 ORDER BY 1`,
        [s],
      )
    ).map((r) => `${r.indexname}: ${r.indexdef}`);
  const renameThrough = async (s: string, indexes: readonly Idx[]) => {
    const model = withIndexes(indexes, "remark");
    const plan = await planSchema(db, s, model);
    expect((await applySchema(db, s, model, { actor })).status).toBe("applied");
    expect((await planSchema(db, s, model)).changes).toEqual([]);
    const rows = await db.query<{ remark: string }>(
      `SELECT remark FROM ${q(s, "orders")} ORDER BY id`,
    );
    expect(rows.map((r) => r.remark)).toEqual(["메모1", "메모2", "메모3"]);
    return plan;
  };

  it("유일 색인: 좁히기까지 돈 뒤 0, 유일 제약이 새 칸에 살아 있다", async () => {
    const uq: Idx = { key: "memoUq", name: "orders_memo_uq", columns: ["memo"], unique: true };
    const s = await start([uq]);
    const plan = await renameThrough(s, [uq]);
    expect(plan.changes.map((c) => c.kind)).toEqual(["rename-column"]);
    expect(await indexdefs(s)).toContain(
      `orders_memo_uq: CREATE UNIQUE INDEX orders_memo_uq ON ${s}.orders USING btree (remark)`,
    );
    await expect(
      db.query(`INSERT INTO ${q(s, "orders")} (id, remark, qty) VALUES (9, '메모1', 9)`),
    ).rejects.toThrow(/duplicate key|orders_memo_uq/);
  });

  it("여러 칸 유일 색인(이름 바꾸는 칸 + 다른 칸): 차례를 지켜 새 칸으로, 0, 겹친 값은 막힌다", async () => {
    const multi: Idx = {
      key: "qtyMemo",
      name: "orders_qty_memo_uq",
      columns: ["qty", "memo"],
      unique: true,
    };
    const s = await start([multi]);
    await renameThrough(s, [multi]);
    expect(await indexdefs(s)).toContain(
      `orders_qty_memo_uq: CREATE UNIQUE INDEX orders_qty_memo_uq ON ${s}.orders USING btree (qty, remark)`,
    );
    await db.query(`INSERT INTO ${q(s, "orders")} (id, remark, qty) VALUES (8, '메모1', 2)`);
    await expect(
      db.query(`INSERT INTO ${q(s, "orders")} (id, remark, qty) VALUES (9, '메모1', 1)`),
    ).rejects.toThrow(/duplicate key|orders_qty_memo_uq/);
  });

  it("정의에서 뺀 색인과 그 칸의 이름 바꾸기가 겹쳐도 한 번 적용하면 다시 계획이 0", async () => {
    const s = await start(ordersTable.indexes ?? []);
    const plan = await renameThrough(s, []);
    expect(plan.changes.map((c) => c.kind)).toEqual(["drop-index", "rename-column"]);
    expect((await indexdefs(s)).some((d) => d.startsWith("orders_memo_idx"))).toBe(false);
  });
});
