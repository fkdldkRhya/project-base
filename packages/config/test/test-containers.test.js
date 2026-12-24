// 시험 컨테이너 치우기: 이름으로 시험 컨테이너와 그 pid 를 가려내고, 시험 밖 컨테이너는 건드리지 않는다.
import { describe, expect, it } from "vitest";
import { processAlive, testContainerPid } from "../test-containers.js";

describe("시험 컨테이너 이름", () => {
  it("app-<패키지>-it-<pid>", () => {
    expect(testContainerPid("app-db-it-99")).toBe(99);
    expect(testContainerPid("app-schema-engine-it-5")).toBe(5);
  });

  it("시험 밖 컨테이너는 아니다", () => {
    for (const n of ["app-dev-postgres-1", "testcontainers-ryuk-d8a8", "app-db-it-12a", "x-it-1"]) {
      expect(testContainerPid(n), n).toBeNull();
    }
  });

  it("살아 있는 프로세스는 있다고 본다", () => {
    expect(processAlive(process.pid)).toBe(true);
  });
});
