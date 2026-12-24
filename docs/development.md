# 개발하기

## 날마다 쓰는 명령

| 명령                                              | 하는 일                                        |
| ------------------------------------------------- | ---------------------------------------------- |
| `pnpm new:package <apps\|packages\|tools>/<이름>` | 린트·타입·시험이 걸린 새 폴더                  |
| `pnpm dev`                                        | `dev` 명령이 있는 앱을 모두 띄운다             |
| `pnpm verify`                                     | 전체 검사(올리기 전 훅·CI 와 같다)             |
| `pnpm heavy <명령>`                               | 컨테이너를 띄우는 시험을 한 번에 하나만 돌린다 |
| `pnpm format`                                     | 포맷 맞추기                                    |

<!-- db:start -->

## DB 구조 바꾸기

1. `pnpm infra:up` 으로 개발 DB 를 띄운다.
2. `packages/db/src/model.ts` 를 고친다.
3. `pnpm db:plan` 으로 무엇이 바뀌는지, 안전·주의·위험 가운데 무엇인지, 몇 줄이 걸리는지 본다.
4. 위험 변경이 있으면 사람이 정하고 기록한다: `pnpm db:approve --key <변경 키> --by <사람> --reason <까닭>`
5. `pnpm db:apply` 로 적용한다.
6. `pnpm db:snapshot` 으로 기준(`baseline.json`)을 새로 쓰고, 정의·승인 기록과 함께 커밋한다.

`pnpm db:check` 는 DB 없이 기준과 정의를 견줘, 승인 없는 위험 변경이 있으면 실패한다(CI 가 돈다).

<!-- db:end -->

## 가지와 검토 커밋

- 평소 작업은 `dev` 에 올리고, `main` 에는 PR 로 합친다.
- 올리는 가지의 맨 끝은 **검토 커밋**이어야 한다. 이번에 올리는 커밋 전부를 검토했다고 적은 빈 커밋(`chore(review): …`)이다. Claude 에서 `/project-review` 를 돌리면 검토하고 만들어 준다.
- 검토 뒤에 커밋을 더하면 다시 검토해야 한다.
- 원격이 비어 있는 첫 푸시는 견줄 기준이 없어 검토 없이 통과한다. 그때 `main` 을 올리고 `dev` 를 만든다:

  ```bash
  git push -u origin main
  git switch -c dev
  ```

이 장치는 실수로 건너뛰는 것을 막는다. 일부러 흉내 낸 검토 커밋까지 가려내지는 못한다.

## 훅

- git 훅은 `pnpm install` 때 걸린다. 커밋 전(금지 패턴·포맷·린트·타입), 커밋 메시지, 올리기 전(검토 커밋·전체 검사)이 있다.
- Claude Code 훅은 `.claude/settings.json` 에 있어 저장소를 받으면 함께 걸린다. Claude Code 가 처음 폴더를 열 때 신뢰할지 묻는다.
