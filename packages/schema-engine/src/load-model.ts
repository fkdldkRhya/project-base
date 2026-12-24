// 정의 파일 읽기. .json 은 모델 그대로, .js/.mjs/.ts 는 default(또는 model) 내보내기를 쓴다.
// 내보낸 값은 모델이거나 (스키마) => 모델 함수다. 감시 때마다 새로 읽도록 캐시를 피한다.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { ModelSource } from "./model.js";

function isModelSource(v: unknown): v is ModelSource {
  if (typeof v === "function") return true;
  return typeof v === "object" && v !== null && Array.isArray((v as { tables?: unknown }).tables);
}

export async function loadModelFile(absPath: string): Promise<ModelSource> {
  let loaded: unknown;
  if (absPath.endsWith(".json")) {
    loaded = JSON.parse(await readFile(absPath, "utf8"));
  } else {
    const mod = (await import(`${pathToFileURL(absPath).href}?v=${Date.now()}`)) as Record<
      string,
      unknown
    >;
    loaded = mod.default ?? mod.model;
  }
  if (!isModelSource(loaded)) {
    throw new Error(`No model found in file (expected tables array or function): ${absPath}`);
  }
  return loaded;
}
