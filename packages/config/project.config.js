// 프로젝트마다 달라지는 값은 여기 한 곳에만 둔다. 훅·린트·검사기가 모두 이 파일을 읽는다.
// 규칙 설정 파일이라 Claude 는 사람이 APP_RULES_UNLOCK=1 을 켜고 띄웠을 때만 고친다.

export default {
  /** 커밋 요약에 한글이 있어야 하는가 */
  requireKoreanSummary: true,

  /** 손으로 고치지 않는 생성물. path 가 / 로 끝나면 폴더 전체, how 는 다시 만드는 명령 */
  generatedPaths: [
    { path: "packages/db/schema-changes/baseline.json", how: "pnpm db:snapshot" },
    // { path: "apps/api/openapi.json", how: "pnpm gen:api" },
  ],

  /** 내용을 읽거나 출력하면 안 되는 파일 이름(유료 라이선스 키 등). 예: ["VendorLicense.js"] */
  unreadableFiles: [],

  /** 시험이 컨테이너를 띄우는 패키지 이름. 그 시험은 `pnpm heavy` 로만 돈다 */
  heavyPackages: ["schema-engine"],

  /** 순수 업무 계산 패키지 이름. DB·프레임워크를 가져오지 못한다 */
  pureDomainPackages: ["domain"],

  /** 화면 앱 → API 호출 코드 폴더. 그 밖에서 fetch·HTTP 라이브러리를 쓰면 린트 실패. 예: { web: "src/api/" } */
  webApiClient: {},

  /** 이름 글자로 조인·매칭하는 코드를 막는다(기준정보가 많은 업무 시스템에 권장) */
  forbidNameJoin: false,
};
