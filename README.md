# project-base

어떤 프로젝트든 같은 규칙으로 시작하게 하는 바탕 저장소다. MES 같은 업무 시스템이든 서비스 앱이든, 제품 코드를 쓰기 전에 갖춰야 할 것이 이미 걸려 있다. 사람과 Claude Code 가 같은 규칙 아래에서 일하도록 만들었다.

## 들어 있는 것

| 부분         | 하는 일                                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| 모노레포     | pnpm + Turborepo + TypeScript. 명령 하나로 린트·타입·시험이 걸린 새 앱·패키지를 만든다                      |
| DB 변경 엔진 | 표 정의와 실제 PostgreSQL 을 견줘 변경을 안전·주의·위험으로 나눈다. 위험한 변경은 승인 없이 적용하지 않는다 |
| git 훅       | 커밋할 때 비밀값·금지 패턴·포맷·린트·타입·커밋 메시지를, 올릴 때 검토 여부와 전체 검사를 본다               |
| Claude 훅    | 위험한 git 명령, 생성물·규칙 파일 수정, 비밀값이 든 코드를 막고, 고친 파일을 바로 검사한다                  |
| 스킬         | `/project-start`(무엇을 만드는지 묻고 문서와 첫 앱을 채움), `/project-review`(올리기 전 영역별 검토)        |
| 문서 틀      | 규칙, 개발 방법, 구조, 업무 규칙, 결정 기록, 진행 상황                                                      |
| CI           | `main` 으로 가는 PR 에서 커밋 메시지·DB 변경·전체 검사를 돈다                                               |

로그인·권한·고객사별 자료 분리와 화면은 들어 있지 않다. 프로젝트마다 달라서 `/project-start` 가 필요한지 묻는다.

## 새 프로젝트 시작하기

준비물: Node 24 이상, pnpm(`npm install -g pnpm`), git, Claude Code. DB 를 쓰면 Docker 도 있어야 한다.

1. GitHub 에서 **Use this template → Create a new repository** 로 새 저장소를 만든다.
2. 내려받아 초기 설정을 한다. DB 가 필요 없으면 `--no-db` 를 붙인다.

   ```bash
   git clone <새 저장소 주소>
   cd <새 저장소>
   git switch -c dev
   node scripts/init.mjs my-project
   ```

3. Claude Code 를 열고 `/project-start` 를 친다.

## 자주 쓰는 명령

| 명령                           | 하는 일                        |
| ------------------------------ | ------------------------------ |
| `pnpm new:package apps/<이름>` | 새 앱(`packages/`·`tools/` 도) |
| `pnpm verify`                  | 전체 검사                      |
| `pnpm infra:up`                | 개발 DB 띄우기                 |
| `pnpm db:plan`·`pnpm db:apply` | DB 변경 미리보기·적용          |

자세한 것은 [개발하기](docs/development.md), 지켜야 할 것은 [규칙](docs/standards.md)에 있다. 프로젝트마다 다른 규칙 값은 [project.config.js](packages/config/project.config.js) 한 곳에서 바꾼다.

## 라이선스

[MIT](LICENSE). 자유롭게 쓰고 고칠 수 있고, 저작권 표시와 허락 문구를 남기면 된다. 초기 설정을 돌리면 이 라이선스는 `LICENSE.project-base` 로 옮겨진다. 새 프로젝트의 라이선스는 그 프로젝트가 따로 정한다.
