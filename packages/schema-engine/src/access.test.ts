// 역할·권한 비교(오프라인): 적용된 상태와 같으면 바꿀 것이 없고, 권한을 줄이면 위험, 늘리면 안전. 모델 검사.
import { describe, expect, it } from "vitest";
import { applyLogBlocker } from "./access.js";
import { diffSchema } from "./diff.js";
import { liveFromModel } from "./live.js";
import { validateModel, type AccessModel, type DesiredModel } from "./model.js";
import type { LiveAccess, LiveSchema } from "./types.js";

const access = (privileges: AccessModel["grants"][number]["privileges"]): AccessModel => ({
  owner: "owner",
  roles: [
    { key: "owner", name: "o_role" },
    { key: "app", name: "a_role" },
    { key: "scope", name: "s_role" },
  ],
  members: [{ role: "scope", member: "app" }],
  usage: ["scope"],
  grants: [{ table: "items", role: "scope", privileges }],
});

const model = (privileges: AccessModel["grants"][number]["privileges"]): DesiredModel => ({
  tables: [
    {
      key: "items",
      name: "items",
      primaryKey: ["id"],
      columns: [{ key: "id", name: "id", type: "uuid", notNull: true }],
    },
  ],
  access: access(privileges),
});

describe("역할·권한 비교", () => {
  it("적용된 상태와 같으면 바꿀 것이 없다", () => {
    const m = model(["SELECT", "INSERT"]);
    expect(diffSchema(m, liveFromModel(m, "t1"))).toEqual([]);
  });

  it("권한을 늘리면 안전, 줄이면 위험(변경 키는 역할 안정 키)", () => {
    const live = liveFromModel(model(["SELECT", "INSERT"]), "t1");
    const more = diffSchema(model(["SELECT", "INSERT", "UPDATE"]), live);
    expect(more.map((c) => [c.key, c.class, c.steps[0]!.sql[0]])).toEqual([
      ["grant:items:scope", "safe", 'GRANT UPDATE ON TABLE "t1"."items" TO "s_role"'],
    ]);
    const less = diffSchema(model(["SELECT"]), live);
    expect(less.map((c) => [c.key, c.class])).toEqual([["revoke:items:scope:INSERT", "danger"]]);
  });

  it("access 가 없는 모델은 역할·권한을 보지 않는다", () => {
    const m = model(["SELECT"]);
    expect(diffSchema({ tables: m.tables }, liveFromModel(m, "t1"))).toEqual([]);
  });

  describe("적용 기록표 주인", () => {
    const m = model(["SELECT"]);
    const withLog = (applyLog: LiveAccess["applyLog"]): LiveSchema => {
      const live = liveFromModel(m, "t1");
      return { ...live, access: { ...live.access!, applyLog } };
    };
    const SET_OWNER = 'ALTER TABLE "t1"."_app_schema_log" OWNER TO "o_role"';

    it("표가 아직 없으면(첫 적용) 주인 맞추기를 넣는다 — 표는 첫 변경 때 만들어진다", () => {
      expect(diffSchema(m, withLog(null)).map((c) => [c.key, c.class, c.steps[0]!.sql[0]])).toEqual(
        [["set-owner:apply-log", "safe", SET_OWNER]],
      );
    });

    it("주인이 다르고 이 접속이 바꿀 수 있으면 안전 변경이다", () => {
      const live = withLog({ owner: "postgres", canChangeOwner: true });
      expect(diffSchema(m, live).map((c) => [c.key, c.class])).toEqual([
        ["set-owner:apply-log", "safe"],
      ]);
      expect(applyLogBlocker(m, live)).toBeNull();
    });

    it("주인이 다른데 이 접속이 바꿀 수 없으면 변경 대신 막는 까닭을 낸다", () => {
      const live = withLog({ owner: "postgres", canChangeOwner: false });
      expect(diffSchema(m, live)).toEqual([]);
      expect(applyLogBlocker(m, live)).toMatch(/_app_schema_log[\s\S]*postgres[\s\S]*superuser/);
    });

    it("주인이 맞으면 바꾸지도 막지도 않는다", () => {
      const live = withLog({ owner: "o_role", canChangeOwner: true });
      expect(diffSchema(m, live)).toEqual([]);
      expect(applyLogBlocker(m, live)).toBeNull();
    });
  });

  it("모르는 역할 키·표 키·권한은 모델 오류", () => {
    const bad: DesiredModel = {
      ...model(["SELECT"]),
      access: {
        ...access(["SELECT"]),
        usage: ["nobody"],
        grants: [{ table: "ghost", role: "scope", privileges: ["TRUNCATE" as never] }],
      },
    };
    expect(() => validateModel(bad)).toThrow(/nobody[\s\S]*ghost[\s\S]*TRUNCATE/);
  });
});
