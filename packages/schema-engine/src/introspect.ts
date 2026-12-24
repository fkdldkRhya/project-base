// DB 카탈로그 읽기(스키마 하나). 읽기만 한다.
import { groupGrants, introspectAccess } from "./access.js";
import { APPEND_ONLY_TRIGGERS } from "./append-only.js";
import { introspectCollations } from "./collations.js";
import { normalizeType } from "./column-type.js";
import type { Db } from "./db.js";
import { LOG_TABLE, parseMarker, qualified } from "./markers.js";
import type { AccessModel } from "./model.js";
import type { LiveColumn, LiveIndex, LiveSchema, LiveTable } from "./types.js";

interface RelRow {
  oid: number;
  name: string;
  comment: string | null;
  owner: string;
}
interface ColRow {
  rel: number;
  name: string;
  type: string;
  not_null: boolean;
  def: string | null;
  identity: string;
  comment: string | null;
}
interface IdxRow {
  rel: number;
  name: string;
  is_unique: boolean;
  is_primary: boolean;
  expression: boolean;
  method: string;
  expression_text: string | null;
  predicate: string | null;
  include_count: number;
  custom_opclass: boolean;
  ref_columns: string[];
  columns: string[];
  comment: string | null;
}

/** access 를 주면 역할·권한 상태도 읽는다(원하는 상태에 역할·권한이 있을 때). collations: 읽을 정렬 규칙 이름 */
export async function introspectSchema(
  db: Db,
  schema: string,
  access?: AccessModel,
  collations: readonly string[] = [],
): Promise<LiveSchema> {
  const liveAccess = access ? { access: await introspectAccess(db, schema, access) } : {};
  const ns = await db.query(`SELECT 1 FROM pg_namespace WHERE nspname = $1`, [schema]);
  if (ns.length === 0) return { schema, exists: false, tables: [], ...liveAccess };
  const liveCollations = collations.length
    ? { collations: await introspectCollations(db, schema, collations) }
    : {};
  const rels = await db.query<RelRow>(
    `SELECT c.oid::int AS oid, c.relname AS name, obj_description(c.oid, 'pg_class') AS comment,
            pg_get_userbyid(c.relowner) AS owner
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND c.relname <> $2
      ORDER BY c.relname`,
    [schema, LOG_TABLE],
  );
  const oids = rels.map((r) => r.oid);
  const cols = await db.query<ColRow>(
    `SELECT a.attrelid::int AS rel, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
            a.attnotnull AS not_null, pg_get_expr(d.adbin, d.adrelid) AS def, a.attidentity AS identity,
            col_description(a.attrelid, a.attnum) AS comment
       FROM pg_attribute a
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = ANY($1::oid[]) AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attrelid, a.attnum`,
    [oids],
  );
  const idx = await db.query<IdxRow>(
    `SELECT i.indrelid::int AS rel, ic.relname AS name, i.indisunique AS is_unique,
            i.indisprimary AS is_primary, (i.indexprs IS NOT NULL) AS expression,
            am.amname AS method, pg_get_expr(i.indexprs, i.indrelid) AS expression_text,
            pg_get_expr(i.indpred, i.indrelid) AS predicate,
            (i.indnatts - i.indnkeyatts)::int AS include_count,
            EXISTS (SELECT 1 FROM unnest(i.indclass::oid[]) x(opc)
                      JOIN pg_opclass oc ON oc.oid = x.opc WHERE NOT oc.opcdefault) AS custom_opclass,
            ARRAY(SELECT a.attname FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(attnum, ord)
                    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
                   WHERE k.ord <= i.indnkeyatts
                   ORDER BY k.ord)::text[] AS columns,
            ARRAY(SELECT DISTINCT a.attname FROM pg_attribute a
                   WHERE a.attrelid = i.indrelid AND a.attnum > 0 AND (
                     a.attnum = ANY(i.indkey::int2[]) OR EXISTS (
                       SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_class'::regclass AND d.objid = i.indexrelid
                          AND d.refclassid = 'pg_class'::regclass AND d.refobjid = i.indrelid
                          AND d.refobjsubid = a.attnum)))::text[] AS ref_columns,
            obj_description(i.indexrelid, 'pg_class') AS comment
       FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid
       JOIN pg_am am ON am.oid = ic.relam
      WHERE i.indrelid = ANY($1::oid[])
      ORDER BY ic.relname`,
    [oids],
  );
  const trg = await db.query<{ rel: number; name: string }>(
    `SELECT tgrelid::int AS rel, tgname AS name FROM pg_trigger
      WHERE tgrelid = ANY($1::oid[]) AND NOT tgisinternal AND tgenabled IN ('O', 'A') AND tgname = ANY($2::text[])`,
    [oids, [...APPEND_ONLY_TRIGGERS]],
  );
  const acl = await db.query<{ rel: number; grantee: string; p: string }>(
    `SELECT c.oid::int AS rel, coalesce(r.rolname, 'PUBLIC') AS grantee, a.privilege_type AS p
       FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
       LEFT JOIN pg_roles r ON r.oid = a.grantee
      WHERE c.oid = ANY($1::oid[]) AND a.grantee <> c.relowner`,
    [oids],
  );
  const tables: LiveTable[] = [];
  for (const r of rels) {
    const marker = parseMarker(r.comment);
    const columns: LiveColumn[] = cols
      .filter((c) => c.rel === r.oid)
      .map((c) => {
        const m = parseMarker(c.comment);
        return {
          name: c.name,
          type: safeNormalize(c.type),
          notNull: c.not_null,
          default: c.def,
          identity: c.identity !== "",
          key: m?.key ?? null,
          stage: m?.stage ?? null,
        };
      });
    const mine = idx.filter((i) => i.rel === r.oid);
    const indexes: LiveIndex[] = mine
      .filter((i) => !i.is_primary)
      .map((i) => ({
        name: i.name,
        columns: i.columns,
        unique: i.is_unique,
        expression: i.expression,
        method: i.method,
        expressionText: i.expression_text,
        predicate: i.predicate,
        includeCount: i.include_count,
        customOpclass: i.custom_opclass,
        refColumns: i.ref_columns,
        key: parseMarker(i.comment)?.key ?? null,
      }));
    const pk = mine.find((i) => i.is_primary)?.columns ?? [];
    const rowCount = marker ? await countRows(db, schema, r.name) : null;
    tables.push({
      name: r.name,
      key: marker?.key ?? null,
      columns,
      indexes,
      primaryKey: pk,
      appendOnly: APPEND_ONLY_TRIGGERS.every((n) =>
        trg.some((x) => x.rel === r.oid && x.name === n),
      ),
      rowCount,
      owner: r.owner,
      grants: groupGrants(acl.filter((x) => x.rel === r.oid)),
    });
  }
  return { schema, exists: true, tables, ...liveCollations, ...liveAccess };
}

/** 엔진이 모르는 형식(손으로 만든 칸 등)은 원래 글자를 둔다. 비교 때 다르면 위험 변경이 된다. */
function safeNormalize(type: string): string {
  try {
    return normalizeType(type);
  } catch {
    return type;
  }
}

async function countRows(db: Db, schema: string, table: string): Promise<number> {
  const r = await db.query<{ n: string }>(
    `SELECT count(*)::bigint AS n FROM ${qualified(schema, table)}`,
  );
  return Number(r[0]?.n ?? 0);
}
