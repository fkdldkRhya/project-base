// lib.mjs 의 꼴(웹 단위 시험이 TypeScript 에서 가져다 쓴다).
export declare const REVIEW_SUBJECT: RegExp;
export declare const RANGE_TRAILER: RegExp;
export interface PushFacts {
  unpushed: number;
  subject?: string;
  emptyCommit?: boolean;
  range?: { from: string; to: string } | null;
  parent?: string | null;
  merge?: boolean;
  fromPushed?: boolean;
  fromIsAncestor?: boolean;
}
export declare function rangeOf(body: string): { from: string; to: string } | null;
export declare function judgePush(f: PushFacts): { ok: boolean; why: string };
export declare function checkTip(tip: string, cwd?: string): { ok: boolean; why: string };
