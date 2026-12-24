import { describe, expect, it } from "vitest";
import {
  ModelError,
  validateModel,
  type DesiredModel,
  type IndexCondition,
  type TableDef,
} from "./model.js";

const withDefault = (expr: string): DesiredModel => ({
  tables: [
    {
      key: "t1",
      name: "orders",
      columns: [{ key: "c1", name: "memo", type: "text", default: expr }],
    },
  ],
});

describe("validateModel 기본값 식", () => {
  it("평범한 기본값 식은 통과한다", () => {
    expect(() => validateModel(withDefault("'대기'"))).not.toThrow();
    expect(() => validateModel(withDefault("now()"))).not.toThrow();
  });

  it("문장 끝·주석 표시가 든 기본값 식은 거부한다(여러 문장 끼워 넣기 방지)", () => {
    for (const expr of ["0; DROP TABLE orders", "0 -- x", "0 /* x */"]) {
      expect(() => validateModel(withDefault(expr))).toThrow(ModelError);
    }
  });
});

describe("validateModel 색인 꼴(접근 방식·식)", () => {
  const table = (indexes: TableDef["indexes"]): DesiredModel => ({
    tables: [
      {
        key: "t1",
        name: "cards",
        columns: [
          { key: "id", name: "id", type: "uuid" },
          { key: "snap", name: "snapshot", type: "jsonb" },
          { key: "memo", name: "memo", type: "text" },
        ],
        indexes,
      },
    ],
  });
  const lines = { kind: "jsonb-field", column: "snap", field: "lineIds" } as const;

  it("jsonb 칸 키 하나의 gin 식 색인·jsonb 칸 gin 색인은 통과한다", () => {
    expect(() =>
      validateModel(
        table([
          { key: "lines", name: "cards_lines_gin", columns: [], method: "gin", expression: lines },
        ]),
      ),
    ).not.toThrow();
    expect(() =>
      validateModel(
        table([{ key: "snap", name: "cards_snap_gin", columns: ["snap"], method: "gin" }]),
      ),
    ).not.toThrow();
  });

  it("틀린 꼴은 거부한다", () => {
    const bad: NonNullable<TableDef["indexes"]>[number][] = [
      // 식 키에 SQL 글자
      {
        key: "a",
        name: "a_ix",
        columns: [],
        method: "gin",
        expression: { ...lines, field: "x'); DROP" },
      },
      // jsonb 가 아닌 칸의 식
      { key: "b", name: "b_ix", columns: [], expression: { ...lines, column: "memo" } },
      // 없는 칸 키
      { key: "c", name: "c_ix", columns: [], expression: { ...lines, column: "nope" } },
      // 식과 칸 목록을 같이
      { key: "d", name: "d_ix", columns: ["memo"], expression: lines },
      // gin 유일 색인
      { key: "e", name: "e_ix", columns: [], method: "gin", unique: true, expression: lines },
      // jsonb 아닌 칸의 gin
      { key: "f", name: "f_ix", columns: ["memo"], method: "gin" },
      // 모르는 접근 방식
      { key: "g", name: "g_ix", columns: ["memo"], method: "hash" as "gin" },
      // 모르는 식 꼴
      {
        key: "h",
        name: "h_ix",
        columns: [],
        expression: { ...lines, kind: "sql" as "jsonb-field" },
      },
    ];
    for (const i of bad) expect(() => validateModel(table([i])), i.key).toThrow(ModelError);
  });
});

describe("부분 색인 조건", () => {
  const model = (where: IndexCondition[]): DesiredModel => ({
    tables: [
      {
        key: "tokens",
        name: "tokens",
        columns: [
          { key: "card", name: "card_id", type: "uuid" },
          { key: "kind", name: "kind", type: "varchar(20)" },
          { key: "active", name: "active", type: "boolean" },
        ],
        indexes: [{ key: "uq", name: "tokens_uq", columns: ["card"], unique: true, where }],
      },
    ],
  });

  it("NULL 검사와 구분 값·참거짓 같음을 받는다", () => {
    expect(() =>
      validateModel(
        model([
          { kind: "is-not-null", column: "card" },
          { kind: "equals", column: "kind", value: "work-order" },
          { kind: "equals", column: "active", value: true },
        ]),
      ),
    ).not.toThrow();
  });

  it.each<[string, IndexCondition[]]>([
    ["빈 목록", []],
    ["없는 칸", [{ kind: "is-null", column: "nope" }]],
    ["SQL 글자", [{ kind: "equals", column: "kind", value: "a' OR true" }]],
    ["글자 칸에 참거짓", [{ kind: "equals", column: "kind", value: true }]],
    ["참거짓 칸에 글자", [{ kind: "equals", column: "active", value: "true" }]],
    [
      "같은 칸 두 번",
      [
        { kind: "is-not-null", column: "kind" },
        { kind: "equals", column: "kind", value: "a" },
      ],
    ],
    ["모르는 꼴", [{ kind: "sql" as "is-null", column: "card" }]],
  ])("거절: %s", (_name, where) => {
    expect(() => validateModel(model(where))).toThrow(ModelError);
  });
});
