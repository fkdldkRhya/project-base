# packages/schema-engine — DB 변경 엔진(원하는 상태 ↔ DB 를 안정 키로 비교·분류·적용)

## 맡는 일

- 원하는 상태(`DesiredModel`: 표·칸·색인·더하기 전용 표·정렬 규칙·역할·권한·관리 함수)와 DB 카탈로그를 안정 키로 비교해 차이(`Change`)만 만든다(`diffSchema`, DB 를 읽지 않는 순수 함수).
- 변경마다 안전·주의·위험으로 나누고, 영향 행 수를 센다(`planSchema` — 읽기 전용 트랜잭션, 끝에 ROLLBACK).
- 적용: `applySchema`(스키마 하나, 권고 잠금으로 동시 적용을 줄 세운다), `applyAll`(여러 스키마를 차례로, 첫 실패에서 멈춤).
- 위험 변경 승인 기록 읽기·쓰기(`loadApprovals`·`writeApproval`), CI 검사(`checkChanges`), 개발 감시(`startWatch`), 적용 기록표 `_app_schema_log`.
- 자체 명령줄 `bin/app-schema.js`(`preview`·`apply`·`watch`·`approve`·`check`·`snapshot`, `--model` 파일을 받는다).

## 맡지 않는 일

- 제품의 표 정의·역할 모델을 모른다. 정의는 `packages/db/src/model.ts` 가 넘기고, 저장소의 명령(`pnpm db:*`)과 승인 기록 폴더(`packages/db/schema-changes/approvals`)는 `scripts/db.mjs` 가 정한다.
- 역할 지우기·스키마 지우기는 비교로 하지 않는다(스키마를 지우는 쪽이 따로 한다).
- 업무 데이터를 읽고 쓰지 않는다(2단계 변경의 값 옮기기 UPDATE 만 한다).

## 가진 표

`_app_schema_log`(스키마마다 하나, 엔진 자신의 적용 기록: 무엇을·언제·누가·결과·DDL). 안정 키 표식이 없어 표·칸 비교에서 빠지지만, 주인은 `access.owner` 로 맞춘다(`set-owner:apply-log`).

## 내주는 것 · 받아 쓰는 것

- 모델 꼴: `DesiredModel`·`TableDef`·`ColumnDef`·`IndexDef`·`IndexCondition`·`AccessModel`·`FunctionDef`·`CollationDef`, `validateModel`·`resolveModel`·`ModelError`.
- 엔진: `diffSchema`·`planSchema`·`applySchema`·`applyAll`·`liveFromModel`·`introspectSchema`·`connectDb`, `checkChanges`·`loadApprovals`·`writeApproval`·`ApprovalError`, `assertLocalDevTarget`·`WatchRefusedError`·`startWatch`, `formatPlan`·`formatApplyResult`·`formatCheck`, `createRoleSql`.
- 받아 쓰는 것: `pg` 하나. 다른 패키지를 가져오지 않는다.

## 지켜야 할 것

- 비교는 이름이 아니라 안정 키로 한다. 키는 DB 주석 표식 `app:key=<키>`(2단계 중인 새 칸은 `;stage=expand`)로 남고 OID 에 붙으므로, 누가 손으로 이름을 바꿔도 키가 따라가 이름 바꾸기로 잡힌다. 표식 없는 표·칸·색인은 관리하지 않고 건드리지 않는다(미리보기에 알림만).
- 분류(바꾸면 시험을 같이 고친다):
  - 안전: 스키마·표 만들기, 칸 추가(NULL 허용이거나 빈 표), 빈 표의 칸 이름 바꾸기, 표·색인 이름 바꾸기, 작은 표 색인 추가, 기본값 걸기·빼기, NOT NULL 풀기, 더하기 전용 장치 더하기, 역할·관리 함수·정렬 규칙 만들기, 주인 맞추기, 권한·소속 주기.
  - 주의: 행이 있는 표에 기본값 없는 NOT NULL 칸 추가·NOT NULL 걸기, 값 있는 칸 이름 바꾸기(2단계), 형식 넓히기, 큰 표(기본 10만 줄 이상) 색인 추가, 색인 다시 만들기·유일 아닌 색인 지우기.
  - 위험(승인 기록 없이는 적용하지 않는다): 표·칸 지우기, 형식 좁히기·바꾸기, 유일 색인 지우기·유일 색인을 유일 아님으로 다시 만들기(중복 방지가 사라진다 — 유일을 지킨 채 칸만 바꾸거나 부분 조건을 없애는 다시 만들기는 주의)·유일 색인에 부분 조건을 걸거나 조건 바꾸기, 그 색인이 걸린 값 있는 칸 이름 바꾸기(좁히기가 옛 칸과 함께 지우므로 — 색인 지우기가 먼저 적용되면 다음 계획에서 주의로 돌아온다), 다시 만들지 못하는 키 없는 유일 색인(식·부분·INCLUDE·연산자 클래스)이 걸린 값 있는 칸 이름 바꾸기, 더하기 전용 장치 빼기, 권한 빼앗기(함수 실행 권한 포함)·소속 빼기.
  - 할 수 없음(`applicable: false`, 승인이 있어도 적용 안 함·`check` 실패): identity 바꾸기, 기본 키 바꾸기, 모양이 다른 같은 이름 정렬 규칙.
