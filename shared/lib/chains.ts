interface ChainMeta {
  name: string;
}

export const CHAIN_META: Record<string, ChainMeta> = {
  ethereum: { name: "Ethereum" },
  arbitrum: { name: "Arbitrum" },
  base: { name: "Base" },
  optimism: { name: "Optimism" },
  polygon: { name: "Polygon" },
  avalanche: { name: "Avalanche" },
  bsc: { name: "BSC" },
  gnosis: { name: "Gnosis" },
  fantom: { name: "Fantom" },
  celo: { name: "Celo" },
  citrea: { name: "Citrea Mainnet" },
  zksync: { name: "zkSync" },
  sonic: { name: "Sonic" },
  sei: { name: "Sei" },
  worldchain: { name: "World Chain" },
  unichain: { name: "Unichain" },
  ink: { name: "Ink" },
  moonriver: { name: "Moonriver" },
  klaytn: { name: "Klaytn" },
  plume: { name: "Plume" },
  hyperevm: { name: "HyperEVM" },
  hyperliquid: { name: "Hyperliquid L1" },
  megaeth: { name: "MegaETH" },
  monad: { name: "Monad" },
  xdc: { name: "XDC Network" },
  redbelly: { name: "Redbelly Network" },
  mantle: { name: "Mantle" },
  linea: { name: "Linea" },
  scroll: { name: "Scroll" },
  blast: { name: "Blast" },
  mode: { name: "Mode" },
  manta: { name: "Manta" },
  berachain: { name: "Berachain" },
  bob: { name: "BOB" },
  fraxtal: { name: "Fraxtal" },
  taiko: { name: "Taiko" },
  "polygon-zkevm": { name: "Polygon zkEVM" },
  aurora: { name: "Aurora" },
  moonbeam: { name: "Moonbeam" },
  boba: { name: "Boba" },
  soneium: { name: "Soneium" },
  zircuit: { name: "Zircuit" },
  metis: { name: "Metis" },
  astar: { name: "Astar" },
  plasma: { name: "Plasma" },
  "morph-l2": { name: "Morph" },
  swellchain: { name: "Swellchain" },
  xlayer: { name: "X Layer" },
  apechain: { name: "ApeChain" },
  bittorrent: { name: "BitTorrent" },
  viction: { name: "Viction" },
  flare: { name: "Flare" },
  songbird: { name: "Songbird" },
  bitlayer: { name: "Bitlayer" },
  abstract: { name: "Abstract" },
  abcore: { name: "AB Core" },
  bifrost: { name: "Bifrost Network" },
  bsquared: { name: "B² Network" },
  corn: { name: "Corn" },
  cronos: { name: "Cronos" },
  conflux: { name: "Conflux" },
  etherlink: { name: "Etherlink" },
  flow: { name: "Flow" },
  harmony: { name: "Harmony" },
  hemi: { name: "Hemi" },
  "immutable-zkevm": { name: "Immutable zkEVM" },
  katana: { name: "Katana" },
  mezo: { name: "Mezo" },
  nibiru: { name: "Nibiru" },
  pulsechain: { name: "PulseChain" },
  sophon: { name: "Sophon" },
  tron: { name: "Tron" },
  aptos: { name: "Aptos" },
  sui: { name: "Sui" },
  solana: { name: "Solana" },
  ton: { name: "TON" },
  near: { name: "NEAR" },
  algorand: { name: "Algorand" },
  stellar: { name: "Stellar" },
  starknet: { name: "Starknet" },
  hedera: { name: "Hedera" },
  polkadot: { name: "Polkadot" },
  xrpl: { name: "XRP Ledger" },
  kava: { name: "Kava" },
  tezos: { name: "Tezos" },
  cardano: { name: "Cardano" },
  icp: { name: "Internet Computer" },
  noble: { name: "Noble" },
  osmosis: { name: "Osmosis" },
  mantra: { name: "MANTRA" },
  secret: { name: "Secret Network" },
  provenance: { name: "Provenance" },
  hydration: { name: "Hydration" },
  injective: { name: "Injective" },
  movement: { name: "Movement" },
  stacks: { name: "Stacks" },
  rootstock: { name: "Rootstock" },
};

/** Alias chains that share a display name. Map alias -> canonical key. */
const CHAIN_ALIASES: Record<string, string> = {
  "hyperliquid-l1": "hyperliquid",
  // DL display names that differ from our CHAIN_META names
  "OP Mainnet": "optimism",
  "Plume Mainnet": "plume",
  "zkSync Era": "zksync",
  "XRPL": "xrpl",
  "Bsquared": "bsquared",
  "Kaia": "klaytn",  // Klaytn rebranded to Kaia
  "Secret": "secret",
  "Redbelly": "redbelly",
};

/**
 * Chain resilience tier — measures the chain's own infrastructure quality,
 * decentralization, and censorship resistance.
 *
 * Tier 1: Highly decentralized, battle-tested, censorship-resistant L1s.
 * Tier 2: Established chains with moderate centralization (default for unlisted).
 * Tier 3: Newer/unproven chains, or chains with known centralization or reputation issues.
 */
export type ChainResilienceTier = 1 | 2 | 3;

export const CHAIN_RESILIENCE_TIER: Partial<Record<string, ChainResilienceTier>> = {
  // Tier 1 — gold standard for decentralization & censorship resistance
  ethereum: 1,

  // Tier 3 — known issues, high centralization, or unproven security
  pulsechain: 3,
  harmony: 3,       // compromised bridge, degraded security
  bittorrent: 3,    // highly centralized
  songbird: 3,      // canary network
  moonriver: 3,     // canary network
  plasma: 3,        // very new, minimal validation
  viction: 3,       // low activity, centralized

  // Everything else defaults to tier 2 via getChainResilienceTier()
};

/** Get the resilience tier for a chain (defaults to 2). */
export function getChainResilienceTier(chainId: string): ChainResilienceTier {
  return Object.hasOwn(CHAIN_RESILIENCE_TIER, chainId) ? CHAIN_RESILIENCE_TIER[chainId] ?? 2 : 2;
}

/* ─── DL Chain Name Resolution ─────────────────────────────── */

/** Reverse lookup: DL display name (lowercase) → canonical chain ID. */
const CHAIN_NAME_TO_ID = new Map<string, string>();
for (const [id, meta] of Object.entries(CHAIN_META)) {
  CHAIN_NAME_TO_ID.set(meta.name.toLowerCase(), id);
}
for (const [alias, id] of Object.entries(CHAIN_ALIASES)) {
  const name = alias.toLowerCase();
  CHAIN_NAME_TO_ID.set(name, id);
  CHAIN_NAME_TO_ID.set(name.replaceAll(" ", "-"), id);
}

/**
 * Resolve a raw chain key (as it appears in DefiLlama data) to its
 * canonical CHAIN_META id, or null if unknown.
 *
 * Handles: exact ID match, alias resolution, and case-insensitive display-name lookup.
 */
export function resolveChainId(raw: string): string | null {
  if (Object.hasOwn(CHAIN_META, raw)) return raw;
  const id = CHAIN_NAME_TO_ID.get(raw.toLowerCase());
  return id && Object.hasOwn(CHAIN_META, id) ? id : null;
}
