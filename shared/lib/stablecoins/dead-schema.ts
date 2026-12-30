import { z } from "zod";
import { PEG_CURRENCY_VALUES } from "../../types/core";
import { CAUSE_OF_DEATH_VALUES } from "../cause-of-death";

function isSlugLikeId(value: string): boolean {
  if (!value) return false;
  if (value.startsWith("-") || value.endsWith("-")) return false;

  let previousWasHyphen = false;
  for (const char of value) {
    const isLowerAlpha = char >= "a" && char <= "z";
    const isDigit = char >= "0" && char <= "9";
    const isHyphen = char === "-";

    if (!isLowerAlpha && !isDigit && !isHyphen) {
      return false;
    }
    if (isHyphen && previousWasHyphen) {
      return false;
    }
    previousWasHyphen = isHyphen;
  }

  return true;
}

export const StablecoinIdSchema = z.string().refine(isSlugLikeId, {
  message: "Invalid stablecoin id",
});

const sourceUrl = z.string().refine((value) => {
  if (!/^https:\/\/[^/\s\\]/i.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}, "Expected an HTTPS source URL without credentials");

export const ObituarySchema = z.object({
  causeOfDeath: z.enum(CAUSE_OF_DEATH_VALUES),
  deathDate: z.union([z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/), z.iso.date()]),
  epitaph: z.string().min(1),
  obituary: z.string().trim().min(1),
  peakMcap: z.number().finite().positive().optional(),
  sourceUrl,
  sourceLabel: z.string().trim().min(1),
});

const contract = z.object({ chain: z.string(), address: z.string() });

export const DeadStablecoinAssetSchema = z.object({
  id: StablecoinIdSchema,
  name: z.string(),
  symbol: z.string(),
  llamaId: z.string().optional(),
  pegCurrency: z.enum(PEG_CURRENCY_VALUES),
  ...ObituarySchema.shape,
  epitaph: ObituarySchema.shape.epitaph.optional(),
  contracts: z.array(contract.strict()).optional(),
}).strict();

export const DeadStablecoinAssetArraySchema = z.array(DeadStablecoinAssetSchema);

/** Project the slim registry onto the cemetery fields, omitting extras such as recordedAt and decimals. */
const FrozenStablecoinAssetSchema = z.object({
  status: z.literal("frozen"),
  id: z.string(),
  name: z.string(),
  symbol: z.string(),
  llamaId: DeadStablecoinAssetSchema.shape.llamaId,
  flags: z.object({ pegCurrency: DeadStablecoinAssetSchema.shape.pegCurrency }),
  obituary: ObituarySchema,
  contracts: z.array(contract).optional(),
}).transform<z.input<typeof DeadStablecoinAssetSchema>>(({ id, name, symbol, llamaId, flags, obituary, contracts }) => ({
  id, name, symbol, llamaId, pegCurrency: flags.pegCurrency, ...obituary, contracts,
})).pipe(DeadStablecoinAssetSchema);

function formatSchemaIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "<root>";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}

export function parseWithSchema<T>(
  schema: z.ZodType<T>,
  input: unknown,
  label: string,
): T {
  const result = schema.safeParse(input);
  if (result.success) {
    return result.data;
  }

  throw new Error(`[stablecoin-assets] Invalid ${label}: ${formatSchemaIssues(result.error)}`);
}

export function parseDeadStablecoinAssets(input: unknown, label: string) {
  return parseWithSchema(DeadStablecoinAssetArraySchema, input, label);
}

export function parseFrozenStablecoinAssets(input: unknown, label: string) {
  return parseWithSchema(z.array(FrozenStablecoinAssetSchema), input, label);
}
