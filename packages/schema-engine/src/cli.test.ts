import { describe, expect, it } from "vitest";
import { parseArgs } from "./cli-args.js";
import { runCli, usage } from "./cli.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
}

const deps = { env: {}, cwd: process.cwd() };

describe("app-schema cli", () => {
  it("prints usage with no arguments", async () => {
    const c = capture();
    expect(await runCli([], c.io, deps)).toBe(0);
    expect(c.out.join("\n")).toBe(usage());
  });

  it("lists all commands in usage", () => {
    for (const command of ["preview", "apply", "watch", "approve", "check", "snapshot"]) {
      expect(usage()).toContain(command);
    }
  });

  it("rejects unknown commands", async () => {
    const c = capture();
    expect(await runCli(["nope"], c.io, deps)).toBe(1);
  });

  it("asks for a DB URL instead of guessing", async () => {
    const c = capture();
    expect(await runCli(["preview", "--model", "m.json", "--schema", "a"], c.io, deps)).toBe(1);
    expect(c.err.join("\n")).toContain("DATABASE_URL");
  });

  it("approve requires key, who and reason", async () => {
    const c = capture();
    expect(await runCli(["approve", "--key", "drop-table:x"], c.io, deps)).toBe(1);
  });
});

describe("parseArgs", () => {
  it("parses flags, repeated and comma lists", () => {
    const a = parseArgs(["--schema", "a,b", "--schema", "c", "--safe-only", "--model=m.json"]);
    expect(a.list("schema")).toEqual(["a", "b", "c"]);
    expect(a.flag("safe-only")).toBe(true);
    expect(a.value("model")).toBe("m.json");
    expect(a.value("missing")).toBeUndefined();
  });
});
