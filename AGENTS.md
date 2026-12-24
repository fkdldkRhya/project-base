# project-base

> 아직 채우지 않은 자리다. Claude Code 에서 `/project-start` 를 돌리면 묻고 채운다.
>
> - 무엇을 만드는가 · 누가 쓰는가:
> - 만드는 원칙(부딪칠 때 무엇을 앞세우는가):
> - 기술: pnpm + Turborepo 모노레포, TypeScript, (정한 뒤 적는다)

## 프로젝트 구조

```
├── AGENTS.md                  → 에이전트 길잡이(CLAUDE.md 는 이 파일을 불러온다)
├── docs/
│   ├── standards.md           → 지켜야 할 규칙 전부
│   ├── development.md         → 개발 환경·날마다 쓰는 명령·가지와 검토 커밋
│   ├── architecture.md        → 구성 요소와 데이터 흐름
│   ├── business-rules.md      → 업무 규칙과 불변식
│   ├── engineering-notes.md   → 걸려 넘어지는 곳(보이는 일 → 까닭 → 대처)
│   └── tracking/
│       ├── status.md          → 만든 것·남은 것·사람이 정할 것
│       ├── decisions.md       → 되돌리기 어려운 결정과 그 까닭
│       └── findings.md        → 풀지 못한 문제
├── apps/                      → 제품 앱
├── packages/
│   ├── config/AGENTS.md       → 린트·포맷·훅 판정·커밋 메시지 규칙. 프로젝트별 값은 project.config.js
│   ├── db/AGENTS.md           → 표 정의와 DB 변경 기록
│   ├── schema-engine/AGENTS.md → DB 변경 엔진(비교·분류·승인·적용)
├── tools/                     → 제품과 함께 나가지 않는 도구
└── scripts/                   → 저장소 명령
```

앱·패키지는 `pnpm new:package <apps|packages|tools>/<이름>` 으로 만들고, 폴더마다 `AGENTS.md` 를 둔다.

## 어길 수 없는 것

1. **DB 구조는 DB 변경 엔진만 바꾼다.** `packages/db/src/model.ts` 를 고치고 `pnpm db:plan` → `pnpm db:apply` 로 적용한다. ORM 자동 동기화를 켜지 않는다. 위험 변경의 승인은 사람이 정한다.
1. **비밀값과 실데이터를 저장소·로그·출력에 넣지 않는다.** 접속 값은 `.env.local` 에만 둔다. 운영 DB 에 쓰지 않는다.
1. **생성물을 손으로 고치지 않는다.** 목록은 `packages/config/project.config.js` 의 `generatedPaths` 다.
1. **`pnpm verify` 가 0 으로 끝나야 일이 끝난다.** 훅을 건너뛰지 않는다. 규칙 설정 파일은 사람이 고친다.
1. **작업은 `dev` 에 올리고 `main` 에는 PR 로 합친다.** 올리기 전에 `/project-review` 로 검토 커밋을 만든다. push 는 사용자가 시킬 때만 한다.

## 일을 시작하기 전에

- 늘 읽는다: `docs/standards.md`, `docs/engineering-notes.md`, 고칠 폴더의 `AGENTS.md`.
- 업무 규칙을 고치거나 만들 때: `docs/business-rules.md`.
- 구조를 바꿀 때: `docs/architecture.md`, `docs/tracking/decisions.md`.

## 문제가 생기면

비밀값 노출, 권한 확인을 건너뛰는 길, 데이터가 사라지거나 덮이는 길은 바로 사용자에게 알린다.
그 밖에 그 자리에서 풀지 못한 문제는 `docs/tracking/findings.md` 에 적는다(조건·증상·영향·못 푼 까닭).
