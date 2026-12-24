// 구조 규칙(파일 줄 수 상한, 패키지 경계). any 금지는 공용 설정(eslint.config.base.js)에 있고, 그 설정이 이것을 펼쳐 쓴다.
// 타입 정보 없이 동작하므로 시험(test/structure.test.js)이 이 설정을 그대로 불러 검사한다.
import app from "./eslint-rules/index.js";

// 파일 줄 수 상한. 빈 줄·주석은 세지 않는다. 조정 가능(tunable): 값만 바꾸면 된다.
export const MAX_LINES_SOURCE = 400;
export const MAX_LINES_TEST = 800;

const TEST_FILES = ["**/*.test.*", "**/*.spec.*", "**/test/**", "**/e2e/**"];

// 줄 수 상한에서 빼는 것: 생성물·외부 코드·시험용 고정 자료.
export const STRUCTURE_IGNORES = [
  "**/generated/**",
  "**/*.generated.*",
  "**/vendor/**",
  "**/fixtures/**",
];

export default [
  {
    files: ["**/*.{js,mjs,cjs,ts,mts,cts,tsx,jsx}"],
    plugins: { app },
    rules: {
      "app/package-boundaries": "error",
      "max-lines": ["error", { max: MAX_LINES_SOURCE, skipBlankLines: true, skipComments: true }],
    },
  },
  {
    files: TEST_FILES,
    rules: {
      "max-lines": ["error", { max: MAX_LINES_TEST, skipBlankLines: true, skipComments: true }],
    },
  },
  {
    files: STRUCTURE_IGNORES,
    rules: { "max-lines": "off" },
  },
];
