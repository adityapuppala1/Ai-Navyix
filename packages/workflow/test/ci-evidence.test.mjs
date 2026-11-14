import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, applyCommand, assessProject, parseCiDelivery, associateCiDelivery, ciProvenance, ciReports, CI_SOURCES } from '../src/workflow.mjs';
const start = Date.parse('2026-11-14T12:00:00Z');
const sha = 'a'.repeat(40), digest = `sha256:${'b'.repeat(64)}`;
const cmd = (p, type, input = {}, now = start + 10_000) => applyCommand(p, { type, input }, now);
function prepared() {
  let p = createProject({ name: 'Portal', goal: 'Reliable sign-in', owner: 'QA', environment: 'staging' }, start);
  p = cmd(p, 'requirement.add', { title: 'One-time login', acceptance: 'A reused OTP is rejected.' });
  p = cmd(p, 'requirement.review', { id: 'REQ-001', expectedRevision: 1 });
  p = cmd(p, 'design.add', { title: 'OTP storage', decision: 'Hash the code.', requirementIds: ['REQ-001'] });
  p = cmd(p, 'design.review', { id: 'DSN-001' });
  p = cmd(p, 'build.add', { label: 'candidate-1', commitSha: sha, artifactDigest: digest, status: 'succeeded' });
  return cmd(p, 'test.add', { title: 'Reject reuse', requirementId: 'REQ-001', steps: 'Submit twice.', expected: 'Second is rejected.' });
}
const payload = (over = {}) => ({ schemaVersion: 1, kind: 'navyix-ci-test-results', runId: 'ci-run-1', buildId: 'BLD-001', artifactDigest: digest,
  environment: 'staging', commitSha: sha, executedAt: new Date(start + 20_000).toISOString(), results: [{ testCaseId: 'TST-001', testCaseRevision: 1, status: 'passed' }], ...over });
const record = (over = {}) => ({ id: '11111111-1111-4111-8111-111111111111', deliveryId: '22222222-2222-4222-8222-222222222222',
  registrationId: '33333333-3333-4333-8333-333333333333', source: 'fake-lab', signatureVerified: true, registrationState: 'active',
  payloadSha256: `sha256:${'c'.repeat(64)}`, receivedAt: new Date(start + 25_000).toISOString(), signedAt: new Date(start + 24_000).toISOString(), payload: payload(), ...over });
const assess = (p, deliveries) => assessProject({ ...p, ciDeliveries: deliveries }, { stage: 'release', buildId: 'BLD-001' }, start + 30_000);

