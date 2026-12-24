// 부분 유일 색인(IndexDef.where)과 겹친 값 미리 알기, 승인 한 번 쓰기 — 실제 PostgreSQL.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Approval } from "../src/approvals.js";
import type { Db } from "../src/db.js";
import { applyAll, applySchema, planSchema } from "../src/engine.js";
import { formatPlan } from "../src/format.js";
import type { DesiredModel, IndexCondition, IndexDef, TableDef } from "../src/model.js";
import { freshSchema, openDb, ordersTable, patchOrders, q } from "./helpers.js";

let db: Db;
beforeAll(async () => {
  db = await openDb();
});
afterAll(async () => {
  await db.end();
});

const actor = "시험 담당";
const live: IndexCondition = { kind: "is-null", column: "revokedAt" };
const uq: IndexDef = {
  key: "liveCard",
  name: "tokens_live_card_uq",
  columns: ["card"],
  unique: true,
  where: [live],
};
const table: TableDef = {
  key: "tokens",
  name: "tokens",
  primaryKey: ["id"],
  columns: [
    { key: "id", name: "id", type: "integer", notNull: true },
    { key: "card", name: "card_id", type: "integer" },
    { key: "revokedAt", name: "revoked_at", type: "timestamptz" },
    { key: "kind", name: "kind", type: "varchar(20)" },
    { key: "group", name: "group", type: "text" },
    { key: "active", name: "active", type: "boolean" },
  ],
};
const model = (indexes: readonly IndexDef[], patch: Partial<TableDef> = {}): DesiredModel => ({
  tables: [{ ...table, indexes, ...patch }],
});
const start = async (indexes: readonly IndexDef[]) => {
  const s = freshSchema();
  expect((await applySchema(db, s, model(indexes), { actor })).status).toBe("applied");
  return s;
};
const add = (s: string, id: number, card: number | null, revoked = false) =>
  db.query(`INSERT INTO ${q(s, "tokens")} (id, card_id, revoked_at) VALUES ($1, $2, $3)`, [
    id,
    card,
    revoked ? new Date() : null,
  ]);
