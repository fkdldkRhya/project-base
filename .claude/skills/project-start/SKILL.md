---
name: project-start
description: 바탕 저장소로 새 프로젝트를 시작할 때 무엇을 만드는지 묻고 AGENTS.md·문서·project.config.js 제안·첫 앱 뼈대를 채운다. 사용자가 「프로젝트 시작」「초기 설정」「뭐부터 해」라고 하거나 AGENTS.md 첫머리가 아직 비어 있는데 기능을 만들어 달라고 할 때 쓴다.
---

# 프로젝트 시작 (project-start)

## 차례

1. `package.json` 의 `name` 이 `project-base` 면 멈추고 `node scripts/init.mjs <이름>` 을 먼저 돌리라고 한다. 이름은 사용자가 정한다.

2. **묻는다.** 이미 들은 것은 다시 묻지 않고, 한 번에 네 가지까지만 묻는다. 고를 수 있는 것은 추천을 붙인다.
   - 무엇을 만드는가, 누가 쓰는가
   - 어떤 앱이 필요한가(API 서버·웹 화면·모바일·백그라운드 작업)와 쓰고 싶은 기술
   - 로그인과 권한이 필요한가. 여러 회사(고객사)가 함께 쓰며 자료가 갈려야 하는가 — 나중에 넣기 어려우므로 지금 정한다
   - 대신하거나 이어야 하는 기존 시스템·자료가 있는가

3. **적는다.** 들은 것만 적고, 모르는 것은 지어내지 않고 `docs/tracking/status.md` 의 「사람이 정할 것」에 남긴다.
   - `AGENTS.md`: 첫머리의 빈자리를 두세 문장으로 바꾼다. 이 프로젝트에서 어기면 큰일 나는 것이 있으면 「어길 수 없는 것」에 더한다.
   - `README.md`: 바탕 저장소 설명을 이 프로젝트 설명으로 바꾼다. 다른 PC 에서 받았을 때의 준비 방법은 남긴다.
   - `docs/architecture.md`, `docs/business-rules.md`: 정해진 것만.
   - `docs/tracking/decisions.md`: 기술 선택과 까닭.

4. **앱을 만든다.** 사용자가 고른 앱마다 `pnpm new:package apps/<이름>` 을 돌리고 프레임워크를 더한다. 버전은 기억으로 적지 않고 지금 나온 것을 확인한다. 폴더의 `AGENTS.md` 와 뿌리 `AGENTS.md` 의 구조를 채운다.

5. **규칙 값을 제안한다.** `packages/config/project.config.js` 는 사람이 고치는 파일이다. 바꿀 값(웹 앱의 `webApiClient`, 만들어 쓰는 API 정의의 `generatedPaths`, 컨테이너 시험이 있는 `heavyPackages`, 업무 시스템이면 `forbidNameJoin`)을 그대로 붙여 넣을 수 있게 보여 준다.

6. `pnpm verify` 를 돌리고, 만든 것과 사람이 할 일(규칙 값 붙여 넣기, 원격 저장소 만들기, `main` 가지 보호)을 알린다. 커밋은 사용자가 시키면 한다.
