export function median(values) {
  const sorted = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  return sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2 : null;
}

export function percentile(values, p) {
  return [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))];
}

export function positiveSamples(values) {
  return Array.isArray(values) && values.length >= 100 && values.every((v) => Number.isFinite(v) && v > 0);
}

export function verdict(rows) {
  const status = rows.some((r) => r.status === "FAIL") ? "FAIL" : rows.some((r) => r.status !== "PASS") ? "UNVERIFIED" : "PASS";
  return { status, exitCode: status === "PASS" ? 0 : status === "FAIL" ? 1 : 78, rows };
}

export function evidenceUrl(value) {
  try { return new URL(value); } catch { return null; }
}

export function maxLoadCeiling(parallelism) {
  return Math.min(4, parallelism * 0.75);
}