const defOf = async (s: string, name = uq.name) =>
  (
    await db.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname=$1 AND indexname=$2`,
      [s, name],
    )
  )[0]?.indexdef;
const approve = (changeKey: string, at = new Date(Date.now() - 1000)): Map<string, Approval> =>
  new Map([
    [changeKey, { changeKey, approvedBy: "구축사", approvedAt: at.toISOString(), reason: "시험" }],
  ]);

describe("부분 유일 색인", () => {
  it("조건에 맞는 행끼리만 유일하고, 다시 계획하면 0", async () => {
    const s = await start([uq]);
    expect(await defOf(s)).toContain("WHERE (revoked_at IS NULL)");
    await add(s, 1, 7, true);
    await add(s, 2, 7, true);
    await add(s, 3, 7);
    await expect(add(s, 4, 7)).rejects.toThrow(/tokens_live_card_uq/);
    expect((await planSchema(db, s, model([uq]))).changes).toEqual([]);
  });

  it("받는 조건 꼴 전부: PostgreSQL 이 돌려주는 글자로도 같은 것으로 본다(varchar·예약어 이름·여러 조건)", async () => {
    const wheres: IndexCondition[][] = [
      [{ kind: "is-not-null", column: "group" }],
      [{ kind: "equals", column: "kind", value: "work-order" }],
      [{ kind: "equals", column: "group", value: "a.b_c" }],
      [{ kind: "equals", column: "active", value: true }],
      [{ kind: "equals", column: "active", value: false }],
      [
        live,
        { kind: "equals", column: "kind", value: "x" },
        { kind: "equals", column: "group", value: "y" },
        { kind: "equals", column: "active", value: true },
      ],
    ];
    const indexes = wheres.map((where, n) => ({
      ...uq,
      key: `k${n}`,
      name: `tokens_k${n}`,
      where,
    }));
    const s = await start(indexes);
    expect((await planSchema(db, s, model(indexes))).changes).toEqual([]);
    const reversed = indexes.map((i) => ({ ...i, where: [...i.where].reverse() }));
    expect((await planSchema(db, s, model(reversed))).changes).toEqual([]);
    // varchar → text 로 넓혀도 조건은 같다
    const text = {
      columns: table.columns.map((c) => (c.key === "kind" ? { ...c, type: "text" } : c)),
    };
    expect((await applySchema(db, s, model(indexes, text), { actor })).status).toBe("applied");
    expect((await planSchema(db, s, model(indexes, text))).changes).toEqual([]);
  });

  it("유일 색인을 부분 유일로 바꾸는 것은 승인 없이는 적용하지 않는다", async () => {
    const { where: _where, ...full } = uq;
    const s = await start([full]);
    const key = "recreate-index:tokens.liveCard";
    const blocked = await applySchema(db, s, model([uq]), { actor });
    expect(blocked.skipped.map((x) => [x.change.key, x.reason])).toEqual([[key, "not-approved"]]);
    expect(await defOf(s)).not.toContain("WHERE");
    const ok = await applySchema(db, s, model([uq]), { actor, approvals: approve(key) });
    expect(ok.status).toBe("applied");
    expect(await defOf(s)).toContain("WHERE");
    expect((await planSchema(db, s, model([uq]))).changes).toEqual([]);
  });

  it.each(["card", "revokedAt"])(
    "값 있는 칸(%s) 이름을 바꿔도 유일이 남고 다시 계획하면 0",
    async (key) => {
      const s = await start([uq]);
      await add(s, 1, 7);
      await add(s, 2, 7, true);
      const next = model([uq], {
        columns: table.columns.map((c) => (c.key === key ? { ...c, name: "renamed" } : c)),
      });
      const r = await applySchema(db, s, next, { actor });
      expect(r.applied.map((c) => [c.kind, c.class])).toEqual([["rename-column", "caution"]]);
      expect((await planSchema(db, s, next)).changes).toEqual([]);
      const card = key === "card" ? "renamed" : "card_id";
      await expect(
        db.query(`INSERT INTO ${q(s, "tokens")} (id, ${card}) VALUES (3, 7)`),
      ).rejects.toThrow(/tokens_live_card_uq/);
    },
  );
});

describe("겹친 값이 있는 유일 색인", () => {
  const { where: _where, ...full } = uq;

  it("미리보기가 겹친 행 수를 알리고, 적용은 앞 변경도 넣기 전에 멈춘다", async () => {
    const s = await start([]);
    await add(s, 1, 7);
    await add(s, 2, 7);
    await add(s, 3, 8);
    await add(s, 4, 8, true);
    await add(s, 5, null);
    await add(s, 6, null);
    const next = model([uq], {
      columns: [...table.columns, { key: "note", name: "note", type: "text" }],
    });
    const plan = await planSchema(db, s, next);
    expect(plan.changes.find((c) => c.kind === "add-index")!.impact.affected).toBe(2);
    expect(formatPlan(plan).join("\n")).toMatch(/Note: 2 rows have duplicate values/);

    const r = await applySchema(db, s, next, { actor });
    expect(r).toMatchObject({
      status: "failed",
      applied: [],
      failedChange: "add-index:tokens.liveCard",
    });
    expect(r.error).toContain("tokens_live_card_uq (2 rows)");
    const note = await db.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema=$1 AND column_name='note'`,
      [s],
    );
    expect(note).toEqual([]);

    await db.query(`UPDATE ${q(s, "tokens")} SET revoked_at = now() WHERE id = 2`);
    expect((await applySchema(db, s, next, { actor })).status).toBe("applied");
  });

  it("조건 없는 유일 색인·유일로 다시 만들기도 센다(NULL 은 겹침이 아니다)", async () => {
    const s = await start([{ ...full, unique: false }]);
    await add(s, 1, null);
    await add(s, 2, null);
    expect((await planSchema(db, s, model([full]))).changes[0]).toMatchObject({
      kind: "recreate-index",
      impact: { affected: 0 },
    });
    await add(s, 3, 7);
    await add(s, 4, 7, true);
    const r = await applySchema(db, s, model([full]), { actor });
    expect(r).toMatchObject({ status: "failed", failedChange: "recreate-index:tokens.liveCard" });
    expect(await defOf(s)).toContain("CREATE INDEX");
  });

  it("이 계획에서 이름을 바꾸거나 새로 더하는 칸도 다룬다", async () => {
    const s = await start([]);
    await add(s, 1, 7);
    await add(s, 2, 7);
    const renamed = model([full], {
      columns: table.columns.map((c) => (c.key === "card" ? { ...c, name: "card_ref" } : c)),
    });
    expect((await applySchema(db, s, renamed, { actor })).failedChange).toBe(
      "add-index:tokens.liveCard",
    );
    // 새 칸이 비어 있는 행만 유일: 기존 행은 모두 새 칸이 비므로 겹친다
    const extra = { key: "endedAt", name: "ended_at", type: "timestamptz" };
    const onNew: IndexDef = { ...uq, where: [{ kind: "is-null", column: "endedAt" }] };
    const columns = [...table.columns, extra];
    const r = await applySchema(db, s, model([onNew], { columns }), { actor });
    expect(r).toMatchObject({ status: "failed", applied: [] });
    // 키가 새 칸이면 기존 행은 모두 NULL 이라 겹치지 않는다
    const keyNew: IndexDef = { ...full, columns: ["endedAt"] };
    expect((await applySchema(db, s, model([keyNew], { columns }), { actor })).status).toBe(
      "applied",
    );
  });
});

