// 새 앱·패키지·도구의 뼈대를 만든다: pnpm new:package <apps|packages|tools>/<이름>
// 공용 린트·타입·시험 설정이 이미 걸린 상태로 시작한다. 프레임워크는 만든 뒤 더한다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const target = process.argv[2] ?? "";
const m = /^(apps|packages|tools)\/([a-z][a-z0-9-]*)$/.exec(target);
if (!m) {
  console.error("Usage: pnpm new:package <apps|packages|tools>/<name>  (lowercase, digits, -)");
  process.exit(2);
}
const name = m[2];
// 이름이 @app/<폴더 이름> 이라 종류가 달라도 겹치면 안 된다(경계 규칙이 이 약속에 기댄다)
const taken = ["apps", "packages", "tools"].find((k) => existsSync(join(ROOT, k, name)));
if (taken) {
  console.error(`Already exists: ${taken}/${name}`);
  process.exit(1);
}

// 버전은 이미 쓰는 것을 따른다
const rootPkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const configPkg = JSON.parse(readFileSync(join(ROOT, "packages/config/package.json"), "utf8"));
const files = {
  "package.json": `${JSON.stringify(
    {
      name: `@app/${name}`,
      version: "0.0.0",
      private: true,
      type: "module",
      exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
      scripts: {
        build: "tsc -p tsconfig.build.json",
        lint: "eslint .",
        typecheck: "tsc -p tsconfig.json",
        test: "vitest run",
      },
      devDependencies: {
        "@app/config": "workspace:*",
        "@types/node": "24.19.2",
        eslint: configPkg.dependencies.eslint,
        typescript: rootPkg.devDependencies.typescript,
        vitest: configPkg.devDependencies.vitest,
      },
    },
    null,
    2,
  )}\n`,
  "tsconfig.json": `{
  "extends": "@app/config/tsconfig/base.json",
  "compilerOptions": {
    "noEmit": true
  },
  "include": ["src", "test", "*.config.ts"]
}
`,
  "tsconfig.build.json": `{
  "extends": "@app/config/tsconfig/base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist"
  },
  "include": ["src"],
  "exclude": ["src/**/*.test.ts"]
}
`,
  "eslint.config.js": `export { default } from "@app/config/eslint";\n`,
  "vitest.config.ts": `import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["src/**/*.test.ts", "test/**/*.test.ts"], passWithNoTests: true },
});
`,
  "src/index.ts": `export {};\n`,
  "AGENTS.md": `# ${target}

## 맡는 일

- (한두 줄로 적는다)

## 맡지 않는 일

- (헷갈리기 쉬운 것만 적는다)

## 지켜야 할 것

- (이 폴더에만 있는 규칙과 까닭)

## 시험

- \`pnpm --filter @app/${name} test\`
`,
};
for (const [rel, text] of Object.entries(files)) {
  const path = join(ROOT, target, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
console.log(`Created ${target} (@app/${name})
Next:
  1. pnpm install
  2. Fill in ${target}/AGENTS.md and add the folder to the structure section in AGENTS.md`);
