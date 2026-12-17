import type { WatchCoin } from "../watch";

/** Default neutral watch candidate with overrides for ranking and Hakkei tests. */
export const watchCoin = (id: string, o: Partial<WatchCoin> = {}): WatchCoin => ({
  id, symbol: id.toUpperCase(), supply: 1e9, activeDepeg: false, pegDeviationBps: 2, prevDay: 1e9, maiden: false, ...o,
});
