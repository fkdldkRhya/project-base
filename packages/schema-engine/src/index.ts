// @app/schema-engine — DB 변경 엔진. ORM 자동 동기화 대신 이것이 DB 를 바꾼다.
//
// 원하는 상태(선언 모델, 안정 키) ↔ DB 카탈로그를 안정 키로 비교해 차이만 만든다.
// 안정 키는 COMMENT ON 표식(`app:key=…`)으로 DB 에 남는다(markers.ts 설명).
// 분류: 안전(바로 적용) / 주의(미리보기·영향 행 수 뒤 적용) / 위험(승인 기록 없이는 적용 안 함).

export const SCHEMA_ENGINE_PACKAGE = "@app/schema-engine";

export type {
  AccessModel,
  CollationDef,
  ColumnDef,
  DesiredModel,
  FunctionDef,
  IndexCondition,
  IndexDef,
  IndexExpression,
  IndexMethod,
  ModelSource,
  RoleDef,
  TableDef,
  TablePrivilege,
} from "./model.js";
export {
  INDEX_METHODS,
  ModelError,
  resolveModel,
  TABLE_PRIVILEGES,
  validateModel,
} from "./model.js";
export { createRoleSql } from "./access.js";
export type {
  Change,
  ChangeClass,
  ChangeKind,
  ChangeStep,
  Impact,
  LiveAccess,
  LiveCollation,
  LiveSchema,
  Phase,
} from "./types.js";
export { compareTypes, normalizeType } from "./column-type.js";
export { diffSchema, DEFAULT_BIG_INDEX_ROWS, type DiffOptions } from "./diff.js";
export { liveFromModel } from "./live.js";
export { introspectSchema } from "./introspect.js";
export { connectDb, type Db } from "./db.js";
export {
  applyAll,
  applySchema,
  planSchema,
  type ApplyOptions,
  type MultiApplyResult,
  type SchemaApplyResult,
  type SchemaPlan,
  type SkipReason,
} from "./engine.js";
export { readApplyLog, type LogEntry } from "./log.js";
export {
  ApprovalError,
  DEFAULT_APPROVALS_DIR,
  loadApprovals,
  writeApproval,
  type Approval,
  type Approvals,
} from "./approvals.js";
export { checkChanges, type CheckReport } from "./check.js";
export { assertLocalDevTarget, WatchRefusedError, DEV_MARKER_ENV } from "./guard.js";
export { startWatch, type WatchEvent, type WatchHandle, type WatchOptions } from "./watch.js";
export { formatApplyResult, formatCheck, formatPlan } from "./format.js";
export { loadModelFile } from "./load-model.js";
export { runCli, usage, type CliDeps, type CliIo } from "./cli.js";
