// 개발 편의 통합 시험: 감시(안전 변경만 자동 적용, 로컬 아님 거부), 미리보기 표, 승인 기록과 CI 검사.
import { mkdtempSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import type { Db } from "../src/db.js";
import { applySchema } from "../src/engine.js";
import type { DesiredModel } from "../src/model.js";
import { startWatch, type WatchEvent } from "../src/watch.js";
import { baseModel, freshSchema, openDb, ordersTable, patchOrders, pgUri } from "./helpers.js";

let db: Db;
beforeAll(async () => {
  db = await openDb();
});
afterAll(async () => {
  await db.end();
});

const dev = { APP_ENV: "development" };
const tmp = () => mkdtempSync(join(tmpdir(), "app-schema-it-"));

function writeModel(path: string, model: DesiredModel): void {
  writeFileSync(path, JSON.stringify(model, null, 2));
}

async function columnsOf(schema: string): Promise<string[]> {
  const rows = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name='orders' ORDER BY 1`,
    [schema],
  );
  return rows.map((r) => r.column_name);
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    text: () => [...out, ...err].join("\n"),
    io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
  };
}

describe("watch", () => {
  it("auto-applies only safe changes on save and only notifies caution/danger", async () => {
    const dir = tmp();
    const file = join(dir, "model.json");
    const schema = freshSchema("w");
    writeModel(file, baseModel);
    const events: WatchEvent[] = [];
    let waiters: Array<() => void> = [];
    const nextCycle = () => new Promise<void>((res) => waiters.push(res));
    const first = nextCycle();
    const handle = await startWatch({
      dbUrl: pgUri(),
      env: dev,
      schemas: [schema],
      files: [file],
      loadModel: async () => JSON.parse(await readFile(file, "utf8")) as DesiredModel,
      actor: "watch-test",
      debounceMs: 50,
      onEvent: (e) => {
        events.push(e);
        if (e.type === "cycle") {
          const w = waiters;
          waiters = [];
          w.forEach((f) => f());
        }
      },
    });
    try {
      await first;
      expect(await columnsOf(schema)).toEqual(["id", "memo", "qty"]);

      const saved = nextCycle();
      writeModel(
        file,
        patchOrders({
          columns: [
            ...ordersTable.columns.filter((c) => c.key !== "qty"), // 위험: 칸 삭제
            { key: "note", name: "note", type: "text" }, // 안전: 칸 추가
          ],
        }),
      );
      await saved;
      expect(await columnsOf(schema)).toEqual(["id", "memo", "note", "qty"]);
      const pending = events.filter((e) => e.type === "pending");
      expect(
        pending.some(
          (e) => e.type === "pending" && e.changes.some((c) => c.key === "drop-column:orders.qty"),
        ),
      ).toBe(true);
    } finally {
      await handle.close();
    }
  });

  it("refuses to start against a non-local DB", async () => {
    const remote = pgUri().replace(/@[^:/]+/, "@db.example.com");
    await expect(
      startWatch({
        dbUrl: remote,
        env: dev,
        schemas: ["x"],
        files: [],
        loadModel: () => Promise.resolve(baseModel),
        actor: "a",
        onEvent: () => undefined,
      }),
    ).rejects.toThrow(/local/);
    const c = capture();
    const code = await runCli(["watch", "--model", "m.json", "--schema", "x"], c.io, {
      env: { ...dev, DATABASE_URL: remote },
      cwd: tmp(),
    });
    expect(code).not.toBe(0);
    expect(c.text()).toMatch(/refused/i);
  });

  it("refuses to start without the development marker", async () => {
    const c = capture();
    const code = await runCli(["watch", "--model", "m.json", "--schema", "x"], c.io, {
      env: { DATABASE_URL: pgUri() },
      cwd: tmp(),
    });
    expect(code).not.toBe(0);
    expect(c.text()).toMatch(/APP_ENV/);
  });
});

describe("cli preview / approve / check", () => {
  it("preview prints DDL, class and impact and changes nothing", async () => {
    const dir = tmp();
    const schema = freshSchema("p");
    await applySchema(db, schema, baseModel, { actor: "a" });
    writeModel(
      join(dir, "model.json"),
      patchOrders({
        columns: [...ordersTable.columns.slice(0, 2), { key: "n", name: "n", type: "text" }],
      }),
    );
    const c = capture();
    const code = await runCli(["preview", "--model", "model.json", "--schema", schema], c.io, {
      env: { DATABASE_URL: pgUri() },
      cwd: dir,
    });
    expect(code).toBe(0);
    const text = c.text();
    expect(text).toContain("safe");
    expect(text).toContain("danger");
    expect(text).toContain('ADD COLUMN "n" text');
    expect(text).toContain("drop-column:orders.qty");
    expect(await columnsOf(schema)).toEqual(["id", "memo", "qty"]);
    expect(text).not.toContain(pgUri());
  });

  it("check fails on an unapproved danger change and passes after approve", async () => {
    const dir = tmp();
    const schema = freshSchema("k");
    await applySchema(db, schema, baseModel, { actor: "a" });
    writeModel(join(dir, "model.json"), patchOrders({ columns: ordersTable.columns.slice(0, 2) }));
    const env = { DATABASE_URL: pgUri() };
    const args = ["check", "--model", "model.json", "--schema", schema, "--approvals", "approvals"];

    const c1 = capture();
    expect(await runCli(args, c1.io, { env, cwd: dir })).toBe(1);
    expect(c1.text()).toContain("drop-column:orders.qty");

    const c2 = capture();
    const approve = [
      "approve",
      "--key",
      "drop-column:orders.qty",
      "--by",
      "구축사 담당",
      "--reason",
      "안 쓰는 칸",
      "--approvals",
      "approvals",
    ];
    expect(await runCli(approve, c2.io, { env, cwd: dir })).toBe(0);

    const c3 = capture();
    expect(await runCli(args, c3.io, { env, cwd: dir })).toBe(0);
  });

  it("check works offline against a baseline snapshot and lists caution changes", async () => {
    const dir = tmp();
    writeModel(join(dir, "baseline.json"), baseModel);
    writeModel(
      join(dir, "model.json"),
      patchOrders({
        columns: ordersTable.columns.map((x) => (x.key === "qty" ? { ...x, notNull: true } : x)),
      }),
    );
    const c = capture();
    const code = await runCli(
      ["check", "--model", "model.json", "--baseline", "baseline.json"],
      c.io,
      { env: {}, cwd: dir },
    );
    expect(code).toBe(0);
    expect(c.text()).toContain("set-not-null:orders.qty");
    expect(c.text()).toContain("caution");

    writeModel(join(dir, "model.json"), { tables: [] });
    const c2 = capture();
    expect(
      await runCli(["check", "--model", "model.json", "--baseline", "baseline.json"], c2.io, {
        env: {},
        cwd: dir,
      }),
    ).toBe(1);
  });

  it("apply via cli applies and reports", async () => {
    const dir = tmp();
    const schema = freshSchema("c");
    writeModel(join(dir, "model.json"), baseModel);
    const c = capture();
    const code = await runCli(
      ["apply", "--model", "model.json", "--schema", schema, "--actor", "cli"],
      c.io,
      { env: { DATABASE_URL: pgUri() }, cwd: dir },
    );
    expect(code).toBe(0);
    expect(await columnsOf(schema)).toEqual(["id", "memo", "qty"]);
  });
});
