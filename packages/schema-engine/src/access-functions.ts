// 엔진이 관리하는 함수(AccessModel.functions). 좁은 길이 필요할 때 쓴다 — 예: 한 스키마의 역할이 다른 스키마의 표 권한 없이
// 정해 둔 값 한 칸만 읽게.
// 모양은 늘 같다: 인자 없음 · plpgsql · STABLE · SECURITY DEFINER(주인 권한으로 돈다) · search_path = pg_catalog 고정.
// PUBLIC 의 EXECUTE 는 늘 빼고, execute 역할에만 준다. 만들기·바꾸기는 안전(한 단계 안에서 주인·권한까지 맞춘다),
// 원하는 상태에 없는 역할의 EXECUTE 는 위험(빼앗기).
import { change } from "./diff-context.js";
import type { Db } from "./db.js";
import { ident, qualified } from "./markers.js";
import type { AccessModel, FunctionDef } from "./model.js";
import type { Change, LiveAccess } from "./types.js";

const CONFIG = ["search_path=pg_catalog"];

export function createFunctionSql(
  schema: string,
  f: FunctionDef,
  owner: string,
  execute: readonly string[],
): string[] {
  const fn = `${qualified(schema, f.name)}()`;
  return [
    `CREATE OR REPLACE FUNCTION ${fn} RETURNS ${f.returns} LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $app$${f.body}$app$`,
    `ALTER FUNCTION ${fn} OWNER TO ${ident(owner)}`,
    `REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC`,
    ...execute.map((r) => `GRANT EXECUTE ON FUNCTION ${fn} TO ${ident(r)}`),
  ];
}

/** 관리 함수 비교 */
export function diffFunctions(
  schema: string,
  a: AccessModel,
  la: LiveAccess,
  push: (c: Change) => void,
): void {
  const nameOf = new Map(a.roles.map((r) => [r.key, r.name]));
  const keyOf = new Map(a.roles.map((r) => [r.name, r.key]));
  const owner = nameOf.get(a.owner)!;
  for (const f of a.functions ?? []) {
    const want = f.execute.map((k) => nameOf.get(k)!).sort();
    const have = la.functionDefs?.[f.name];
    const shapeOk =
      have !== undefined &&
      have.body === f.body &&
      have.securityDefiner &&
      JSON.stringify(have.config) === JSON.stringify(CONFIG) &&
      la.functions[f.name] === owner;
    const missing = want.filter((r) => !have?.execute.includes(r));
    if (!shapeOk || missing.length > 0) {
      push(
        change(
          {
            key: `create-function:${f.key}`,
            kind: "create-function",
            class: "safe",
            target: f.name,
            summary: "Create or update managed function (SECURITY DEFINER, no PUBLIC execute)",
            steps: [{ sql: createFunctionSql(schema, f, owner, want) }],
          },
          null,
        ),
      );
    }
    const extra = (have?.execute ?? []).filter((r) => !want.includes(r) && r !== owner);
    for (const r of extra) {
      push(
        change(
          {
            key: `revoke:function:${f.key}:${keyOf.get(r) ?? `@${r}`}`,
            kind: "revoke",
            class: "danger",
            target: f.name,
            summary: `Revoke function EXECUTE <- ${r}`,
            steps: [
              {
                sql: [
                  `REVOKE EXECUTE ON FUNCTION ${qualified(schema, f.name)}() FROM ${r === "PUBLIC" ? "PUBLIC" : ident(r)}`,
                ],
              },
            ],
          },
          null,
        ),
      );
    }
  }
}

/** 관리 함수의 현재 모양을 읽는다(없으면 빠진다). PUBLIC 기본 실행 권한(ACL 없음)도 PUBLIC 으로 본다 */
export async function introspectFunctions(
  db: Db,
  schema: string,
  names: readonly string[],
): Promise<NonNullable<LiveAccess["functionDefs"]>> {
  if (names.length === 0) return {};
  const rows = await db.query<{
    name: string;
    body: string;
    secdef: boolean;
    config: string[] | null;
    execute: string[];
  }>(
    `SELECT p.proname AS name, p.prosrc AS body, p.prosecdef AS secdef, p.proconfig AS config,
            ARRAY(SELECT coalesce(r.rolname, 'PUBLIC')
                    FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                    LEFT JOIN pg_roles r ON r.oid = a.grantee
                   WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner
                   ORDER BY 1)::text[] AS execute
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = $1 AND p.proname = ANY($2::text[]) AND p.pronargs = 0`,
    [schema, [...names]],
  );
  return Object.fromEntries(
    rows.map((r) => [
      r.name,
      { body: r.body, securityDefiner: r.secdef, config: r.config ?? [], execute: r.execute },
    ]),
  );
}

/** 원하는 상태를 「이미 적용된」 함수 모양으로(오프라인 비교) */
export function liveFunctionsFromModel(a: AccessModel): NonNullable<LiveAccess["functionDefs"]> {
  const nameOf = new Map(a.roles.map((r) => [r.key, r.name]));
  return Object.fromEntries(
    (a.functions ?? []).map((f) => [
      f.name,
      {
        body: f.body,
        securityDefiner: true,
        config: CONFIG,
        execute: f.execute.map((k) => nameOf.get(k)!).sort(),
      },
    ]),
  );
}
