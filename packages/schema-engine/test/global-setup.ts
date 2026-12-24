// 통합 시험용 PostgreSQL 컨테이너 하나를 띄워 모든 시험 파일이 같이 쓴다(시험마다 스키마를 따로 만든다).
// 외부·운영 DB 에는 붙지 않는다. 컨테이너 이름은 정해져 있고, 시험이 끝나면 지운다.
import { removeTestContainer, sweepDeadTestContainers } from "@app/config/test-containers";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { TestProject } from "vitest/node";

const IMAGE = "postgres:17-alpine";
const NAME = `app-schema-engine-it-${process.pid}`;

let container: StartedPostgreSqlContainer | undefined;

export async function setup(project: TestProject): Promise<void> {
  // 끊긴 실행(죽은 pid)이 남긴 시험 컨테이너를 먼저 치운다(@app/config/test-containers)
  sweepDeadTestContainers();
  removeTestContainer(NAME);
  container = await new PostgreSqlContainer(IMAGE)
    .withName(NAME)
    .withDatabase("app_schema_test")
    .start();
  project.provide("pgUri", container.getConnectionUri());
}

export async function teardown(): Promise<void> {
  await container?.stop({ removeVolumes: true });
}

declare module "vitest" {
  export interface ProvidedContext {
    pgUri: string;
  }
}
