import { readFileSync } from "node:fs";
import type { HarbourPayloads } from "../model/types";
import { makePayloads } from "../sim/test-fixtures";

interface RecordedFleet {
  epoch: number;
  chains: string[];
  pegs: string[];
  coins: Array<[string, number, number, Record<string, number>, number[]?]>;
  depegs: string[];
}

// Model inputs from the same-origin snapshot bodies, dictionary encoded (both fixtures total <150 KiB).
export function snapshotPayloads(epoch: number): HarbourPayloads {
  const r = JSON.parse(readFileSync(new URL(`../../../tests/fixtures/overlap-${epoch}.json`, import.meta.url), "utf8")) as RecordedFleet;
  const coins = r.coins.map(([id, peg, supply, chains, fallback]) => ({
    id, name: id, symbol: id, pegType: r.pegs[peg], circulating: { [r.pegs[peg]]: supply },
    chainCirculating: Object.fromEntries(Object.entries(chains).map(([chain, current]) => [r.chains[Number(chain)], { current }])),
    chains: (fallback ?? []).map((chain) => r.chains[chain]),
  }));
  return makePayloads({ nowMs: r.epoch, coins, depegIds: r.depegs });
}