- 적용 기록표 주인: 슈퍼유저로 처음 적용해도 주인은 `access.owner` 다. 슈퍼유저 것으로 남은 표는 슈퍼유저의 다음 적용이 바로잡는다. 주인 역할은 그 표를 못 바꾸므로 바꿀 것이 없으면 그대로(`plan` 에 알림만) 두고, 있으면 아무것도 건드리지 않고 `failed` 로 슈퍼유저 실행을 알린다(`applyLogBlocker`).
- 색인 꼴(`IndexDef`): 칸 목록 btree 가 기본이고, `method: "gin"`(jsonb 칸이나 식에만, 유일 불가)과 식 색인 `expression` 을 받는다. 식은 아무 SQL 글자가 아니라 정해진 꼴만 — 지금은 `{ kind: "jsonb-field", column: <jsonb 칸 키>, field: <영문·숫자·_ 키> }` 하나로 `(칸 -> '키')` 를 만든다(`validateModel` 이 거른다, 식 색인이면 `columns` 는 빈 목록). 비교는 `pg_am.amname` 과 PostgreSQL 이 정규화한 식 글자(`pg_get_expr` — 예: `(snapshot -> 'lineIds'::text)`, 칸 이름을 감싼 꼴도 같다고 본다)로 하고, 식의 칸은 이름이 아니라 키로 찾는다. 접근 방식·식이 다르면 다시 만들기다. 정의는 INCLUDE 칸·연산자 클래스를 선언하지 않으므로, DB 색인에 INCLUDE 칸(`indnatts > indnkeyatts`)·기본이 아닌 연산자 클래스(`indclass`, 예: `jsonb_path_ops`)가 있거나 칸과 식이 섞여 있으면 다르다고 보고 다시 만든다. btree 칸 색인의 DDL 은 그대로다(`USING` 을 붙이지 않는다). 등급은 색인 하나로 같다(작은 표 추가 안전·큰 표 추가 주의·다시 만들기·지우기 주의, 유일이 사라지면 위험). 값 있는 칸 이름 바꾸기(2단계)는 좁히기에서 옛 칸에 기대는 색인(`pg_depend`)을 새 칸으로 다시 만든다 — 칸 색인은 유일·칸 차례·접근 방식을 지키고, 식 색인은 정의와 같을 때만, 정의에서 뺀 키 있는 색인은 같은 계획의 색인 지우기(좁히기보다 먼저)가 지우므로 다시 만들지 않는다. 부분 색인도 정의와 같을 때만 다시 만든다. 다시 만들지 못하는 것(키 없는 식 색인, 정의에 없는 부분·INCLUDE·연산자 클래스가 붙은 색인)은 `DROP COLUMN` 과 함께 사라지므로 변경의 `notes` 로 미리보기 알림(`unmanagedNotes`)에 한 줄씩 띄운다.
- 부분 색인(`IndexDef.where`): 조건도 SQL 글자가 아니라 정해진 꼴만 — `{ kind: "is-null" | "is-not-null", column }` 과 `{ kind: "equals", column, value }`(참거짓 칸은 true·false, 글자 칸은 `[A-Za-z0-9_.-]` 63자까지)이고 여럿이면 AND 다. 같은 칸은 한 번만. 비교는 PostgreSQL 이 정규화한 조건 글자(`pg_get_expr(indpred)`)와 차례 없이 하고, 조건의 칸도 키로 찾는다(`src/index-where.ts`). 정의에 `where` 가 없는데 DB 에 있으면 다르다.
- 겹친 행: 유일 색인을 만드는 변경은 지금 겹친 행을 센다(`impactSql` + `blockedByAffected`, 부분 색인이면 조건에 맞는 행만, 키에 NULL 이 있는 행은 뺀다). 있거나 세지 못하면(`affected: null` — 세지 못한 것은 0 이 아니다) `plan` 이 수나 까닭을 알리고 `apply` 는 그 스키마의 첫 변경 전에 `failed` 로 멈춘다(단계마다 커밋이라 도중에 알면 앞 변경이 남는다). 이 계획에서 기본값과 함께 더하는 칸이 끼면 미리 셀 수 없어 만들 때 PostgreSQL 이 막는다.
- 막지 못하는 것(알고 쓴다):
  - 겹친 행은 계획할 때 한 번 센다. 계획과 적용 사이에 겹친 값이 들어오면 색인을 만드는 단계에서 실패한다 — 그 앞 변경은 이미 커밋돼 남는다. 겹친 값을 고치고 다시 돌린다.
  - 여러 단계인 위험 변경은 한 단계라도 적용되면 승인을 쓴 것으로 본다. 그 뒤 단계에서 실패해 다시 돌리려면 새로 승인받는다(2단계 이름 바꾸기의 넓히기·옮기기는 세지 않는다 — 좁히기부터 센다).
  - 같은 부분 색인이 쓰는 칸 둘을 한 계획에서 이름 바꾸지 않는다. 하나씩 나눠 적용한다.
  - 부분 유일 색인의 조건 칸 형식을 같은 계획에서 바꾸면 겹친 행 세기가 실패해 멈춘다. 형식 바꾸기와 색인을 나눠 적용한다.
