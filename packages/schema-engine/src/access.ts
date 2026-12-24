// 역할·권한(DesiredModel.access). DB 가 회사 경계와 변경 기록 보호를 직접 지키게 하는 장치.
//
// 원하는 상태와 DB 를 비교해 차이만 만든다. 분류:
//   안전  역할 만들기(NOLOGIN NOINHERIT) · 주인 바꾸기(스키마·표·엔진 함수·적용 기록표 → owner) · 권한 주기 · 소속 주기
//   위험  권한 빼앗기(원하는 상태에 없는 권한·모르는 역할의 권한) · 소속 빼기 — 승인 기록 없이는 적용하지 않는다
// 소속은 SET ROLE 만 되고 권한은 물려받지 않게 준다(WITH INHERIT FALSE, SET TRUE — PostgreSQL 16 이상).
// 역할 지우기는 비교로 하지 않는다(역할은 DB 전체의 것이다). 스키마를 지우는 쪽이 함께 지운다.
// 변경 키는 역할의 안정 키로 만든다(grant:<표 키>:<역할 키>) — 회사마다 역할 이름이 달라도 같은 키라 승인 기록이 한 번이면 된다.
// 원하는 상태에 없는 역할은 @<역할 이름> 으로 적는다.
// 빼앗기는 권한마다 변경 하나다(revoke:<표 키>:<역할 키>:<권한>) — 한 권한의 승인이 같은 표·역할의 다른 권한까지 통과시키지 않는다.
import { diffFunctions, introspectFunctions, liveFunctionsFromModel } from "./access-functions.js";
import { APPEND_ONLY_FUNCTION } from "./append-only.js";
import { change } from "./diff-context.js";
import type { Db } from "./db.js";
import { ident, literal, LOG_TABLE, qualified } from "./markers.js";
import type { AccessModel, DesiredModel } from "./model.js";
import type { Change, LiveAccess, LiveSchema, LiveTable } from "./types.js";

type Push = (c: Change) => void;

const EMPTY: LiveAccess = {
  schemaOwner: null,
  applyLog: null,
  schemaGrants: {},
  roles: [],
  members: [],
  functions: {},
};

export function createRoleSql(name: string): string {
  // 여러 스키마를 같이 적용해도(같은 역할) 한 번만 생긴다.
  return `DO $app$ BEGIN CREATE ROLE ${ident(name)} NOLOGIN NOINHERIT; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $app$`;
}

const grantee = (name: string) => (name === "PUBLIC" ? "PUBLIC" : ident(name));

interface GrantScope {
  /** 변경 키의 대상 부분(표 키 또는 schema) */
  readonly key: string;
  readonly target: string;
  /** GRANT … ON 뒤 글자 */
  readonly on: string;
}

function compareGrants(
  push: Push,
  scope: GrantScope,
  want: ReadonlyMap<string, ReadonlySet<string>>,
  have: Readonly<Record<string, readonly string[]>>,
  skip: ReadonlySet<string>,
  ref: (name: string) => string,
): void {
  for (const [role, privs] of want) {
    const got = new Set(have[role] ?? []);
    const missing = [...privs].filter((p) => !got.has(p)).sort();
    if (missing.length === 0) continue;
    push(
      change(
        {
          key: `grant:${scope.key}:${ref(role)}`,
          kind: "grant",
          class: "safe",
          target: scope.target,
          summary: `Grant ${missing.join(", ")} -> ${role}`,
          steps: [{ sql: [`GRANT ${missing.join(", ")} ON ${scope.on} TO ${grantee(role)}`] }],
        },
        null,
      ),
    );
  }
  for (const role of Object.keys(have).sort()) {
    if (skip.has(role)) continue;
    const allowed = want.get(role) ?? new Set<string>();
    const extra = [...new Set(have[role])].filter((p) => !allowed.has(p)).sort();
    for (const p of extra)
      push(
        change(
          {
            key: `revoke:${scope.key}:${ref(role)}:${p}`,
            kind: "revoke",
            class: "danger",
            target: scope.target,
            summary: `Revoke ${p} <- ${role}`,
            steps: [{ sql: [`REVOKE ${p} ON ${scope.on} FROM ${grantee(role)}`] }],
          },
          null,
        ),
      );
  }
}

