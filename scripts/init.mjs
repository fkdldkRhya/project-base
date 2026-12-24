// 이 바탕으로 새 프로젝트를 시작한다: pnpm init:project <이름> [--no-db]
//   <이름>    소문자·숫자·- (예: shop-app). 저장소 이름·개발 컨테이너 이름이 된다
//   --no-db   DB 변경 엔진·표 정의·개발 DB 를 뺀다
// 이미 시작한 프로젝트를 다른 PC 에서 받았을 때는 이름 없이 돌린다: 도구를 확인하고 .env.local 만 만든다.
// 의존성을 깔기 전에도 돌 수 있게 node 기본 기능만 쓴다(`node scripts/init.mjs …`).
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BASE = "project-base";
const at = (rel) => join(ROOT, rel);
const read = (rel) => readFileSync(at(rel), "utf8");
const stop = (why) => {
  console.error(why);
  process.exit(1);
};

const args = process.argv.slice(2);
const noDb = args.includes("--no-db");
const name = args.find((a) => !a.startsWith("--"));
const unknown = args.filter((a) => a.startsWith("--") && a !== "--no-db");
if (unknown.length) stop(`Unknown option: ${unknown.join(", ")}`);
if (name && !/^[a-z][a-z0-9-]*$/.test(name)) stop("Name must be lowercase letters, digits, and -");
const current = JSON.parse(read("package.json")).name;
if (!name && current === BASE) stop("Usage: pnpm init:project <name> [--no-db]");
if (name && current !== BASE && current !== name) stop(`Already initialized as ${current}`);

const works = (command) => spawnSync(command, { stdio: "ignore", shell: true }).status === 0;
if (Number(process.versions.node.split(".")[0]) < 24)
  stop(`Node 24 or newer is required (current: ${process.versions.node})`);
if (!works("git --version")) stop("git is required");
if (!works("pnpm --version")) stop("pnpm is required (npm install -g pnpm)");

if (name && current === BASE) {
  for (const rel of ["package.json", "docker-compose.yml", "AGENTS.md"])
    writeFileSync(at(rel), read(rel).replaceAll(BASE, name));
  // 바탕의 MIT 고지는 남기되, 새 프로젝트까지 MIT 라고 말하지 않게 한다(라이선스는 그 프로젝트가 정한다)
  if (existsSync(at("LICENSE"))) renameSync(at("LICENSE"), at(`LICENSE.${BASE}`));
  const pkg = JSON.parse(read("package.json"));
  delete pkg.license;
  delete pkg.description;
  writeFileSync(at("package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  writeFileSync(
    at("README.md"),
    `# ${name}

(무엇을 만드는지 적는다)

## 개발 준비

Node 24 이상, pnpm, git 이 필요하다. DB 를 쓰면 Docker 도 있어야 한다.

\`\`\`bash
node scripts/init.mjs
\`\`\`

날마다 쓰는 명령은 [docs/development.md](docs/development.md), 규칙은 [docs/standards.md](docs/standards.md) 에 있다.
`,
  );
}

if (noDb && existsSync(at("packages/db"))) {
  for (const rel of [
    "packages/db",
    "packages/schema-engine",
    "scripts/db.mjs",
    "docker-compose.yml",
    ".env.local.example",
  ])
    rmSync(at(rel), { recursive: true, force: true });
  const pkg = JSON.parse(read("package.json"));
  for (const key of Object.keys(pkg.scripts)) if (/^(db|infra):/.test(key)) delete pkg.scripts[key];
  writeFileSync(at("package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  // `db:start` ~ `db:end` 표시 사이를 뺀다
  for (const rel of ["docs/development.md", ".github/workflows/ci.yml"])
    writeFileSync(at(rel), read(rel).replace(/^.*db:start.*\n[\s\S]*?^.*db:end.*\n\n?/gm, ""));
  const dbLine = /── db\/AGENTS\.md|── schema-engine\/AGENTS\.md|\*\*DB 구조는 DB 변경 엔진만/;
  const agents = read("AGENTS.md").split("\n");
  writeFileSync(at("AGENTS.md"), agents.filter((l) => !dbLine.test(l)).join("\n"));
}

/** 비어 있는 포트(여러 프로젝트를 한 PC 에서 함께 띄울 수 있게) */
async function freePort(from) {
  for (let port = from; port < from + 200; port++) {
    const free = await new Promise((done) => {
      const s = createServer();
      s.once("error", () => done(false));
      s.listen(port, "127.0.0.1", () => s.close(() => done(true)));
    });
    if (free) return port;
  }
  return stop(`No free port near ${from}`);
}

const usesDb = existsSync(at(".env.local.example"));
if (usesDb && !existsSync(at(".env.local"))) {
  const port = await freePort(54320);
  const text = read(".env.local.example")
    .replace(/^#.*\n/gm, "")
    .replaceAll("change-me", randomBytes(18).toString("hex"))
    .replaceAll("54320", String(port));
  writeFileSync(at(".env.local"), text.trimStart(), { mode: 0o600 });
  console.log(`Created .env.local (PostgreSQL port ${port})`);
}

if (!existsSync(at(".git"))) execFileSync("git", ["init", "-q", "-b", "main"], { cwd: ROOT });
const install = spawnSync("pnpm install", { cwd: ROOT, stdio: "inherit", shell: true });
if (install.status !== 0) stop("pnpm install failed");

if (usesDb && !works("docker info"))
  console.error("Docker is not running. It is needed for the dev DB and pnpm verify.");
console.log(
  [
    "",
    `Ready: ${name ?? current}`,
    ...(usesDb ? ["  pnpm infra:up && pnpm db:apply   start the dev DB and create tables"] : []),
    "  pnpm verify                      run every check",
    "  claude                           then type /project-start to fill in rules and docs",
  ].join("\n"),
);
