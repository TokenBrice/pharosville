export interface ReplayResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  delayMs?: number;
  failure?: boolean;
}
export interface Scenario {
  epoch: number;
  responses?: Record<string, ReplayResponse>;
  steps?: Array<{ atMs: number; responses: Record<string, ReplayResponse> }>;
}

// @ts-expect-error The shared Node replay module ships without TypeScript declarations.
import { createReplay as create, replayInitScript as init } from "../../scripts/perf/snapshot-replay.mjs";

export const createReplay: (scenario: Scenario) => {
  now(): number;
  advanceTo(ms: number): number;
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
} = create;
export const replayInitScript: (scenario: Scenario) => string = init;