function setOwner(push: Push, key: string, target: string, sql: string, owner: string): void {
  push(
    change(
      {
        key: `set-owner:${key}`,
        kind: "set-owner",
        class: "safe",
        target,
        summary: `Set owner to ${owner}`,
        steps: [{ sql: [sql] }],
      },
      null,
    ),
  );
}

const APPLY_LOG_OWNER = "apply-log";
/** 적용 기록표 주인을 맞추는 변경의 키. */
export const APPLY_LOG_OWNER_KEY = `set-owner:${APPLY_LOG_OWNER}`;

/**
 * 적용 기록표는 첫 변경 때(역할이 생기기 전일 수 있다) 지금 접속의 것으로 만들어지므로 뒤이어 주인을 맞춘다.
 * 표가 아직 없어도 넣는다. 이 변경 앞에서 표가 만들어진다.
 * 이 접속이 바꿀 수 없으면 변경으로 내지 않는다(적용을 막을지는 applyLogBlocker 가 정한다).
 */
function diffApplyLogOwner(schema: string, la: LiveAccess, owner: string, push: Push): void {
  const log = la.applyLog;
  if (log && (log.owner === owner || !log.canChangeOwner)) return;
  const sql = `ALTER TABLE ${qualified(schema, LOG_TABLE)} OWNER TO ${ident(owner)}`;
  setOwner(push, APPLY_LOG_OWNER, LOG_TABLE, sql, owner);
}

/** 적용 기록표에 쓸 수 없어 바꿀 일이 있어도 적용하면 안 되는 까닭(없으면 null). */
export function applyLogBlocker(model: DesiredModel, live: LiveSchema): string | null {
  const a = model.access;
  const log = live.access?.applyLog;
  if (!a || !log || log.canChangeOwner) return null;
  const owner = a.roles.find((r) => r.key === a.owner)!.name;
  if (log.owner === owner) return null;
  return `Apply log table ${live.schema}.${LOG_TABLE} is owned by ${log.owner} and cannot be changed to ${owner} by this connection. Run apply once as superuser to fix`;
}