- 행 수를 모르면(오프라인 비교 `liveFromModel`, CI `check`) 「행이 있다」로 보수적으로 나눈다.
- 변경 키는 이름이 아니라 키로 만든다(예: `drop-column:<표 키>.<칸 키>`, `grant:<표 키>:<역할 키>`, `revoke:<표 키|schema>:<역할 키>:<권한>` — 빼앗기는 권한마다 변경 하나라 SELECT 승인이 INSERT 빼앗기를 통과시키지 않는다). 그래서 스키마가 여럿이어도 승인 기록 하나로 모두에 맞는다. 형식 바꾸기 키는 전·후 형식을 담으므로(`change-type:<키>:<전>-><후>`) 다른 형식으로 바꾸면 새로 승인받는다.
- 승인 기록 파일은 `changeKey`·`approvedBy`·`approvedAt`(ISO 시각)·`reason` 이 모두 있어야 한다. 하나라도 틀린 파일이 있으면 읽기가 실패한다(건너뛰지 않는다). 파일 이름은 키 조각 + 키 해시 8자.
- 승인 하나는 스키마마다 한 번만 먹는다. 그 스키마의 `_app_schema_log` 에 같은 키의 위험 변경이 승인 시각(`approvedAt`)보다 뒤에 적용돼 있으면 `approval-used` 로 건너뛴다 — 다시 승인하면(같은 파일의 시각이 새로워진다) 적용된다. 좁히기 앞에서 멈춘 이름 바꾸기는 아직 쓴 것이 아니라 이어진다.
- `planSchema` 는 아무것도 바꾸지 않는다(적용 기록표·스키마도 만들지 않는다).
- 적용은 변경의 단계마다 트랜잭션 하나다. 실패하면 그 단계를 되돌리고, 기록표에 실패를 남기고, 그 스키마에서 멈춘다. `applyAll` 은 실패한 스키마 다음을 돌지 않고 `notRun` 으로 알린다. 다시 돌리면 같은 DB 에 바꿀 것이 없어야 한다(멱등).
- 값 있는 칸 이름 바꾸기는 넓히기(새 칸) → 옮기기(값 복사) → 좁히기(제약·색인 옮기고 옛 칸 제거)다. `stopBefore: "contract"` 로 옛 칸을 남겨 두고 배포 뒤 다시 돌리면 이어서 한다. 더하기 전용 표는 옮기기 UPDATE 도 트리거가 거부하므로 장치 빼기 승인과 함께 한다.
- 감시(`startWatch`)는 `APP_ENV=development` 이고 주소 호스트가 `localhost`·`127.0.0.1`·`::1` 일 때만 시작한다. 주소의 `?host=` 도 본다(pg 가 실제로 붙을 호스트로 판정한다). 아니면 아무것도 띄우기 전에 `WatchRefusedError`. 감시는 안전 변경만 적용하고 주의·위험은 알리기만 한다.
- 오류·출력에 접속 주소의 비밀번호를 찍지 않는다(`redactUrl`).
- 금지 패턴 검사가 ORM 스키마 생성기·스키마 갱신 호출을 허락하는 곳은 이 패키지뿐이다. 그래도 지금 엔진은 ORM 을 쓰지 않고 DDL 을 직접 만든다. 다른 패키지에 스키마 생성기를 들이지 않는다.

