import { createHash, createHmac, randomUUID } from 'node:crypto';
import { ApiError, object, uuid } from './errors.mjs';
import { sealKey, openKey, resolvePinned, pinnedFetch, redact, EndpointError } from './ai-byok.mjs';
import { ByokProvider } from './ai-adapters.mjs';
import { providerEntry, publicCatalogue, NOT_BUILT } from './ai-catalogue.mjs';
import { usageRecord, summarize, breakdown, series, toCsv } from './ai-usage.mjs';
import { aiPrincipal } from './ai-assist.mjs';
import { ProviderError } from './ai-providers.mjs';

const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const input = message => new ApiError(400, 'INVALID_INPUT', message);
const CONTROL = /[\u0000-\u001f\u007f]/;
const text = (v, max, name) => { if (typeof v !== 'string' || !v.trim() || v.length > max || CONTROL.test(v)) throw input(`${name} must be 1–${max} characters.`); return v.trim(); };
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const INT4 = 2147483647;
/** Strip control characters from provider-supplied identifiers before they are stored or exported. */
export const cleanId = (v, max) => v == null ? null : (String(v).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) || null);
/** Per-process test-connection budget (documented in AI_PROVIDERS.md): per organization and per credential, per minute. */
export class TestLimiter {
  constructor({ perOrg = 20, perCredential = 5, windowMs = 60000, clock = Date.now } = {}) { Object.assign(this, { perOrg, perCredential, windowMs, clock }); this.hits = new Map(); }
  take(orgId, credentialId) {
    const now = this.clock(), keep = list => (list || []).filter(t => now - t < this.windowMs);
    const org = keep(this.hits.get(`o:${orgId}`)), cred = keep(this.hits.get(`c:${credentialId}`));
    if (org.length >= this.perOrg || cred.length >= this.perCredential) throw new ApiError(429, 'RATE_LIMITED', 'Too many connection tests. Wait a minute and try again.');
    org.push(now); cred.push(now); this.hits.set(`o:${orgId}`, org); this.hits.set(`c:${credentialId}`, cred);
    if (this.hits.size > 10000) for (const [k, v] of this.hits) if (!keep(v).length) this.hits.delete(k);
  }
}
const PING = Object.freeze({ system: 'Connection test. Reply with the JSON object {"ok":true}.', prompt: 'ping', schema: { type: 'object' } });

/**
 * BYOK management (owner/admin, enforced again by navyix_byok.execute). A configured key never enables a run:
 * runs still need an owner approval naming provider and exact model (navyix_ai.execute).
 * Keys are accepted once, sealed here, and never returned; responses carry only the masked hint.
 */
