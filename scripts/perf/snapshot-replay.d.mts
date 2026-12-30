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

export interface Replay {
  now(): number;
  advanceTo(ms: number): number;
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
}

export function createReplay(scenario: Scenario): Replay;
export function replayInitScript(scenario: Scenario): string;
export function replaySnapshot(snapshot: Omit<Scenario, "epoch"> & { epoch?: number }): void;
export function pinCaptureClock(options: { epoch: number; seed?: number; now?: () => number; random?: boolean }): void;
