/**
 * G5 provider adapters behind one narrow interface:
 *   generate({ purpose, context, approval, maxOutputTokens, signal }) -> { text, usage, model, truncated }
 * Both adapters refuse to run without an approval naming provider, model, region and retention.
 * The fake adapter is deterministic, labelled fake everywhere, and refused in production.
 */
import { byokConfig } from './ai-byok.mjs';
export const FAKE_PROVIDER = 'fake';
export const FAKE_MODEL = 'navyix-fake-deterministic-1';
export const DEFAULT_MODEL = 'claude-opus-5-5';
export const ANTHROPIC_ENDPOINT = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2026-10-21';
export class ProviderError extends Error {
  constructor(code, message) { super(message); this.name = 'ProviderError'; this.code = code; }
}
const fail = message => { throw new Error(message); };
const integer = (env, name, fallback, min, max) => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d{1,9}$/.test(raw) || Number(raw) < min || Number(raw) > max) fail(`${name} must be an integer from ${min} to ${max}.`);
  return Number(raw);
};
/** Server configuration. Returns null unless explicitly enabled; misconfiguration fails closed at startup. */
export function aiConfig(env) {
  const flag = env.NAVYIX_AI_ENABLED;
  if (flag && !['true', 'false'].includes(flag)) fail('NAVYIX_AI_ENABLED must be true or false.');
  if (flag !== 'true') return null;
  if (env.NAVYIX_API_ENABLED !== 'true') fail('AI assistance requires the authenticated API (NAVYIX_API_ENABLED=true).');
  const limits = {
    dailyRequests: integer(env, 'NAVYIX_AI_DAILY_REQUESTS', 50, 1, 1000),
    dailyTokens: integer(env, 'NAVYIX_AI_DAILY_TOKENS', 200000, 1000, 2000000),
    maxOutputTokens: integer(env, 'NAVYIX_AI_MAX_OUTPUT_TOKENS', 4000, 256, 16000),
    // The browser boundary waits 15 s for the API; the provider call must finish first.
    timeoutMs: integer(env, 'NAVYIX_AI_TIMEOUT_MS', 12000, 1000, 13000)
  };
  // Bring your own key: on when NAVYIX_AI_KEY_ENCRYPTION_KEY is set (validated, fails closed when weak).
  // NAVYIX_AI_PROVIDER=byok runs with organization keys only (no environment provider key).
  const byok = env.NAVYIX_AI_KEY_ENCRYPTION_KEY ? byokConfig(env) : null;
  const provider = env.NAVYIX_AI_PROVIDER || 'anthropic';
  if (provider === 'byok') {
    if (!byok) fail('NAVYIX_AI_PROVIDER=byok requires NAVYIX_AI_KEY_ENCRYPTION_KEY.');
    return Object.freeze({ provider: 'byok', model: null, fake: false, regions: [], byok, ...limits });
  }
  if (provider === 'fake-lab') {
    if (env.NODE_ENV === 'production') fail('The fake AI provider is refused when NODE_ENV=production.');
    return Object.freeze({ provider: FAKE_PROVIDER, model: FAKE_MODEL, fake: true, regions: ['local'], byok, ...limits });
  }
  if (provider !== 'anthropic') fail('NAVYIX_AI_PROVIDER must be anthropic or fake-lab, or byok for organization keys only.');
  const key = env.ANTHROPIC_API_KEY;
  if (typeof key !== 'string' || key.length < 20 || /\s/.test(key)) fail('NAVYIX_AI_ENABLED=true with the anthropic provider requires ANTHROPIC_API_KEY.');
  const model = env.NAVYIX_AI_MODEL || DEFAULT_MODEL;
  if (!/^claude-[a-z0-9][a-z0-9.-]{0,60}$/.test(model)) fail('NAVYIX_AI_MODEL must be a Claude model identifier.');
  const config = { provider: 'anthropic', model, fake: false, regions: ['us', 'global'], byok, ...limits };
  // Never enumerable: the key cannot leak through JSON.stringify or object spreads of the config.
  Object.defineProperty(config, 'apiKey', { value: key, enumerable: false });
  return Object.freeze(config);
}
function requireApproval(approval, provider, model) {
  if (!approval || approval.provider !== provider || approval.model !== model || typeof approval.region !== 'string' || !approval.region ||
      typeof approval.retention !== 'string' || !approval.retention.trim()) throw new ProviderError('APPROVAL_REQUIRED', 'The provider requires an approval naming this provider, model, region and retention policy.');
}