export class ByokService {
  /**
   * `config` is byokConfig(env) or null. With null, usage analytics and prices still work and every credential
   * operation is refused (KEYS_DISABLED). A config object without a master key is a programming error.
   */
  constructor(repository, { config, fetcher = null, resolver, clock = Date.now, limiter = new TestLimiter({ clock }), testTimeoutMs = 10000 }) {
    if (config !== null && !config?.masterKey) throw new Error('BYOK requires NAVYIX_AI_KEY_ENCRYPTION_KEY.');
    // Without an injected fetcher (tests), every provider call connects to the address validated by resolvePinned.
    this.repository = repository; this.config = config; this.injectedFetcher = fetcher; this.resolver = resolver; this.clock = clock; this.limiter = limiter; this.testTimeoutMs = testTimeoutMs;
  }
  /**
   * Keyed digest of a submitted secret for idempotency only: HMAC under an HKDF subkey of the server master key (not the
   * sealing key), so the stored request hash (a SHA-256 over this digest and other fields) cannot be used to test guesses.
   */
  secretDigest(orgId, scope, secret) {
    return createHmac('sha256', this.keys().hmacKey).update(`navyix-ai-idempotency:v1:${orgId}:${scope}:`).update(String(secret ?? '')).digest('hex');
  }
  get keysEnabled() { return Boolean(this.config); }
  keys() {
    if (!this.config) throw new ApiError(409, 'KEYS_DISABLED', 'Organization provider keys are off. The operator must set NAVYIX_AI_KEY_ENCRYPTION_KEY on the API server.');
    return this.config;
  }
  catalogue() {
    const local = this.config?.localEndpoints || [];
    return { providers: publicCatalogue(), notBuilt: NOT_BUILT, keysEnabled: this.keysEnabled, localEndpoints: [...local],
      keysHint: this.config ? null : 'Organization provider keys are off. Set NAVYIX_AI_KEY_ENCRYPTION_KEY (32 random bytes, base64url) on the API server.',
      localEndpointsHint: local.length ? null : 'Local runtimes are off. Set NAVYIX_AI_LOCAL_ENDPOINTS on the API server, e.g. http://127.0.0.1:11434.' };
  }
  settings(entry, value = {}) {
    object(value, ['resource', 'apiVersion', 'baseUrl', 'deployment']);
    const out = {};
    if (entry.id === 'azure-openai') {
      out.resource = text(value.resource, 200, 'Azure endpoint');
      out.deployment = text(value.deployment, 64, 'Deployment name');
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(out.deployment)) throw input('Deployment name may use letters, digits, dot, underscore and hyphen.');
      out.apiVersion = value.apiVersion === undefined ? 'v1' : text(value.apiVersion, 40, 'API version');
      if (!/^(?:v1|\d{4}-\d{2}-\d{2}(?:-preview)?)$/.test(out.apiVersion)) throw input('API version must be v1 or a dated version such as 2024-10-21.');
    }
    if (entry.local) out.baseUrl = text(value.baseUrl, 200, 'Base URL');
    return out;
  }
  async target(entry, settings) {
    try {
      const pinned = await resolvePinned(entry, settings, { localEndpoints: this.keys().localEndpoints, resolver: this.resolver });
      return { base: pinned.origin, fetcher: this.injectedFetcher || pinnedFetch(pinned.address, pinned.family) };
    } catch (e) { if (e instanceof EndpointError) throw new ApiError(400, e.code, e.message); throw e; }
  }
  async base(entry, settings) { return (await this.target(entry, settings)).base; }
  async credentials(principal, orgId) { return this.repository.execute(aiPrincipal(principal), 'credentials', uuid(orgId), {}, null); }
  async createCredential(principal, orgId, value, requestId) {
    const actor = aiPrincipal(principal); orgId = uuid(orgId); requestId = uuid(requestId);
    object(value, ['provider', 'label', 'apiKey', 'settings']);
    const entry = providerEntry(value.provider);
    if (!entry) throw input('Choose a provider from the catalogue.');
    const settings = this.settings(entry, value.settings);
    await this.base(entry, settings);
    const credentialId = randomUUID();
    const needsKey = entry.fields.includes('apiKey');
    if (needsKey && typeof value.apiKey !== 'string') throw input('Enter the API key.');
    let sealed = { nonce: null, ciphertext: null, tag: null, hint: null };
    try { if (value.apiKey) sealed = sealKey(this.keys().masterKey, { orgId, credentialId, secret: value.apiKey }); }
    catch (e) { throw input(e.message); }
    const label = text(value.label ?? entry.name, 80, 'Label');
    // The request hash never includes the key, only a keyed digest of it: an identical retry replays, while a
    // reused Idempotency-Key with a different key is refused as a conflict instead of silently dropping it.
    const requestHash = fingerprint({ operation: 'credential.create', orgId, provider: entry.id, label, settings, secret: this.secretDigest(orgId, 'create', value.apiKey) });
    return this.repository.execute(actor, 'credential.create', orgId, { credentialId, provider: entry.id, label, settings, ...sealed, requestHash }, requestId);
  }
  async rotateCredential(principal, orgId, credentialId, value, requestId) {
    const actor = aiPrincipal(principal); orgId = uuid(orgId); credentialId = uuid(credentialId); requestId = uuid(requestId);
    object(value, ['apiKey']);
    let sealed;
    try { sealed = sealKey(this.keys().masterKey, { orgId, credentialId, secret: value.apiKey }); } catch (e) { throw input(e.message); }
    return this.repository.execute(actor, 'credential.rotate', orgId, { credentialId, ...sealed, requestHash: fingerprint({ operation: 'credential.rotate', orgId, credentialId, secret: this.secretDigest(orgId, credentialId, value.apiKey) }) }, requestId);
  }
  async setDefaultModel(principal, orgId, credentialId, value, requestId) {
    const actor = aiPrincipal(principal); orgId = uuid(orgId); credentialId = uuid(credentialId); requestId = uuid(requestId);
    object(value, ['model']);
    if (typeof value.model !== 'string' || !MODEL.test(value.model)) throw input('Choose an exact model id.');
    return this.repository.execute(actor, 'credential.model', orgId, { credentialId, model: value.model, requestHash: fingerprint({ operation: 'credential.model', orgId, credentialId, model: value.model }) }, requestId);
  }
  async changeCredential(principal, orgId, credentialId, command, requestId) {
    if (!['credential.disable', 'credential.enable', 'credential.delete'].includes(command)) throw input('Unknown credential change.');
    const actor = aiPrincipal(principal); orgId = uuid(orgId); credentialId = uuid(credentialId); requestId = uuid(requestId);
    return this.repository.execute(actor, command, orgId, { credentialId, requestHash: fingerprint({ operation: command, orgId, credentialId }) }, requestId);
  }
  /** Loads and decrypts a credential for a server-side call. The plaintext never leaves this process. */
  async provider(actor, orgId, projectId, credentialId, model, runId) {
    // The database releases ciphertext only for this actor's PENDING run under an active approval naming this credential,
    // this exact model and the credential's provider. The answer is checked again here: no run uses an unapproved model.
    const s = await this.repository.execute(actor, 'credential.secret', orgId, { projectId, credentialId, runId, model }, null);
    if (s.model !== model) throw new ApiError(409, 'APPROVAL_MISMATCH', 'The run must use the approved provider, model and credential.');
    const entry = providerEntry(s.provider);
    const key = s.ciphertext ? openKey(this.keys().masterKey, { orgId, credentialId, nonce: s.nonce, ciphertext: s.ciphertext, tag: s.tag }) : '';
    const { base, fetcher } = await this.target(entry, s.settings || {});
    return { entry, provider: new ByokProvider({ providerId: entry.id, base, key, model, options: s.settings || {}, fetcher }) };
  }
  /** "Test connection": the provider's documented model-list (or /info) call. Records a usage row; sends no org data. */
  async testConnection(principal, orgId, credentialId) {
    const actor = aiPrincipal(principal); orgId = uuid(orgId); credentialId = uuid(credentialId);
    const listing = await this.repository.execute(actor, 'credentials', orgId, {}, null);
    const cred = listing.credentials.find(c => c.id === credentialId && c.state === 'active');
    if (!cred) throw new ApiError(404, 'NOT_FOUND', 'Credential unavailable.');
    this.limiter.take(orgId, credentialId);
    const entry = providerEntry(cred.provider);
    // One deadline (10 s by default) covers DNS resolution, the secret fetch and the provider call. If it expires before
    // the call, nothing was sent: 504 TIMEOUT and no usage row. After the call starts, the abort is a recorded TIMEOUT.
    const controller = new AbortController(); let timer;
    const expired = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new ApiError(504, 'TIMEOUT', 'The connection test did not finish in time. Nothing was sent to the provider.')); }, this.testTimeoutMs); });
    expired.catch(() => {});
    const within = work => Promise.race([work, expired]);
    const model = cred.settings?.deployment || cred.settings?.defaultModel || entry.defaultModel || 'connection-test';
    let result, key = '';
    try {
      const { base, fetcher } = await within(this.target(entry, cred.settings || {}));
      const s = await within(this.repository.execute(actor, 'credential.secret', orgId, { projectId: null, credentialId, testOnly: true }, null));
      key = s?.ciphertext ? openKey(this.keys().masterKey, { orgId, credentialId, nonce: s.nonce, ciphertext: s.ciphertext, tag: s.tag }) : '';
      if (controller.signal.aborted) await expired;
      const p = new ByokProvider({ providerId: entry.id, base, key, model, options: cred.settings, fetcher });
    try {
      if (p.adapter.models) {
        const r = await p.listModels({ signal: controller.signal });
        const models = r.models.length ? r.models : entry.models.map(m => ({ id: m.id, name: m.id, contextWindow: m.contextWindow ?? null, curated: true }));
        result = { ok: true, status: r.status, latencyMs: r.latencyMs, requestId: r.requestId ?? null, models, note: r.models.length ? null : 'The provider returned no models; showing the curated list.' };
      } else {
        // No data-plane model list (Azure): a minimal 16-token request with a fixed prompt; no organization data.
        await p.generate({ context: PING, approval: { provider: entry.id, model }, maxOutputTokens: 16, signal: controller.signal }).catch(e => { if (e.code !== 'MODEL_MISMATCH') throw e; });
        result = { ok: true, status: p.last?.status ?? null, latencyMs: p.last?.latencyMs ?? null, requestId: p.last?.requestId ?? null, models: [{ id: model, name: model, contextWindow: null }], note: 'Tested with a minimal fixed request to the deployment.' };
      }
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      result = { ok: false, status: e.meta?.status ?? null, latencyMs: e.meta?.latencyMs ?? null, code: e.code, message: e.message, providerMessage: redact(e.meta?.providerMessage, key) || null, models: [] };
    }
    } finally { clearTimeout(timer); }
    // Connection tests are provider calls too: one usage row each (no project; model lists report no tokens).
    await this.usageRecorder.record(actor, orgId, { projectId: null, purpose: 'connection_test', provider: entry.id, model, credentialId, local: entry.local,
      usage: null, meta: { status: result.status, latencyMs: result.latencyMs, requestId: result.requestId ?? null, finishReason: null },
      outcome: result.ok ? 'succeeded' : 'failed', error: result.ok ? null : { code: result.code, message: result.message, providerMessage: result.providerMessage } });
    return result;
  }
  async prices(principal, orgId) { return this.repository.execute(aiPrincipal(principal), 'prices', uuid(orgId), {}, null); }
  async setPrice(principal, orgId, value, requestId) {
    const actor = aiPrincipal(principal); orgId = uuid(orgId); requestId = uuid(requestId);
    object(value, ['provider', 'model', 'input', 'output', 'currency', 'source']);
    if (!providerEntry(value.provider)) throw input('Choose a provider from the catalogue.');
    if (typeof value.model !== 'string' || !MODEL.test(value.model)) throw input('Enter an exact model id.');
    for (const k of ['input', 'output']) if (typeof value[k] !== 'number' || !Number.isFinite(value[k]) || value[k] < 0 || value[k] > 100000) throw input('Prices are USD-style amounts per million tokens, 0–100000.');
    const currency = value.currency ?? 'USD';
    if (!/^[A-Z]{3}$/.test(currency)) throw input('Currency must be a three-letter code.');
    const source = value.source === undefined ? null : text(value.source, 300, 'Source');
    const payload = { provider: value.provider, model: value.model, input: value.input, output: value.output, currency, source };
    return this.repository.execute(actor, 'price.set', orgId, { ...payload, requestHash: fingerprint({ operation: 'price.set', orgId, ...payload }) }, requestId);
  }
  get usageRecorder() { return this._recorder ||= new UsageRecorder(this.repository, { clock: this.clock }); }
  /** Records one provider call. Called for every call, success or failure. */
  async record(actor, orgId, fields) { return this.usageRecorder.record(actor, orgId, fields); }
  async usage(principal, orgId, query = {}) {
    object(query, ['from', 'to', 'provider', 'model', 'projectId', 'user', 'status', 'format']);
    const from = query.from ? new Date(query.from) : null, to = query.to ? new Date(query.to) : null;
    if ((from && Number.isNaN(+from)) || (to && Number.isNaN(+to))) throw input('Dates must be ISO dates.');
    const value = await this.repository.execute(aiPrincipal(principal), 'usage.list', uuid(orgId), { from: from?.toISOString() ?? null, to: to?.toISOString() ?? null }, null);
    const rows = value.rows.map(r => ({ ...r, estimatedCost: r.estimatedCost == null ? null : Number(r.estimatedCost) })).filter(r =>
      (!query.provider || r.provider === query.provider) && (!query.model || r.model === query.model) && (!query.projectId || r.projectId === query.projectId) &&
      (!query.user || r.actor === query.user) && (!query.status || r.outcome === query.status));
    if (query.format === 'csv') return { csv: toCsv(rows) };
    return { from: value.from, to: value.to, summary: summarize(rows), series: series(rows), byProvider: breakdown(rows, 'provider'), byModel: breakdown(rows, 'model'), rows,
      note: 'Costs are estimates from the organization price table; "not priced" means no verified price is set.' };
  }
}