## 만드는 방식

- 차이 계산은 갈래별 파일(`diff-columns.ts`·`diff-indexes.ts`·`append-only.ts`·`collations.ts`·`access.ts`·`access-functions.ts`)이 `change()` 로 만들어 `diffSchema` 가 순위(`RANK`)대로 줄 세운다. 새 변경 종류는 `ChangeKind` 에 더하고 분류·영향 행 수 SQL(`impactSql`)·안정 키를 함께 정한다.
- 역할은 `NOLOGIN NOINHERIT` 로 만들고, 소속은 SET ROLE 만 되고 권한은 물려받지 않게(`INHERIT FALSE, SET TRUE`) 준다. 관리 함수는 `SECURITY DEFINER`·search_path 고정이다.
- 더하기 전용 표: 스키마마다 `_app_append_only()` + 표마다 트리거 `app_append_only`(UPDATE·DELETE)·`app_append_only_truncate`. 둘 다 있어야 걸린 것으로 보고, 손으로 지우거나 꺼 두면 다시 거는 안전 변경이 나온다.

## 시험

- 단위 `src/*.test.ts`(분류·형식 비교·승인 기록·정렬 규칙·역할), 통합 `test/*.int.test.ts`(`test/global-setup.ts` 가 PostgreSQL 컨테이너를 띄운다).
- 명령: `pnpm --filter @app/schema-engine test`(Docker 필요).
- 꼭 덮을 것: 부분 유일 색인 만들기 → 다시 계획하면 바꿀 것 없음·조건 바꾸기는 승인 필요·겹친 행이 있으면 아무것도 적용하지 않음(`test/partial-index.int.test.ts`), 쓴 승인으로 같은 변경 다시 적용 안 함, 승인 없는 위험 변경 미적용·승인 뒤 적용, 유일 색인 지우기·유일 아님으로 다시 만들기는 승인 없으면 미적용(같은 계획의 칸 이름 바꾸기로도 사라지지 않음), 키 없는 부분·INCLUDE·식 유일 색인이 걸린 칸 이름 바꾸기도 승인 없으면 미적용, gin·식 색인 만들기 → 다시 계획하면 바꿀 것 없음 → 식이 바뀌면 다시 만들기, `jsonb_path_ops`·부분·INCLUDE 로 만든 같은 키 색인은 다시 만들기, jsonb 칸 이름 바꾸기를 좁히기까지 돈 뒤 0, 유일·여러 칸 색인이 걸린 칸 이름 바꾸기 뒤 0(새 칸에서 겹친 값이 막힘), 정의에서 뺀 색인과 그 칸 이름 바꾸기가 겹쳐도 한 번에 0, 식 색인이 걸린 칸과 색인 함께 빼기, 2단계 이름 바꾸기를 좁히기 앞에서 멈췄다 잇기, 손으로 이름 바꾼 칸도 키로 찾기, 미리보기가 스키마·기록표도 안 만듦, 여러 스키마 중 첫 실패에서 멈춤, 슈퍼유저 첫 적용 뒤 주인 역할의 적용, 다시 돌리면 바꿀 것 없음, 로컬 아닌 DB·개발 표시 없음에서 감시 거부.
