// 금지 패턴 검사기(guard/patterns.js) 시험.
// 견본 비밀값·금지 패턴은 이 파일 자체가 걸리지 않도록 조각을 이어 만든다.
import { describe, expect, it } from "vitest";
import { isEnvFile, scanText } from "../guard/patterns.js";

const j = (...parts) => parts.join("");
const rules = (p, text, config = { forbidNameJoin: true }) =>
  scanText(p, text, config).map((f) => f.rule);

describe("ORM 자동 동기화", () => {
  it("synchronize 를 켜면 걸린다", () => {
    expect(rules("apps/api/src/orm.ts", j("  synchro", "nize: true,"))).toEqual(["orm-auto-sync"]);
    expect(rules("apps/api/src/orm.ts", j("synchro", "nize: false"))).toEqual([]);
  });
  it("스키마 생성기는 schema-engine 밖에서 걸린다", () => {
    const code = j("await orm.get", "SchemaGenerator().update", "Schema();");
    expect(rules("apps/api/src/boot.ts", code)).toContain("orm-auto-sync");
    expect(rules("packages/schema-engine/src/diff.ts", code)).toEqual([]);
  });
  it("ORM 동기화 명령을 넣은 스크립트가 걸린다", () => {
    for (const cmd of [
      j("mikro-orm schema", ":update --run"),
      j("prisma db", " push"),
      j("drizzle-kit", " push"),
    ])
      expect(rules("apps/api/package.json", `{"scripts":{"x":"${cmd}"}}`)).toEqual([
        "orm-auto-sync",
      ]);
  });
  it("코드 밖(문서)은 ORM 규칙을 걸지 않는다", () => {
    expect(rules("docs/notes.md", j("synchro", "nize: true"))).toEqual([]);
  });
});

describe("이름 글자 조인", () => {
  const sql = j("select * from a join b ON a.cust", "_name = b.cust_name");
  it("SQL·쿼리 빌더·코드의 이름 매칭이 걸린다", () => {
    expect(rules("packages/db/src/q.ts", sql)).toEqual(["name-join"]);
    expect(
      rules("apps/api/src/q.ts", j('db.selectFrom("a").innerJoin("b", "a.', 'name", "b.name")')),
    ).toEqual(["name-join"]);
    expect(
      rules("apps/api/src/m.ts", j("rows.find((r) => r.", "name === input.customerName);")),
    ).toEqual(["name-join"]);
  });
  it("id 조인·예외 표시는 통과한다", () => {
    expect(rules("apps/api/src/q.ts", "select * from a join b ON a.customer_id = b.id")).toEqual(
      [],
    );
    const allowed = j("if (err.", "name === other.name) {} // guard-allow: name-join");
    expect(rules("apps/api/src/q.ts", allowed)).toEqual([]);
  });
  it("프로젝트 설정에서 끄면 걸리지 않는다", () => {
    expect(rules("packages/db/src/q.ts", sql, { forbidNameJoin: false })).toEqual([]);
  });
});

describe("비밀값", () => {
  it("개인 키·AWS 키·토큰(예시 키는 통과)", () => {
    expect(rules("a.txt", j("-----BEGIN RSA PRIV", "ATE KEY-----"))).toEqual(["secret"]);
    expect(rules("a.ts", j("const k = 'AK", "IAZ7Q3XW2PLM4NRT8Y';"))).toEqual(["secret"]);
    expect(rules("a.ts", j("AK", "IAIOSFODNN7EXAMPLE"))).toEqual([]);
    expect(rules("a.ts", j("gh", "p_", "a".repeat(36)))).toEqual(["secret"]);
  });
  it("비밀번호가 든 접속 문자열", () => {
    expect(rules("a.ts", j("postgres", "ql://app:S3cr3t!x@db.internal:5432/app"))).toEqual([
      "secret",
    ]);
    expect(rules("a.ts", j("Server=10.0.0.5;User Id=sa;Pass", "word=Rigid#2019;"))).toEqual([
      "secret",
    ]);
  });
  it("자리표시 값은 통과", () => {
    for (const line of [
      "postgresql://app:change-me@localhost:5432/app_dev",
      "postgres://user:${DB_PASSWORD}@localhost/db",
      "postgres://user:<password>@host/db",
      "postgres://localhost:5432/app",
    ]) {
      expect(rules("a.ts", line), line).toEqual([]);
    }
  });
  it("guard-allow 는 비밀값 규칙을 풀지 않는다", () => {
    const line = j("gh", "p_", "a".repeat(36), " // guard-allow: name-join");
    expect(rules("apps/a/src/a.ts", line)).toEqual(["secret"]);
  });
  it(".env 실제 값 파일은 걸린다", () => {
    expect(isEnvFile("apps/api/.env")).toBe(true);
    expect(isEnvFile(".env.local.example")).toBe(false);
    expect(rules(".env.local", "X=1")).toEqual(["env-file"]);
  });
});