/**
 * Writes one usage row per provider call (metadata only). Needs only the BYOK repository, so the environment
 * provider path records usage too. The database computes the estimated cost: organization price row first,
 * then the catalogue's verified seed price, 0 for local runtimes, otherwise "not priced".
 */
export class UsageRecorder {
  constructor(repository, { clock = Date.now } = {}) { this.repository = repository; this.clock = clock; }
  async record(actor, orgId, fields) {
    // Provider-reported values are clamped to the column ranges (and flagged) so a row is never lost to an overflow.
    let clamped = false;
    const clamp = (v, max) => { if (v == null || !Number.isFinite(Number(v))) return null; const n = Math.max(0, Math.trunc(Number(v))); if (n > max) { clamped = true; return max; } return n; };
    const usage = fields.usage ? { inputTokens: clamp(fields.usage.inputTokens, INT4), outputTokens: clamp(fields.usage.outputTokens, INT4) } : null;
    const meta = { ...(fields.meta || {}), latencyMs: clamp(fields.meta?.latencyMs, 600000), status: Number.isInteger(fields.meta?.status) && fields.meta.status >= 100 && fields.meta.status <= 599 ? fields.meta.status : null,
      requestId: cleanId(fields.meta?.requestId, 200), finishReason: cleanId(fields.meta?.finishReason, 60) };
    const error = fields.error ? { ...fields.error, code: /^[A-Z_]{1,40}$/.test(String(fields.error.code || '')) ? fields.error.code : 'PROVIDER_ERROR',
      message: cleanId(fields.error.message, 500), providerMessage: cleanId(fields.error.providerMessage, 500) } : null;
    const row = usageRecord({ at: this.clock(), ...fields, usage, meta, error, contextWindow: clamp(fields.contextWindow, INT4) || null, price: null });
    const seed = providerEntry(fields.provider)?.prices?.[fields.model] || null;
    const { occurredAt, estimatedCost, currency, totalTokens, contextShare, ...payload } = row;
    return this.repository.execute(actor, 'usage.record', orgId, { ...payload, local: Boolean(fields.local), clamped,
      seedInput: seed ? seed.input : null, seedOutput: seed ? seed.output : null }, null);
  }
}

