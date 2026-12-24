// 사람이 읽는 출력: 미리보기 표(분류·변경 키·대상·영향 행·내용 + DDL), 적용 결과, 검사 결과.
import type { CheckReport } from "./check.js";
import type { SchemaApplyResult, SchemaPlan } from "./engine.js";
import type { Change, ChangeClass } from "./types.js";

export const CLASS_LABEL: Record<ChangeClass, string> = {
  safe: "safe",
  caution: "caution",
  danger: "danger",
};

function impactText(c: Change): string {
  const rows = c.impact.rows === null ? "?" : String(c.impact.rows);
  const affected = c.impact.affected;
  return affected === undefined || affected === null
    ? `${rows} rows`
    : `${affected} of ${rows} rows`;
}

function pad(text: string, width: number): string {
  // 한글은 두 칸 너비로 센다.
  const w = [...text].reduce((n, ch) => n + (/[ᄀ-ￜ]/.test(ch) ? 2 : 1), 0);
  return text + " ".repeat(Math.max(1, width - w));
}

export function formatPlan(plan: SchemaPlan): string[] {
  const count = (k: ChangeClass) => plan.changes.filter((c) => c.class === k).length;
  const lines = [
    `[schema ${plan.schema}] ${plan.changes.length} changes (safe ${count("safe")}, caution ${count("caution")}, danger ${count("danger")})`,
  ];
  if (plan.changes.length === 0) lines.push("  No changes");
  else {
    const keyW = Math.max(10, ...plan.changes.map((c) => c.key.length + 2));
    const tW = Math.max(8, ...plan.changes.map((c) => c.target.length + 2));
    lines.push(
      `  ${pad("Class", 9)}${pad("Key", keyW)}${pad("Target", tW)}${pad("Impact", 18)}Summary`,
    );
    for (const c of plan.changes) {
      lines.push(
        `  ${pad(CLASS_LABEL[c.class], 9)}${pad(c.key, keyW)}${pad(c.target, tW)}${pad(impactText(c), 18)}${c.summary}`,
      );
      for (const s of c.steps) {
        const tag = s.phase ? `[${s.phase}] ` : "";
        for (const sql of s.sql) lines.push(`        ${tag}${sql.replace(/\n\s*/g, " ")};`);
      }
      if (!c.applicable) lines.push("        (Cannot auto-apply — manual migration required)");
      if (c.impact.note) lines.push(`        Note: ${c.impact.note}`);
    }
  }
  for (const n of plan.notes) lines.push(`  Note: ${n}`);
  return lines;
}

const STATUS_LABEL: Record<SchemaApplyResult["status"], string> = {
  unchanged: "unchanged",
  applied: "applied",
  blocked: "partially skipped",
  partial: "stopped mid-phase",
  failed: "failed",
};

const SKIP_LABEL = {
  "not-approved": "no approval record",
  "approval-used": "approval already used — approve again",
  "class-not-allowed": "class excluded from this run",
  unsupported: "cannot auto-apply",
  stopped: "after stop phase",
} as const;

export function formatApplyResult(r: SchemaApplyResult): string[] {
  const lines = [`[schema ${r.schema}] ${STATUS_LABEL[r.status]} — applied ${r.applied.length}`];
  for (const s of r.skipped) {
    lines.push(
      `  Skipped (${SKIP_LABEL[s.reason]}): ${CLASS_LABEL[s.change.class]} ${s.change.key}`,
    );
  }
  if (r.status === "failed")
    lines.push(`  Failed change: ${r.failedChange ?? "?"} — ${r.error ?? ""}`);
  return lines;
}

export function formatCheck(report: CheckReport): string[] {
  const lines: string[] = [];
  const list = (title: string, cs: readonly Change[]) => {
    if (cs.length === 0) return;
    lines.push(`${title}: ${cs.length}`);
    for (const c of cs) lines.push(`  ${CLASS_LABEL[c.class]} ${c.key} — ${c.summary}`);
  };
  list("Unapproved danger changes", report.unapprovedDanger);
  list("Unsupported changes", report.unsupported);
  list("Approved danger changes", report.approvedDanger);
  list("Caution changes", report.caution);
  lines.push(
    report.ok
      ? "Check passed"
      : "Check failed: approval record required for danger changes above (app-schema approve)",
  );
  return lines;
}
