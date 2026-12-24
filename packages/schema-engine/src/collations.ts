// 정렬 규칙(DesiredModel.collations, model.ts 설명). 없으면 만들기(안전) · 주인 맞추기(안전).
// 모양(제공자·로캘·결정적)이 다르면 엔진이 할 수 없는 변경으로 알린다 — 지우고 다시 만들면 그 사이 질의가 깨지고,
// 칸·색인에 걸려 있으면 지울 수도 없다. 모델에서 빠진 정렬 규칙은 보지 않는다(지우지 않는다).
import { change } from "./diff-context.js";
import type { Db } from "./db.js";
import { ident, literal, qualified } from "./markers.js";
import type { CollationDef, DesiredModel } from "./model.js";
import type { Change, LiveCollation, LiveSchema } from "./types.js";

export function createCollationSql(
  schema: string,
  c: CollationDef,
  owner: string | null,
): string[] {
  const name = qualified(schema, c.name);
  return [
    `CREATE COLLATION ${name} (provider = ${c.provider}, locale = ${literal(c.locale)})`,
    ...(owner ? [`ALTER COLLATION ${name} OWNER TO ${ident(owner)}`] : []),
  ];
}

function ownerName(model: DesiredModel): string | null {
  const a = model.access;
  return a ? (a.roles.find((r) => r.key === a.owner)?.name ?? null) : null;
}

const sameShape = (c: CollationDef, h: LiveCollation) =>
  h.provider === "i" && h.locale === c.locale && h.deterministic;

export function diffCollations(
  model: DesiredModel,
  live: LiveSchema,
  push: (c: Change) => void,
): void {
  const want = model.collations ?? [];
  if (want.length === 0) return;
  const schema = live.schema;
  const owner = ownerName(model);
  const have = new Map((live.collations ?? []).map((c) => [c.name, c]));
  for (const c of want) {
    const h = have.get(c.name);
    if (!h) {
      push(
        change(
          {
            key: `create-collation:${c.key}`,
            kind: "create-collation",
            class: "safe",
            target: c.name,
            summary: `Create collation (${c.provider} ${c.locale})`,
            steps: [{ sql: createCollationSql(schema, c, owner) }],
          },
          null,
        ),
      );
    } else if (!sameShape(c, h)) {
      push(
        change(
          {
            key: `unsupported:collation:${c.key}`,
            kind: "unsupported",
            class: "danger",
            target: c.name,
            summary: `Collation mismatch (current ${h.provider} ${h.locale ?? "-"}, desired ${c.provider} ${c.locale}) — manual change required`,
            steps: [],
            applicable: false,
          },
          null,
        ),
      );
    } else if (owner && h.owner !== undefined && h.owner !== owner) {
      push(
        change(
          {
            key: `set-owner:collation:${c.key}`,
            kind: "set-owner",
            class: "safe",
            target: c.name,
            summary: `Set owner to ${owner}`,
            steps: [
              { sql: [`ALTER COLLATION ${qualified(schema, c.name)} OWNER TO ${ident(owner)}`] },
            ],
          },
          null,
        ),
      );
    }
  }
}

/** 원하는 이름의 정렬 규칙만 읽는다. 로캘 칸 이름이 판마다 달라(17: colllocale, 15·16: colliculocale) JSON 으로 꺼낸다 */
export async function introspectCollations(
  db: Db,
  schema: string,
  names: readonly string[],
): Promise<LiveCollation[]> {
  if (names.length === 0) return [];
  const rows = await db.query<{
    name: string;
    provider: string;
    locale: string | null;
    deterministic: boolean;
    owner: string;
  }>(
    `SELECT c.collname AS name, c.collprovider::text AS provider,
            coalesce(to_jsonb(c) ->> 'colllocale', to_jsonb(c) ->> 'colliculocale') AS locale,
            c.collisdeterministic AS deterministic, pg_get_userbyid(c.collowner) AS owner
       FROM pg_collation c JOIN pg_namespace n ON n.oid = c.collnamespace
      WHERE n.nspname = $1 AND c.collname = ANY($2::text[])`,
    [schema, [...names]],
  );
  return rows.map((r) => ({ ...r }));
}

/** 원하는 상태를 「이미 적용된」 정렬 규칙으로(오프라인 비교) */
export function liveCollationsFromModel(model: DesiredModel): LiveCollation[] {
  const owner = ownerName(model);
  return (model.collations ?? []).map((c) => ({
    name: c.name,
    provider: "i",
    locale: c.locale,
    deterministic: true,
    ...(owner ? { owner } : {}),
  }));
}