const sqlstate = error => error?.code === 'P2010' ? error.meta?.code : error?.code;
export function byokError(error) {
  const code = sqlstate(error);
  if (code === '42501') return new ApiError(404, 'NOT_FOUND', 'Organization, project or credential is unavailable for this account.');
  if (code === '22023' || code === '22P02' || code === '23514') return new ApiError(400, 'INVALID_INPUT', 'BYOK request input is invalid.');
  if (code === 'NXB01') return new ApiError(403, 'ROLE_FORBIDDEN', 'Only organization owners and admins can manage AI providers and see AI usage.');
  if (code === 'NXB02') return new ApiError(404, 'CREDENTIAL_UNAVAILABLE', 'That provider credential is not active.');
  if (code === 'NXB03') return new ApiError(409, 'CREDENTIAL_LIMIT', 'This organization already has the maximum number of provider credentials.');
  if (code === '22003') return new ApiError(400, 'INVALID_INPUT', 'BYOK request input is out of range.');
  if (code === 'NXB05') return new ApiError(409, 'INVALID_TRANSITION', 'That change does not apply to the current state. Reload.');
  if (['P2034', 'P2002'].includes(error?.code) || ['40001', '40P01', '23505'].includes(code)) return new ApiError(409, 'CONFLICT', 'The record changed or the request ID was reused. Reload.');
  return null;
}
export class PrismaByokRepository {
  constructor(prisma) { this.prisma = prisma; }
  async assertRuntime() {
    const [r] = await this.prisma.$queryRawUnsafe(`SELECT
      NOT r.rolsuper AND NOT r.rolbypassrls AND current_setting('row_security')='on' AND pg_has_role(current_user,'navyix_runtime','member') AS safe,
      NOT pg_has_role(current_user,'navyix_byok_executor','member') AS isolated,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='navyix_byok' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity) AS tables,
      NOT has_table_privilege(current_user,'navyix_byok.credential','SELECT') AS sealed,
      EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles o ON o.oid=p.proowner
        WHERE n.nspname='navyix_byok' AND p.proname='execute' AND p.prosecdef AND o.rolname='navyix_byok_executor'
        AND NOT o.rolsuper AND NOT o.rolbypassrls AND NOT o.rolcanlogin
        AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp','row_security=on']) AS guarded
      FROM pg_roles r WHERE r.rolname=current_user`);
    if (!r?.safe || !r.isolated || r.tables !== 4 || !r.sealed || !r.guarded) throw new Error('BYOK migration or restricted function owner is unavailable.');
  }
  async execute(principal, command, orgId, payload, requestId) {
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRawUnsafe(`SELECT set_config('navyix.issuer',$1,true),set_config('navyix.subject',$2,true),set_config('navyix.org_id',$3,true)`, principal.issuer, principal.subject, orgId);
        const [row] = await tx.$queryRawUnsafe('SELECT navyix_byok.execute($1,$2::uuid,$3::jsonb,$4::uuid) AS result', command, orgId, JSON.stringify(payload), requestId);
        if (!row?.result || typeof row.result !== 'object') throw new Error('Invalid BYOK response.');
        return row.result;
      }, { isolationLevel: 'Serializable', maxWait: 3000, timeout: 15000 });
    } catch (error) { const mapped = byokError(error); if (mapped) throw mapped; throw error; }
  }
}
