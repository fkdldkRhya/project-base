// 무거운 명령(pnpm verify·pnpm e2e·통합 시험)을 이 컴퓨터에서 한 번에 하나만 돌린다.
//   여러 세션이 함께 돌리면 시험 컨테이너가 수십 개 떠 DB 시험이 시간 초과·연결 끊김으로 지고(가짜 실패),
//   모두 느려진다(docs/engineering-notes.md 「바쁜 기계에서 통합 시험이 가끔 시간 초과로 실패한다」).
//   쓰는 법: node scripts/heavy.mjs <명령…>   (pnpm verify·pnpm e2e 는 이미 이것으로 돈다, 그 밖은 `pnpm heavy <명령>`)
//   자물쇠는 git 공용 폴더(모든 worktree 가 같이 본다)의 app-heavy.lock 파일이다. 잡은 쪽이 끝나면 지운다.
//   잡은 프로세스가 죽었으면(남은 자물쇠) 치우고 잡는다. 안에서 다시 부르면(APP_HEAVY_LOCK) 기다리지 않고 바로 돈다.
import { spawn, execFileSync } from "node:child_process";
import { openSync, readFileSync, rmSync, writeSync, closeSync } from "node:fs";
import { resolve } from "node:path";

const cmd = process.argv.slice(2);
if (cmd.length === 0) {
  console.error("Usage: node scripts/heavy.mjs <command...>");
  process.exit(2);
}

/** 기다리며 다시 볼 간격(조정 가능) */
const POLL_MS = 3_000;
/** 기다리는 중 안내를 다시 찍는 간격 */
const NOTE_MS = 60_000;

const lockPath = resolve(
  execFileSync("git", ["rev-parse", "--git-common-dir"], { encoding: "utf8" }).trim(),
  "app-heavy.lock",
);

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

function holder() {
  try {
    return JSON.parse(readFileSync(lockPath, "utf8"));
  } catch {
    return null;
  }
}

function tryLock() {
  try {
    const fd = openSync(lockPath, "wx");
    const me = { pid: process.pid, cmd: cmd.join(" "), cwd: process.cwd(), since: new Date() };
    writeSync(fd, JSON.stringify(me));
    closeSync(fd);
    return true;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    const h = holder();
    // 잡은 프로세스가 없거나(남은 자물쇠) 쓰다 만 파일이면 치우고 다시 잡는다
    if (!h || typeof h.pid !== "number" || !alive(h.pid)) {
      rmSync(lockPath, { force: true });
      return tryLock();
    }
    return false;
  }
}

function release() {
  if (holder()?.pid === process.pid) rmSync(lockPath, { force: true });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function acquire() {
  const start = Date.now();
  let noted = 0;
  while (!tryLock()) {
    if (Date.now() - noted >= NOTE_MS) {
      const h = holder();
      const min = Math.round((Date.now() - start) / 60_000);
      console.error(
        `[heavy] Waiting for another heavy command (${min}m): ${h?.cmd ?? "?"} (pid ${h?.pid}, ${h?.cwd ?? ""})`,
      );
      noted = Date.now();
    }
    await sleep(POLL_MS);
  }
}

if (process.env.APP_HEAVY_LOCK) {
  run(false);
} else {
  await acquire();
  run(true);
}

function run(owned) {
  const child = spawn(cmd.join(" "), {
    shell: true,
    stdio: "inherit",
    env: { ...process.env, APP_HEAVY_LOCK: String(process.pid) },
  });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(sig, () => child.kill(sig));
  }
  child.on("exit", (code, signal) => {
    if (owned) release();
    process.exit(code ?? (signal ? 1 : 0));
  });
}
