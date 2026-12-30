const CURRENCY: Record<string, string> = {
  USD: "US dollar", EUR: "euro", GBP: "pound sterling", CHF: "Swiss franc", JPY: "yen", CNY: "yuan", CNH: "offshore yuan",
  SGD: "Singapore dollar", AUD: "Australian dollar", CAD: "Canadian dollar", BRL: "real", TRY: "lira", KRW: "won",
  MXN: "peso", IDR: "rupiah", PHP: "Philippine peso", RUB: "rouble", ZAR: "rand", NGN: "naira", HKD: "Hong Kong dollar",
  GOLD: "gold", XAU: "gold", SILVER: "silver", XAG: "silver", VAR: "a floating basket", ETH: "ether", BTC: "bitcoin",
};

/** "peggedUSD" → "US dollar". Unknown codes stay as their code. */
export function pegName(pegType: string): string {
  const code = pegType.replace(/^pegged/i, "").toUpperCase();
  return CURRENCY[code] ?? code;
}

const RIG_NAME: Record<string, string> = {
  usd: "square rig", eur: "Greek merchantman", gold: "galley", fiat: "hippos", other: "sprit boat",
};

const HULL_NAME: Record<string, string> = {
  flagship: "grain ship", large: "merchantman", medium: "corbita", small: "coaster", boat: "coaster", skiff: "fishing skiff",
};

/** What a boat sails as: the peg family picks the silhouette (fleet/variants.ts), the supply class its size. */
export function vesselKind(rig: string, hullClass: string): string {
  if (rig === "gold") return hullClass === "large" || hullClass === "flagship" ? "trireme" : "bireme";
  if (rig !== "usd" && RIG_NAME[rig]) return RIG_NAME[rig];
  return HULL_NAME[hullClass] ?? hullClass;
}

export const causeName = (cause: string) => cause.replace(/-/g, " ");
