/**
 * AI usage records and analytics. One record per provider call (success or failure). Records keep response
 * METADATA only (status, ids, tokens, latency, finish reason, sanitised error); raw request and response bodies
 * that contain organization content are not stored. Costs are estimates from the owner-editable price table.
 */
export const USAGE_FIELDS = Object.freeze(['occurredAt', 'projectId', 'actor', 'purpose', 'provider', 'model', 'credentialId', 'inputTokens', 'outputTokens',
  'totalTokens', 'contextWindow', 'contextShare', 'estimatedCost', 'currency', 'latencyMs', 'httpStatus', 'providerRequestId', 'finishReason', 'outcome',
  'errorCode', 'errorMessage', 'runId', 'valuesClamped']);

/** Estimated cost; null means "not priced". Local runtimes cost 0. */
export function estimateCost({ inputTokens, outputTokens, local }, price) {
  if (local) return { amount: 0, currency: 'USD' };
  if (!price || !Number.isFinite(price.input) || !Number.isFinite(price.output) || inputTokens == null || outputTokens == null) return null;
  return { amount: Math.round(((inputTokens * price.input + outputTokens * price.output) / 1e6) * 1e6) / 1e6, currency: price.currency || 'USD' };
}
export function usageRecord({ at, projectId, purpose, provider, model, credentialId, local, usage, contextWindow, meta, outcome, error, runId, price }) {
  const inputTokens = usage?.inputTokens ?? null, outputTokens = usage?.outputTokens ?? null;
  const totalTokens = inputTokens == null && outputTokens == null ? null : (inputTokens || 0) + (outputTokens || 0);
  const cost = estimateCost({ inputTokens, outputTokens, local }, price);
  return { occurredAt: new Date(at).toISOString(), projectId, purpose, provider, model, credentialId: credentialId || null, inputTokens, outputTokens, totalTokens,
    contextWindow: contextWindow ?? null, contextShare: contextWindow && inputTokens != null ? Math.min(1, inputTokens / contextWindow) : null,
    estimatedCost: cost?.amount ?? null, currency: cost?.currency ?? null, latencyMs: meta?.latencyMs ?? null, httpStatus: meta?.status ?? null,
    providerRequestId: meta?.requestId ?? null, finishReason: meta?.finishReason ?? null, outcome,
    errorCode: error?.code ?? null, errorMessage: error ? String(error.providerMessage || error.message || '').slice(0, 500) : null, runId: runId || null };
}
export function percentile(values, q) {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
}
export function summarize(rows) {
  const sum = k => rows.reduce((t, r) => t + (Number.isFinite(r[k]) ? r[k] : 0), 0);
  const lat = rows.map(r => r.latencyMs);
  const priced = rows.filter(r => Number.isFinite(r.estimatedCost));
  return { calls: rows.length, inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), estimatedCost: priced.length ? Math.round(sum('estimatedCost') * 1e6) / 1e6 : null,
    unpricedCalls: rows.length - priced.length, avgLatencyMs: lat.filter(Number.isFinite).length ? Math.round(lat.filter(Number.isFinite).reduce((a, b) => a + b, 0) / lat.filter(Number.isFinite).length) : null,
    p95LatencyMs: percentile(lat, 0.95), errorRate: rows.length ? rows.filter(r => r.outcome !== 'succeeded').length / rows.length : 0 };
}
export function breakdown(rows, key) {
  const groups = new Map();
  for (const r of rows) { const k = r[key] ?? '—'; groups.set(k, [...(groups.get(k) || []), r]); }
  return [...groups].map(([k, g]) => ({ key: k, ...summarize(g) })).sort((a, b) => b.calls - a.calls);
}
export function series(rows) {
  const days = new Map();
  for (const r of rows) { const d = r.occurredAt.slice(0, 10); days.set(d, [...(days.get(d) || []), r]); }
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, g]) => ({ day, ...summarize(g) }));
}
const cell = v => { const s = v == null ? '' : String(v); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };
/** CSV with formula-injection protection. */
export function toCsv(rows) {
  const q = v => { const s = cell(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [USAGE_FIELDS.join(','), ...rows.map(r => USAGE_FIELDS.map(f => q(f === 'actor' ? r.actor?.displayName ?? r.actor : r[f])).join(','))].join('\n');
}
