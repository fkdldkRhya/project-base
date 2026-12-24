// 안정 키를 DB 에 남기는 방법과 SQL 이름 감싸기.
//
// 안정 키 기록 방식(설계):
// - 엔진이 관리하는 표·칸·색인에는 PostgreSQL 주석(COMMENT ON TABLE / COLUMN / INDEX)으로
//   `app:key=<안정 키>` 표식을 단다. 주석은 OID(칸은 attnum)에 붙으므로 누가 손으로 이름을 바꿔도
//   키가 따라가고, 엔진은 그것을 이름 바꾸기로 잡는다. 별도 메타 표가 어긋날 일이 없다.
// - 2단계 변경(넓히기→옮기기→좁히기) 중인 새 칸에는 `app:key=<키>;stage=expand` 를 단다.
//   좁히기 단계가 끝나면 `app:key=<키>` 로 바뀐다. 중간에 멈춰도 다음 실행이 이어서 한다.
// - 표식이 없는 표·칸·색인은 엔진이 관리하지 않는 것으로 보고 건드리지 않는다(미리보기에 알림).
// - 적용 기록표 `_app_schema_log` 는 스키마마다 하나 있고 엔진 자신의 것이다(log.ts).

const PREFIX = "app:key=";

export interface Marker {
  readonly key: string;
  readonly stage: string | null;
}

export function markerText(key: string, stage?: string): string {
  return stage ? `${PREFIX}${key};stage=${stage}` : `${PREFIX}${key}`;
}

export function parseMarker(comment: string | null | undefined): Marker | null {
  if (!comment) return null;
  const m = /^app:key=([^;\s]+)(?:;stage=([a-z]+))?$/.exec(comment.trim());
  return m?.[1] ? { key: m[1], stage: m[2] ?? null } : null;
}

/** SQL 이름을 큰따옴표로 감싼다. */
export function ident(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function qualified(schema: string, name: string): string {
  return `${ident(schema)}.${ident(name)}`;
}

/** SQL 문자열 상수. */
export function literal(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

export const LOG_TABLE = "_app_schema_log";
