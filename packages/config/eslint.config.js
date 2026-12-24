import base from "./eslint.config.base.js";

// 이 패키지는 tsconfig 가 없는 JS 패키지다. 손으로 쓴 꼴 파일(test-containers.d.ts)은 쓰는 쪽(api·db 시험)의 타입 검사가 본다.
export default [{ ignores: ["test-containers.d.ts"] }, ...base];