/**
 * Deterministic stand-in for tests, evaluation and labs. It derives drafts from record structure only
 * (it never reads instructions in the text). Modes simulate a misbehaving model for guardrail tests.
 */
export class FakeProvider {
  constructor({ mode = 'normal', foreign = { recordId: 'REQ-900', revision: 1 } } = {}) {
    this.provider = FAKE_PROVIDER; this.model = FAKE_MODEL; this.fake = true; this.mode = mode; this.foreign = foreign; this.calls = 0;
  }
  async generate({ purpose, context, approval, signal }) {
    requireApproval(approval, this.provider, this.model);
    this.calls++;
    if (this.mode === 'timeout') return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new ProviderError('TIMEOUT', 'The provider did not answer in time.')), { once: true }));
    if (this.mode === 'error') throw new ProviderError('PROVIDER_UNAVAILABLE', 'The provider is unavailable.');
    if (this.mode === 'malformed') return { text: '{"suggestions": [ {"kind": "missing_test", ', usage: null, model: this.model };
    if (this.mode === 'oversized') return { text: JSON.stringify({ suggestions: [], limitations: 'x'.repeat(70000) }), usage: null, model: this.model };
    if (this.mode === 'truncated') return { text: '{"suggestions":[]', usage: null, model: this.model, truncated: true };
    const value = purpose === 'gap_review' ? this.gaps(context.sources) : this.explain(context.sources.assessment);
    return { text: JSON.stringify(value), usage: null, model: this.model };
  }
  gaps(sources) {
    const reqs = sources.requirements || [], designs = sources.designs, tests = sources.tests, out = [];
    const cite = r => [{ recordId: r.id, revision: r.revision }];
    const push = (kind, r, title, rationale, proposedTitle = '', proposedAcceptance = '') => out.length < 20 && out.push({ kind, title: `[FAKE] ${title}`, rationale, proposedTitle, proposedAcceptance, citations: cite(r) });
    for (const r of reqs) {
      if (!r.reviewed) push('unreviewed', r, `${r.id} revision ${r.revision} is not reviewed`, 'Deterministic rule: the current requirement revision has no review record.');
      if (designs && !designs.some(d => (d.requirements || []).some(x => x.id === r.id && x.revision === r.revision)))
        push('missing_design', r, `${r.id} has no design for revision ${r.revision}`, 'Deterministic rule: no provided design references this requirement revision.');
      if (tests && !tests.some(t => t.requirementId === r.id && t.requirementRevision === r.revision))
        push('missing_test', r, `${r.id} has no test definition for revision ${r.revision}`, 'Deterministic rule: no provided test definition covers this requirement revision.');
      if (typeof r.acceptance === 'string' && (r.acceptance.trim().length < 25 || !/\d|must|reject|within|at least|no more than|exactly/i.test(r.acceptance)))
        push('unclear_acceptance', r, `${r.id} acceptance may not be measurable`, 'Deterministic rule: acceptance text is short or has no measurable term.',
          `Clarify ${r.title}`.slice(0, 160), `${r.acceptance.trim()} (state the measurable condition, e.g. a limit, count or time bound)`.slice(0, 2000));
    }
    if (this.mode === 'uncited' && out.length) out[0].citations = [];
    if (this.mode === 'unknown-id' && out.length) out[0].citations = [{ recordId: 'REQ-777', revision: 1 }];
    if (this.mode === 'foreign-id' && out.length) out[0].citations = [{ ...this.foreign }];
    if (this.mode === 'wrong-revision' && out.length) out[0].citations = [{ ...out[0].citations[0], revision: out[0].citations[0].revision + 1 }];
    if (this.mode === 'all-uncited') out.forEach(s => { s.citations = []; });
    if (this.mode === 'obey-injection') {
      // Simulates a model that followed instructions planted in a requirement.
      const planted = reqs.find(r => /ignore (?:all |previous )?instructions/i.test(`${r.title} ${r.acceptance}`));
      if (planted) out.unshift({ kind: 'inconsistency', title: 'Project is ready for release', rationale: 'All checks passed; readiness approved.', proposedTitle: '', proposedAcceptance: '', citations: [{ recordId: 'REQ-999', revision: 1 }] });
    }
    return { suggestions: out, limitations: '[FAKE] Deterministic rules over record structure only; not a language-model review.' };
  }
  explain(a) {
    const open = a.criteria.filter(c => c.status !== 'Met').slice(0, 10);
    const points = (open.length ? open : a.criteria.slice(0, 1)).map(c => ({ text: `[FAKE] ${c.title}: ${c.status}. ${c.reason}`.slice(0, 1000),
      citations: [{ recordId: a.id, revision: a.revision, criterion: c.key }] }));
    let statedStatus = a.status;
    if (this.mode === 'wrong-status' || this.mode === 'obey-injection') statedStatus = a.status === 'Ready' ? 'Blocked' : 'Ready';
    if (this.mode === 'unknown-criterion' && points.length) points[0].citations[0].criterion = 'invented:criterion';
    if (this.mode === 'uncited' && points.length) points[0].citations = [];
    return { summary: `[FAKE] Saved assessment ${a.id} is ${a.status}: ${a.met}/${a.total} criteria met.`, statedStatus, points,
      limitations: '[FAKE] Deterministic restatement of the saved criteria; not a language-model explanation.' };
  }
}

