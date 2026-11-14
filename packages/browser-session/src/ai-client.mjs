/** Cookie-session adapter for approved-source AI drafts (G5). Identity, role and approvals are decided by the server. */
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const RECORD = /^(?:REQ|DSN|TST|ASM)-\d{3}$/;
const PURPOSES = ['gap_review', 'assessment_explanation'];
const RUN_STATUSES = ['pending', 'completed', 'rejected', 'failed', 'revoked'];
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const invalid = () => fail('INVALID_AI_RESPONSE', 'The AI response could not be confirmed.');
const count = value => Number.isSafeInteger(value) && value >= 0;
const str = (value, max) => typeof value === 'string' && value.length <= max;
const citationsOk = (list, explanation) => Array.isArray(list) && list.length > 0 && list.every(c => RECORD.test(c?.recordId || '') && count(c.revision) &&
  (!explanation || typeof c.criterion === 'string'));
/** Validates a stored run before display; drafts that fail are never rendered as suggestions. */
export function checkRun(run) {
  if (!ID.test(run?.id || '') || !PURPOSES.includes(run.purpose) || !RUN_STATUSES.includes(run.status) || !Array.isArray(run.issues) ||
      !Array.isArray(run.sourceRefs) || !Array.isArray(run.decisions) || !str(run.provider, 40) || !str(run.model, 200)) invalid();
  const o = run.output;
  if (o !== null) {
    if (run.status !== 'completed' || o.format !== 'navyix-ai-draft/1' || o.draft !== true || o.executedEvidence !== false || o.appliesChanges !== false) invalid();
    const items = run.purpose === 'gap_review' ? o.suggestions : o.points;
    if (!Array.isArray(items) || items.length > 20 || items.some((x, i) => x?.id !== `${run.purpose === 'gap_review' ? 'S' : 'P'}${i + 1}` ||
      !citationsOk(x.citations, run.purpose !== 'gap_review'))) invalid();
  }
  return run;
}
export class AiClient {
  constructor(workspace) { this.api = workspace; this.epoch = 0; this.reset(); }
  reset() {
    this.epoch++; this.orgId = null; this.status = null; this.unavailable = null; this.projects = []; this.projectId = null; this.project = null;
    this.approvals = []; this.runs = []; this.run = null; this.pending = null; this.flight = null; this.generation = null;
  }
  current(epoch, generation) {
    if (epoch !== this.epoch || generation !== this.api.generation || !this.api.authenticated) fail('STALE_CONTEXT', 'Session or organization changed.');
  }
  requireSession() {
    if (!this.api.authenticated || (this.generation !== null && this.generation !== this.api.generation)) { this.reset(); fail('STALE_CONTEXT', 'Sign in and reload before continuing.'); }
  }
  /** Loads AI status and the caller's projects. A 404 status means AI is not enabled for this server. */
  async load(orgId) {
    this.requireSession();
    if (this.pending) fail('PENDING_CHANGE', 'Resolve the unconfirmed request first.');
    if (!ID.test(orgId || '')) fail('INVALID_INPUT', 'Choose an organization.');
    const keep = this.epoch + 1; this.reset(); this.epoch = keep;
    const epoch = this.epoch, generation = this.api.generation;
    this.orgId = orgId.toLowerCase(); this.generation = generation;
    let status;
    try { status = await this.api.request(`api/orgs/${this.orgId}/ai/status`); }
    catch (e) { this.current(epoch, generation); if (e.status === 404) { this.unavailable = 'AI assistance is not enabled on this server, or you are not a member of this organization.'; return null; } throw e; }
    const list = await this.api.request(`api/orgs/${this.orgId}/projects?limit=50`);
    this.current(epoch, generation);
    // A BYOK-only server (NAVYIX_AI_PROVIDER=byok) has no environment provider or model.
    const envOk = status?.provider === null ? status.byok === true && status.model === null : str(status?.provider, 40) && str(status?.model, 80);
    if (status?.orgId !== this.orgId || status.enabled !== true || typeof status.fake !== 'boolean' || !envOk ||
        !count(status.usage?.requests) || !count(status.usage?.tokens) || !count(status.limits?.dailyRequests) || !count(status.limits?.dailyTokens) ||
        !Array.isArray(status.regions) || !Array.isArray(list?.projects)) invalid();
    this.status = status;
    this.projects = list.projects.filter(p => ID.test(p?.id || '') && typeof p.name === 'string').map(p => ({ id: p.id, name: p.name }));
    return status;
  }
  async refreshStatus() {
    const epoch = this.epoch, generation = this.api.generation;
    const status = await this.api.request(`api/orgs/${this.orgId}/ai/status`); this.current(epoch, generation);
    if (status?.orgId !== this.orgId || !count(status.usage?.requests)) invalid();
    this.status = status;
  }
  async selectProject(projectId) {
    this.requireSession();
    if (!this.orgId) fail('ORGANIZATION_REQUIRED', 'Choose an organization first.');
    if (!ID.test(projectId || '')) fail('INVALID_INPUT', 'Choose a project.');
    const epoch = this.epoch, generation = this.api.generation, org = this.orgId;
    const [project, approvals, runs] = await Promise.all([
      this.api.request(`api/orgs/${org}/projects/${projectId}`),
      this.api.request(`api/orgs/${org}/ai/approvals?projectId=${projectId}`),
      this.api.request(`api/orgs/${org}/ai/projects/${projectId}/runs`)
    ]);
    this.current(epoch, generation);
    if (project?.id !== projectId || !Array.isArray(project.requirements) || !Array.isArray(approvals?.approvals) || !Array.isArray(runs?.runs)) invalid();
    if (approvals.approvals.some(a => !ID.test(a?.id || '') || a.projectId !== projectId || !['active', 'revoked'].includes(a.state))) invalid();
    if (runs.runs.some(r => !ID.test(r?.id || '') || !RUN_STATUSES.includes(r.status) || !PURPOSES.includes(r.purpose))) invalid();
    this.projectId = projectId; this.project = project; this.approvals = approvals.approvals; this.runs = runs.runs; this.run = null;
    this.actorRole = approvals.actorRole; this.projectRole = runs.projectRole;
    return this.project;
  }
  async openRun(runId) {
    this.requireSession();
    if (!ID.test(runId || '') || !this.projectId) fail('INVALID_INPUT', 'Choose a run.');
    const epoch = this.epoch, generation = this.api.generation;
    const run = checkRun(await this.api.request(`api/orgs/${this.orgId}/ai/projects/${this.projectId}/runs/${runId}`));
    this.current(epoch, generation);
    this.run = run; return run;
  }
  start(kind, path, body) {
    this.requireSession();
    if (!this.orgId) fail('ORGANIZATION_REQUIRED', 'Choose an organization first.');
    if (this.pending) fail('PENDING_CHANGE', 'Retry the original request before starting another.');
    this.pending = Object.freeze({ kind, path, body: Object.freeze(structuredClone(body)), key: this.api.uuid(), epoch: this.epoch, generation: this.api.generation });
    return this.retry();
  }
  createApproval(value) { return this.start('approval', `api/orgs/${this.orgId}/ai/approvals`, { ...value, projectId: this.projectId }); }
  revokeApproval(id) {
    if (!this.approvals.some(a => a.id === id && a.state === 'active')) fail('INVALID_INPUT', 'Choose an active approval.');
    return this.start('revoke', `api/orgs/${this.orgId}/ai/approvals/${id}/revoke`, {});
  }
  startRun({ purpose, approvalId, assessmentId, note }) {
    const body = { purpose, approvalId, ...(purpose === 'assessment_explanation' ? { assessmentId } : {}), ...(note && note.trim() ? { note: note.trim() } : {}) };
    return this.start('run', `api/orgs/${this.orgId}/ai/projects/${this.projectId}/runs`, body);
  }
  decide(itemId, decision, { note, edited } = {}) {
    if (!this.run) fail('INVALID_INPUT', 'Open a run first.');
    const body = { itemId, decision, ...(note ? { note } : {}), ...(decision === 'edited' ? { edited } : {}) };
    return this.start('decision', `api/orgs/${this.orgId}/ai/projects/${this.projectId}/runs/${this.run.id}/decisions`, body);
  }
  async retry() {
    const p = this.pending;
    if (!p) fail('NO_PENDING_CHANGE', 'There is no unconfirmed request.');
    if (p.epoch !== this.epoch || p.generation !== this.api.generation || !this.api.authenticated) {
      if (this.pending === p) this.pending = null;
      fail('STALE_CONTEXT', 'Organization context changed. Reload before continuing.');
    }
    if (this.flight?.pending === p) return this.flight.promise;
    const flight = { pending: p, promise: null };
    this.flight = flight;
    flight.promise = this.send(p).finally(() => { if (this.flight === flight) this.flight = null; });
    return flight.promise;
  }
  async send(p) {
    try {
      const r = await this.api.request(p.path, { method: 'POST', body: p.body, key: p.key });
      this.current(p.epoch, p.generation);
      if (p.kind === 'run') { checkRun(r?.run); }
      else if (r?.requestId !== p.key || r.orgId !== this.orgId) invalid();
      if (this.pending === p) this.pending = null;
      return { kind: p.kind, ...r };
    } catch (e) {
      // 4xx (incl. 429 budget) means not executed; anything else stays pending for an identical retry.
      if (this.pending === p && e.status >= 400 && e.status < 500 && e.status !== 408) this.pending = null;
      throw e;
    }
  }
  /**
   * Saving an accepted suggestion goes through the ordinary workflow command with the current project
   * revision. The server applies the usual role checks; nothing is created by the AI run itself.
   */
  async addRequirement({ title, acceptance }) {
    this.requireSession();
    if (!this.project) fail('INVALID_INPUT', 'Choose a project.');
    const epoch = this.epoch, generation = this.api.generation;
    const r = await this.api.request(`api/orgs/${this.orgId}/projects/${this.projectId}/commands`, { method: 'POST', key: this.api.uuid(),
      body: { type: 'requirement.add', input: { title, acceptance, owner: this.project.owner }, expectedRevision: this.project.revision } });
    this.current(epoch, generation);
    if (r?.projectId !== this.projectId || !count(r.revision)) invalid();
    return r;
  }
}

