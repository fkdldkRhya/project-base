# packages/db — 표 정의와 DB 변경 기록

## 맡는 일

- 표 정의 `src/model.ts`(DB 구조의 원본).
- 위험 변경 승인 기록 `schema-changes/approvals/`, 마지막으로 적용한 구조 `schema-changes/baseline.json`.

DB 접속·질의 코드는 아직 없다. 쓸 라이브러리를 정하면 여기에 둔다.

## 지켜야 할 것

- DB 에 직접 `ALTER`·`CREATE` 하지 않고 ORM 자동 동기화를 켜지 않는다. 표 정의를 고치고 엔진으로 적용한다.
- 표·칸·색인의 `key` 는 바꾸지 않는다. 이름을 바꿀 때는 `name` 만 고친다.
- `baseline.json` 은 손으로 고치지 않는다(`pnpm db:snapshot`).
- 위험 변경(칸·표 지우기, 형식 좁히기 등)의 승인은 사람이 정한다. Claude 가 스스로 승인하지 않는다.

## 바꾸는 차례

`src/model.ts` 고치기 → `pnpm db:plan` → (위험 변경이면 사람이 정한 뒤 `pnpm db:approve --key … --by … --reason …`) → `pnpm db:apply` → `pnpm db:snapshot` → 함께 커밋.
