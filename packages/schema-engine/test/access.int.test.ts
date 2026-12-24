// 역할·권한도 엔진의 원하는 상태다: 역할 만들기·주인 바꾸기·권한 주기·소속 주기는 안전, 빼앗기는 위험.
// 회사 역할은 자기 스키마에만 USAGE + 표 권한, 기록표는 넣기·읽기만. 앱 접속 역할은 직접 권한이 없고 SET ROLE 만 한다.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectDb, type Db } from "../src/db.js";
import { applySchema, planSchema } from "../src/engine.js";
import { readApplyLog } from "../src/log.js";
import type { AccessModel, DesiredModel } from "../src/model.js";
import { freshSchema, openDb, pgUri, q } from "./helpers.js";

let db: Db;
beforeAll(async () => {
  db = await openDb();
});
afterAll(async () => {
  await db.end();
});

const actor = "시험 담당";
const rid = () => randomBytes(3).toString("hex");

interface Names {
  owner: string;
  app: string;
  tenant: string;
}

function names(): Names {
  const r = rid();
  return { owner: `own_${r}`, app: `app_${r}`, tenant: `ten_${r}` };
}

function access(
  n: Names,
  logPrivileges: AccessModel["grants"][number]["privileges"] = ["SELECT", "INSERT"],
): AccessModel {
  return {
    owner: "owner",
    roles: [
      { key: "owner", name: n.owner },
      { key: "app", name: n.app },
      { key: "tenant", name: n.tenant },
    ],
    members: [
      { role: "tenant", member: "app" },
      // 주인은 회사 역할을 관리(지우기)할 수 있어야 한다 — SET·INHERIT 없이 ADMIN 만
      { role: "tenant", member: "owner", admin: true },
    ],
    usage: ["tenant"],
    functions: [
      {
        key: "whoami",
        name: "_app_whoami",
        returns: "text",
        body: "BEGIN RETURN current_user::text; END",
        execute: ["tenant"],
      },
    ],
    grants: [
      { table: "items", role: "tenant", privileges: ["SELECT", "INSERT", "UPDATE", "DELETE"] },
      { table: "log", role: "tenant", privileges: logPrivileges },
    ],
  };
}

function model(
  n: Names,
  logPrivileges?: AccessModel["grants"][number]["privileges"],
): DesiredModel {
  return {
    tables: [
      {
        key: "items",
        name: "items",
        primaryKey: ["id"],
        columns: [
          { key: "id", name: "id", type: "integer", notNull: true },
          { key: "memo", name: "memo", type: "text" },
        ],
      },
      {
        key: "log",
        name: "event_log",
        primaryKey: ["id"],
        appendOnly: true,
        columns: [
          { key: "id", name: "id", type: "bigint", notNull: true, identity: true },
          { key: "what", name: "what", type: "text" },
        ],
      },
    ],
    access: access(n, logPrivileges),
  };
}

async function errorOf(d: Db, sql: string): Promise<string | null> {
  return d.query(sql).then(
    () => null,
    (e: unknown) => `${(e as { code?: string }).code ?? ""} ${String(e)}`,
  );
}

/** 그 역할로(트랜잭션 안 SET LOCAL ROLE) 문장 하나를 돌려 본다. 거부되면 오류 글자. */
async function asRole(d: Db, role: string, sql: string): Promise<string | null> {
  await d.query("BEGIN");
  try {
    await d.query(`SET LOCAL ROLE "${role}"`);
    return await errorOf(d, sql);
  } finally {
    await d.query("ROLLBACK");
  }
}

const LOG = "_app_schema_log";

/** 주인 역할에 로그인을 열고 그 역할로 접속한다(운영의 app_owner 처럼 슈퍼유저가 아니다). */
async function loginAsOwner(n: Names): Promise<Db> {
  await db.query(`ALTER ROLE "${n.owner}" LOGIN CREATEROLE PASSWORD 'change-me'`);
  const url = new URL(pgUri());
  url.username = n.owner;
  url.password = "change-me";
  return connectDb(url.toString());
}

