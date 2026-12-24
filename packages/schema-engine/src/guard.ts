// 감시 명령의 안전장치: 로컬 개발 DB 에만 붙는다.
// 조건 둘 다 맞아야 시작한다. ① 주소가 localhost / 127.0.0.1 / ::1 ② 개발 환경 표시 APP_ENV=development
// 주소는 글자의 호스트와 pg 가 실제로 붙을 호스트를 함께 본다 — `?host=` 질의 인자가 앞의 호스트를 덮는다.
import pg from "pg";

export const DEV_MARKER_ENV = "APP_ENV";
export const DEV_MARKER_VALUE = "development";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export class WatchRefusedError extends Error {
  override name = "WatchRefusedError";
}

/** 접속 정보를 지운 주소(로그·오류 출력용). */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ""}${u.pathname}`;
  } catch {
    return "(invalid URL)";
  }
}

export function assertLocalDevTarget(
  dbUrl: string,
  env: Readonly<Record<string, string | undefined>>,
): void {
  if (env[DEV_MARKER_ENV] !== DEV_MARKER_VALUE) {
    throw new WatchRefusedError(
      `Watch refused: missing development marker (${DEV_MARKER_ENV}=${DEV_MARKER_VALUE} required)`,
    );
  }
  let hosts: string[];
  try {
    // Client 를 만들기만 하면 접속하지 않는다
    hosts = [new URL(dbUrl).hostname, new pg.Client({ connectionString: dbUrl }).host];
  } catch {
    throw new WatchRefusedError("Watch refused: invalid database URL");
  }
  if (!hosts.every((h) => LOCAL_HOSTS.has(h))) {
    throw new WatchRefusedError(
      `Watch refused: not a local dev DB (${redactUrl(dbUrl)}, connects to ${hosts[1]}). Only localhost or 127.0.0.1 is allowed`,
    );
  }
}
