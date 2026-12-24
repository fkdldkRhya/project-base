// 금지 패턴 검사기. 커밋 전 훅(.husky/pre-commit), pnpm verify 안의 guard:scan,
// Claude Code 훅(.claude/hooks)이 모두 이 모듈 하나를 쓴다.
//
// 규칙(id):
//   orm-auto-sync  ORM 자동 동기화 켜기·스키마 생성기 호출. DB 구조는 packages/schema-engine 만 바꾼다.
//   name-join      이름 글자로 조인·매칭(project.config.js 의 forbidNameJoin 이 켜졌을 때만).
//                  업무 이름이 아니면 줄에 `guard-allow: name-join` 을 단다.
//   secret         비밀값(개인 키, AWS 키, 토큰, 비밀번호가 든 접속 문자열). 자리표시 값은 통과한다.
//   env-file       .env, .env.local 같은 실제 접속 값 파일(…example 은 통과).
//
// 결과에는 규칙 id·파일·줄 번호만 담는다. 비밀값 자체는 결과에 넣지 않는다.
import project from "../project.config.js";

// 검사하지 않는 경로(외부 코드·잠금 파일).
const SKIP_PATHS = [/^vendor\//, /(^|\/)node_modules\//, /^pnpm-lock\.yaml$/];

// 코드 규칙(orm-auto-sync, name-join)을 거는 경로.
const CODE_PATH = /^(apps|packages)\/.+\.(c|m)?(j|t)sx?$|^(apps|packages)\/.+\/package\.json$/;
const SCHEMA_ENGINE_PATH = /^packages\/schema-engine\//;
// 검사기 자신과 그 시험은 금지 패턴을 규칙·견본으로 품고 있으므로 코드 규칙에서 뺀다(비밀값 규칙은 건다).
const GUARD_SELF_PATH = /^packages\/config\/(guard|test)\//;
const ALLOW_NAME_JOIN = /guard-allow:\s*name-join/;

// 비밀번호 자리표시 값으로 인정하는 것.
const PLACEHOLDER =
  /^(change[-_]?me[\w-]*|changeme|password|pass|secret|example[\w-]*|placeholder|dummy|test|postgres|redis|xxx+|\*+|\.\.\.|<[^>]*>|\$\{[^}]*\}|\$\{\{[^}]*\}\}|\$[A-Z_][A-Z0-9_]*|%[A-Z_]+%|\{\{[^}]*\}\})$/i;