/** 원하는 역할·권한과 현재 상태를 비교한다(access 가 없으면 아무것도 하지 않는다). */
export function diffAccess(model: DesiredModel, live: LiveSchema, push: Push): void {
  const a = model.access;
  if (!a) return;
  const schema = live.schema;
  const la = live.access ?? EMPTY;
  const nameOf = new Map(a.roles.map((r) => [r.key, r.name]));
  const keyOf = new Map(a.roles.map((r) => [r.name, r.key]));
  const ref = (name: string) => keyOf.get(name) ?? `@${name}`;
  const owner = nameOf.get(a.owner)!;

  for (const r of a.roles) {
    if (la.roles.includes(r.name)) continue;
    push(
      change(
        {
          key: `create-role:${r.key}`,
          kind: "create-role",
          class: "safe",
          target: r.name,
          summary: "Create role (NOLOGIN — operator configures login and password separately)",
          steps: [{ sql: [createRoleSql(r.name)] }],
        },
        null,
      ),
    );
  }

  if (la.schemaOwner !== owner) {
    setOwner(
      push,
      "schema",
      schema,
      `ALTER SCHEMA ${ident(schema)} OWNER TO ${ident(owner)}`,
      owner,
    );
  }
  diffApplyLogOwner(schema, la, owner, push);
  const liveByKey = new Map<string, LiveTable>();
  for (const lt of live.tables) if (lt.key && !liveByKey.has(lt.key)) liveByKey.set(lt.key, lt);
  for (const t of model.tables) {
    if (liveByKey.get(t.key)?.owner === owner) continue;
    const sql = `ALTER TABLE ${qualified(schema, t.name)} OWNER TO ${ident(owner)}`;
    setOwner(push, `table:${t.key}`, t.name, sql, owner);
  }
  if (model.tables.some((t) => t.appendOnly) && la.functions[APPEND_ONLY_FUNCTION] !== owner) {
    const fn = `${qualified(schema, APPEND_ONLY_FUNCTION)}()`;
    setOwner(
      push,
      `function:${APPEND_ONLY_FUNCTION}`,
      APPEND_ONLY_FUNCTION,
      `ALTER FUNCTION ${fn} OWNER TO ${ident(owner)}`,
      owner,
    );
  }

  const skip = new Set([owner]);
  const usage = new Map(a.usage.map((k) => [nameOf.get(k)!, new Set(["USAGE"])]));
  compareGrants(
    push,
    { key: "schema", target: schema, on: `SCHEMA ${ident(schema)}` },
    usage,
    la.schemaGrants,
    skip,
    ref,
  );
  for (const t of model.tables) {
    const want = new Map<string, Set<string>>();
    for (const g of a.grants.filter((x) => x.table === t.key)) {
      const role = nameOf.get(g.role)!;
      const set = want.get(role) ?? new Set<string>();
      for (const p of g.privileges) set.add(p);
      want.set(role, set);
    }
    const lt = liveByKey.get(t.key);
    const tableSkip = new Set([...skip, ...(lt?.owner ? [lt.owner] : [])]);
    compareGrants(
      push,
      { key: t.key, target: t.name, on: `TABLE ${qualified(schema, t.name)}` },
      want,
      lt?.grants ?? {},
      tableSkip,
      ref,
    );
  }

  const wanted = new Set<string>();
  for (const m of a.members) {
    const role = nameOf.get(m.role)!;
    const member = nameOf.get(m.member)!;
    wanted.add(`${role}\u0000${member}`);
    const rows = la.members.filter((x) => x.role === role && x.member === member);
    if (m.admin) {
      // 관리만(지우기·소속 주기): ADMIN OPTION, SET·INHERIT 없음
      if (rows.some((x) => x.admin) && !rows.some((x) => x.inherit || x.set)) continue;
      push(
        change(
          {
            key: `grant-admin:${m.role}:${m.member}`,
            kind: "grant-membership",
            class: "safe",
            target: role,
            summary: `Grant ${member} ADMIN on ${role} (no SET, no INHERIT)`,
            steps: [
              {
                // 같은 적용에서 주인이 이 역할을 막 만들었으면 이미 ADMIN 을 갖는다(PostgreSQL 이 만든 쪽에 준다) —
                // 그때 다시 주면 「자기 grantor 에게 되돌려 줄 수 없음」 오류라, 돌 때 없을 때만 준다.
                sql: [
                  `DO $app$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_auth_members am JOIN pg_roles r ON r.oid = am.roleid JOIN pg_roles m ON m.oid = am.member WHERE r.rolname = ${literal(role)} AND m.rolname = ${literal(member)} AND am.admin_option) THEN GRANT ${ident(role)} TO ${ident(member)} WITH ADMIN OPTION, INHERIT FALSE, SET FALSE; END IF; END $app$`,
                ],
              },
            ],
          },
          null,
        ),
      );
      continue;
    }
    if (rows.some((x) => x.set) && !rows.some((x) => x.inherit)) continue;
    push(
      change(
        {
          key: `grant-membership:${m.role}:${m.member}`,
          kind: "grant-membership",
          class: "safe",
          target: role,
          summary: `Grant ${member} membership to switch to ${role} (NOINHERIT)`,
          steps: [
            { sql: [`GRANT ${ident(role)} TO ${ident(member)} WITH INHERIT FALSE, SET TRUE`] },
          ],
        },
        null,
      ),
    );
  }
  diffFunctions(schema, a, la, push);
  const managed = new Set(a.members.filter((m) => !m.admin).map((m) => nameOf.get(m.role)!));
  const seen = new Set<string>();
  for (const x of la.members) {
    const pair = `${x.role}\u0000${x.member}`;
    if (!managed.has(x.role) || wanted.has(pair) || seen.has(pair) || x.member === owner) continue;
    if (!x.set && !x.inherit) continue; // 역할을 만든 쪽이 받는 관리 소속(ADMIN 만)은 건드리지 않는다
    seen.add(pair);
    push(
      change(
        {
          key: `revoke-membership:${ref(x.role)}:${ref(x.member)}`,
          kind: "revoke-membership",
          class: "danger",
          target: x.role,
          summary: `Revoke membership ${x.member} <- ${x.role}`,
          steps: [{ sql: [`REVOKE ${ident(x.role)} FROM ${ident(x.member)}`] }],
        },
        null,
      ),
    );
  }
}

