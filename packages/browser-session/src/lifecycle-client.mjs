/** Cookie-session adapter for organization lifecycle (G4). Identity and role come from the server only. */
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const ROLES = ['OWNER', 'ADMIN', 'CONTRIBUTOR', 'REVIEWER', 'VIEWER'];
const STATUSES = ['active', 'suspended', 'removed'];
const ACTIONS = { suspend: 'suspended', reactivate: 'active', remove: 'removed', restore: 'active', 'transfer-ownership': 'active' };
/** Which server-provided flag allows each action on a row. The server rechecks every rule. */
const ALLOWED_BY = { suspend: 'changeable', reactivate: 'changeable', remove: 'changeable', restore: 'restorable', 'transfer-ownership': 'transferable' };
const EXPORT_FORMAT = 'navyix-organization-export/2';
const erasureOf = value => value === null || (value && ID.test(value.id || '') && ['requested', 'completed'].includes(value.state) && date(value.requestedAt));
const USAGE_KEYS = ['projects', 'activeMembers', 'inactiveMembers', 'pendingInvitations', 'invitationRecords', 'savedAssessments', 'githubObservations', 'ciDeliveries', 'aiProviderKeys', 'aiUsageRecords', 'auditEvents'];
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const invalid = () => fail('INVALID_LIFECYCLE_RESPONSE', 'The lifecycle response could not be confirmed.');
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const count = value => Number.isSafeInteger(value) && value >= 0;
export class LifecycleClient {
  constructor(workspace) { this.api = workspace; this.epoch = 0; this.reset(); }
  reset() { this.epoch++; this.orgId = null; this.rows = []; this.next = null; this.actorRole = null; this.usage = null; this.pending = null; this.flight = null; this.generation = null; }
  current(epoch, generation) {
    if (epoch !== this.epoch || generation !== this.api.generation || !this.api.authenticated) fail('STALE_CONTEXT', 'Session or organization changed.');
  }
  requireSession() {
    if (!this.api.authenticated || (this.generation !== null && this.generation !== this.api.generation)) {
      this.reset(); fail('STALE_CONTEXT', 'Sign in and reload this organization before continuing.');
    }
  }
  /** Loads members and usage for one organization. Rows are validated before display. */
  async load(orgId, after = null) {
    this.requireSession();
    if (this.pending) fail('PENDING_CHANGE', 'Resolve the unconfirmed change first.');
    if (!ID.test(orgId || '') || (after && !ID.test(after))) fail('INVALID_INPUT', 'Choose an organization.');
    const epoch = ++this.epoch, generation = this.api.generation;
    this.orgId = orgId.toLowerCase(); this.rows = []; this.next = null; this.usage = null; this.actorRole = null;
    const [list, usage] = await Promise.all([
      this.api.request(`api/orgs/${this.orgId}/lifecycle/members?limit=50${after ? '&after=' + after : ''}`),
      this.api.request(`api/orgs/${this.orgId}/lifecycle/usage`)
    ]);
    this.current(epoch, generation);
    if (list?.orgId !== this.orgId || !Array.isArray(list.members) || list.members.length > 50 || !['OWNER', 'ADMIN'].includes(list.actorRole)) invalid();
    let previous = after;
    const rows = list.members.map(row => {
      if (!ID.test(row?.userId || '') || (previous && row.userId <= previous) || typeof row.email !== 'string' || row.email.length > 254 ||
          !ROLES.includes(row.role) || !STATUSES.includes(row.status) || !count(row.revision) || typeof row.changeable !== 'boolean' ||
          typeof row.self !== 'boolean' || typeof row.accountActive !== 'boolean' || typeof row.transferable !== 'boolean' ||
          typeof row.restorable !== 'boolean' || typeof row.erasable !== 'boolean' || !erasureOf(row.erasure)) invalid();
      previous = row.userId;
      return { userId: row.userId, email: row.email, role: row.role, status: row.status, revision: row.revision, changeable: row.changeable, self: row.self, accountActive: row.accountActive,
        transferable: row.transferable, restorable: row.restorable, erasable: row.erasable, erasure: row.erasure ? { id: row.erasure.id, state: row.erasure.state, requestedAt: row.erasure.requestedAt } : null };
    });
    if (list.next !== null && (!ID.test(list.next || '') || rows.length !== 50 || list.next !== rows.at(-1).userId)) invalid();
    if (usage?.orgId !== this.orgId || !Array.isArray(usage.usage) || typeof usage.organizationName !== 'string' || !date(usage.measuredAt) ||
        usage.usage.length !== USAGE_KEYS.length || usage.usage.some((u, i) => u?.key !== USAGE_KEYS[i] || !count(u.used) || !(u.limit === null || count(u.limit))) ||
        !(usage.deletionRequest === null || (ID.test(usage.deletionRequest?.id || '') && date(usage.deletionRequest.requestedAt) && typeof usage.deletionRequest.reason === 'string'))) invalid();
    this.rows = rows; this.next = list.next; this.actorRole = list.actorRole; this.generation = generation;
    this.usage = { organizationName: usage.organizationName, measuredAt: usage.measuredAt, items: usage.usage.map(u => ({ key: u.key, used: u.used, limit: u.limit })), deletionRequest: usage.deletionRequest };
    return { rows, usage: this.usage };
  }
  start(kind, path, body, expected) {
    this.requireSession();
    if (!this.orgId) fail('ORGANIZATION_REQUIRED', 'Choose an organization first.');
    if (this.pending) fail('PENDING_CHANGE', 'Retry the original change before starting another.');
    this.pending = Object.freeze({ kind, path, body: Object.freeze(structuredClone(body)), expected: Object.freeze(structuredClone(expected)),
      key: this.api.uuid(), epoch: this.epoch, generation: this.api.generation });
    return this.retry();
  }
  change(action, userId) {
    if (!Object.hasOwn(ACTIONS, action)) fail('INVALID_INPUT', 'Unknown member action.');
    const row = this.rows.find(r => r.userId === userId);
    if (!row || !row[ALLOWED_BY[action]]) fail('INVALID_INPUT', 'Choose a member you can change from this page.');
    return this.start('member', `api/orgs/${this.orgId}/lifecycle/members/${row.userId}/${action}`, { expectedRevision: row.revision },
      { orgId: this.orgId, userId: row.userId, status: ACTIONS[action], revision: row.revision + 1,
        role: action === 'transfer-ownership' ? 'OWNER' : action === 'restore' ? 'VIEWER' : null });
  }
  /** Records an erasure request for a removed member. Nothing is erased until an operator processes it. */
  requestErasure(userId, reason) {
    const row = this.rows.find(r => r.userId === userId);
    if (!row || !row.erasable) fail('INVALID_INPUT', 'Only removed members without an erasure request can be chosen.');
    const text = String(reason || '').trim();
    if (!text || text.length > 500) fail('INVALID_INPUT', 'Give a reason of 1–500 characters.');
    return this.start('erasure.request', `api/orgs/${this.orgId}/lifecycle/members/${row.userId}/erasure-requests`, { expectedRevision: row.revision, reason: text },
      { orgId: this.orgId, userId: row.userId, revision: row.revision + 1 });
  }
  cancelErasure(userId) {
    const row = this.rows.find(r => r.userId === userId);
    if (row?.erasure?.state !== 'requested') fail('INVALID_INPUT', 'There is no open erasure request for this member.');
    return this.start('erasure.cancel', `api/orgs/${this.orgId}/lifecycle/erasure-requests/${row.erasure.id}/cancel`, {},
      { orgId: this.orgId, userId: row.userId, erasureRequestId: row.erasure.id });
  }
  requestDeletion(reason, confirmSlug) {
    return this.start('deletion.request', `api/orgs/${this.orgId}/lifecycle/deletion-requests`, { reason: String(reason || '').trim(), confirmSlug: String(confirmSlug || '').trim() }, { orgId: this.orgId });
  }
  cancelDeletion() {
    const id = this.usage?.deletionRequest?.id;
    if (!id) fail('INVALID_INPUT', 'There is no open deletion request.');
    return this.start('deletion.cancel', `api/orgs/${this.orgId}/lifecycle/deletion-requests/${id}/cancel`, {}, { orgId: this.orgId, deletionRequestId: id });
  }
  async retry() {
    const p = this.pending;
    if (!p) fail('NO_PENDING_CHANGE', 'There is no unconfirmed change.');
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
      if (r?.requestId !== p.key || r.orgId !== p.expected.orgId) invalid();
      if (p.kind === 'member' && (r.userId !== p.expected.userId || r.status !== p.expected.status || r.revision !== p.expected.revision ||
          (p.expected.role && r.role !== p.expected.role))) invalid();
      if (p.kind === 'erasure.request' && (r.userId !== p.expected.userId || r.revision !== p.expected.revision || !ID.test(r.erasureRequestId || '') || r.state !== 'requested')) invalid();
      if (p.kind === 'erasure.cancel' && (r.userId !== p.expected.userId || r.erasureRequestId !== p.expected.erasureRequestId || r.state !== 'cancelled')) invalid();
      if (p.kind === 'deletion.request' && (!ID.test(r.deletionRequestId || '') || r.state !== 'requested' || !date(r.requestedAt))) invalid();
      if (p.kind === 'deletion.cancel' && (r.deletionRequestId !== p.expected.deletionRequestId || r.state !== 'cancelled')) invalid();
      if (this.pending === p) this.pending = null;
      return { kind: p.kind, ...r };
    } catch (e) {
      if (this.pending === p && e.status >= 400 && e.status < 500 && ![408, 429].includes(e.status)) this.pending = null;
      throw e;
    }
  }
  /** Owner-only export (assembled from pages by the API, up to 16 MB). Each attempt is a fresh, audited read. */
  async exportOrganization() {
    this.requireSession();
    if (!this.orgId) fail('ORGANIZATION_REQUIRED', 'Choose an organization first.');
    const epoch = this.epoch, generation = this.api.generation, key = this.api.uuid();
    const r = await this.api.request(`api/orgs/${this.orgId}/lifecycle/export`, { method: 'POST', body: {}, key, timeoutMs: 90000 });
    this.current(epoch, generation);
    if (r?.format !== EXPORT_FORMAT || r.requestId !== key || r.organization?.id !== this.orgId ||
        ['members', 'projects', 'savedAssessments', 'githubObservations', 'ciDeliveries', 'ciRegistrations', 'invitations', 'auditEvents'].some(k => !Array.isArray(r[k]))) invalid();
    return r;
  }
}
