/** Browser-only adapter. No bearer tokens, localStorage, or automatic local-data transfer. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const stages = ['design', 'build', 'test', 'release'];
export class WorkspaceError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const error = (code, message) => new WorkspaceError(0, code, message);
const freeze = value => {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};
export class BrowserWorkspace {
  /**
   * writeRetry (optional): { classify(error) -> 'transient'|'stale'|'other', delay(attempt) -> ms, maxRetries, onRetry({attempt,maxRetries,delayMs}) }.
   * The rule itself lives in packages/workflow/src (classifyWriteFailure/writeRetryDelay); without it no automatic retry happens.
   */
  constructor({ fetcher = (...args) => fetch(...args), uuid = () => crypto.randomUUID(), onSessionLost = () => {}, writeRetry = null,
    sleep = (ms, signal) => new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    }) } = {}) {
    this.fetcher = fetcher; this.uuid = uuid; this.onSessionLost = onSessionLost; this.generation = 0;
    this.writeRetry = writeRetry; this.sleep = sleep; this.retryAbort = null;
    this.clear();
  }
  clear() { this.cancelRetry(); this.authenticated = false; this.csrf = null; this.expiresAt = null; this.orgId = null; this.projects = []; this.project = null; this.buildId = null; this.readiness = {}; this.pending = null; this.writeFlight = null; }
  /** Stops waiting for an automatic retry. The pending save is kept; "Retry same save" sends it again with its original key. */
  cancelRetry() { const abort = this.retryAbort; this.retryAbort = null; abort?.abort(error('RETRY_CANCELLED', 'Automatic retry stopped. Your save was not confirmed; retry the same save when ready.')); }
  get retrying() { return Boolean(this.retryAbort); }
  assertCurrent(version) { if (version !== this.generation) throw error('STALE_CONTEXT', 'Workspace context changed.'); }
  async request(path, { body, key, method = 'GET', timeoutMs = 20000 } = {}) {
    const generation = this.generation;
    const headers = { accept: 'application/json' };
    if (method === 'POST') { headers['content-type'] = 'application/json'; headers['x-navyix-csrf'] = this.csrf || ''; if (key) headers['idempotency-key'] = key; }
    let response, value;
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), Math.min(Math.max(timeoutMs, 1000), 120000));
    try {
      response = await this.fetcher('/api/browser/' + path, { method, headers, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      value = await response.json();
    } catch { this.assertCurrent(generation); throw error('NETWORK_UNCONFIRMED', 'The server did not confirm the operation. Retry the same request.'); }
    finally { clearTimeout(timer); }
    this.assertCurrent(generation);
    if (response.status === 401) {
      this.generation++; this.clear(); this.onSessionLost();
      throw new WorkspaceError(401, 'SESSION_EXPIRED', 'Your session expired. Sign in again.');
    }
    if (!response.ok) throw new WorkspaceError(response.status, value?.error?.code || 'REQUEST_FAILED', value?.error?.message || 'The request could not be completed.');
    return value;
  }
  async init() {
    const generation = this.generation;
    try {
      const session = await this.request('session'); this.assertCurrent(generation);
      if (session?.authenticated !== true || typeof session.csrfToken !== 'string' || !session.csrfToken || !Number.isFinite(Date.parse(session.expiresAt)) || Date.parse(session.expiresAt) <= Date.now()) throw error('INVALID_SESSION', 'Invalid session response.');
      this.authenticated = true; this.csrf = session.csrfToken; this.expiresAt = session.expiresAt; return true;
    } catch (e) { if (e.status === 401) return false; throw e; }
  }
  async connect(orgId) {
    if (!this.authenticated) throw error('SIGN_IN_REQUIRED', 'Sign in first.');
    if (this.pending) throw error('PENDING_WRITE', 'Resolve the pending save before switching organizations.');
    if (!UUID.test(orgId || '')) throw error('INVALID_ORGANIZATION', 'Use the organization UUID provided by your administrator.');
    const generation = ++this.generation;
    this.orgId = orgId.toLowerCase(); this.projects = []; this.project = null; this.readiness = {};
    await this.refreshList(generation); this.assertCurrent(generation);
    if (this.projects.length) await this.load(this.projects[0].id);
  }
  async refreshList(generation = this.generation) {
    const org = this.orgId; let after = null; const projects = [], seen = new Set();
    for (let page = 0; page < 3; page++) {
      const data = await this.request(`api/orgs/${org}/projects?limit=50${after ? `&after=${after}` : ''}`);
      this.assertCurrent(generation);
      if (!Array.isArray(data.projects)) throw error('INVALID_RESPONSE', 'Invalid project list.');
      for (const project of data.projects) {
        if (!UUID.test(project.id || '') || seen.has(project.id) || projects.length >= 100) throw error('INVALID_RESPONSE', 'Unexpected project list.');
        seen.add(project.id); projects.push(project);
      }
      if (!data.next) { this.projects = projects; return; }
      if (!UUID.test(data.next) || after === data.next) throw error('INVALID_RESPONSE', 'Invalid page cursor.');
      after = data.next;
    }
    throw error('PROJECT_LIMIT', 'The server returned too many projects.');
  }
  async load(projectId, buildId = null) {
    if (this.pending) throw error('PENDING_WRITE', 'Resolve the pending save before reloading.');
    if (!UUID.test(projectId || '')) throw error('INVALID_PROJECT', 'Choose a project.');
    const generation = ++this.generation, org = this.orgId;
    this.project = null; this.readiness = {};
    for (let attempt = 0; attempt < 2; attempt++) {
      const p = await this.request(`api/orgs/${org}/projects/${projectId}`); this.assertCurrent(generation);
      if (p.id !== projectId || !Array.isArray(p.builds) || !Number.isSafeInteger(p.revision)) throw error('INVALID_RESPONSE', 'Invalid project response.');
      const target = buildId === null ? p.builds.at(-1)?.id : buildId || undefined;
      const selectedBuild = target ? p.builds.find(build => build.id === target) : null;
      if (target && !selectedBuild) throw error('INVALID_BUILD', 'The selected build does not belong to this project.');
      const entries = await Promise.all(stages.map(async stage => {
        const q = new URLSearchParams({ stage, environment: p.environment }); if (target) q.set('buildId', target);
        const result = await this.request(`api/orgs/${org}/projects/${projectId}/readiness?${q}`);
        return [stage, result];
      }));
      this.assertCurrent(generation);
      if (entries.some(([, a]) => a?.projectId !== p.id || a?.projectRevision !== p.revision)) continue;
      if (entries.some(([stage, a]) => a.stage !== stage || a.environment !== p.environment ||
          a.buildId !== (target || null) || a.artifactDigest !== (selectedBuild?.artifactDigest || null) ||
          !Array.isArray(a.criteria) || !['Ready', 'Blocked', 'Insufficient evidence', 'Ready with accepted conditions'].includes(a.status)))
        throw error('INVALID_RESPONSE', 'Readiness does not match the selected activity, artifact and environment.');
      this.project = p; this.buildId = buildId; this.readiness = Object.fromEntries(entries); return p;
    }
    throw error('REVISION_CHANGED', 'The project changed while loading. Reload before editing.');
  }
  async save(path, body) {
    if (!this.authenticated) throw error('SIGN_IN_REQUIRED', 'Sign in first.');
    if (this.pending) throw error('PENDING_WRITE', 'Retry the pending save before starting another one.');
    if (!UUID.test(this.orgId || '')) throw error('ORGANIZATION_REQUIRED', 'Connect an organization first.');
    const root = `api/orgs/${this.orgId}/projects`;
    const projectId = path === root ? null : this.project?.id;
    if (path !== root && (!UUID.test(projectId || '') || path !== `${root}/${projectId}/commands` ||
        !Number.isSafeInteger(body?.expectedRevision) || body.expectedRevision < 1 ||
        body.expectedRevision !== this.project.revision || body.expectedRevision >= Number.MAX_SAFE_INTEGER))
      throw error('INVALID_SAVE_TARGET', 'The save must match the current project and revision.');
    let snapshot;
    try { snapshot = freeze(JSON.parse(JSON.stringify(body))); }
    catch { throw error('INVALID_SAVE_BODY', 'The save must contain serializable JSON.'); }
    const key = this.uuid();
    if (!UUID.test(key || '')) throw error('INVALID_REQUEST_ID', 'A valid save identifier is required.');
    this.pending = Object.freeze({ path, body: snapshot, key, generation: this.generation, orgId: this.orgId,
      projectId, revision: projectId ? snapshot.expectedRevision + 1 : 1 });
    return this.retry();
  }
  async retry() {
    const pending = this.pending;
    if (!pending) throw error('NO_PENDING_WRITE', 'There is no save to retry.');
    // Check BEFORE sending: a previous session's request must not run as the current account.
    if (!this.authenticated || pending.generation !== this.generation || pending.orgId !== this.orgId ||
        (pending.projectId && pending.projectId !== this.project?.id)) {
      if (this.pending === pending) this.pending = null;
      throw error('STALE_CONTEXT', 'Session or project changed. Reconcile the earlier save in its original workspace.');
    }
    if (this.writeFlight?.pending === pending) return this.writeFlight.promise;
    const flight = { pending, promise: null };
    this.writeFlight = flight;
    flight.promise = this.sendPending(pending).finally(() => { if (this.writeFlight === flight) this.writeFlight = null; });
    return flight.promise;
  }
  async sendPending(pending) {
    const policy = this.writeRetry;
    for (let attempt = 1; ; attempt++) {
      try { return await this.sendOnce(pending); }
      catch (e) {
        const kind = policy && e instanceof WorkspaceError ? policy.classify(e) : 'other';
        if (kind !== 'transient' || this.pending !== pending) throw e;
        // Transient serialization conflict: nothing was written. Same body, same idempotency key, bounded jittered backoff.
        if (attempt > policy.maxRetries) throw new WorkspaceError(409, 'CONFLICT_RETRY_EXHAUSTED',
          `The server was busy with other changes and did not apply your save after ${policy.maxRetries} automatic retries. Nothing was lost: retry the same save.`);
        const delayMs = policy.delay(attempt), abort = new AbortController();
        this.retryAbort = abort;
        try { policy.onRetry?.({ attempt, maxRetries: policy.maxRetries, delayMs }); await this.sleep(delayMs, abort.signal); }
        catch (stop) { if (this.retryAbort === abort) this.retryAbort = null; this.assertCurrent(pending.generation); throw stop instanceof WorkspaceError ? stop : error('RETRY_CANCELLED', 'Automatic retry stopped.'); }
        if (this.retryAbort === abort) this.retryAbort = null;
        this.assertCurrent(pending.generation);
        if (this.pending !== pending) throw error('STALE_CONTEXT', 'Workspace context changed.');
      }
    }
  }
  async sendOnce(pending) {
    try {
      const ack = await this.request(pending.path, { method: 'POST', body: pending.body, key: pending.key });
      this.assertCurrent(pending.generation);
      if (this.pending !== pending) throw error('STALE_CONTEXT', 'Workspace context changed.');
      // This matches the existing WorkflowService receipt contract, including create revision 1.
      if (!ack || !UUID.test(ack.projectId || '') || ack.requestId !== pending.key ||
          ack.revision !== pending.revision || (pending.projectId && ack.projectId !== pending.projectId))
        throw error('INVALID_SAVE_ACK', 'The response does not confirm this save. Retry the original request.');
      this.pending = null;
      return { projectId: ack.projectId, revision: ack.revision, requestId: ack.requestId };
    } catch (e) {
      // A transient conflict (under a retry policy) keeps the pending save: it was not applied and may be resent as-is.
      const transient = this.writeRetry && e instanceof WorkspaceError && this.writeRetry.classify(e) === 'transient';
      if (this.pending === pending && !transient && e.status >= 400 && e.status < 500 && ![408, 429].includes(e.status)) this.pending = null;
      throw e;
    }
  }
  async create(input) {
    if (!this.orgId) throw error('ORGANIZATION_REQUIRED', 'Connect an organization first.');
    return this.save(`api/orgs/${this.orgId}/projects`, input);
  }
  async command(type, input) {
    if (!this.project) throw error('PROJECT_REQUIRED', 'Choose a project.');
    return this.save(`api/orgs/${this.orgId}/projects/${this.project.id}/commands`, { expectedRevision: this.project.revision, type, input });
  }
  async afterSave(ack, buildId = null) {
    try { await this.refreshList(); return await this.load(ack.projectId, buildId); }
    catch (e) {
      if (e.status === 401 || e.code === 'STALE_CONTEXT') throw e;
      throw error('SAVED_REFRESH_FAILED', 'The server saved your change, but reloading failed. Reload; do not submit it again.');
    }
  }
  async logout() {
    try { await this.request('logout', { method: 'POST', body: {} }); }
    catch (e) { if (e.status !== 401) throw e; }
    this.generation++; this.clear();
  }
}
