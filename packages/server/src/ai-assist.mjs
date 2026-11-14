import { createHash } from 'node:crypto';
import { ApiError, object, uuid } from './errors.mjs';
import { PURPOSES, SOURCES, LIMITS, GuardrailError, buildContext, validateOutput } from './ai-guardrails.mjs';
import { ProviderError } from './ai-providers.mjs';
import { providerEntry } from './ai-catalogue.mjs';

/** Region a BYOK owner declares on the approval (recorded, shown, audited; providers choose their own processing). */
export const BYOK_REGIONS = Object.freeze(['global', 'us', 'eu', 'local']);
const BYOK_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const int4 = v => v == null || !Number.isFinite(Number(v)) ? null : Math.min(2147483647, Math.max(0, Math.trunc(Number(v))));

const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const input = message => new ApiError(400, 'INVALID_INPUT', message);
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const plain = (value, max, name, { optional = false } = {}) => {
  if (optional && (value === undefined || value === null || value === '')) return null;
  if (typeof value !== 'string' || !value.trim() || value.length > max || CONTROL.test(value)) throw input(`${name} must be 1–${max} characters of plain text.`);
  return value.trim();
};
const list = (value, allowed, name, max) => {
  if (!Array.isArray(value) || !value.length || value.length > max || new Set(value).size !== value.length || value.some(v => !allowed.includes(v)))
    throw input(`Choose one or more valid ${name}.`);
  return [...value].sort((a, b) => allowed.indexOf(a) - allowed.indexOf(b));
};
export function aiPrincipal(principal) {
  if (!principal || typeof principal.issuer !== 'string' || !principal.issuer || principal.issuer.length > 2048 ||
      typeof principal.subject !== 'string' || !principal.subject || principal.subject.length > 255) throw new ApiError(401, 'UNAUTHENTICATED', 'A verified account is required.');
  return { issuer: principal.issuer, subject: principal.subject };
}
/** Race the provider against the timeout even if an adapter ignores the abort signal. */
async function bounded(work, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new ProviderError('TIMEOUT', 'The provider did not answer in time.')); }, timeoutMs); });
  try { return await Promise.race([work(controller.signal), timeout]); } finally { clearTimeout(timer); }
}

/**
 * Approved-source AI drafts (G5 part 1). Authorization, approval checks, source selection, budgets and
 * audit are enforced by one guarded database function; this layer validates shape, builds the bounded
 * context from the authorized source set, calls the provider and validates its output.
 * Drafts are never applied: nothing here writes workflow records or readiness.
 */
