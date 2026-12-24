# packages/config — 공용 설정과 규칙 강제 장치

## 맡는 일

- **프로젝트마다 다른 값** `project.config.js`: 생성물 경로, 읽으면 안 되는 파일, 컨테이너를 띄우는 패키지, 순수 계산 패키지, 화면의 API 호출 폴더, 이름 조인 금지, 한국어 커밋.
- 공용 ESLint(`eslint.config.base.js`, Next 용 `eslint.config.next.js`), 구조 규칙(`eslint.config.structure.js`), Prettier, tsconfig(`tsconfig/base.json`·`next.json`).
- 린트 규칙 `eslint-rules/package-boundaries.js`(플러그인 이름 `app`).
- 검사기 `guard/`: 금지 패턴(`patterns.js`), 커밋 메시지(`commit-msg.js`), 명령줄(`cli.js`), Claude Code 훅 판정(`claude.js`).
- 시험 컨테이너 치우기 `test-containers.js`: 이름이 `app-<패키지>-it-<pid>` 이고 그 프로세스가 죽은 컨테이너만 지운다.

판정은 이 폴더의 순수 함수가 하고, `.husky/`·`.claude/hooks/`·CI 는 부르기만 한다.

## 지켜야 할 것

- 이 폴더의 설정과 훅·CI 파일은 사람이 고친다. Claude 에게 맡기려면 사람이 `APP_RULES_UNLOCK=1` 을 켜고 Claude Code 를 띄운다. 그래도 생성물은 풀리지 않는다.
- 검사 결과에 비밀값 자체를 찍지 않는다. 규칙·파일·줄만 찍는다.
- 줄 수 상한에 걸리면 상한을 올리지 않고 파일을 나눈다.
- Claude Code 훅은 셸 글자를 보고 판정한다. 실수를 막는 장치이지 보안 경계가 아니다.

## 시험

- `pnpm --filter @app/config test`. 규칙을 바꾸면 막는 예와 허용하는 예를 함께 더한다.