const NAME_JOIN = "이름 글자로 잇거나 매칭하지 않는다. 내부 id 로 잇는다";
const LINE_RULES = [
  {
    id: "orm-auto-sync",
    scope: "code",
    re: /\bsynchronize\s*:\s*true\b/,
    message: "ORM 자동 동기화(synchronize)를 켜지 않는다",
  },
  {
    id: "orm-auto-sync",
    scope: "code-outside-schema-engine",
    re: /\b(getSchemaGenerator|schemaGenerator|SchemaGenerator)\b|\.(updateSchema|createSchema|refreshDatabase|dropSchema|ensureDatabase)\s*\(/,
    message: "스키마 생성기·스키마 갱신은 packages/schema-engine 만 쓴다",
  },
  {
    id: "orm-auto-sync",
    scope: "code",
    re: /\bmikro-orm(-esm)?\s+schema:(update|create|fresh|drop)\b|\bprisma\s+db\s+push\b|\btypeorm\s+schema:sync\b|\bdrizzle-kit\s+push\b/,
    message: "ORM 명령으로 스키마를 바꾸지 않는다(DB 변경 엔진을 쓴다)",
  },
  {
    id: "name-join",
    scope: "code",
    re: /\bON\s+["`]?\w+["`]?\.["`]?\w*(name|_nm)["`]?\s*=\s*["`]?\w+["`]?\.["`]?\w*(name|_nm)\b/i,
    message: NAME_JOIN,
  },
  {
    id: "name-join",
    scope: "code",
    re: /[Jj]oin\w*\(\s*(["'`])[^"'`]+\1\s*,\s*(["'`])[\w.]*(name|_nm)\2\s*,\s*(["'`]=["'`]\s*,\s*)?(["'`])[\w.]*(name|_nm)\5/,
    message: NAME_JOIN,
  },
  {
    id: "name-join",
    scope: "code",
    re: /\b\w+(\??\.\w+)*\??\.(name|\w+Name)\s*===?\s*\w+(\??\.\w+)*\??\.(name|\w+Name)\b/,
    message: NAME_JOIN,
  },
  {
    id: "secret",
    scope: "all",
    re: /-----BEGIN ((RSA|EC|DSA|OPENSSH|PGP|ENCRYPTED) )?PRIVATE KEY( BLOCK)?-----/,
    message: "개인 키를 커밋하지 않는다",
  },
  {
    id: "secret",
    scope: "all",
    re: /\b(AKIA|ASIA)(?!\w*EXAMPLE)[0-9A-Z]{16}\b/,
    message: "AWS 접근 키를 커밋하지 않는다",
  },
  {
    id: "secret",
    scope: "all",
    re: /aws_secret_access_key\s*[=:]\s*["']?(?![\w/+=]*EXAMPLE)[A-Za-z0-9/+=]{40}\b/i,
    message: "AWS 비밀 키를 커밋하지 않는다",
  },
  {
    id: "secret",
    scope: "all",
    re: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bsk-ant-[A-Za-z0-9_-]{20,}/,
    message: "API 토큰을 커밋하지 않는다",
  },
];

// 비밀번호가 든 접속 문자열. 비밀번호가 자리표시 값이면 통과한다.
const URL_CREDENTIAL =
  /\b(postgres(?:ql)?|mysql|mariadb|mssql|sqlserver|mongodb(?:\+srv)?|rediss?|amqps?):\/\/([^\s:/@"'`]*):([^\s@/"'`]+)@/gi;
const KV_PASSWORD = /(?:^|[;"'`\s])(?:password|pwd)\s*=\s*([^;"'`\s]+)/gi;
const KV_CONTEXT = /\b(server|data source|host|uid|user id)\s*=/i;

function scopeApplies(scope, path) {
  if (scope === "all") return true;
  if (!CODE_PATH.test(path) || GUARD_SELF_PATH.test(path)) return false;
  if (scope === "code-outside-schema-engine") return !SCHEMA_ENGINE_PATH.test(path);
  return true;
}

function credentialFindings(line) {
  const values = [...line.matchAll(URL_CREDENTIAL)].map((m) => m[3]);
  if (KV_CONTEXT.test(line)) values.push(...[...line.matchAll(KV_PASSWORD)].map((m) => m[1]));
  return values
    .filter((v) => !PLACEHOLDER.test(v))
    .map(() => "접속 문자열에 비밀번호를 넣지 않는다");
}

export function isEnvFile(path) {
  const base = path.split("/").pop() ?? "";
  return /^\.env(\..+)?$/.test(base) && !/\.(example|sample|template)$/.test(base);
}

export function shouldSkip(path) {
  return SKIP_PATHS.some((re) => re.test(path));
}

/**
 * 파일 하나를 검사한다.
 * @param {string} path 저장소 뿌리 기준 경로(슬래시 구분)
 * @param {string} text 파일 내용
 * @param {{ forbidNameJoin: boolean }} [config]
 * @returns {{ rule: string, path: string, line: number, message: string }[]}
 */
export function scanText(path, text, config = project) {
  if (shouldSkip(path)) return [];
  const findings = [];
  if (isEnvFile(path)) {
    findings.push({
      rule: "env-file",
      path,
      line: 0,
      message: "실제 접속 값 파일(.env*)을 커밋하지 않는다. 견본은 *.example 로 둔다",
    });
  }
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.length > 5000) return; // 압축된 한 줄 자료는 건너뛴다
    for (const rule of LINE_RULES) {
      if (rule.id === "name-join" && (!config.forbidNameJoin || ALLOW_NAME_JOIN.test(line)))
        continue;
      if (scopeApplies(rule.scope, path) && rule.re.test(line)) {
        findings.push({ rule: rule.id, path, line: i + 1, message: rule.message });
      }
    }
    for (const message of credentialFindings(line)) {
      findings.push({ rule: "secret", path, line: i + 1, message });
    }
  });
  return findings;
}

export function formatFindings(findings) {
  return findings
    .map((f) => `  [${f.rule}] ${f.path}${f.line ? `:${f.line}` : ""} — ${f.message}`)
    .join("\n");
}
