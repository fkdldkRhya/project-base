// 개발용 감시: 정의 파일을 저장할 때마다 비교해 안전 변경만 로컬 개발 DB 에 자동 적용한다.
// 주의·위험은 알리기만 한다(사람이 미리보기 뒤 적용·승인). 로컬 개발 DB 가 아니면 시작하지 않는다.
import { watch as fsWatch, type FSWatcher } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { connectDb, type Db } from "./db.js";
import { applySchema, errText, type SchemaApplyResult } from "./engine.js";
import { assertLocalDevTarget } from "./guard.js";
import type { ModelSource } from "./model.js";
import type { Change } from "./types.js";

export type WatchEvent =
  | { readonly type: "applied"; readonly schema: string; readonly changes: readonly Change[] }
  | { readonly type: "pending"; readonly schema: string; readonly changes: readonly Change[] }
  | { readonly type: "error"; readonly schema?: string; readonly error: string }
  | { readonly type: "cycle"; readonly results: readonly SchemaApplyResult[] };

export interface WatchOptions {
  readonly dbUrl: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly schemas: readonly string[];
  /** 지켜볼 정의 파일들. */
  readonly files: readonly string[];
  /** 정의를 (다시) 읽는다. 파일을 저장할 때마다 부른다. */
  readonly loadModel: () => Promise<ModelSource>;
  readonly actor: string;
  readonly onEvent: (e: WatchEvent) => void;
  readonly debounceMs?: number;
  readonly bigIndexRows?: number;
  readonly connect?: (url: string) => Promise<Db>;
}

export interface WatchHandle {
  /** 지금 한 번 비교·적용한다. */
  runNow(): Promise<void>;
  close(): Promise<void>;
}

export async function startWatch(opts: WatchOptions): Promise<WatchHandle> {
  assertLocalDevTarget(opts.dbUrl, opts.env);
  const db = await (opts.connect ?? connectDb)(opts.dbUrl);
  let running: Promise<void> | null = null;
  let again = false;
  let closed = false;

  const cycle = async () => {
    const results: SchemaApplyResult[] = [];
    try {
      const model = await opts.loadModel();
      for (const schema of opts.schemas) {
        const r = await applySchema(db, schema, model, {
          actor: opts.actor,
          allow: ["safe"],
          ...(opts.bigIndexRows !== undefined ? { bigIndexRows: opts.bigIndexRows } : {}),
        });
        results.push(r);
        if (r.applied.length > 0) opts.onEvent({ type: "applied", schema, changes: r.applied });
        const pending = r.skipped.map((s) => s.change);
        if (pending.length > 0) opts.onEvent({ type: "pending", schema, changes: pending });
        if (r.status === "failed")
          opts.onEvent({ type: "error", schema, error: r.error ?? "Failed" });
      }
    } catch (e) {
      opts.onEvent({ type: "error", error: errText(e) });
    }
    opts.onEvent({ type: "cycle", results });
  };

  const runNow = async (): Promise<void> => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        await cycle();
      } while (again && !closed);
    })();
    try {
      await running;
    } finally {
      running = null;
    }
  };

  let timer: NodeJS.Timeout | undefined;
  const schedule = () => {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => void runNow(), opts.debounceMs ?? 200);
  };
  // 편집기가 파일을 바꿔치기(rename)해도 놓치지 않도록 파일이 든 폴더를 지켜보고 이름으로 거른다.
  const byDir = new Map<string, Set<string>>();
  for (const f of opts.files.map((x) => resolve(x))) {
    const set = byDir.get(dirname(f)) ?? new Set<string>();
    set.add(basename(f));
    byDir.set(dirname(f), set);
  }
  const watchers: FSWatcher[] = [...byDir].map(([dir, names]) =>
    fsWatch(dir, (_event, name) => {
      if (name && names.has(basename(name.toString()))) schedule();
    }),
  );

  await runNow();
  return {
    runNow,
    async close() {
      closed = true;
      clearTimeout(timer);
      watchers.forEach((w) => w.close());
      if (running) await running;
      await db.end();
    },
  };
}
