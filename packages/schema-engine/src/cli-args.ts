// 명령줄 인자 읽기: --이름 값, --이름=값, --깃발. 같은 이름을 여러 번 쓰거나 쉼표로 이어도 된다.

export interface ParsedArgs {
  value(name: string): string | undefined;
  list(name: string): string[];
  flag(name: string): boolean;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const values = new Map<string, string[]>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq > 0) {
      const name = arg.slice(2, eq);
      values.set(name, [...(values.get(name) ?? []), arg.slice(eq + 1)]);
      continue;
    }
    const name = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      values.set(name, [...(values.get(name) ?? []), next]);
      i++;
    } else {
      flags.add(name);
    }
  }
  return {
    value: (name) => values.get(name)?.at(-1),
    list: (name) =>
      (values.get(name) ?? [])
        .flatMap((v) => v.split(","))
        .map((v) => v.trim())
        .filter(Boolean),
    flag: (name) => flags.has(name),
  };
}
