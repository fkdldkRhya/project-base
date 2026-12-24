// 이 저장소 전용 ESLint 규칙 묶음(플러그인 이름: app).
import packageBoundaries from "./package-boundaries.js";

export default {
  meta: { name: "eslint-plugin-app" },
  rules: { "package-boundaries": packageBoundaries },
};