describe("승인은 스키마마다 한 번만 먹는다", () => {
  const key = "drop-column:orders.qty";
  const without = patchOrders({ columns: ordersTable.columns.filter((c) => c.key !== "qty") });

  it("같은 칸을 다시 만들었다 빼면 새로 승인받아야 한다", async () => {
    const [a, b] = [freshSchema(), freshSchema()];
    const base = { tables: [ordersTable] };
    await applyAll(db, [a, b], base, { actor });
    const approvals = approve(key);
    // 승인 하나로 스키마마다 한 번씩
    expect((await applyAll(db, [a, b], without, { actor, approvals })).ok).toBe(true);
    await applySchema(db, a, base, { actor });
    const again = await applySchema(db, a, without, { actor, approvals });
    expect(again.skipped.map((x) => [x.change.key, x.reason])).toEqual([[key, "approval-used"]]);
    const renewed = await applySchema(db, a, without, {
      actor,
      approvals: approve(key, new Date(Date.now() + 1000)),
    });
    expect(renewed.status).toBe("applied");
  });

  it("좁히기 앞에서 멈춘 위험 이름 바꾸기는 같은 승인으로 잇는다", async () => {
    const s = freshSchema();
    await applySchema(db, s, patchOrders({ indexes: [] }), { actor });
    await db.query(`INSERT INTO ${q(s, "orders")} (id, memo) VALUES (1, '메모1')`);
    await db.query(`CREATE UNIQUE INDEX manual_uq ON ${q(s, "orders")} (memo) WHERE qty IS NULL`);
    const next = patchOrders({
      columns: ordersTable.columns.map((c) => (c.key === "memo" ? { ...c, name: "remark" } : c)),
      indexes: [],
    });
    const approvals = approve("rename-column:orders.memo");
    const first = await applySchema(db, s, next, { actor, approvals, stopBefore: "contract" });
    expect(first.status).toBe("partial");
    expect((await applySchema(db, s, next, { actor, approvals })).status).toBe("applied");
  });
});
