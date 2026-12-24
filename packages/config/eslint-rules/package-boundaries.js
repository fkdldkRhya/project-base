// 패키지 경계 규칙(docs/standards.md). 이름은 `@app/<폴더 이름>` 이라는 약속에 기댄다.
//   - 순수 계산 패키지(project.config.js 의 pureDomainPackages)는 DB·프레임워크를 가져오지 않는다.
//   - 앱(apps/*)끼리 서로 가져오지 않는다. 패키지(packages/*)도 앱을 가져오지 않는다.
//   - 제품 코드(apps·packages)는 도구(tools/*)를 가져오지 않는다.
//   - 화면 앱(webApiClient)은 정해 둔 호출 코드 폴더 밖에서 fetch·HTTP 라이브러리를 쓰지 않는다.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import project from "../project.config.js";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const DOMAIN_FORBIDDEN = [
  /^@app\/(db|schema-engine|ui)(\/|$)/,
  /^@(mikro-orm|prisma|nestjs|angular)\//,
  /^(kysely|postgres|typeorm|prisma|drizzle-orm|mssql|tedious|mysql2|mongoose|ioredis|bullmq)(\/|$)/,
  /^pg(-[\w-]+)?(\/|$)/,
  /^(express|fastify|next|vue|svelte)(\/|$)/,
  /^react(-dom|-native)?(\/|$)/,
];
const HTTP_LIBS = /^(openapi-fetch|axios|ky|ofetch|node-fetch|undici|cross-fetch)(\/|$)/;

const relative = (rootDir, abs) => path.relative(rootDir, abs).split(path.sep).join("/");

/** 저장소 뿌리 기준 경로에서 { kind, dir, rest } 를 꺼낸다. */
export function locate(rootDir, absFile) {
  const m = /^(apps|packages|tools)\/([^/]+)\/(.*)$/.exec(relative(rootDir, absFile));
  return m ? { kind: m[1], dir: m[2], rest: m[3] } : null;
}

export default {
  meta: {
    type: "problem",
    docs: { description: "패키지 경계(순수 계산, 앱 간 참조 금지, 화면 → API 호출 경로)" },
    schema: [
      {
        type: "object",
        properties: {
          rootDir: { type: "string" },
          apps: { type: "array", items: { type: "string" } },
          tools: { type: "array", items: { type: "string" } },
          webApiClient: { type: "object" },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      domainImport: "순수 계산 패키지는 DB·프레임워크를 쓰지 않는다: '{{source}}'.",
      crossApp: "앱끼리 가져다 쓰지 않는다: '{{source}}'.",
      packageImportsApp: "패키지는 앱을 가져다 쓰지 않는다: '{{source}}'.",
      productImportsTool: "제품 코드는 도구(tools/*)를 가져다 쓰지 않는다: '{{source}}'.",
      webHttp: "화면은 {{client}} 로만 API 를 부른다: '{{source}}' 는 그 밖에서 쓰지 않는다.",
    },
  },
  create(context) {
    const opt = context.options[0] ?? {};
    const rootDir = opt.rootDir ?? DEFAULT_ROOT;
    const filename = context.physicalFilename ?? context.filename;
    const loc = locate(rootDir, filename);
    if (!loc || loc.kind === "tools") return {};

    const inFolder = (kind, name) =>
      opt[kind] ? opt[kind].includes(name) : existsSync(path.join(rootDir, kind, name));
    const client = (opt.webApiClient ?? project.webApiClient)[loc.dir];
    const outsideClient =
      loc.kind === "apps" &&
      client !== undefined &&
      loc.rest.startsWith("src/") &&
      !loc.rest.startsWith(client);

    /** 가져오는 대상이 이 저장소의 어느 폴더인지 */
    function targetOf(source) {
      if (source.startsWith(".")) {
        return locate(rootDir, path.resolve(path.dirname(filename), source));
      }
      const name = /^@app\/([^/]+)/.exec(source)?.[1];
      if (!name) return null;
      const kind = ["apps", "tools"].find((k) => inFolder(k, name));
      return kind ? { kind, dir: name } : null;
    }

    function check(node, source) {
      if (typeof source !== "string") return;
      const report = (messageId, data = {}) =>
        context.report({ node, messageId, data: { source, ...data } });

      if (
        loc.kind === "packages" &&
        project.pureDomainPackages.includes(loc.dir) &&
        DOMAIN_FORBIDDEN.some((re) => re.test(source))
      ) {
        return report("domainImport");
      }
      const target = targetOf(source);
      if (target?.kind === "tools") return report("productImportsTool");
      if (target?.kind === "apps") {
        if (loc.kind === "packages") return report("packageImportsApp");
        if (target.dir !== loc.dir) return report("crossApp");
      }
      if (outsideClient && HTTP_LIBS.test(source)) report("webHttp", { client });
    }

    const fromSource = (node) => {
      if (node.source) check(node.source, node.source.value);
    };
    return {
      ImportDeclaration: fromSource,
      ExportNamedDeclaration: fromSource,
      ExportAllDeclaration: fromSource,
      ImportExpression(node) {
        if (node.source.type === "Literal") check(node.source, node.source.value);
      },
      CallExpression(node) {
        const { callee } = node;
        const first = node.arguments[0];
        if (callee.type === "Identifier" && callee.name === "require") {
          if (first?.type === "Literal") check(first, first.value);
          return;
        }
        if (!outsideClient) return;
        const isFetch =
          (callee.type === "Identifier" && callee.name === "fetch") ||
          (callee.type === "MemberExpression" &&
            callee.object.type === "Identifier" &&
            ["window", "globalThis", "self"].includes(callee.object.name) &&
            callee.property.type === "Identifier" &&
            callee.property.name === "fetch");
        if (isFetch) {
          context.report({ node, messageId: "webHttp", data: { source: "fetch", client } });
        }
      },
    };
  },
};
