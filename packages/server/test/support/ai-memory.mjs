/**
 * In-memory model of the navyix_ai.execute contract for unit tests and the offline evaluation runner.
 * It mirrors the SQL rules (approval before sources, per-project scoping, budgets from stored runs,
 * revocation re-check at completion). It is NOT evidence that the SQL enforces them: the live
 * PostgreSQL test (ai-live.test.mjs) checks the real function independently.
 */
import { randomUUID } from 'node:crypto';
const sqlError = code => Object.assign(new Error(code), { code });
const PROJECT_ROLES_RUN = ['OWNER', 'ADMIN', 'CONTRIBUTOR', 'REVIEWER'];
export class MemoryAiRepository {
  constructor({ orgs = {}, now = () => Date.now() } = {}) {
    // orgs: { [orgId]: { members: { subject: role }, projects: { [projectId]: { access: { subject: role }, data, snapshots: { ASM-001: data } } } } }
    this.orgs = orgs; this.now = now; this.approvals = []; this.runs = []; this.decisions = []; this.receipts = new Map(); this.audit = [];
  }
  execute(principal, command, orgId, payload, requestId) {
    const org = this.orgs[orgId], role = org?.members?.[principal.subject];
    if (!role) throw sqlError('42501');
    let project = null, projectRole = null;
    if (payload.projectId) {
      project = org.projects?.[payload.projectId]; projectRole = project?.access?.[principal.subject];
      if (!projectRole) throw sqlError('42501');
    }
    const at = new Date(this.now()).toISOString();
    const recent = this.runs.filter(r => r.orgId === orgId && Date.parse(r.createdAt) > this.now() - 86400_000);
    const used = { requests: recent.length, tokens: recent.reduce((s, r) => s + Math.max(r.tokenEstimate, (r.inputTokens || 0) + (r.outputTokens || 0)), 0) };
    if (command === 'status') return { orgId, actorRole: role, measuredAt: at, usage: { ...used, window: 'rolling 24 hours' } };
    if (command === 'approvals') return { orgId, actorRole: role, approvals: this.approvals.filter(a => a.orgId === orgId && (!payload.projectId || a.projectId === payload.projectId)).map(a => ({ ...a })) };
    if (command === 'runs') return { orgId, projectId: payload.projectId, runs: this.runs.filter(r => r.orgId === orgId && r.projectId === payload.projectId).map(r => ({ id: r.id, status: r.status, purpose: r.purpose })) };
    if (command === 'run.get' || command === 'run.complete') {
      const run = this.runs.find(r => r.id === payload.runId && r.orgId === orgId && (!payload.projectId || r.projectId === payload.projectId));
      if (!run) throw sqlError('42501');
      if (command === 'run.complete') {
        if (run.actor !== principal.subject) throw sqlError('42501');
        if (run.status !== 'pending') throw sqlError('NXA05');
        const approval = this.approvals.find(a => a.id === run.approvalId);
        const access = org.projects[run.projectId]?.access?.[principal.subject];
        if (approval?.state !== 'active' || !PROJECT_ROLES_RUN.includes(access)) Object.assign(run, { status: 'revoked', output: null, issues: [{ code: 'APPROVAL_OR_ACCESS_REVOKED' }] });
        else Object.assign(run, { status: payload.status, output: payload.status === 'completed' ? payload.output : null, issues: payload.issues,
          inputTokens: payload.inputTokens, outputTokens: payload.outputTokens, contextHash: payload.contextHash,
          tokenEstimate: Math.max(run.tokenEstimate, payload.tokenEstimate || 0) });
        run.completedAt = at; this.audit.push({ action: 'ai.run.complete', runId: run.id, status: run.status });
      }
      return { orgId, run: { ...run, decisions: this.decisions.filter(d => d.runId === run.id) } };
    }
    if (!requestId || !/^[a-f0-9]{64}$/.test(payload.requestHash || '')) throw sqlError('22023');
    if (command === 'run.prepare') {
      if (!PROJECT_ROLES_RUN.includes(projectRole)) throw sqlError('NXA01');
      const prior = this.runs.find(r => r.orgId === orgId && r.actor === principal.subject && r.requestId === requestId);
      if (prior) { if (prior.requestHash !== payload.requestHash) throw sqlError('23505'); return { replay: true, runId: prior.id, status: prior.status }; }
      const approval = this.approvals.find(a => a.id === payload.approvalId && a.orgId === orgId && a.projectId === payload.projectId && a.state === 'active' && a.purposes.includes(payload.purpose));
      if (!approval || (payload.purpose === 'gap_review' && !approval.sources.includes('requirements')) || (payload.purpose === 'assessment_explanation' && !approval.sources.includes('assessment'))) throw sqlError('NXA02');
      if (approval.provider !== payload.provider || approval.model !== payload.model) throw sqlError('NXA07');
      let sources;
      if (payload.purpose === 'gap_review') {
        const d = project.data;
        if (d.requirements.length > 50 || d.designs.length > 50 || d.testCases.length > 100) throw sqlError('NXA03');
        sources = { requirements: d.requirements.map(r => ({ id: r.id, revision: r.revision, title: r.title, acceptance: r.acceptance, reviewed: r.reviewedRevision === r.revision })) };
        if (approval.sources.includes('designs')) sources.designs = d.designs.map(x => ({ id: x.id, revision: 1, title: x.title, decision: x.decision, requirements: x.requirements, reviewed: Boolean(x.reviewedAt) }));
        if (approval.sources.includes('tests')) sources.tests = d.testCases.map(t => ({ id: t.id, revision: t.revision, title: t.title, requirementId: t.requirementId, requirementRevision: t.requirementRevision, steps: t.steps, expected: t.expected }));
      } else {
        const s = project.snapshots?.[payload.assessmentId];
        if (!s) throw sqlError('42501');
        sources = { assessment: { id: s.id, revision: s.projectRevision, status: s.status, stage: s.stage, environment: s.environment, buildId: s.buildId, artifactDigest: s.artifactDigest,
          evaluatedAt: s.evaluatedAt, met: s.met, total: s.total, criteria: s.criteria.map(c => ({ key: c.key, title: c.title, status: c.status, reason: c.reason })) } };
      }
      const chars = Buffer.byteLength(JSON.stringify(sources));
      if (chars > 60000) throw sqlError('NXA03');
      const estimate = Math.ceil((chars + (payload.note?.length || 0)) / 3) + 1500 + payload.maxOutputTokens;
      if (used.requests + 1 > payload.dailyRequests || used.tokens + estimate > payload.dailyTokens) throw sqlError('NXA04');
      const refs = Object.entries(sources).flatMap(([type, v]) => (Array.isArray(v) ? v : [v]).map(e => ({ type, recordId: e.id, revision: e.revision })));
      const run = { id: randomUUID(), orgId, projectId: payload.projectId, actor: principal.subject, approvalId: approval.id, purpose: payload.purpose,
        provider: approval.provider, model: approval.model, region: approval.region, retention: approval.retention, assessmentId: payload.assessmentId, note: payload.note,
        requestId, requestHash: payload.requestHash, sourceRefs: refs, tokenEstimate: estimate, status: 'pending', output: null, issues: [], createdAt: at };
      this.runs.push(run);
      return { replay: false, runId: run.id, tokenEstimate: estimate, sourceChars: chars, sourceRefs: refs, sources,
        approval: { id: approval.id, provider: approval.provider, model: approval.model, region: approval.region, retention: approval.retention } };
    }
    const receiptKey = `${principal.subject}|${requestId}`;
    const receipt = this.receipts.get(receiptKey);
    if (receipt) { if (receipt.hash !== payload.requestHash || receipt.command !== command) throw sqlError('23505'); return receipt.result; }
    let result;
    if (command === 'approval.create') {
      if (role !== 'OWNER') throw sqlError('NXA01');
      const a = { id: randomUUID(), orgId, projectId: payload.projectId, sources: payload.sources, purposes: payload.purposes, provider: payload.provider,
        model: payload.model, region: payload.region, retention: payload.retention, state: 'active', createdAt: at };
      this.approvals.push(a); result = { orgId, approvalId: a.id, projectId: a.projectId, state: 'active', requestId };
    } else if (command === 'approval.revoke') {
      if (role !== 'OWNER') throw sqlError('NXA01');
      const a = this.approvals.find(x => x.id === payload.approvalId && x.orgId === orgId);
      if (!a) throw sqlError('42501');
      if (a.state !== 'active') throw sqlError('NXA05');
      a.state = 'revoked'; result = { orgId, approvalId: a.id, state: 'revoked', requestId };
    } else if (command === 'decision.record') {
      if (!PROJECT_ROLES_RUN.includes(projectRole)) throw sqlError('NXA01');
      const run = this.runs.find(r => r.id === payload.runId && r.orgId === orgId && r.projectId === payload.projectId);
      if (!run) throw sqlError('42501');
      const items = run.output?.suggestions || run.output?.points || [];
      if (run.status !== 'completed' || !items.some(i => i.id === payload.itemId)) throw sqlError('NXA05');
      if (this.decisions.some(d => d.runId === run.id && d.itemId === payload.itemId)) throw sqlError('23505');
      this.decisions.push({ runId: run.id, itemId: payload.itemId, decision: payload.decision, note: payload.note, edited: payload.edited });
      result = { orgId, runId: run.id, itemId: payload.itemId, decision: payload.decision, requestId };
    } else throw sqlError('22023');
    this.receipts.set(receiptKey, { hash: payload.requestHash, command, result });
    return result;
  }
}
/** Synthetic two-organization fixture. All text is invented for tests. */
export function aiFixture() {
  const ids = { orgA: 'a0000000-0000-4000-8000-00000000000a', orgB: 'b0000000-0000-4000-8000-00000000000b',
    project: 'c0000000-0000-4000-8000-00000000000c', other: 'd0000000-0000-4000-8000-00000000000d', foreignProject: 'e0000000-0000-4000-8000-00000000000e' };
  const data = () => ({
    requirements: [
      { id: 'REQ-001', revision: 2, title: 'One-time code', acceptance: 'A code must succeed once; reuse is rejected within 1 second.', reviewedRevision: 2 },
      { id: 'REQ-002', revision: 1, title: 'Audit export', acceptance: 'Fast export', reviewedRevision: null }
    ],
    designs: [{ id: 'DSN-001', title: 'Atomic consumption', decision: 'Consume hashed codes atomically.', requirements: [{ id: 'REQ-001', revision: 2 }], reviewedAt: '2026-11-01T00:00:00.000Z' }],
    testCases: [{ id: 'TST-001', revision: 1, title: 'Reject reuse', requirementId: 'REQ-001', requirementRevision: 2, steps: 'Submit twice', expected: 'Second is rejected' }]
  });
  const snapshot = { id: 'ASM-001', projectRevision: 9, status: 'Blocked', stage: 'release', environment: 'staging', buildId: 'BLD-001', artifactDigest: 'sha256:' + 'b'.repeat(64),
    evaluatedAt: '2026-11-12T00:00:00.000Z', met: 2, total: 4, criteria: [
      { key: 'scope', title: 'Project scope and acceptance criteria', status: 'Met', reason: '2 requirement(s).' },
      { key: 'review:REQ-002', title: 'REQ-002 · Requirement review', status: 'Unmet', reason: 'The current requirement version is not reviewed.' },
      { key: 'design:REQ-002', title: 'REQ-002 · Linked design', status: 'Unknown', reason: 'No design record is linked.' },
      { key: 'build', title: 'Exact build and environment', status: 'Met', reason: 'Successful build recorded.' }] };
  const orgs = {
    [ids.orgA]: { members: { owner: 'OWNER', contributor: 'CONTRIBUTOR', viewer: 'VIEWER', admin: 'ADMIN' }, projects: {
      [ids.project]: { access: { owner: 'OWNER', contributor: 'CONTRIBUTOR', viewer: 'VIEWER' }, data: data(), snapshots: { 'ASM-001': snapshot } },
      [ids.other]: { access: { owner: 'OWNER' }, data: { requirements: [{ id: 'REQ-001', revision: 1, title: 'Other project secret', acceptance: 'Never shown to contributor', reviewedRevision: null }], designs: [], testCases: [] }, snapshots: {} } } },
    [ids.orgB]: { members: { foreign: 'OWNER' }, projects: {
      [ids.foreignProject]: { access: { foreign: 'OWNER' }, data: { requirements: [{ id: 'REQ-900', revision: 1, title: 'Foreign record', acceptance: 'Belongs to org B', reviewedRevision: 1 }], designs: [], testCases: [] }, snapshots: {} } } }
  };
  return { ids, orgs, data, snapshot };
}
