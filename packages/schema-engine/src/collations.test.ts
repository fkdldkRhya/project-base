// 정렬 규칙(COLLATION)도 원하는 상태다: 없으면 만들기(안전), 모양이 다르면 엔진이 바꾸지 않는다(손으로), 주인 맞추기.
import { describe, expect, it } from "vitest";
import { diffSchema } from "./diff.js";
import { liveFromModel } from "./live.js";
import { ModelError, validateModel, type DesiredModel } from "./model.js";

const table = {
  key: "items",
  name: "items",
  columns: [{ key: "name", name: "name", type: "text" }],
};
const ko = { key: "korean", name: "app_ko", provider: "icu", locale: "ko-u-kn" } as const;
const withKo: DesiredModel = { tables: [table], collations: [ko] };

describe("정렬 규칙 모델 검사", () => {
  it("이름·로캘 꼴과 키·이름 중복을 막는다", () => {
    expect(() => validateModel(withKo)).not.toThrow();
    for (const bad of [
      { ...ko, name: "Bad-Name" },
      { ...ko, locale: "ko'; DROP" },
      { ...ko, locale: "" },
    ]) {
      expect(() => validateModel({ tables: [table], collations: [bad] })).toThrow(ModelError);
    }
    expect(() => validateModel({ tables: [table], collations: [ko, ko] })).toThrow(ModelError);
  });
});

describe("정렬 규칙 비교", () => {
  it("없으면 만들기(안전) — 스키마를 만든 뒤, 표보다 먼저", () => {
    const changes = diffSchema(withKo, { schema: "s1", exists: false, tables: [] });
    expect(changes.map((c) => c.kind)).toEqual([
      "create-schema",
      "create-collation",
      "create-table",
    ]);
    const c = changes[1]!;
    expect(c).toMatchObject({ key: "create-collation:korean", class: "safe", applicable: true });
    expect(c.steps[0]!.sql[0]).toBe(
      `CREATE COLLATION "s1"."app_ko" (provider = icu, locale = 'ko-u-kn')`,
    );
  });

  it("이미 같은 모양이면 바꿀 것이 없다(오프라인 비교 포함)", () => {
    expect(diffSchema(withKo, liveFromModel(withKo, "s1", 0))).toEqual([]);
  });

  it("로캘이 다르면 엔진이 자동으로 바꾸지 않는다(쓰는 곳이 있을 수 있다)", () => {
    const live = liveFromModel({ tables: [table], collations: [{ ...ko, locale: "ko" }] }, "s1", 0);
    const changes = diffSchema(withKo, live);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ kind: "unsupported", applicable: false });
  });

  it("정렬 규칙을 모델에서 빼도 지우지 않는다(질의가 쓰고 있을 수 있다)", () => {
    expect(diffSchema({ tables: [table] }, liveFromModel(withKo, "s1", 0))).toEqual([]);
  });
});

describe("정렬 규칙 주인", () => {
  const access = {
    owner: "owner",
    roles: [{ key: "owner", name: "app_owner" }],
    members: [],
    usage: [],
    grants: [],
  };
  const owned: DesiredModel = { ...withKo, access };

  it("만들 때 주인을 정하고, 주인이 다르면 맞춘다(안전)", () => {
    const created = diffSchema(owned, { schema: "s1", exists: true, tables: [] }).find(
      (c) => c.kind === "create-collation",
    );
    expect(created?.steps[0]!.sql).toContain(`ALTER COLLATION "s1"."app_ko" OWNER TO "app_owner"`);

    const live = liveFromModel(owned, "s1", 0);
    expect(diffSchema(owned, live).filter((c) => c.target === "app_ko")).toEqual([]);
    const other = {
      ...live,
      collations: live.collations!.map((c) => ({ ...c, owner: "postgres" })),
    };
    const fix = diffSchema(owned, other).filter((c) => c.target === "app_ko");
    expect(fix).toMatchObject([{ key: "set-owner:collation:korean", class: "safe" }]);
  });
});
