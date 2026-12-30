// Zero imports: `scripts/smoke-live.mjs` loads this file through Node's `require`, which resolves no extensionless paths.

/** RFC 7234 `110` (Response is Stale) as a warn-code, never as text inside a quoted warn-text. */
export function hasStaleWarning(warning?: string | null): boolean {
  return /(?:^|,)\s*110(?=\s|,|$)/.test((warning ?? "").replace(/"(?:[^"\\]|\\.)*(?:"|$)/g, '""'));
}
