import { z } from "zod";
import type { StablecoinMeta } from "../../types";
import { LiveReservesConfigSchema } from "../live-reserve-adapters";
import { ObituarySchema, StablecoinIdSchema, parseWithSchema } from "./dead-schema";
import { ReserveSliceSchema } from "../../types/reserves";
import {
  CoinNoticeSchema,
  ContractDeploymentSchema,
  DateHistoryEntrySchema,
  DependencyWeightSchema,
  FeaturedContentSchema,
  JurisdictionSchema,
  LaunchMilestoneSchema,
  ProofOfReservesSchema,
  StablecoinFlagsSchema,
  StablecoinLinkSchema,
  StablecoinMetaEnumSchemas,
  YieldConfigSchema,
} from "../../types/stablecoin-meta-schemas";

export { DeadStablecoinAssetSchema, DeadStablecoinAssetArraySchema, parseDeadStablecoinAssets } from "./dead-schema";

const DETAIL_PROVIDER_VALUES = ["defillama", "coingecko", "commodity"] as const;

const CommodityOuncesSchema = z.number().finite().positive();

export const StablecoinMetaAssetSchema = z.object({
  id: StablecoinIdSchema,
  llamaId: z.string().optional(),
  detailProvider: z.enum(DETAIL_PROVIDER_VALUES).optional(),
  name: z.string(),
  symbol: z.string(),
  flags: StablecoinFlagsSchema,
  pegReferenceId: z.string().optional(),
  collateral: z.string().optional(),
  pegMechanism: z.string().optional(),
  commodityOunces: CommodityOuncesSchema.optional(),
  geckoId: z.string().optional(),
  cmcSlug: z.string().optional(),
  pythFeedId: z.string().optional(),
  protocolSlug: z.string().optional(),
  proofOfReserves: ProofOfReservesSchema.optional(),
  links: z.array(StablecoinLinkSchema).optional(),
  jurisdiction: JurisdictionSchema.optional(),
  contracts: z.array(ContractDeploymentSchema).optional(),
  tradedContracts: z.array(ContractDeploymentSchema).optional(),
  dependencies: z.array(DependencyWeightSchema).optional(),
  canBeBlacklisted: z.union([z.boolean(), z.literal("possible")]).optional(),
  chainTier: StablecoinMetaEnumSchemas.chainTier.optional(),
  deploymentModel: StablecoinMetaEnumSchemas.deploymentModel.optional(),
  collateralQuality: StablecoinMetaEnumSchemas.collateralQuality.optional(),
  custodyModel: StablecoinMetaEnumSchemas.custodyModel.optional(),
  governanceQuality: StablecoinMetaEnumSchemas.governanceQuality.optional(),
  infrastructures: StablecoinMetaEnumSchemas.infrastructures.optional(),
  variantOf: z.string().optional(),
  variantKind: StablecoinMetaEnumSchemas.variantKind.optional(),
  reserves: z.array(ReserveSliceSchema).optional(),
  liveReservesConfig: LiveReservesConfigSchema.optional(),
  notices: z.array(CoinNoticeSchema).optional(),
  tags: z.array(z.string()).optional(),
  yieldConfig: YieldConfigSchema.optional(),
  status: StablecoinMetaEnumSchemas.status.optional(),
  frozenAt: z.iso.date().optional(),
  obituary: ObituarySchema.optional(),
  launchDate: z.string().optional(),
  announcedDate: z.string().optional(),
  expectedLaunchDate: z.string().optional(),
  launchPhase: StablecoinMetaEnumSchemas.launchPhase.optional(),
  launchPhaseDetail: z.string().optional(),
  featuredContent: z.array(FeaturedContentSchema).optional(),
  milestones: z.array(LaunchMilestoneSchema).optional(),
  dateHistory: z.array(DateHistoryEntrySchema).optional(),
}).strict().superRefine((meta, ctx) => {
  if ((meta.variantOf == null) === (meta.variantKind == null)) {
    return;
  }

  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    message: "variantOf and variantKind must both be set or both be absent",
    path: ["variantOf"],
  });
}).superRefine((meta, ctx) => {
  if (meta.status === "frozen") {
    if (!meta.frozenAt) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "frozen coins require frozenAt", path: ["frozenAt"] });
    }
    if (!meta.obituary) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "frozen coins require obituary", path: ["obituary"] });
    }
  } else {
    if (meta.frozenAt) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "frozenAt is only allowed when status is frozen", path: ["frozenAt"] });
    }
    if (meta.obituary) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "obituary is only allowed when status is frozen", path: ["obituary"] });
    }
  }
});

export const StablecoinMetaAssetArraySchema = z.array(StablecoinMetaAssetSchema);
export const CanonicalOrderAssetSchema = z.array(StablecoinIdSchema);

export function parseStablecoinMetaAssets(input: unknown, label: string): StablecoinMeta[] {
  return parseWithSchema(StablecoinMetaAssetArraySchema, input, label) as StablecoinMeta[];
}

export function parseCanonicalOrderAsset(input: unknown, label: string): string[] {
  return parseWithSchema(CanonicalOrderAssetSchema, input, label);
}