/** 역할·권한의 현재 상태를 DB 카탈로그에서 읽는다(읽기만 한다). */
export async function introspectAccess(
  db: Db,
  schema: string,
  access: AccessModel,
): Promise<LiveAccess> {
  const names = access.roles.map((r) => r.name);
  const fnNames = (access.functions ?? []).map((f) => f.name);
  const ns = await db.query<{ owner: string }>(
    `SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = $1`,
    [schema],
  );
  const logs = await db.query<{ owner: string; can_change: boolean }>(
    `SELECT pg_get_userbyid(c.relowner) AS owner, pg_has_role(c.relowner, 'USAGE') AS can_change
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind = 'r'`,
    [schema, LOG_TABLE],
  );
  const sg = await db.query<{ grantee: string; p: string }>(
    `SELECT coalesce(r.rolname, 'PUBLIC') AS grantee, a.privilege_type AS p
       FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
       LEFT JOIN pg_roles r ON r.oid = a.grantee
      WHERE n.nspname = $1 AND a.grantee <> n.nspowner`,
    [schema],
  );
  const roles = await db.query<{ name: string }>(
    `SELECT rolname AS name FROM pg_roles WHERE rolname = ANY($1::text[])`,
    [names],
  );
  const members = await db.query<{
    role: string;
    member: string;
    inherit: boolean;
    set: boolean;
    admin: boolean;
  }>(
    `SELECT r.rolname AS role, m.rolname AS member, am.inherit_option AS inherit, am.set_option AS set,
            am.admin_option AS admin
       FROM pg_auth_members am
       JOIN pg_roles r ON r.oid = am.roleid
       JOIN pg_roles m ON m.oid = am.member
      WHERE r.rolname = ANY($1::text[])`,
    [names],
  );
  const fns = await db.query<{ name: string; owner: string }>(
    `SELECT p.proname AS name, pg_get_userbyid(p.proowner) AS owner
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = $1 AND p.proname = ANY($2::text[])`,
    [schema, [APPEND_ONLY_FUNCTION, ...fnNames]],
  );
  const functionDefs = await introspectFunctions(db, schema, fnNames);
  return {
    schemaOwner: ns[0]?.owner ?? null,
    applyLog: logs[0] ? { owner: logs[0].owner, canChangeOwner: logs[0].can_change } : null,
    schemaGrants: groupGrants(sg),
    roles: roles.map((r) => r.name),
    members,
    functions: Object.fromEntries(fns.map((f) => [f.name, f.owner])),
    functionDefs,
  };
}

export function groupGrants(
  rows: ReadonlyArray<{ grantee: string; p: string }>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of rows) (out[r.grantee] ??= []).push(r.p);
  for (const k of Object.keys(out)) out[k] = [...new Set(out[k])].sort();
  return out;
}

/** 원하는 상태를 「이미 적용된」 역할·권한 상태로(오프라인 비교·시험) */
export function liveAccessFromModel(model: DesiredModel): LiveAccess | undefined {
  const a = model.access;
  if (!a) return undefined;
  const nameOf = new Map(a.roles.map((r) => [r.key, r.name]));
  const owner = nameOf.get(a.owner)!;
  return {
    schemaOwner: owner,
    applyLog: { owner, canChangeOwner: true },
    schemaGrants: Object.fromEntries(a.usage.map((k) => [nameOf.get(k)!, ["USAGE"]])),
    roles: a.roles.map((r) => r.name),
    members: a.members.map((m) => ({
      role: nameOf.get(m.role)!,
      member: nameOf.get(m.member)!,
      inherit: false,
      set: m.admin !== true,
      admin: m.admin === true,
    })),
    functions: Object.fromEntries(
      [
        ...(model.tables.some((t) => t.appendOnly) ? [APPEND_ONLY_FUNCTION] : []),
        ...(a.functions ?? []).map((f) => f.name),
      ].map((name): [string, string] => [name, owner]),
    ),
    functionDefs: liveFunctionsFromModel(a),
  };
}

/** 원하는 상태의 표 주인·권한(오프라인 비교·시험) */
export function liveTableAccess(
  model: DesiredModel,
  tableKey: string,
): Pick<LiveTable, "owner" | "grants"> {
  const a = model.access;
  if (!a) return {};
  const nameOf = new Map(a.roles.map((r) => [r.key, r.name]));
  const rows = a.grants
    .filter((g) => g.table === tableKey)
    .flatMap((g) => g.privileges.map((p) => ({ grantee: nameOf.get(g.role)!, p })));
  return { owner: nameOf.get(a.owner)!, grants: groupGrants(rows) };
}
