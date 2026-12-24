// 위험 변경 승인 기록 파일. 저장소 안 승인 기록 폴더(기본 db/approvals)에 변경 하나당 JSON 파일 하나.
// 내용: 변경 키, 누가, 언제, 사유. 적용은 승인 기록이 있는 위험 변경만 한다.
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface Approval {
  readonly changeKey: string;
  readonly approvedBy: string;
  /** ISO 8601 시각 */
  readonly approvedAt: string;
  readonly reason: string;
}

export type Approvals = ReadonlyMap<string, Approval>;

export const DEFAULT_APPROVALS_DIR = "db/approvals";

export class ApprovalError extends Error {
  override name = "ApprovalError";
}

function isNonEmpty(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function checkApproval(v: unknown, where: string): Approval {
  const o = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  const missing = ["changeKey", "approvedBy", "approvedAt", "reason"].filter(
    (f) => !isNonEmpty(o[f]),
  );
  if (missing.length > 0)
    throw new ApprovalError(`Invalid approval record (${where}): missing ${missing.join(", ")}`);
  if (Number.isNaN(Date.parse(o.approvedAt as string)))
    throw new ApprovalError(`Invalid approval timestamp (${where})`);
  return {
    changeKey: o.changeKey as string,
    approvedBy: o.approvedBy as string,
    approvedAt: o.approvedAt as string,
    reason: o.reason as string,
  };
}

/** 파일 이름: 사람이 알아볼 부분 + 키 해시(충돌 방지). */
export function approvalFileName(changeKey: string): string {
  const slug = changeKey.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80);
  const hash = createHash("sha256").update(changeKey).digest("hex").slice(0, 8);
  return `${slug}.${hash}.json`;
}

export interface NewApproval {
  readonly changeKey: string;
  readonly approvedBy: string;
  readonly reason: string;
  readonly approvedAt?: Date;
}

/** 승인 기록 파일을 쓰고 경로를 돌려준다. */
export async function writeApproval(dir: string, a: NewApproval): Promise<string> {
  const record = checkApproval(
    {
      changeKey: a.changeKey,
      approvedBy: a.approvedBy,
      reason: a.reason,
      approvedAt: (a.approvedAt ?? new Date()).toISOString(),
    },
    a.changeKey,
  );
  await mkdir(dir, { recursive: true });
  const path = join(dir, approvalFileName(record.changeKey));
  await writeFile(path, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  return path;
}

/** 폴더의 승인 기록을 모두 읽는다. 폴더가 없으면 빈 목록, 잘못된 파일은 오류. */
export async function loadApprovals(dir: string): Promise<Map<string, Approval>> {
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw e;
  }
  const out = new Map<string, Approval>();
  for (const f of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(join(dir, f), "utf8"));
    } catch {
      throw new ApprovalError(`Failed to read approval record: ${f}`);
    }
    const a = checkApproval(parsed, f);
    out.set(a.changeKey, a);
  }
  return out;
}