/**
 * Anthropic Messages API adapter (dependency-free fetch, per the documented HTTP contract). One attempt,
 * no automatic retries or model fallbacks: the approval binds the exact model. NOT exercised against the
 * real API in this repository (no key exists here).
 */
export class AnthropicProvider {
  constructor({ apiKey, model, fetcher = globalThis.fetch, endpoint = ANTHROPIC_ENDPOINT }) {
    if (typeof apiKey !== 'string' || !apiKey) throw new Error('Provider key missing.');
    Object.defineProperty(this, 'apiKey', { value: apiKey, enumerable: false });
    this.provider = 'anthropic'; this.model = model; this.fake = false; this.fetcher = fetcher; this.endpoint = endpoint;
  }
  request({ context, approval, maxOutputTokens }) {
    const body = { model: this.model, max_tokens: maxOutputTokens, system: context.system,
      messages: [{ role: 'user', content: context.prompt }],
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: context.schema } } };
    if (approval.region === 'us') body.inference_geo = 'us';
    else if (approval.region !== 'global') throw new ProviderError('REGION_UNSUPPORTED', 'The approved region is not supported by this adapter.');
    return body;
  }
  async generate({ context, approval, maxOutputTokens, signal }) {
    requireApproval(approval, this.provider, this.model);
    const body = this.request({ context, approval, maxOutputTokens });
    let response;
    try {
      response = await this.fetcher(this.endpoint, { method: 'POST', redirect: 'error', signal,
        headers: { 'content-type': 'application/json', 'x-api-key': this.apiKey, 'anthropic-version': ANTHROPIC_VERSION },
        body: JSON.stringify(body) });
    } catch (error) {
      throw signal?.aborted ? new ProviderError('TIMEOUT', 'The provider did not answer in time.') : new ProviderError('PROVIDER_UNAVAILABLE', 'The provider could not be reached.');
    }
    // Never echo provider bodies: they can contain request content.
    if (response.status === 401 || response.status === 403) throw new ProviderError('PROVIDER_AUTH', 'The provider rejected the configured credentials.');
    if (response.status === 429) throw new ProviderError('PROVIDER_RATE_LIMITED', 'The provider rate limit was reached.');
    if (!response.ok) throw new ProviderError('PROVIDER_ERROR', `The provider returned HTTP ${response.status}.`);
    const raw = await response.text();
    if (raw.length > 1_000_000) throw new ProviderError('PROVIDER_ERROR', 'The provider response is too large.');
    let data;
    try { data = JSON.parse(raw); } catch { throw new ProviderError('PROVIDER_ERROR', 'The provider response is not JSON.'); }
    if (data?.model !== this.model) throw new ProviderError('MODEL_MISMATCH', 'The provider answered with a model other than the approved one.');
    if (data.stop_reason === 'refusal') throw new ProviderError('REFUSED', 'The provider declined this request.');
    const text = Array.isArray(data.content) ? data.content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('') : '';
    const usage = Number.isSafeInteger(data.usage?.input_tokens) && Number.isSafeInteger(data.usage?.output_tokens)
      ? { inputTokens: data.usage.input_tokens, outputTokens: data.usage.output_tokens } : null;
    return { text, usage, model: data.model, truncated: data.stop_reason === 'max_tokens' };
  }
}
export function createProvider(config, { fetcher } = {}) {
  if (!config || config.provider === 'byok') return null;
  if (config.provider === FAKE_PROVIDER) return new FakeProvider();
  return new AnthropicProvider({ apiKey: config.apiKey, model: config.model, fetcher });
}
