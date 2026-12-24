import { validateModel } from "@app/schema-engine";
import { expect, it } from "vitest";
import { model } from "./model.ts";

it("표 정의가 엔진의 키·이름 규칙을 지킨다", () => {
  expect(() => validateModel(model)).not.toThrow();
});
