// 칸 형식 정규화와 넓히기/좁히기 판정.
// 모델의 형식 글자와 PostgreSQL format_type() 결과를 같은 짧은 글자로 맞춘다.

interface ParsedType {
  readonly base: string;
  readonly args: readonly number[];
}

const ALIASES: Record<string, string> = {
  int: "integer",
  int4: "integer",
  integer: "integer",
  int2: "smallint",
  smallint: "smallint",
  int8: "bigint",
  bigint: "bigint",
  bool: "boolean",
  boolean: "boolean",
  text: "text",
  uuid: "uuid",
  json: "json",
  jsonb: "jsonb",
  date: "date",
  bytea: "bytea",
  real: "real",
  float4: "real",
  "double precision": "double precision",
  float8: "double precision",
  timestamptz: "timestamptz",
  "timestamp with time zone": "timestamptz",
  timestamp: "timestamp",
  "timestamp without time zone": "timestamp",
  varchar: "varchar",
  "character varying": "varchar",
  char: "char",
  character: "char",
  bpchar: "char",
  numeric: "numeric",
  decimal: "numeric",
};

const WITH_ARGS = new Set(["varchar", "char", "numeric"]);

function parse(input: string): ParsedType {
  const m = /^\s*([a-z][a-z0-9 ]*?)\s*(?:\(\s*([0-9]+)\s*(?:,\s*([0-9]+)\s*)?\))?\s*$/i.exec(input);
  const base = m?.[1] ? ALIASES[m[1].toLowerCase().replace(/\s+/g, " ")] : undefined;
  if (!m || !base) throw new Error(`Unsupported column type: ${input}`);
  const args = [m[2], m[3]].filter((x): x is string => x !== undefined).map(Number);
  if (args.length > 0 && !WITH_ARGS.has(base))
    throw new Error(`Type does not accept arguments: ${input}`);
  if (base === "char" && args.length === 0) return { base, args: [1] };
  if (base === "numeric" && args.length === 1) return { base, args: [args[0]!, 0] };
  return { base, args };
}

function render(t: ParsedType): string {
  return t.args.length > 0 ? `${t.base}(${t.args.join(",")})` : t.base;
}

/** 형식 글자를 정규화한다. 예: "character varying(50)" → "varchar(50)". 모르는 형식은 오류. */
export function normalizeType(input: string): string {
  return render(parse(input));
}

export type TypeComparison = "same" | "widen" | "narrow" | "incompatible";

const INT_RANK: Record<string, number> = { smallint: 1, integer: 2, bigint: 3 };
const INT_DIGITS: Record<string, number> = { smallint: 5, integer: 10, bigint: 19 };

function cmp(ok: boolean): TypeComparison {
  return ok ? "widen" : "narrow";
}

/** 문자 형식의 최대 길이. 제한 없음(text·varchar)은 Infinity. */
function charLen(t: ParsedType): number | undefined {
  if (t.base === "text") return Infinity;
  if (t.base === "varchar") return t.args[0] ?? Infinity;
  if (t.base === "char") return t.args[0];
  return undefined;
}

/** 정수부 자릿수와 소수 자릿수. 제한 없는 numeric 은 Infinity. */
function numericShape(t: ParsedType): { int: number; scale: number } | undefined {
  const digits = INT_DIGITS[t.base];
  if (digits !== undefined) return { int: digits, scale: 0 };
  if (t.base !== "numeric") return undefined;
  const [p, s = 0] = t.args;
  return p === undefined ? { int: Infinity, scale: Infinity } : { int: p - s, scale: s };
}

/** from → to 로 바꿀 때 값이 다 들어가면 widen, 잘릴 수 있으면 narrow, 뜻이 바뀌면 incompatible. */
export function compareTypes(fromInput: string, toInput: string): TypeComparison {
  let from: ParsedType;
  let to: ParsedType;
  try {
    from = parse(fromInput);
    to = parse(toInput);
  } catch {
    // 엔진이 모르는 형식(손으로 만든 칸)은 글자가 같을 때만 같다고 본다.
    return fromInput === toInput ? "same" : "incompatible";
  }
  if (render(from) === render(to)) return "same";
  const fi = INT_RANK[from.base];
  const ti = INT_RANK[to.base];
  if (fi !== undefined && ti !== undefined) return cmp(ti >= fi);
  const fl = charLen(from);
  const tl = charLen(to);
  if (fl !== undefined && tl !== undefined) return cmp(tl >= fl);
  const fn = numericShape(from);
  const tn = numericShape(to);
  if (fn && tn && (from.base === "numeric" || to.base === "numeric")) {
    if (to.base !== "numeric") return "narrow";
    return cmp(tn.int >= fn.int && tn.scale >= fn.scale);
  }
  if (from.base === "real" && to.base === "double precision") return "widen";
  if (from.base === "double precision" && to.base === "real") return "narrow";
  return "incompatible";
}