export class AiAssistService {
  /**
   * `provider` is the environment-configured adapter (null when NAVYIX_AI_PROVIDER=byok). `byok` (ByokService) adds
   * organization-owned credentials; `usage` (UsageRecorder) writes one usage row per provider call.
   */
  constructor(repository, { config, provider, byok = null, usage = null, clock = Date.now, onError = () => {} }) {
    if (!config) throw new Error('AI provider does not match the configuration.');
    if (config.provider === 'byok') { if (provider || !byok) throw new Error('AI provider does not match the configuration.'); }
    else if (!provider || provider.provider !== config.provider || provider.model !== config.model) throw new Error('AI provider does not match the configuration.');
    this.repository = repository; this.config = config; this.provider = provider; this.byok = byok; this.usage = usage || byok?.usageRecorder || null; this.clock = clock; this.onError = onError;
  }
  async status(principal, orgId) {
    const value = await this.repository.execute(aiPrincipal(principal), 'status', uuid(orgId), {}, null);
    const c = this.config;
    return { ...value, enabled: true, provider: c.provider === 'byok' ? null : c.provider, model: c.model, fake: c.fake, regions: [...c.regions],
      byok: Boolean(this.byok), byokRegions: this.byok ? BYOK_REGIONS : [],
      limits: { dailyRequests: c.dailyRequests, dailyTokens: c.dailyTokens, maxOutputTokens: c.maxOutputTokens, timeoutMs: c.timeoutMs } };
  }
  async approvals(principal, orgId, options = {}) {
    object(options, ['projectId']);
    return this.repository.execute(aiPrincipal(principal), 'approvals', uuid(orgId), { projectId: options.projectId === undefined ? null : uuid(options.projectId) }, null);
  }
  async createApproval(principal, orgId, value, requestId) {
    const actor = aiPrincipal(principal); orgId = uuid(orgId); requestId = uuid(requestId);
    object(value, ['projectId', 'sources', 'purposes', 'provider', 'model', 'region', 'retention', 'credentialId']);
    const projectId = uuid(value.projectId);
    const sources = list(value.sources, SOURCES, 'source types', 4), purposes = list(value.purposes, PURPOSES, 'purposes', 2);
    if (purposes.includes('gap_review') && !sources.includes('requirements')) throw input('Gap review needs the requirements source.');
    if (purposes.includes('assessment_explanation') && !sources.includes('assessment')) throw input('Assessment explanation needs the assessment source.');
    let credentialId = null;
    if (value.credentialId !== undefined) {
      // BYOK approval: names a configured credential, its provider and one exact model. The database re-checks
      // that the credential is active, in this organization and for this provider.
      if (!this.byok) throw input('Organization provider keys are not enabled on this server.');
      credentialId = uuid(value.credentialId);
      if (!providerEntry(value.provider)) throw input('Choose a provider from the catalogue.');
      if (typeof value.model !== 'string' || value.model.length > 200 || !BYOK_MODEL.test(value.model)) throw input('Enter the exact model id.');
      if (!BYOK_REGIONS.includes(value.region)) throw input(`Region must be one of: ${BYOK_REGIONS.join(', ')}.`);
    } else {
      if (value.provider !== this.config.provider || value.model !== this.config.model)
        throw new ApiError(409, 'APPROVAL_MISMATCH', 'An approval must name the provider and model this server is configured to use.');
      if (!this.config.regions.includes(value.region)) throw input(`Region must be one of: ${this.config.regions.join(', ')}.`);
    }
    const retention = plain(value.retention, 200, 'Retention policy');
    const payload = { projectId, sources, purposes, provider: value.provider, model: value.model, region: value.region, retention, ...(credentialId ? { credentialId } : {}) };
    return this.repository.execute(actor, 'approval.create', orgId, { ...payload, requestHash: fingerprint({ operation: 'approval.create', orgId, ...payload }) }, requestId);
  }
  async revokeApproval(principal, orgId, approvalId, value, requestId) {
    const actor = aiPrincipal(principal); orgId = uuid(orgId); approvalId = uuid(approvalId); requestId = uuid(requestId);
    object(value, []);
    return this.repository.execute(actor, 'approval.revoke', orgId, { approvalId, requestHash: fingerprint({ operation: 'approval.revoke', orgId, approvalId }) }, requestId);
  }
  async runs(principal, orgId, projectId) {
    return this.repository.execute(aiPrincipal(principal), 'runs', uuid(orgId), { projectId: uuid(projectId) }, null);
  }
  async run(principal, orgId, projectId, runId) {
    return (await this.repository.execute(aiPrincipal(principal), 'run.get', uuid(orgId), { projectId: uuid(projectId), runId: uuid(runId) }, null)).run;
  }
  async startRun(principal, orgId, projectId, value, requestId) {
    const actor = aiPrincipal(principal); orgId = uuid(orgId); projectId = uuid(projectId); requestId = uuid(requestId);
    object(value, ['purpose', 'approvalId', 'assessmentId', 'note']);
    if (!PURPOSES.includes(value.purpose)) throw input('Choose gap review or assessment explanation.');
    const approvalId = uuid(value.approvalId);
    const assessmentId = value.purpose === 'assessment_explanation' ? value.assessmentId : undefined;
    if (value.purpose === 'assessment_explanation' && (typeof assessmentId !== 'string' || !/^ASM-\d{3}$/.test(assessmentId))) throw input('Choose a saved assessment.');
    if (value.purpose === 'gap_review' && value.assessmentId !== undefined) throw input('Gap review does not take an assessment.');
    // The only free text from the browser: an optional bounded note, sent as untrusted data.
    const note = plain(value.note, LIMITS.noteChars, 'Note', { optional: true });
    const c = this.config;
    const request = { projectId, approvalId, purpose: value.purpose, assessmentId: assessmentId ?? null, note };
    const envProvider = c.provider === 'byok' ? null : c.provider;
    const prepared = await this.repository.execute(actor, 'run.prepare', orgId, { ...request, provider: envProvider, model: c.model,
      maxOutputTokens: c.maxOutputTokens, dailyRequests: c.dailyRequests, dailyTokens: c.dailyTokens,
      requestHash: fingerprint({ operation: 'run.prepare', orgId, ...request }) }, requestId);
    if (prepared.replay) {
      if (prepared.status === 'pending') throw new ApiError(409, 'RUN_PENDING', 'This request is still running or was interrupted. Its result cannot be confirmed yet.');
      return { replayed: true, run: await this.run(actor, orgId, projectId, prepared.runId) };
    }
    let status, output = null, issues = [], usage = null, context = null;
    const approval = prepared.approval, credentialId = approval.credentialId || null;
    // One provider for this run: the approval's BYOK credential, or the environment provider. No fallback either way.
    let adapter = credentialId ? null : this.provider, entry = null, called = false, callError = null, started = 0, latencyMs = null;
    try {
      context = buildContext({ purpose: value.purpose, sources: prepared.sources, note });
      if (credentialId && !this.byok) throw new ProviderError('BYOK_DISABLED', 'Organization provider keys are not enabled on this server.');
      // The credential lookup, decrypt and DNS resolution count against the same bounded run timeout as the call.
      const reply = await bounded(async signal => {
        if (credentialId) {
          // The key is fetched and decrypted only now; the database releases it only for this pending run.
          ({ entry, provider: adapter } = await this.byok.provider(actor, orgId, projectId, credentialId, approval.model, prepared.runId));
          if (signal.aborted) throw new ProviderError('TIMEOUT', 'The provider did not answer in time.');
        }
        called = true; started = performance.now();
        return adapter.generate({ purpose: value.purpose, context, approval, maxOutputTokens: c.maxOutputTokens, signal });
      }, c.timeoutMs);
      latencyMs = Math.round(performance.now() - started);
      usage = reply.usage;
      ({ status, output, issues } = validateOutput(context, reply.text, { provider: approval.provider, model: approval.model, fake: adapter.fake === true, truncated: reply.truncated === true }));
    } catch (error) {
      if (called && latencyMs === null) latencyMs = Math.round(performance.now() - started);
      callError = error;
      if (error instanceof ApiError && !called) {
        // Credential could not be loaded or its endpoint was refused: nothing was sent to a provider.
        status = 'failed'; issues = [{ code: error.code, message: error.message }];
      } else if (!(error instanceof GuardrailError) && !(error instanceof ProviderError)) {
        status = 'failed'; issues = [{ code: 'INTERNAL_ERROR', message: 'The draft could not be produced.' }];
      } else {
        status = error instanceof GuardrailError ? 'rejected' : 'failed';
        issues = [{ code: error.code, message: error.message }];
      }
    }
    // No projectId here: the function re-checks approval and project access itself and records a
    // revocation that happened during the provider call as status "revoked" (draft discarded).
    let done = null, completeError = null;
    try {
      done = await this.repository.execute(actor, 'run.complete', orgId, { runId: prepared.runId, status, output, issues,
        // Provider-reported counts are clamped to the int4 run columns; the usage row records that a clamp happened.
        inputTokens: int4(usage?.inputTokens), outputTokens: int4(usage?.outputTokens), contextHash: context?.contextHash ?? null,
        tokenEstimate: context ? context.tokenEstimate + c.maxOutputTokens : null }, null);
    } catch (error) { completeError = error; }
    // Every provider call that was actually made gets a durable usage row (metadata only), success or failure,
    // even when completing the run failed. The write is authorised by the run, not by live project access.
    let usageRecorded = null;
    if (called && this.usage) {
      const meta = adapter?.last || {};
      const model = approval.model, cat = entry || providerEntry(approval.provider);
      const final = done?.run?.status ?? status;
      // run.complete failed: the call was made but its result was not saved, and the row says exactly that.
      const outcome = completeError ? 'completion_failed' : final === 'completed' ? 'succeeded' : ['rejected', 'failed', 'revoked'].includes(final) ? final : 'failed';
      try {
        await this.usage.record(actor, orgId, { projectId, purpose: value.purpose, provider: approval.provider, model, credentialId, runId: prepared.runId,
          local: Boolean(cat?.local) || approval.provider === 'fake', usage, contextWindow: cat?.models?.find(m => m.id === model)?.contextWindow ?? null,
          meta: { status: meta.status ?? null, latencyMs: meta.latencyMs ?? latencyMs, requestId: meta.requestId ?? null, finishReason: meta.finishReason ?? null },
          outcome, error: completeError && !callError ? { code: 'RUN_COMPLETE_FAILED', message: 'The provider answered but the run result could not be saved.' } : callError instanceof ProviderError ? { code: callError.code, message: callError.message, providerMessage: meta.providerMessage } : callError ? { code: callError.code || 'INTERNAL_ERROR', message: 'The draft could not be produced.' } : null });
        usageRecorded = true;
      } catch (error) {
        usageRecorded = false;
        // Never silent: an operator-visible error naming the run (no key, prompt or provider body).
        try { this.onError({ code: 'AI_USAGE_WRITE_FAILED', runId: prepared.runId, orgId, cause: typeof error?.code === 'string' ? error.code : 'UNKNOWN' }); } catch { /* logging must not fail the run */ }
      }
    }
    if (completeError) throw completeError;
    return { replayed: false, run: done.run, ...(usageRecorded === null ? {} : { usageRecorded }) };
  }
  async decide(principal, orgId, projectId, runId, value, requestId) {
    const actor = aiPrincipal(principal); orgId = uuid(orgId); projectId = uuid(projectId); runId = uuid(runId); requestId = uuid(requestId);
    object(value, ['itemId', 'decision', 'note', 'edited']);
    if (typeof value.itemId !== 'string' || !/^[SP]\d{1,2}$/.test(value.itemId)) throw input('Choose a draft item.');
    if (!['accepted', 'edited', 'rejected'].includes(value.decision)) throw input('Decision must be accepted, edited or rejected.');
    const note = plain(value.note, 500, 'Note', { optional: true });
    let edited = null;
    if (value.decision === 'edited') {
      object(value.edited, ['title', 'acceptance']);
      edited = { title: plain(value.edited.title, LIMITS.title, 'Title'), acceptance: plain(value.edited.acceptance, LIMITS.acceptance, 'Acceptance') };
    } else if (value.edited !== undefined) throw input('Only an edited decision carries edited text.');
    const payload = { projectId, runId, itemId: value.itemId, decision: value.decision, note, edited };
    return this.repository.execute(actor, 'decision.record', orgId, { ...payload, requestHash: fingerprint({ operation: 'decision.record', orgId, ...payload }) }, requestId);
  }
}

