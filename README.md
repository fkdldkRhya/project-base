# project-base

어떤 프로젝트든 같은 규칙으로 시작하게 하는 바탕이다. 업무 시스템이든 서비스 앱이든, 제품 코드가 들어가기 전에 필요한 것이 이미 걸려 있다.

- **모노레포**: pnpm + Turborepo + TypeScript
- **DB 변경 엔진**: 표 정의와 실제 DB 를 비교해 안전·주의·위험으로 나누고, 위험 변경은 승인 없이 적용하지 않는다
- **훅**: 커밋·푸시 때의 git 훅과, Claude 가 도구를 쓸 때의 Claude Code 훅
- **규칙**: 린트, 패키지 경계, 파일 줄 수, 비밀값·금지 패턴, 커밋 메시지
- **스킬**: `/project-start`(시작할 때 문서 채우기), `/project-review`(올리기 전 검토)

## 새 프로젝트 시작하기

준비물: Node 24 이상, pnpm(`npm install -g pnpm`), git, Docker(DB 를 쓸 때), Claude Code.

1. 이 저장소를 바탕으로 새 저장소를 만든다. GitHub 에서 template 으로 켜 두었으면 「Use this template」을 쓴다.
2. 내려받은 폴더에서 돌린다. DB 가 필요 없으면 뒤에 `--no-db` 를 붙인다.

   ```bash
   node scripts/init.mjs my-project
   ```

3. Claude Code 를 열고 `/project-start` 를 친다. 무엇을 만드는지 묻고 `AGENTS.md` 와 문서를 채운다.

이미 시작한 프로젝트를 다른 PC 에서 받았을 때는 이름 없이 `node scripts/init.mjs` 만 돌린다.

날마다 쓰는 명령은 [docs/development.md](docs/development.md), 규칙은 [docs/standards.md](docs/standards.md) 에 있다.
