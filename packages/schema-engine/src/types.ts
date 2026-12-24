// 엔진 안에서 오가는 모양: DB 에서 읽은 현재 상태(Live*)와 차이(Change).

/** DB 카탈로그에서 읽은 칸. type 은 정규화한 형식(column-type.ts). */
export interface LiveColumn {
  readonly name: string;
  readonly type: string;
  readonly notNull: boolean;
  readonly default: string | null;
  readonly identity: boolean;
  /** 안정 키(주석 표식). 없으면 엔진이 관리하지 않는 칸. */
  readonly key: string | null;
  /** 2단계 변경 중인 칸이면 그 단계 표식(expand). */
  readonly stage: string | null;
}

export interface LiveIndex {
  readonly name: string;
  /** 키 칸 이름 목록(INCLUDE 칸 빼고). 식 자리는 빠진다 — 식 색인이면 보통 비어 있고, 칸과 식이 섞이면 칸만 남는다. */
  readonly columns: readonly string[];
  readonly unique: boolean;
  readonly expression: boolean;
  /** 접근 방식(pg_am.amname — btree·gin 등) */
  readonly method: string;
  /** 식 색인이면 PostgreSQL 이 정규화한 식 글자(pg_get_expr), 아니면 null */
  readonly expressionText: string | null;
  /** 부분 색인 조건(pg_get_expr(indpred)). 없으면 null·생략. 정의의 where 와 견준다(index-where.ts) */
  readonly predicate?: string | null;
  /** INCLUDE 칸 수(indnatts - indnkeyatts). 생략은 0 */
  readonly includeCount?: number;
  /** 기본이 아닌 연산자 클래스가 하나라도 있으면 true(예: jsonb_path_ops). 생략은 false */
  readonly customOpclass?: boolean;
  /** 색인이 기대는 칸 이름 전부(키·INCLUDE·식·조건 — pg_depend). 생략이면 columns 만 안다 */
  readonly refColumns?: readonly string[];
  readonly key: string | null;
}

export interface LiveTable {
  readonly name: string;
  readonly key: string | null;
  readonly columns: readonly LiveColumn[];
  readonly indexes: readonly LiveIndex[];
  /** 기본 키 칸 이름 목록. */
  readonly primaryKey: readonly string[];
  /** 엔진의 더하기 전용 트리거가 모두 걸려 있으면 true(append-only.ts). */
  readonly appendOnly?: boolean;
  /** 행 수. 모르면 null(오프라인 비교) — 분류는 "행이 있다"로 보수적으로 본다. */
  readonly rowCount: number | null;
  /** 표 주인 역할 이름(모르면 undefined) */
  readonly owner?: string;
  /** 주인 밖 역할이 받은 표 권한: 역할 이름(PUBLIC 포함) → 권한 이름 목록 */
  readonly grants?: Readonly<Record<string, readonly string[]>>;
}

/** 역할·권한의 현재 상태(원하는 상태에 역할·권한이 있을 때만 읽는다). */
export interface LiveAccess {
  /** 스키마 주인(스키마가 없으면 null) */
  readonly schemaOwner: string | null;
  /** 엔진의 적용 기록표(아직 없으면 null). canChangeOwner: 지금 접속이 그 주인을 바꿀 수 있는지 */
  readonly applyLog: { readonly owner: string; readonly canChangeOwner: boolean } | null;
  /** 주인 밖 역할이 받은 스키마 권한: 역할 이름 → USAGE·CREATE */
  readonly schemaGrants: Readonly<Record<string, readonly string[]>>;
  /** 원하는 역할 중 있는 것(이름) */
  readonly roles: readonly string[];
  /** 원하는 소속 역할(role)의 소속 줄 */
  readonly members: ReadonlyArray<{
    readonly role: string;
    readonly member: string;
    readonly inherit: boolean;
    readonly set: boolean;
    readonly admin?: boolean;
  }>;
  /** 엔진 함수(이름 → 주인) */
  readonly functions: Readonly<Record<string, string>>;
  /** 관리 함수의 현재 모양(이름 → 본문·SECURITY DEFINER·설정·EXECUTE 받은 역할) */
  readonly functionDefs?: Readonly<
    Record<
      string,
      {
        readonly body: string;
        readonly securityDefiner: boolean;
        readonly config: readonly string[];
        readonly execute: readonly string[];
      }
    >
  >;
}

/** 스키마 안 정렬 규칙(원하는 상태에 있는 이름만 읽는다) */
export interface LiveCollation {
  readonly name: string;
  /** pg_collation.collprovider(i: ICU, c: libc, b: 내장, d: 기본) */
  readonly provider: string;
  readonly locale: string | null;
  readonly deterministic: boolean;
  /** 주인 역할(모르면 undefined) */
  readonly owner?: string;
}

export interface LiveSchema {
  readonly schema: string;
  readonly exists: boolean;
  readonly tables: readonly LiveTable[];
  readonly collations?: readonly LiveCollation[];
  /** 역할·권한(원하는 상태에 access 가 있을 때만) */
  readonly access?: LiveAccess;
}

export type ChangeClass = "safe" | "caution" | "danger";

/** 2단계 변경의 단계: 넓히기(새 칸 추가) → 옮기기(값 복사) → 좁히기(옛 칸 제거·제약). */
export type Phase = "expand" | "move" | "contract";

export type ChangeKind =
  | "create-schema"
  | "create-table"
  | "rename-table"
  | "drop-table"
  | "add-column"
  | "rename-column"
  | "drop-column"
  | "change-type"
  | "set-not-null"
  | "drop-not-null"
  | "set-default"
  | "drop-default"
  | "add-index"
  | "rename-index"
  | "recreate-index"
  | "drop-index"
  | "add-append-only"
  | "drop-append-only"
  | "create-role"
  | "create-function"
  | "create-collation"
  | "set-owner"
  | "grant"
  | "revoke"
  | "grant-membership"
  | "revoke-membership"
  | "unsupported";

export interface ChangeStep {
  readonly phase?: Phase;
  readonly sql: readonly string[];
}

export interface Impact {
  /** 표의 행 수(모르면 null). */
  readonly rows: number | null;
  /** 실제로 영향받는 행 수(NULL 인 행, 길이가 넘치는 행 등). 계산하지 않았으면 undefined. */
  readonly affected?: number | null;
  readonly note?: string;
}

export interface Change {
  /** 안정 변경 키. 이름이 아니라 키로 만들어 스키마가 달라도 같다. 승인 기록이 이 키를 쓴다. */
  readonly key: string;
  readonly kind: ChangeKind;
  readonly class: ChangeClass;
  /** 사람이 읽는 대상(표.칸 이름). */
  readonly target: string;
  readonly summary: string;
  readonly steps: readonly ChangeStep[];
  readonly impact: Impact;
  /** 영향 행 수를 세는 SQL(SELECT count(*) …). 미리보기 때 돌린다. */
  readonly impactSql?: string;
  /** true 면 영향 행이 하나라도 있거나 세지 못했을 때 할 수 없는 변경(겹친 값이 있는 유일 색인) — 적용은 아무것도 하기 전에 멈춘다. */
  readonly blockedByAffected?: boolean;
  /** false 면 엔진이 자동으로 할 수 없는 변경(승인이 있어도 적용하지 않는다). */
  readonly applicable: boolean;
  /** 미리보기 알림(unmanagedNotes 가 모은다). 예: 이 변경이 지우는 칸과 함께 사라지는 색인 */
  readonly notes?: readonly string[];
}
