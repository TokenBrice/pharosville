import { projectedPayloads, upstreamFixtures, TRUTH_NOW, type UpstreamFixtures } from "./projection";
import { buildHarbourModel } from "../model/build";

/** Upstream → production projector → standalone schemas → model; no fields restored after projection. */
export function reportFixture(mutate: (input: UpstreamFixtures) => void = () => {}, nowMs = TRUTH_NOW) {
  const upstream = upstreamFixtures(nowMs);
  const asOf = nowMs / 1000 - 60;
  upstream.stablecoins.peggedAssets = [
    { id: "usdc-circle", symbol: "USDC", name: "USD Coin", pegType: "peggedUSD", chains: ["Ethereum"], chainCirculating: {}, circulating: { peggedUSD: 10e6 }, circulatingPrevDay: { peggedUSD: 8e6 }, circulatingPrevWeek: { peggedUSD: 6e6 } },
    { id: "tether", symbol: "USDT", name: "Tether", pegType: "peggedUSD", chains: ["Ethereum"], chainCirculating: {}, circulating: { peggedUSD: 5e6 }, circulatingPrevDay: { peggedUSD: 7e6 }, circulatingPrevWeek: { peggedUSD: 6e6 } },
  ];
  upstream.stability.history = [
    { date: asOf - 7 * 86400, score: 80, methodologyVersion: "psi-1" },
    { date: asOf - 86400, score: 90, methodologyVersion: "psi-1" },
  ];
  mutate(upstream);
  const payloads = projectedPayloads(upstream, nowMs);
  return { upstream, payloads, model: buildHarbourModel(payloads, nowMs, { dead: [] }), nowMs };
}
