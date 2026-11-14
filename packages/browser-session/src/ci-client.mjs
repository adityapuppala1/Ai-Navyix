/** Browser-safe CI evidence adapter: same-origin session only. Signing secrets are returned once and never stored. */
import { WorkspaceError } from './client.mjs';
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const SHA = /^sha256:[a-f0-9]{64}$/;
const SOURCES = { 'fake-lab': { label: 'FAKE LAB SOURCE', independent: false } };
const fail = (code, message) => { throw new WorkspaceError(0, code, message); };
const time = v => Number.isFinite(Date.parse(v));
export class CiEvidenceClient {
  constructor(workspace, { uuid = () => (workspace.uuid ? workspace.uuid() : crypto.randomUUID()) } = {}) { this.workspace = workspace; this.uuid = uuid; this.epoch = 0; this.clear(); }
  clear() { this.epoch++; this.deliveries = []; this.registrations = []; this.canManage = false; this.selected = null; this.loaded = false; }
  static source(key) { return Object.hasOwn(SOURCES, key) ? SOURCES[key] : { label: 'UNKNOWN SOURCE', independent: false }; }
  context() { const w = this.workspace; if (!w.orgId || !w.project) fail('PROJECT_REQUIRED', 'Select an organization and project.'); return { orgId: w.orgId, projectId: w.project.id, generation: w.generation }; }
  same(c, epoch) { this.workspace.assertCurrent(c.generation); if (c.orgId !== this.workspace.orgId || c.projectId !== this.workspace.project?.id || epoch !== this.epoch) fail('STALE_CONTEXT', 'Workspace context changed.'); }
  path(c) { return `api/orgs/${c.orgId}/projects/${c.projectId}/ci`; }
  check(row) {
    if (!ID.test(row?.id || '') || !ID.test(row.deliveryId || '') || !ID.test(row.registrationId || '') || !SHA.test(row.payloadSha256 || '') ||
        !Object.hasOwn(SOURCES, row.source) || row.signatureVerified !== true || !time(row.receivedAt) || !time(row.signedAt) ||
        !['matched', 'unmatched'].includes(row.association) || !Array.isArray(row.associationReasons) || !['active', 'revoked'].includes(row.registrationState)) fail('INVALID_RESPONSE', 'Invalid CI delivery record.');
    return row;
  }
  async load() {
    const c = this.context(), epoch = ++this.epoch;
    const [deliveries, registrations] = await Promise.all([this.workspace.request(`${this.path(c)}/deliveries`), this.workspace.request(`${this.path(c)}/registrations`)]);
    this.same(c, epoch);
    for (const value of [deliveries, registrations]) if (value?.orgId !== c.orgId || value.projectId !== c.projectId) fail('INVALID_RESPONSE', 'CI evidence does not match this project.');
    if (!Array.isArray(deliveries.deliveries) || deliveries.deliveries.length > 100 || !Array.isArray(registrations.registrations) || registrations.registrations.length > 50) fail('INVALID_RESPONSE', 'Invalid CI evidence response.');
    deliveries.deliveries.forEach(r => this.check(r));
    for (const r of registrations.registrations) if (!ID.test(r?.id || '') || !['active', 'revoked'].includes(r.state) || !Object.hasOwn(SOURCES, r.source)) fail('INVALID_RESPONSE', 'Invalid CI registration.');
    this.deliveries = deliveries.deliveries; this.registrations = registrations.registrations; this.canManage = registrations.canManage === true; this.selected = null; this.loaded = true;
  }
  async open(id) {
    if (!ID.test(id || '')) fail('INVALID_ID', 'Select a delivery.');
    const c = this.context(), epoch = this.epoch;
    const record = this.check(await this.workspace.request(`${this.path(c)}/deliveries/${id}`));
    this.same(c, epoch);
    if (record.id !== id || !record.payload || typeof record.payload !== 'object') fail('INVALID_RESPONSE', 'Delivery does not match this project.');
    this.selected = record; return record;
  }
  async register(label) {
    const c = this.context(), epoch = this.epoch, key = this.uuid();
    const r = await this.workspace.request(`${this.path(c)}/registrations`, { method: 'POST', key, body: { label } });
    this.same(c, epoch);
    if (!ID.test(r?.registrationId || '') || r.projectId !== c.projectId || r.requestId !== key || !/^nvci1_[\w-]{43}$/.test(r.signingSecret || '') || r.fake !== true) fail('UNCONFIRMED_ACK', 'Registration acknowledgement is invalid. Reload before trying again.');
    return r;
  }
  async revoke(id) {
    if (!ID.test(id || '')) fail('INVALID_ID', 'Select a registration.');
    const c = this.context(), epoch = this.epoch, key = this.uuid();
    const r = await this.workspace.request(`${this.path(c)}/registrations/${id}/revoke`, { method: 'POST', key, body: {} });
    this.same(c, epoch);
    if (r?.registrationId !== id || r.state !== 'revoked') fail('UNCONFIRMED_ACK', 'Revocation acknowledgement is invalid. Reload.');
    return r;
  }
}
