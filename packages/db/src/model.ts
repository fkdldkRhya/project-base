// 이 프로젝트의 표 정의. DB 구조는 이 파일을 고치고 `pnpm db:plan` → `pnpm db:apply` 로만 바꾼다.
// key 는 한 번 정하면 바꾸지 않는다: 엔진이 이름이 아니라 key 로 DB 와 견주므로, name 만 바꾸면
// 「지우고 새로 만들기」가 아니라 「이름 바꾸기」가 된다.
// node 가 이 파일을 바로 읽으므로 형식은 `import type` 으로만 가져오고 enum 을 쓰지 않는다.
// 표가 많아지면 파일을 나누고 여기서 모은다(가져올 때 확장자 .ts 를 붙인다).
import type { DesiredModel } from "@app/schema-engine";

export const model: DesiredModel = {
  tables: [
    // 견본 표. 첫 진짜 표를 만들 때 지운다.
    {
      key: "exampleItem",
      name: "example_items",
      columns: [
        { key: "id", name: "id", type: "uuid", notNull: true, default: "gen_random_uuid()" },
        { key: "title", name: "title", type: "text", notNull: true },
        // 읽은 버전과 함께 저장해 다른 사람의 수정을 덮지 않게 한다
        { key: "version", name: "version", type: "integer", notNull: true, default: "1" },
        {
          key: "createdAt",
          name: "created_at",
          type: "timestamptz",
          notNull: true,
          default: "now()",
        },
      ],
      primaryKey: ["id"],
      indexes: [{ key: "createdAt", name: "example_items_created_at_idx", columns: ["createdAt"] }],
    },
  ],
};
