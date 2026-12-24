// CI 검사: 승인 기록 없는 위험 변경이 있으면 실패, 주의 변경은 목록으로 보고한다.
import type { Approvals } from "./approvals.js";
import type { Change } from "./types.js";

export interface CheckReport {
  readonly ok: boolean;
  readonly unapprovedDanger: readonly Change[];
  readonly approvedDanger: readonly Change[];
  /** 엔진이 자동으로 할 수 없는 변경(승인이 있어도 실패). */
  readonly unsupported: readonly Change[];
  readonly caution: readonly Change[];
}

/** 여러 스키마의 변경을 변경 키로 합쳐 검사한다. */
export function checkChanges(changes: readonly Change[], approvals: Approvals): CheckReport {
  const unique = [...new Map(changes.map((c) => [c.key, c])).values()];
  const danger = unique.filter((c) => c.class === "danger" && c.applicable);
  const unapprovedDanger = danger.filter((c) => !approvals.has(c.key));
  const unsupported = unique.filter((c) => !c.applicable);
  return {
    ok: unapprovedDanger.length === 0 && unsupported.length === 0,
    unapprovedDanger,
    approvedDanger: danger.filter((c) => approvals.has(c.key)),
    unsupported,
    caution: unique.filter((c) => c.class === "caution"),
  };
}
