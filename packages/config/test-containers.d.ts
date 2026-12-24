// test-containers.js 의 꼴(시험 도우미가 TypeScript 에서 가져다 쓴다).

/** 시험 컨테이너 이름(`app-<패키지>-it-<pid>`)이면 그 끝의 pid, 아니면 null */
export declare function testContainerPid(name: string): number | null;

/** 그 pid 의 프로세스가 아직 있는지 */
export declare function processAlive(pid: number): boolean;

/** 죽은 시험 프로세스가 남긴 컨테이너를 지운다(프로세스마다 한 번). 지운 이름을 돌려준다. */
export declare function sweepDeadTestContainers(options?: {
  readonly force?: boolean;
  readonly alive?: (pid: number) => boolean;
}): string[];

/** 같은 이름의 남은 컨테이너를 지운다(익명 볼륨까지). */
export declare function removeTestContainer(name: string): void;