const sqlstate = error => error?.code === 'P2010' ? error.meta?.code : error?.code;
/** Stable, non-leaking mapping from the function's SQLSTATEs. Never echoes database messages. */
export function aiError(error) {
  const code = sqlstate(error);
  if (code === '42501') return new ApiError(404, 'NOT_FOUND', 'Organization, project, approval or run is unavailable for this account.');
  if (code === '22023' || code === '22P02') return new ApiError(400, 'INVALID_INPUT', 'AI request input is invalid.');
  if (code === 'NXA01') return new ApiError(403, 'ROLE_FORBIDDEN', 'Your role cannot perform this AI operation.');
  if (code === 'NXA02') return new ApiError(403, 'APPROVAL_UNAVAILABLE', 'No active approval covers this project, purpose and source. Ask an organization owner.');
  if (code === 'NXA03') return new ApiError(413, 'INPUT_TOO_LARGE', 'The approved sources exceed the per-request limits. Nothing was sent to the provider.');
  if (code === 'NXA04') return new ApiError(429, 'BUDGET_EXCEEDED', 'The organization’s daily AI budget is used up. Nothing was sent to the provider.');
  if (code === 'NXA05') return new ApiError(409, 'INVALID_TRANSITION', 'That change does not apply to the current state. Reload.');
  if (code === 'NXA06') return new ApiError(409, 'APPROVAL_LIMIT', 'This project already has the maximum number of active approvals.');
  if (code === 'NXA08') return new ApiError(409, 'CREDENTIAL_UNAVAILABLE', 'The approval’s provider credential is disabled, deleted or for another provider. Ask an owner.');
  if (code === 'NXA07') return new ApiError(409, 'APPROVAL_MISMATCH', 'The approval names a different provider or model than this server uses. Ask an owner for a new approval.');
  if (['P2034', 'P2002'].includes(error?.code) || ['40001', '40P01', '23505'].includes(code))
    return new ApiError(409, 'CONFLICT', 'The record changed, already has a decision, or the request ID was reused. Reload.');
  return null;
}
export class PrismaAiRepository {
  constructor(prisma) { this.prisma = prisma; }
  async assertRuntime() {
    const [r] = await this.prisma.$queryRawUnsafe(`SELECT
      NOT r.rolsuper AND NOT r.rolbypassrls AND current_setting('row_security')='on'
      AND pg_has_role(current_user,'navyix_runtime','member') AS safe,
      NOT pg_has_role(current_user,'navyix_ai_executor','member') AS isolated,
      NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.relkind='r' AND pg_has_role(current_user,c.relowner,'member')) AS nonowner,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='navyix_ai' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity) AS tables,
      EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles o ON o.oid=p.proowner
        WHERE n.nspname='navyix_ai' AND p.proname='execute' AND p.prosecdef
        AND o.rolname='navyix_ai_executor' AND NOT o.rolsuper AND NOT o.rolbypassrls AND NOT o.rolcanlogin
        AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp','row_security=on']) AS guarded
      FROM pg_roles r WHERE r.rolname=current_user`);
    if (!r?.safe || !r.isolated || !r.nonowner || r.tables !== 4 || !r.guarded) throw new Error('AI migration or restricted function owner is unavailable.');
  }
  async execute(principal, command, orgId, payload, requestId) {
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRawUnsafe(`SELECT set_config('navyix.issuer',$1,true),set_config('navyix.subject',$2,true),set_config('navyix.org_id',$3,true)`,
          principal.issuer, principal.subject, orgId);
        const [row] = await tx.$queryRawUnsafe('SELECT navyix_ai.execute($1,$2::uuid,$3::jsonb,$4::uuid) AS result', command, orgId, JSON.stringify(payload), requestId);
        if (!row?.result || typeof row.result !== 'object') throw new Error('Invalid AI response.');
        return row.result;
      }, { isolationLevel: 'Serializable', maxWait: 3000, timeout: 15000 });
    } catch (error) {
      const mapped = aiError(error);
      if (mapped) throw mapped;
      throw error;
    }
  }
}
