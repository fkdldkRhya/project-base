// 차이 계산이 같이 쓰는 문맥과 변경 순서.
import type { TableDef } from "./model.js";
import type { Change, ChangeKind, LiveTable } from "./types.js";

/** 적용 순서. 이름 바꾸기 먼저, 추가, 형식·제약, 색인, 삭제는 맨 뒤. */
export const RANK: Record<ChangeKind, number> = {
  "create-schema": 0,
  "rename-table": 1,
  "rename-column": 2,
  "rename-index": 3,
  "drop-index": 4,
  "create-table": 5,
  "add-column": 6,
  "change-type": 8,
  "drop-default": 9,
  "set-default": 9,
  "drop-not-null": 9,
  "set-not-null": 10,
  "recreate-index": 11,
  "add-index": 11,
  "add-append-only": 11,
  "create-role": 0,
  "set-owner": 11.5,
  "create-function": 11.55,
  // 스키마 바로 뒤(표·질의보다 먼저)
  "create-collation": 0.5,
  grant: 11.6,
  "grant-membership": 11.6,
  revoke: 12,
  "revoke-membership": 12,
  "drop-append-only": 12,
  "drop-column": 12,
  "drop-table": 13,
  unsupported: 14,
};

/** 2단계 이름 바꾸기는 단순 이름 바꾸기 뒤, 칸 추가 뒤에 둔다. */
export const PHASED_RANK = 7;

export interface TableCtx {
  readonly schema: string;
  readonly t: TableDef;
  readonly lt: LiveTable;
  /** 행 수(모르면 null). */
  readonly rows: number | null;
  /** 행이 있거나 모르면 true(보수적). */
  readonly hasRows: boolean;
  readonly bigIndexRows: number;
  readonly push: (change: Change, rank?: number) => void;
}

export function change(
  c: Omit<Change, "applicable" | "impact"> & Partial<Pick<Change, "applicable" | "impact">>,
  rows: number | null,
): Change {
  return { applicable: true, impact: { rows }, ...c };
}

export function countSql(qualifiedTable: string, where?: string): string {
  return `SELECT count(*)::bigint AS n FROM ${qualifiedTable}${where ? ` WHERE ${where}` : ""}`;
}