async function logOwner(s: string): Promise<string | undefined> {
  const [r] = await db.query<{ owner: string }>(
    `SELECT pg_get_userbyid(c.relowner) AS owner FROM pg_class c
       JOIN pg_namespace ns ON ns.oid = c.relnamespace WHERE ns.nspname = $1 AND c.relname = $2`,
    [s, LOG],
  );
  return r?.owner;
}

/** items 에 칸 하나를 더한 모델 — 주인 역할이 실제로 적용할 변경. */
function withNote(m: DesiredModel): DesiredModel {
  return {
    ...m,
    tables: m.tables.map((t) =>
      t.key === "items"
        ? { ...t, columns: [...t.columns, { key: "note", name: "note", type: "text" }] }
        : t,
    ),
  };
}

async function hasNote(s: string): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = 'items' AND column_name = 'note'`,
    [s],
  );
  return rows.length > 0;
}

describe("적용 기록표 주인", () => {
  it("슈퍼유저로 처음 적용해도 기록표 주인은 주인 역할이고, 주인 역할의 다음 적용이 된다", async () => {
    const s = freshSchema();
    const n = names();
    expect((await applySchema(db, s, model(n), { actor })).status).toBe("applied");
    expect(await logOwner(s)).toBe(n.owner);
    expect((await planSchema(db, s, model(n))).changes).toEqual([]);

    const owner = await loginAsOwner(n);
    try {
      const r = await applySchema(owner, s, withNote(model(n)), { actor: "주인" });
      expect(r.error).toBeUndefined();
      expect(r.status).toBe("applied");
    } finally {
      await owner.end();
    }
    expect(await hasNote(s)).toBe(true);
    const mine = (await readApplyLog(db, s)).filter((e) => e.actor === "주인");
    expect(mine.map((e) => e.result)).toEqual(["applied"]);
  });

  it("슈퍼유저 것으로 남은 기록표는 슈퍼유저의 다음 적용이 바로잡는다", async () => {
    const s = freshSchema();
    const n = names();
    await applySchema(db, s, model(n), { actor });
    await db.query(`ALTER TABLE ${q(s, LOG)} OWNER TO CURRENT_USER`);

    const plan = await planSchema(db, s, model(n));
    expect(plan.changes.map((c) => [c.key, c.class])).toEqual([["set-owner:apply-log", "safe"]]);
    expect((await applySchema(db, s, model(n), { actor })).status).toBe("applied");
    expect(await logOwner(s)).toBe(n.owner);
    expect((await planSchema(db, s, model(n))).changes).toEqual([]);
  });

  it("주인 역할은 그 기록표를 못 바꾼다: 바꿀 것이 없으면 그대로, 있으면 손대지 않고 슈퍼유저 실행을 알린다", async () => {
    const s = freshSchema();
    const n = names();
    await applySchema(db, s, model(n), { actor });
    await db.query(`ALTER TABLE ${q(s, LOG)} OWNER TO CURRENT_USER`);
    const before = (await readApplyLog(db, s)).length;

    const owner = await loginAsOwner(n);
    try {
      const plan = await planSchema(owner, s, model(n));
      expect(plan.changes).toEqual([]);
      expect(plan.notes.join("\n")).toMatch(/superuser/);
      expect((await applySchema(owner, s, model(n), { actor: "주인" })).status).toBe("unchanged");

      const r = await applySchema(owner, s, withNote(model(n)), { actor: "주인" });
      expect(r.status).toBe("failed");
      expect(r.error).toMatch(/superuser/);
      expect(r.failedChange).toBe("set-owner:apply-log");
      expect(await hasNote(s)).toBe(false);
      expect((await readApplyLog(db, s)).length).toBe(before);

      // 슈퍼유저가 한 번 돌리면 주인 역할의 적용이 이어진다
      expect((await applySchema(db, s, model(n), { actor })).status).toBe("applied");
      expect((await applySchema(owner, s, withNote(model(n)), { actor: "주인" })).status).toBe(
        "applied",
      );
    } finally {
      await owner.end();
    }
    expect(await hasNote(s)).toBe(true);
  });
});

describe("역할·권한(access)", () => {
  it("빈 스키마에 역할·주인·권한·소속을 안전 변경으로 만들고, 다시 돌리면 바꿀 것이 없다", async () => {
    const s = freshSchema();
    const n = names();
    const plan = await planSchema(db, s, model(n));
    const kinds = new Set(plan.changes.map((c) => c.kind));
    for (const k of ["create-role", "set-owner", "grant", "grant-membership"]) {
      expect(kinds.has(k as never), k).toBe(true);
    }
    expect(plan.changes.filter((c) => c.class !== "safe")).toEqual([]);
    // 변경 키는 역할의 안정 키로 만든다(회사마다 역할 이름이 달라도 같은 키)
    expect(plan.changes.map((c) => c.key)).toContain("grant:log:tenant");

    expect((await applySchema(db, s, model(n), { actor })).status).toBe("applied");
    expect((await planSchema(db, s, model(n))).changes).toEqual([]);
    expect((await applySchema(db, s, model(n), { actor })).status).toBe("unchanged");

    const owners = await db.query<{ k: string; owner: string }>(
      `SELECT 'schema' AS k, pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = $1
       UNION ALL
       SELECT c.relname, pg_get_userbyid(c.relowner) FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
        WHERE ns.nspname = $1 AND c.relkind = 'r' AND c.relname IN ('items', 'event_log')
       UNION ALL
       SELECT p.proname, pg_get_userbyid(p.proowner) FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
        WHERE ns.nspname = $1`,
      [s],
    );
    expect(owners.length).toBe(5);
    for (const o of owners) expect(o.owner, o.k).toBe(n.owner);
  });

  it("회사 역할: 자기 표는 쓰고, 기록표는 넣기·읽기만(고치기·지우기·비우기·트리거 끄기 거부), 다른 스키마는 못 본다", async () => {
    const a = freshSchema();
    const b = freshSchema();
    const na = names();
    const nb = names();
    expect((await applySchema(db, a, model(na), { actor })).status).toBe("applied");
    expect((await applySchema(db, b, model(nb), { actor })).status).toBe("applied");
    await db.query(`INSERT INTO ${q(b, "items")} (id, memo) VALUES (1, 'b')`);

    expect(await asRole(db, na.tenant, `INSERT INTO ${q(a, "items")} (id) VALUES (1)`)).toBeNull();
    expect(await asRole(db, na.tenant, `UPDATE ${q(a, "items")} SET memo = 'x'`)).toBeNull();
    expect(
      await asRole(db, na.tenant, `INSERT INTO ${q(a, "event_log")} (what) VALUES ('a')`),
    ).toBeNull();
    expect(await asRole(db, na.tenant, `SELECT * FROM ${q(a, "event_log")}`)).toBeNull();
    for (const sql of [
      `UPDATE ${q(a, "event_log")} SET what = 'b'`,
      `DELETE FROM ${q(a, "event_log")}`,
      `TRUNCATE ${q(a, "event_log")}`,
      `ALTER TABLE ${q(a, "event_log")} DISABLE TRIGGER ALL`,
      `ALTER TABLE ${q(a, "event_log")} DISABLE TRIGGER app_append_only`,
      `DROP TABLE ${q(a, "items")}`,
      `CREATE TABLE ${q(a, "sneaky")} (x int)`,
    ]) {
      expect(await asRole(db, na.tenant, sql), sql).toMatch(
        /42501|must be owner|permission denied/,
      );
    }
    // 다른 스키마: 읽기·쓰기 모두 거부
    for (const sql of [
      `SELECT * FROM ${q(b, "items")}`,
      `INSERT INTO ${q(b, "items")} (id) VALUES (2)`,
      `SELECT * FROM ${q(b, "event_log")}`,
    ]) {
      expect(await asRole(db, na.tenant, sql), sql).toMatch(/42501|permission denied/);
    }
  });

  it("앱 접속 역할은 직접 권한이 없고, SET ROLE 로 회사 역할이 된 뒤에만 그 회사 표를 쓴다", async () => {
    const s = freshSchema();
    const other = freshSchema();
    const n = names();
    const no = names();
    expect((await applySchema(db, s, model(n), { actor })).status).toBe("applied");
    expect((await applySchema(db, other, model(no), { actor })).status).toBe("applied");
    // 접속 역할에 로그인을 연다(운영은 운영자가 비밀번호를 정한다 — 시험은 자리표시 값)
    await db.query(`ALTER ROLE "${n.app}" LOGIN PASSWORD 'change-me'`);
    const url = new URL(pgUri());
    url.username = n.app;
    url.password = "change-me";
    const app = await connectDb(url.toString());
    try {
      expect(await errorOf(app, `SELECT * FROM ${q(s, "items")}`)).toMatch(
        /42501|permission denied/,
      );
      await app.query("BEGIN");
      await app.query(`SET LOCAL ROLE "${n.tenant}"`);
      expect(await app.query(`SELECT * FROM ${q(s, "items")}`)).toEqual([]);
      await app.query("ROLLBACK");
      // 다른 회사 역할로는 바꿀 수 없다(소속이 아니다)
      expect(await errorOf(app, `SET ROLE "${no.tenant}"`)).toMatch(/42501|permission denied/);
    } finally {
      await app.end();
    }
  });

  it("권한 빼앗기·모르는 권한 빼기·소속 빼기는 위험(승인 없이는 적용하지 않는다)", async () => {
    const s = freshSchema();
    const n = names();
    expect((await applySchema(db, s, model(n), { actor })).status).toBe("applied");
    const stranger = `str_${rid()}`;
    await db.query(`CREATE ROLE "${stranger}" NOLOGIN`);
    await db.query(`GRANT SELECT ON ${q(s, "items")} TO "${stranger}"`);
    await db.query(`GRANT "${n.tenant}" TO "${stranger}"`);

    const plan = await planSchema(db, s, model(n, ["SELECT"]));
    const byKey = new Map(plan.changes.map((c) => [c.key, c]));
    expect(byKey.get("revoke:log:tenant:INSERT")).toMatchObject({
      kind: "revoke",
      class: "danger",
    });
    expect(byKey.get(`revoke:items:@${stranger}:SELECT`)).toMatchObject({ class: "danger" });
    expect(byKey.get(`revoke-membership:tenant:@${stranger}`)).toMatchObject({ class: "danger" });

    const r = await applySchema(db, s, model(n, ["SELECT"]), { actor });
    expect(r.status).toBe("blocked");
    expect(r.skipped.every((x) => x.reason === "not-approved")).toBe(true);
    // 승인이 없으니 그대로 넣을 수 있다
    expect(
      await asRole(db, n.tenant, `INSERT INTO ${q(s, "event_log")} (what) VALUES ('a')`),
    ).toBeNull();

    const approvals = new Map(
      plan.changes.map((c) => [
        c.key,
        {
          changeKey: c.key,
          approvedBy: actor,
          approvedAt: new Date().toISOString(),
          reason: "시험",
        },
      ]),
    );
    expect((await applySchema(db, s, model(n, ["SELECT"]), { actor, approvals })).status).toBe(
      "applied",
    );
    expect(
      await asRole(db, n.tenant, `INSERT INTO ${q(s, "event_log")} (what) VALUES ('a')`),
    ).toMatch(/42501|permission denied/);
    expect((await planSchema(db, s, model(n, ["SELECT"]))).changes).toEqual([]);
  });

  it("한 권한을 빼앗는 승인은 같은 표·역할의 다른 권한까지 빼앗지 못한다", async () => {
    const s = freshSchema();
    const n = names();
    expect((await applySchema(db, s, model(n), { actor })).status).toBe("applied");
    const stranger = `str_${rid()}`;
    await db.query(`CREATE ROLE "${stranger}" NOLOGIN`);
    await db.query(`GRANT SELECT, UPDATE ON ${q(s, "items")} TO "${stranger}"`);
    const key = `revoke:items:@${stranger}:SELECT`;
    const approvals = new Map([
      [
        key,
        {
          changeKey: key,
          approvedBy: actor,
          approvedAt: new Date(Date.now() - 1000).toISOString(),
          reason: "시험",
        },
      ],
    ]);
    const r = await applySchema(db, s, model(n), { actor, approvals });
    expect(r.applied.map((c) => c.key)).toEqual([key]);
    expect(r.skipped.map((x) => [x.change.key, x.reason])).toEqual([
      [`revoke:items:@${stranger}:UPDATE`, "not-approved"],
    ]);
  });

  it("관리 함수: 주인 권한으로 돌고(SECURITY DEFINER), 회사 역할만 부를 수 있다", async () => {
    const s = freshSchema();
    const n = names();
    expect((await applySchema(db, s, model(n), { actor })).status).toBe("applied");
    const fn = `${q(s, "_app_whoami")}()`;
    await db.query("BEGIN");
    try {
      await db.query(`SET LOCAL ROLE "${n.tenant}"`);
      const [r] = await db.query<{ who: string }>(`SELECT ${fn} AS who`);
      expect(r!.who).toBe(n.owner);
    } finally {
      await db.query("ROLLBACK");
    }
    expect(await asRole(db, n.app, `SELECT ${fn}`)).toMatch(/42501|permission denied/);
    const info = await db.query<{ secdef: boolean; config: string[] | null }>(
      `SELECT p.prosecdef AS secdef, p.proconfig AS config FROM pg_proc p
         JOIN pg_namespace ns ON ns.oid = p.pronamespace WHERE ns.nspname = $1 AND p.proname = '_app_whoami'`,
      [s],
    );
    expect(info).toEqual([{ secdef: true, config: ["search_path=pg_catalog"] }]);
  });

  it("주인 역할(CREATEROLE, 슈퍼유저 아님)은 슈퍼유저가 만든 회사 역할도 스키마와 함께 지울 수 있다", async () => {
    const s = freshSchema();
    const n = names();
    // 슈퍼유저로 처음 적용(부트스트랩) — 회사 역할을 슈퍼유저가 만든다
    expect((await applySchema(db, s, model(n), { actor })).status).toBe("applied");
    const admin = await db.query<{ admin: boolean; set: boolean; inherit: boolean }>(
      `SELECT am.admin_option AS admin, am.set_option AS set, am.inherit_option AS inherit
         FROM pg_auth_members am JOIN pg_roles r ON r.oid = am.roleid JOIN pg_roles m ON m.oid = am.member
        WHERE r.rolname = $1 AND m.rolname = $2`,
      [n.tenant, n.owner],
    );
    expect(admin).toEqual([{ admin: true, set: false, inherit: false }]);
    await db.query(`ALTER ROLE "${n.owner}" LOGIN CREATEROLE PASSWORD 'change-me'`);
    const url = new URL(pgUri());
    url.username = n.owner;
    url.password = "change-me";
    const owner = await connectDb(url.toString());
    try {
      await owner.query("BEGIN");
      await owner.query(`DROP SCHEMA "${s}" CASCADE`);
      await owner.query(`DROP ROLE "${n.tenant}"`);
      await owner.query("COMMIT");
    } finally {
      await owner.end();
    }
    expect(await db.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [n.tenant])).toEqual([]);
  });

  it("권한을 물려받는 소속(INHERIT)은 SET ROLE 만 되는 소속으로 고친다(안전)", async () => {
    const s = freshSchema();
    const n = names();
    expect((await applySchema(db, s, model(n), { actor })).status).toBe("applied");
    await db.query(`GRANT "${n.tenant}" TO "${n.app}" WITH INHERIT TRUE`);
    const plan = await planSchema(db, s, model(n));
    expect(plan.changes.map((c) => [c.key, c.class])).toEqual([
      ["grant-membership:tenant:app", "safe"],
    ]);
    expect((await applySchema(db, s, model(n), { actor })).status).toBe("applied");
    expect((await planSchema(db, s, model(n))).changes).toEqual([]);
  });
});
