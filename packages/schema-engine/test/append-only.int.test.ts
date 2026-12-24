// 더하기만 하는 표(appendOnly): 엔진이 UPDATE·DELETE·TRUNCATE 를 막는 트리거를 관리한다(변경 기록표용).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { applySchema, planSchema } from "../src/engine.js";
import type { DesiredModel } from "../src/model.js";
import { freshSchema, openDb, q } from "./helpers.js";

let db: Db;
beforeAll(async () => {
  db = await openDb();
});
afterAll(async () => {
  await db.end();
});

const actor = "시험 담당";

function logModel(appendOnly: boolean): DesiredModel {
  return {
    tables: [
      {
        key: "log",
        name: "event_log",
        primaryKey: ["id"],
        appendOnly,
        columns: [
          { key: "id", name: "id", type: "bigint", notNull: true, identity: true },
          { key: "what", name: "what", type: "text" },
        ],
      },
    ],
  };
}

async function refused(sql: string): Promise<unknown> {
  return db.query(sql).then(
    () => null,
    (e: unknown) => e,
  );
}

describe("appendOnly 표", () => {
  it("새 표와 함께 막는 장치를 안전 변경으로 더하고, 넣기는 되지만 고치기·지우기·비우기는 DB 가 거부한다", async () => {
    const s = freshSchema();
    const plan = await planSchema(db, s, logModel(true));
    const guard = plan.changes.find((c) => c.kind === "add-append-only");
    expect(guard).toMatchObject({ key: "add-append-only:log", class: "safe" });

    expect((await applySchema(db, s, logModel(true), { actor })).status).toBe("applied");
    await db.query(`INSERT INTO ${q(s, "event_log")} (what) VALUES ('a')`);
    for (const sql of [
      `UPDATE ${q(s, "event_log")} SET what = 'b'`,
      `DELETE FROM ${q(s, "event_log")}`,
      `TRUNCATE ${q(s, "event_log")}`,
    ]) {
      const e = await refused(sql);
      expect(e, sql).toBeInstanceOf(Error);
      expect(String(e)).toContain("append-only");
    }
    const rows = await db.query<{ what: string }>(`SELECT what FROM ${q(s, "event_log")}`);
    expect(rows).toEqual([{ what: "a" }]);
  });

  it("다시 돌리면 바꿀 것이 없다(멱등)", async () => {
    const s = freshSchema();
    await applySchema(db, s, logModel(true), { actor });
    expect((await planSchema(db, s, logModel(true))).changes).toEqual([]);
    expect((await applySchema(db, s, logModel(true), { actor })).status).toBe("unchanged");
  });

  it("이미 있는 표에 더하는 것도 안전, 빼는 것은 위험(승인 없이는 적용 안 함)", async () => {
    const s = freshSchema();
    await applySchema(db, s, logModel(false), { actor });
    const add = (await planSchema(db, s, logModel(true))).changes;
    expect(add.map((c) => [c.key, c.class])).toEqual([["add-append-only:log", "safe"]]);
    await applySchema(db, s, logModel(true), { actor });

    const drop = (await planSchema(db, s, logModel(false))).changes;
    expect(drop.map((c) => [c.key, c.class])).toEqual([["drop-append-only:log", "danger"]]);
    const r = await applySchema(db, s, logModel(false), { actor });
    expect(r.status).toBe("blocked");
    await db.query(`INSERT INTO ${q(s, "event_log")} (what) VALUES ('a')`);
    expect(await refused(`DELETE FROM ${q(s, "event_log")}`)).toBeInstanceOf(Error);
  });

  it("트리거 하나를 손으로 지우면 다시 채우는 안전 변경이 나온다", async () => {
    const s = freshSchema();
    await applySchema(db, s, logModel(true), { actor });
    await db.query(`DROP TRIGGER app_append_only_truncate ON ${q(s, "event_log")}`);
    const plan = await planSchema(db, s, logModel(true));
    expect(plan.changes.map((c) => c.key)).toEqual(["add-append-only:log"]);
    await applySchema(db, s, logModel(true), { actor });
    expect(await refused(`TRUNCATE ${q(s, "event_log")}`)).toBeInstanceOf(Error);
  });

  it("트리거를 손으로 꺼 두면(DISABLE) 다시 켜는 안전 변경이 나온다", async () => {
    const s = freshSchema();
    await applySchema(db, s, logModel(true), { actor });
    await db.query(`ALTER TABLE ${q(s, "event_log")} DISABLE TRIGGER app_append_only`);
    const plan = await planSchema(db, s, logModel(true));
    expect(plan.changes.map((c) => c.key)).toEqual(["add-append-only:log"]);
    await applySchema(db, s, logModel(true), { actor });
    const r = await db.query(
      `SELECT tgenabled FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname = 'app_append_only'`,
      [`${s}.event_log`],
    );
    expect(r).toEqual([{ tgenabled: "O" }]);
  });
});
