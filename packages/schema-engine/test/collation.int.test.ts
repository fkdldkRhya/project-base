// 정렬 규칙(COLLATION)을 엔진이 스키마에 둔다: 한국어 ICU(숫자 → 한글 → 영문, 글 속 숫자는 크기대로).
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

const model: DesiredModel = {
  tables: [
    {
      key: "items",
      name: "items",
      columns: [{ key: "name", name: "name", type: "text" }],
    },
  ],
  collations: [{ key: "korean", name: "app_ko", provider: "icu", locale: "ko-u-kn" }],
};

describe("정렬 규칙 적용", () => {
  it("만들고, 다시 돌리면 바꿀 것이 없고, 그 순서로 정렬된다", async () => {
    const s = freshSchema("coll");
    const r = await applySchema(db, s, model, { actor: "시험" });
    expect(r.status, r.error).toBe("applied");
    expect(r.applied.map((c) => c.kind)).toContain("create-collation");
    expect((await planSchema(db, s, model)).changes).toEqual([]);

    const values = ["A10", "Zeta", "b", "가나", "10", "A2", "하10", "나", "9", "하9", "a"];
    for (const v of values) await db.query(`INSERT INTO ${q(s, "items")} VALUES ($1)`, [v]);
    const rows = await db.query<{ name: string }>(
      `SELECT name FROM ${q(s, "items")} ORDER BY name COLLATE ${q(s, "app_ko")}`,
    );
    expect(rows.map((x) => x.name)).toEqual([
      "9",
      "10",
      "가나",
      "나",
      "하9",
      "하10",
      "a",
      "A2",
      "A10",
      "b",
      "Zeta",
    ]);
  });

  it("모양이 다른 같은 이름 정렬 규칙은 건드리지 않고 알린다", async () => {
    const s = freshSchema("coll");
    await db.query(`CREATE SCHEMA "${s}"`);
    await db.query(`CREATE COLLATION ${q(s, "app_ko")} (provider = icu, locale = 'en')`);
    const plan = await planSchema(db, s, model);
    const c = plan.changes.find((x) => x.target === "app_ko");
    expect(c).toMatchObject({ kind: "unsupported", applicable: false });
  });
});