const CREDENTIAL_STATES = ['active', 'disabled'];
/**
 * Cookie-session adapter for organization provider keys, prices and AI usage (owner/admin; the server decides).
 * A key is sent once on create or rotate and is never read back: the server returns only a masked hint.
 */
export class AiAdminClient {
  constructor(workspace) { this.api = workspace; this.orgId = null; this.generation = null; }
  bind(orgId) {
    if (!this.api.authenticated) fail('STALE_CONTEXT', 'Sign in and reload before continuing.');
    if (!ID.test(orgId || '')) fail('INVALID_INPUT', 'Choose an organization.');
    this.orgId = orgId.toLowerCase(); this.generation = this.api.generation;
  }
  path(tail) {
    if (!this.orgId || this.generation !== this.api.generation || !this.api.authenticated) fail('STALE_CONTEXT', 'Organization context changed. Reload before continuing.');
    return `api/orgs/${this.orgId}/ai/${tail}`;
  }
  async catalogue() {
    const r = await this.api.request(this.path('catalogue'));
    if (!Array.isArray(r?.providers) || r.providers.some(p => !str(p?.id, 40) || !str(p.name, 80) || !Array.isArray(p.fields))) invalid();
    return r;
  }
  async credentials() {
    const r = await this.api.request(this.path('credentials'));
    if (!Array.isArray(r?.credentials) || r.credentials.some(c => !ID.test(c?.id || '') || !CREDENTIAL_STATES.includes(c.state) ||
      (c.keyHint !== null && !str(c.keyHint, 8)) || 'apiKey' in c || 'ciphertext' in c)) invalid();
    return r;
  }
  post(tail, body) { return this.api.request(this.path(tail), { method: 'POST', body, key: this.api.uuid() }); }
  createCredential(value) { return this.post('credentials', value); }
  rotateCredential(id, apiKey) { if (!ID.test(id || '')) fail('INVALID_INPUT', 'Choose a credential.'); return this.post(`credentials/${id}/rotate`, { apiKey }); }
  changeCredential(id, action) {
    if (!ID.test(id || '') || !['disable', 'enable', 'delete'].includes(action)) fail('INVALID_INPUT', 'Choose a credential.');
    return this.post(`credentials/${id}/${action}`, {});
  }
  setModel(id, model) { if (!ID.test(id || '')) fail('INVALID_INPUT', 'Choose a credential.'); return this.post(`credentials/${id}/model`, { model }); }
  async testCredential(id) {
    if (!ID.test(id || '')) fail('INVALID_INPUT', 'Choose a credential.');
    const r = await this.post(`credentials/${id}/test`, {});
    if (typeof r?.ok !== 'boolean' || !Array.isArray(r.models)) invalid();
    return r;
  }
  async prices() { const r = await this.api.request(this.path('prices')); if (!Array.isArray(r?.prices)) invalid(); return r; }
  setPrice(value) { return this.post('prices', value); }
  async usage(filters = {}) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) q.set(k, String(v));
    const r = await this.api.request(this.path(`usage${q.size ? `?${q}` : ''}`));
    if (!Array.isArray(r?.rows) || typeof r.summary?.calls !== 'number' || !Array.isArray(r.series) || !Array.isArray(r.byProvider)) invalid();
    return r;
  }
}
