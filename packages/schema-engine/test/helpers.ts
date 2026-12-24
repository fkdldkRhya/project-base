// 통합 시험 도우미: 시험마다 새 스키마 이름, 카탈로그 스냅샷, 공용 모델.
import { randomBytes } from "node:crypto";
import { inject } from "vitest";
import { connectDb, type Db } from "../src/db.js";
import type { DesiredModel, TableDef } from "../src/model.js";

export function pgUri(): string {
  return inject("pgUri");
}

export async function openDb(): Promise<Db> {
  return connectDb(pgUri());
}

export function freshSchema(prefix = "t"): string {
  return `${prefix}_${randomBytes(4).toString("hex")}`;
}

/** 스키마의 구조(칸·색인·주석)와 엔진 기록표 존재 여부를 문자열로 찍는다. 비교용. */
export async function catalogSnapshot(db: Db, schema: string): Promise<string> {
  const cols = await db.query(
    `SELECT c.relname AS t, a.attname AS c, format_type(a.atttypid, a.atttypmod) AS ty,
            a.attnotnull AS nn, pg_get_expr(d.adbin, d.adrelid) AS df,
            col_description(c.oid, a.attnum) AS cm
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      WHERE n.nspname = $1 AND c.relkind = 'r' ORDER BY 1, 2`,
    [schema],
  );
  const rels = await db.query(
    `SELECT c.relname AS r, c.relkind AS k, obj_description(c.oid, 'pg_class') AS cm
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'i') ORDER BY 1`,
    [schema],
  );
  const idx = await db.query(
    `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 ORDER BY 1`,
    [schema],
  );
  const ns = await db.query(`SELECT 1 FROM pg_namespace WHERE nspname = $1`, [schema]);
  return JSON.stringify({ exists: ns.length > 0, cols, rels, idx });
}

export const ordersTable: TableDef = {
  key: "orders",
  name: "orders",
  primaryKey: ["id"],
  columns: [
    { key: "id", name: "id", type: "integer", notNull: true },
    { key: "memo", name: "memo", type: "varchar(100)" },
    { key: "qty", name: "qty", type: "integer" },
  ],
  indexes: [{ key: "by_memo", name: "orders_memo_idx", columns: ["memo"] }],
};

export const baseModel: DesiredModel = { tables: [ordersTable] };

export function patchOrders(patch: Partial<TableDef>): DesiredModel {
  return { tables: [{ ...ordersTable, ...patch }] };
}

export function q(schema: string, table: string): string {
  return `"${schema}"."${table}"`;
}
