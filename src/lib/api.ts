import type { ApiDependencyMeta, ApiMeta } from "@shared/types/api-meta";

export type { ApiMeta } from "@shared/types/api-meta";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isApiMetaStatus(value: unknown): value is ApiMeta["status"] {
  return value === "fresh" || value === "degraded" || value === "stale";
}

function isApiDependencyMetaStatus(value: unknown): value is ApiDependencyMeta["status"] {
  return value === "fresh" || value === "degraded" || value === "stale" || value === "unavailable";
}

function parseNullableNumber(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseNullableString(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function parseApiDependencyMeta(value: unknown): ApiDependencyMeta | null {
  if (!isRecord(value) || !isApiDependencyMetaStatus(value.status)) return null;

  const updatedAt = parseNullableNumber(value.updatedAt);
  const ageSeconds = parseNullableNumber(value.ageSeconds);
  const reason = parseNullableString(value.reason);
  if (
    (value.updatedAt !== undefined && updatedAt === undefined)
    || (value.ageSeconds !== undefined && ageSeconds === undefined)
    || (value.reason !== undefined && reason === undefined)
  ) {
    return null;
  }

  return {
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(ageSeconds !== undefined ? { ageSeconds } : {}),
    status: value.status,
    ...(reason !== undefined ? { reason } : {}),
  };
}

export function parseApiMeta(value: unknown): ApiMeta | null {
  if (
    !isRecord(value)
    || typeof value.updatedAt !== "number"
    || !Number.isFinite(value.updatedAt)
    || typeof value.ageSeconds !== "number"
    || !Number.isFinite(value.ageSeconds)
    || value.ageSeconds < 0
    || value.updatedAt < 0
    || !isApiMetaStatus(value.status)
  ) {
    return null;
  }

  const warning = parseNullableString(value.warning);
  if (value.warning !== undefined && warning === undefined) return null;

  let dependencies: Record<string, ApiDependencyMeta> | null | undefined;
  if (value.dependencies !== undefined && value.dependencies !== null) {
    if (!isRecord(value.dependencies)) return null;
    dependencies = {};
    for (const [key, dependency] of Object.entries(value.dependencies)) {
      const parsed = parseApiDependencyMeta(dependency);
      if (!parsed) return null;
      dependencies[key] = parsed;
    }
  } else {
    dependencies = value.dependencies === null ? null : undefined;
  }

  return {
    updatedAt: value.updatedAt,
    ageSeconds: value.ageSeconds,
    status: value.status,
    ...(warning !== undefined ? { warning } : {}),
    ...(dependencies !== undefined ? { dependencies } : {}),
  };
}
