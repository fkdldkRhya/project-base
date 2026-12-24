// 시험용 컨테이너 치우기 — 끊긴 시험 실행이 남긴 컨테이너가 쌓이지 않게 한다(api·db·schema-engine 시험 도우미가 같이 쓴다).
//
// 시험 컨테이너 이름은 「앞머리 + … + -<pid>」 꼴이다(pid = 컨테이너를 띄운 시험 프로세스).
// 실행이 끊기면 testcontainers 의 정리기(Ryuk)가 치워야 하는데, 오래 떠 있는 다른 프로세스(데모 서버 등)의 정리기를
// 같이 쓰면 그 프로세스가 끝날 때까지 남는다. 그래서 새 컨테이너를 띄우기 전에, 이름 끝의 pid 가 이미 없는 프로세스인
// 시험 컨테이너를 지운다(익명 볼륨까지). 이름이 `app-…-it-<pid>` 꼴이 아닌 컨테이너는 건드리지 않는다.
// 늘 최선만 한다: docker 명령이 없거나 실패해도 시험을 막지 않는다.
import { execFileSync } from "node:child_process";

const DOCKER_TIMEOUT_MS = 15_000;

/** 시험 컨테이너 이름(`app-<패키지>-it-<pid>`)이면 그 끝의 pid, 아니면 null */
export function testContainerPid(name) {
  const m = /^app-[\w-]+-it-(\d+)$/.exec(name);
  if (!m) return null;
  const pid = Number(m[1]);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

/** 그 pid 의 프로세스가 아직 있는지(없다는 답(ESRCH)일 때만 없다고 본다 — 남의 프로세스(EPERM)는 있는 것) */
export function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return !(e && typeof e === "object" && "code" in e && e.code === "ESRCH");
  }
}

let swept = false;

/**
 * 죽은 시험 프로세스가 남긴 컨테이너를 지운다(`docker rm -f -v`). 프로세스마다 한 번만 돈다.
 * 지운 이름을 돌려준다(시험·기록용). docker 가 없거나 실패하면 빈 목록.
 */
export function sweepDeadTestContainers(options = {}) {
  if (swept && !options.force) return [];
  swept = true;
  const alive = options.alive ?? processAlive;
  let names;
  try {
    names = execFileSync("docker", ["ps", "-a", "--format", "{{.Names}}"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: DOCKER_TIMEOUT_MS,
    })
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
  const dead = names.filter((n) => {
    const pid = testContainerPid(n);
    return pid !== null && !alive(pid);
  });
  if (dead.length === 0) return [];
  try {
    execFileSync("docker", ["rm", "-f", "-v", ...dead], {
      stdio: "ignore",
      timeout: DOCKER_TIMEOUT_MS,
    });
  } catch {
    // 이미 지워졌거나 docker 가 바쁘면 다음 실행이 다시 치운다.
  }
  return dead;
}

/** 같은 이름의 남은 컨테이너를 지운다(익명 볼륨까지). 없으면 그만이다. */
export function removeTestContainer(name) {
  try {
    execFileSync("docker", ["rm", "-f", "-v", name], {
      stdio: "ignore",
      timeout: DOCKER_TIMEOUT_MS,
    });
  } catch {
    // 남은 컨테이너가 없으면 그만이다.
  }
}
