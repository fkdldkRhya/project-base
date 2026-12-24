import { describe, expect, it } from "vitest";
import type { Db } from "./db.js";
import { duplicateConflict, measure } from "./engine.js";
import type { Change } from "./types.js";

const unique = (target: string, impact: Partial<Change["impact"]> = {}): Change => ({
  key: `add-index:${target}`,
  kind: "add-index",
  class: "safe",
  target,
  summary: "Add index",
  steps: [],
  applicable: true,
  impactSql: `count ${target}`,
  blockedByAffected: true,
  impact: { rows: 10, ...impact },
});

/** 실패한 질의 뒤에는 되돌리기 전까지 모든 질의를 거절하는 트랜잭션(PostgreSQL 과 같은 꼴) */
function txDb(counts: Record<string, number | Error>, log: string[] = []): Db {
  let aborted = false;
  return {
    query<T>(sql: string): Promise<T[]> {
      log.push(sql);
      if (sql.startsWith("ROLLBACK TO")) aborted = false;
      if (aborted) return Promise.reject(new Error("current transaction is aborted"));
      const n = counts[sql];
      if (n instanceof Error) {
        aborted = true;
        return Promise.reject(n);
      }
      return Promise.resolve((n === undefined ? [] : [{ n: String(n) }]) as T[]);
    },
    end: () => Promise.resolve(),
  };
}

describe("겹친 행 세기", () => {
  it("세지 못한 유일 색인은 0 이 아니라 막는 것이고, 뒤 세기는 그대로 된다", async () => {
    const db = txDb({ "count a": new Error("permission denied"), "count b": 0 });
    const a = await measure(db, unique("a"));
    const b = await measure(db, unique("b"));
    expect(a.impact.affected).toBeNull();
    expect(b.impact.affected).toBe(0);
    const conflict = duplicateConflict([b, a]);
    expect(conflict?.failedChange).toBe("add-index:a");
    expect(conflict?.error).toContain("Could not count duplicate values for unique index: a");
    expect(conflict?.error).toContain("permission denied");
    expect(conflict?.error).toContain("Nothing was applied");
  });

  it("센 뒤에는 성공해도 실패해도 되돌릴 자리를 놓는다(세는 만큼 쌓이지 않게)", async () => {
    const log: string[] = [];
    const db = txDb({ "count a": new Error("permission denied"), "count b": 0 }, log);
    await measure(db, unique("a"));
    await measure(db, unique("b"));
    const count = (head: string) => log.filter((q) => q.startsWith(head)).length;
    expect([count("SAVEPOINT"), count("RELEASE SAVEPOINT")]).toEqual([2, 2]);
  });

  it("겹친 행이 있으면 수를 알리고, 0 이거나 막는 변경이 아니면 지나간다", () => {
    expect(duplicateConflict([unique("a", { affected: 2 })])).toEqual({
      error: "Duplicate values block unique index: a (2 rows). Nothing was applied",
      failedChange: "add-index:a",
    });
    const plain = { ...unique("b", { affected: null }), blockedByAffected: false };
    expect(duplicateConflict([unique("a", { affected: 0 }), plain])).toBeNull();
  });
});