test('delivery payload never names an organization or project and rejects unknown fields', () => {
  for (const key of ['orgId', 'projectId', 'organizationId']) assert.throws(() => parseCiDelivery(payload({ [key]: 'x' }), start + 30_000), /registration decides/);
  assert.throws(() => parseCiDelivery(payload({ extra: 1 }), start + 30_000), /unexpected field/);
  assert.throws(() => parseCiDelivery(payload({ kind: 'other' }), start + 30_000), /kind/);
  assert.throws(() => parseCiDelivery(payload({ artifactDigest: 'sha256:nope' }), start + 30_000), /artifactDigest/);
  assert.throws(() => parseCiDelivery(payload({ results: [] }), start + 30_000), /1–200/);
  assert.throws(() => parseCiDelivery(payload({ results: [{ testCaseId: 'TST-001', testCaseRevision: 1, status: 'passed', note: 'x' }] }), start + 30_000), /only testCaseId/);
  assert.throws(() => parseCiDelivery(payload({ runUrl: 'http://ci.example/1' }), start + 30_000), /HTTPS/);
  assert.equal(parseCiDelivery(payload(), start + 30_000).runId, 'ci-run-1');
});
test('association is exact: build, artifact digest, environment, commit, time and test revision', () => {
  const p = prepared();
  assert.deepEqual(associateCiDelivery(p, parseCiDelivery(payload(), start + 30_000)), { status: 'matched', reasons: [] });
  for (const [over, why] of [[{ buildId: 'BLD-009' }, /not recorded/], [{ artifactDigest: `sha256:${'d'.repeat(64)}` }, /Artifact digest/],
    [{ environment: 'prod' }, /Environment/], [{ commitSha: 'e'.repeat(40) }, /Commit/], [{ executedAt: new Date(start).toISOString() }, /precedes/],
    [{ results: [{ testCaseId: 'TST-001', testCaseRevision: 2, status: 'passed' }] }, /revision 2/], [{ results: [{ testCaseId: 'TST-009', testCaseRevision: 1, status: 'passed' }] }, /not defined/]]) {
    const a = associateCiDelivery(p, parseCiDelivery(payload(over), start + 30_000));
    assert.equal(a.status, 'unmatched'); assert.match(a.reasons.join(' '), why);
  }
});
test('fake-lab deliveries are cited with provenance but are never independent evidence', () => {
  const a = assess(prepared(), [record()]);
  assert.equal(a.status, 'Ready');
  const c = a.criteria.find(x => x.key === 'test:TST-001');
  assert.match(c.reason, /signed CI delivery 22222222-2222-4222-8222-222222222222 from FAKE LAB SOURCE. NOT independently verified/);
  const d = c.evidence[0].provenanceDetail;
  assert.equal(d.independent, false); assert.equal(d.source, 'fake-lab'); assert.equal(d.payloadSha256, `sha256:${'c'.repeat(64)}`);
  assert.equal(d.deliveryId, '22222222-2222-4222-8222-222222222222'); assert.ok(d.receivedAt);
  assert.match(c.evidence[0].provenance, /not independent/);
  assert.deepEqual(a.ciEvidence, { considered: 1, cited: 1, independent: false });
  assert.match(a.evidenceTrust, /non-independent signed CI/);
  assert.equal(CI_SOURCES['fake-lab'].independent, false);
});
test('independence requires a source marked independent AND a verified signature; unknown sources are not trusted', () => {
  const sources = { real: { label: 'REAL', independent: true } };
  assert.equal(ciProvenance(record({ source: 'real' }), sources).independent, true);
  assert.equal(ciProvenance(record({ source: 'real', signatureVerified: false }), sources).independent, false);
  assert.equal(ciProvenance(record({ source: 'other' }), sources).independent, false);
  assert.equal(ciProvenance(record({ source: '__proto__' })).sourceLabel, 'UNKNOWN SOURCE');
  assert.equal(ciProvenance(record()).independent, false);
});
test('unmatched, malformed or stale-revision deliveries never satisfy a criterion', () => {
  let p = prepared();
  assert.equal(assess(p, [record({ payload: payload({ artifactDigest: `sha256:${'d'.repeat(64)}` }) })]).status, 'Insufficient evidence');
  assert.equal(assess(p, [record({ payload: { schemaVersion: 1 } })]).status, 'Insufficient evidence');
  assert.equal(assess(p, 'nope').status, 'Insufficient evidence');
  p = cmd(p, 'test.update', { id: 'TST-001', expectedRevision: 1, title: 'Reject reuse v2', requirementId: 'REQ-001', steps: 'Submit twice.', expected: 'Rejected.' }, start + 15_000);
  assert.equal(ciReports(p, [record()], start + 30_000).length, 0, 'revision changed after the delivery was produced');
});
test('a failed CI delivery blocks readiness; the latest execution decides', () => {
  const failed = record({ id: '44444444-4444-4444-8444-444444444444', deliveryId: '55555555-5555-4555-8555-555555555555', payload: payload({ runId: 'ci-run-2', executedAt: new Date(start + 22_000).toISOString(), results: [{ testCaseId: 'TST-001', testCaseRevision: 1, status: 'failed' }] }) });
  assert.equal(assess(prepared(), [record(), failed]).status, 'Blocked');
});
test('CI deliveries do not change the project or saved assessments', () => {
  const p = prepared(), before = JSON.stringify(p);
  assess(p, [record()]);
  assert.equal(JSON.stringify(p), before);
  assert.equal(assessProject(p, { stage: 'release', buildId: 'BLD-001' }, start + 30_000).ciEvidence.considered, 0);
});

test('a delivery from a revoked source no longer counts for readiness', () => {
  assert.equal(ciReports(prepared(), [record({ registrationState: 'revoked' })], start + 30_000).length, 0);
  assert.equal(assess(prepared(), [record({ registrationState: 'revoked' })]).status, 'Insufficient evidence');
  assert.equal(ciReports(prepared(), [record({ registrationState: undefined })], start + 30_000).length, 0, 'unknown state fails closed');
});
test('commit binding: a delivery that omits the commit of a build with a recorded commit does not associate', () => {
  const { commitSha, ...rest } = payload();
  const a = associateCiDelivery(prepared(), parseCiDelivery(rest, start + 30_000));
  assert.equal(a.status, 'unmatched'); assert.match(a.reasons.join(' '), /omits the commit/);
  assert.equal(assess(prepared(), [record({ payload: rest })]).status, 'Insufficient evidence');
});
test('honesty: fake-lab is never worded or flagged as verified and is treated no more favourably than a user import', () => {
  const ci = assess(prepared(), [record()]);
  let p = prepared();
  const report = { schemaVersion: 1, projectId: p.id, runId: 'u-1', buildId: 'BLD-001', artifactDigest: digest, environment: 'staging',
    executedAt: new Date(start + 20_000).toISOString(), results: [{ testCaseId: 'TST-001', testCaseRevision: 1, status: 'passed' }] };
  p = cmd(p, 'results.import', { report }, start + 25_000);
  const user = assessProject(p, { stage: 'release', buildId: 'BLD-001' }, start + 30_000);
  for (const a of [ci, user]) {
    assert.equal(a.status, 'Ready'); assert.equal(a.independentlyVerified, false); assert.equal(a.advisory, true);
    assert.match(a.verificationNotice, /^Not independently verified/); assert.match(a.evidenceTrust, /not independently verified/);
    const c = a.criteria.find(x => x.key === 'test:TST-001');
    assert.equal(c.independentlyVerified, false); assert.match(c.reason, /not independently verified/i);
    assert.doesNotMatch(c.reason.replace(/not independently verified/ig, ''), /verified/i, 'no positive "verified" wording');
  }
  assert.deepEqual([ci.status, ci.met, ci.total], [user.status, user.met, user.total], 'same outcome as a user-supplied import, not better');
  assert.equal(assessProject(prepared(), { stage: 'release', buildId: 'BLD-001' }, start + 30_000).verificationNotice, null);
});
