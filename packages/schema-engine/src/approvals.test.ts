import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ApprovalError, loadApprovals, writeApproval } from "./approvals.js";
import { assertLocalDevTarget, WatchRefusedError } from "./guard.js";

const tmp = () => mkdtempSync(join(tmpdir(), "app-approvals-"));

describe("approval records", () => {
  it("writes and reads back key, who, when, reason", async () => {
    const dir = tmp();
    const at = new Date("2026-10-25T01:02:03.000Z");
    await writeApproval(dir, {
      changeKey: "drop-column:orders.qty",
      approvedBy: "구축사 홍길동",
      reason: "안 쓰는 칸",
      approvedAt: at,
    });
    const approvals = await loadApprovals(dir);
    expect(approvals.get("drop-column:orders.qty")).toEqual({
      changeKey: "drop-column:orders.qty",
      approvedBy: "구축사 홍길동",
      approvedAt: at.toISOString(),
      reason: "안 쓰는 칸",
    });
  });

  it("missing directory means no approvals", async () => {
    expect((await loadApprovals(join(tmp(), "nope"))).size).toBe(0);
  });

  it("rejects approvals without who or reason", async () => {
    await expect(
      writeApproval(tmp(), { changeKey: "drop-table:x", approvedBy: "", reason: "r" }),
    ).rejects.toThrow(ApprovalError);
    await expect(
      writeApproval(tmp(), { changeKey: "drop-table:x", approvedBy: "a", reason: " " }),
    ).rejects.toThrow(ApprovalError);
  });

  it("a broken record file is an error, not silently ignored", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "bad.json"), JSON.stringify({ changeKey: "x" }));
    await expect(loadApprovals(dir)).rejects.toThrow(ApprovalError);
  });
});

describe("watch guard", () => {
  const dev = { APP_ENV: "development" };
  it.each([
    "postgresql://u:change-me@localhost:5432/app_dev",
    "postgres://u:change-me@127.0.0.1:55432/app_dev",
  ])("allows local dev DB %s", (url) => {
    expect(() => assertLocalDevTarget(url, dev)).not.toThrow();
  });

  it("refuses a non-local host", () => {
    expect(() => assertLocalDevTarget("postgresql://u:change-me@db.example.com/app", dev)).toThrow(
      WatchRefusedError,
    );
  });

  it("refuses when a query parameter points the connection elsewhere", () => {
    for (const host of ["db.example.com", "/var/run/postgresql"])
      expect(() =>
        assertLocalDevTarget(
          `postgresql://u:change-me@localhost:5432/app?host=${encodeURIComponent(host)}`,
          dev,
        ),
      ).toThrow(WatchRefusedError);
  });

  it("refuses without the development marker", () => {
    expect(() => assertLocalDevTarget("postgresql://u:change-me@localhost/app", {})).toThrow(
      WatchRefusedError,
    );
    expect(() =>
      assertLocalDevTarget("postgresql://u:change-me@localhost/app", { APP_ENV: "production" }),
    ).toThrow(WatchRefusedError);
  });

  it("does not echo credentials in the refusal message", () => {
    try {
      assertLocalDevTarget("postgresql://user:change-me@db.example.com/app", dev);
    } catch (e) {
      expect(String(e)).not.toContain("change-me");
    }
  });
});
