import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { byokConfig, privateAddress } from '../src/ai-byok.mjs';
import { ByokProvider } from '../src/ai-adapters.mjs';
import { ByokService, UsageRecorder, TestLimiter, cleanId } from '../src/ai-byok-service.mjs';
import { AiAssistService } from '../src/ai-assist.mjs';
import { aiConfig } from '../src/ai-providers.mjs';
import { toCsv } from '../src/ai-usage.mjs';

// Security-review hardening (2026-11-14). Every provider here is a local MOCK server, never a real provider.
const ORG = '11111111-1111-4111-8111-111111111111', PROJECT = '22222222-2222-4222-8222-222222222222';
const owner = { issuer: 'https://idp.test', subject: 'owner' };
const SECRET = 'mock-only-key-not-real-ABCD';
const listen = async handler => { const server = createServer(handler); await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => { server.closeAllConnections?.(); server.close(r); }) }; };
const recordingRepo = () => {
  const calls = [], creds = new Map();
  return { calls, creds, async execute(actor, command, orgId, payload) {
    calls.push({ command, payload: JSON.parse(JSON.stringify(payload)) });
    if (command === 'credential.create') { creds.set(payload.credentialId, payload); return { credentialId: payload.credentialId, keyHint: payload.hint }; }
    if (command === 'credentials') return { credentials: [...creds.values()].map(c => ({ id: c.credentialId, provider: c.provider, settings: c.settings, state: 'active' })) };
    if (command === 'credential.secret') { const c = creds.get(payload.credentialId); return { provider: c.provider, settings: c.settings, nonce: c.nonce, ciphertext: c.ciphertext, tag: c.tag }; }
    return { ok: true };
  } };
};

test('a connection drop while the body streams is a classified provider error with metadata; test connection still records usage', async () => {
  const m = await listen((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"models":['); setTimeout(() => req.socket.destroy(), 20); });
  try {
    const p = new ByokProvider({ providerId: 'ollama', base: m.origin, key: '', model: 'llama3.2' });
    await assert.rejects(p.listModels(), e => e.code === 'PROVIDER_UNAVAILABLE' && e.meta.status === 200 && e.meta.latencyMs >= 0);
    const ac = new AbortController();
    const pending = p.listModels({ signal: ac.signal }); setTimeout(() => ac.abort(), 5);
    await assert.rejects(pending, e => ['TIMEOUT', 'PROVIDER_UNAVAILABLE'].includes(e.code) && Boolean(e.meta));
    const repo = recordingRepo();
    const svc = new ByokService(repo, { config: byokConfig({ NAVYIX_AI_KEY_ENCRYPTION_KEY: randomBytes(32).toString('base64url'), NAVYIX_AI_LOCAL_ENDPOINTS: m.origin }) });
    const { credentialId } = await svc.createCredential(owner, ORG, { provider: 'ollama', label: 'Local', settings: { baseUrl: m.origin } }, randomUUID());
    const r = await svc.testConnection(owner, ORG, credentialId);
    assert.equal(r.ok, false); assert.equal(r.code, 'PROVIDER_UNAVAILABLE'); assert.equal(r.status, 200);
    const row = repo.calls.find(c => c.command === 'usage.record').payload;
    assert.equal(row.outcome, 'failed'); assert.equal(row.errorCode, 'PROVIDER_UNAVAILABLE'); assert.equal(row.purpose, 'connection_test');
  } finally { await m.close(); }
});

test('address checks refuse embedded/translated IPv4 forms and the documentation and special ranges', () => {
  for (const a of ['::127.0.0.1', '::10.0.0.1', '64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::', '2002:c0a8:101::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    '192.0.0.8', '192.0.2.10', '198.51.100.7', '203.0.113.9', '::ffff:169.254.169.254', '::', '::1', 'fe80::1', 'fd12::1', 'ff02::1', 'not-an-ip'])
    assert.equal(privateAddress(a), true, a);
  for (const a of ['8.8.8.8', '93.184.216.34', '1.1.1.1', '2606:4700::6810:84e5', '2a00:1450:4001::200e']) assert.equal(privateAddress(a), false, a);
});

test('CSV quotes carriage returns; provider identifiers lose control characters before storage', async () => {
  const csv = toCsv([{ occurredAt: '2026-11-14T00:00:00Z', model: 'a\rb', provider: 'x"y' }]);
  assert.match(csv, /"a\rb"/); assert.match(csv, /"x""y"/);
  assert.equal(cleanId('req_1\r\n\u0007=evil', 200), 'req_1=evil'); assert.equal(cleanId('\u0000', 60), null);
  const repo = recordingRepo();
  await new UsageRecorder(repo).record(owner, ORG, { projectId: PROJECT, runId: randomUUID(), purpose: 'gap_review', provider: 'anthropic', model: 'claude-opus-5-5',
    usage: { inputTokens: 1, outputTokens: 1 }, meta: { status: 200, latencyMs: 3, requestId: 'req\r\n_x', finishReason: 'end\u0000_turn' }, outcome: 'succeeded' });
  const row = repo.calls[0].payload;
  assert.equal(row.providerRequestId, 'req_x'); assert.equal(row.finishReason, 'end_turn'); assert.equal(row.clamped, false);
});

test('absurd provider token counts and latency are clamped to the column ranges and flagged, not dropped', async () => {
  const repo = recordingRepo();
  await new UsageRecorder(repo).record(owner, ORG, { projectId: PROJECT, runId: randomUUID(), purpose: 'gap_review', provider: 'anthropic', model: 'claude-opus-5-5',
    usage: { inputTokens: 9e15, outputTokens: 1e12 }, contextWindow: 1e13, meta: { status: 999, latencyMs: 9e9, requestId: 'r' }, outcome: 'succeeded', error: { code: 'not a code', message: 'm' } });
  const row = repo.calls[0].payload;
  assert.equal(row.inputTokens, 2147483647); assert.equal(row.outputTokens, 2147483647); assert.equal(row.latencyMs, 600000);
  assert.equal(row.contextWindow, 2147483647); assert.equal(row.httpStatus, null); assert.equal(row.errorCode, 'PROVIDER_ERROR'); assert.equal(row.clamped, true);
});

test('idempotency: rotate retries hash identically; a reused key with a different secret hashes differently; no secret in the hash input', async () => {
  const repo = recordingRepo();
  const svc = new ByokService(repo, { config: byokConfig({ NAVYIX_AI_KEY_ENCRYPTION_KEY: randomBytes(32).toString('base64url') }), resolver: async () => [{ address: '93.184.216.34', family: 4 }] });
  const cred = randomUUID();
  await svc.rotateCredential(owner, ORG, cred, { apiKey: SECRET }, randomUUID());
  await svc.rotateCredential(owner, ORG, cred, { apiKey: SECRET }, randomUUID());
  await svc.rotateCredential(owner, ORG, cred, { apiKey: `${SECRET}-other` }, randomUUID());
  const hashes = repo.calls.filter(c => c.command === 'credential.rotate').map(c => c.payload.requestHash);
  assert.equal(hashes[0], hashes[1], 'a retried rotate replays'); assert.notEqual(hashes[0], hashes[2]);
  assert.notEqual(repo.calls[0].payload.nonce, repo.calls[1].payload.nonce, 'each seal still uses a fresh nonce');
  await svc.createCredential(owner, ORG, { provider: 'anthropic', label: 'A', apiKey: SECRET }, randomUUID());
  await svc.createCredential(owner, ORG, { provider: 'anthropic', label: 'A', apiKey: `${SECRET}-other` }, randomUUID());
  const created = repo.calls.filter(c => c.command === 'credential.create').map(c => c.payload.requestHash);
  assert.notEqual(created[0], created[1], 'same Idempotency-Key with another key must conflict');
  assert.ok(!JSON.stringify(repo.calls).includes(SECRET));
  const other = new ByokService(recordingRepo(), { config: byokConfig({ NAVYIX_AI_KEY_ENCRYPTION_KEY: randomBytes(32).toString('base64url') }) });
  assert.notEqual(other.secretDigest(ORG, cred, SECRET), svc.secretDigest(ORG, cred, SECRET), 'keyed by the master key');
});

test('test connection is rate limited per credential and per organization (per process)', async () => {
  let now = 0;
  const limiter = new TestLimiter({ perOrg: 3, perCredential: 2, clock: () => now });
  limiter.take(ORG, 'a'); limiter.take(ORG, 'a');
  assert.throws(() => limiter.take(ORG, 'a'), e => e.status === 429 && e.code === 'RATE_LIMITED');
  limiter.take(ORG, 'b');
  assert.throws(() => limiter.take(ORG, 'c'), e => e.code === 'RATE_LIMITED', 'organization budget');
  now = 61000; limiter.take(ORG, 'a');
});

test('run timeout covers credential loading; a usage write failure after a real call is logged with the run id', async () => {
  const config = { ...aiConfig({ NAVYIX_AI_ENABLED: 'true', NAVYIX_API_ENABLED: 'true', NAVYIX_AI_PROVIDER: 'byok', NAVYIX_AI_KEY_ENCRYPTION_KEY: randomBytes(32).toString('base64url') }), timeoutMs: 60 };
  const runId = randomUUID(), completes = [];
  const aiRepo = { async execute(actor, command, orgId, payload) {
    if (command === 'run.prepare') return { replay: false, runId, sources: { requirements: [{ id: 'REQ-001', revision: 1, title: 'Login', acceptance: 'Must lock after 5 attempts within 60 seconds.', reviewed: true }] },
      approval: { id: randomUUID(), provider: 'ollama', model: 'llama3.2', region: 'local', retention: 'none', credentialId: randomUUID() } };
    completes.push(payload); return { run: { id: runId, status: payload.status } };
  } };
  let providerCalls = 0;
  const slow = { usageRecorder: null, provider: () => new Promise(r => setTimeout(() => r({ entry: null, provider: { generate: async () => { providerCalls++; return { text: '{}' }; } } }), 300)) };
  const svc = new AiAssistService(aiRepo, { config, provider: null, byok: slow, usage: { record: async () => { throw new Error('should not record'); } } });
  const r = await svc.startRun(owner, ORG, PROJECT, { purpose: 'gap_review', approvalId: randomUUID() }, randomUUID());
  assert.equal(r.run.status, 'failed'); assert.equal(completes.at(-1).issues[0].code, 'TIMEOUT'); assert.equal(providerCalls, 0, 'no call after the deadline');
  assert.equal(r.usageRecorded, undefined, 'no provider call, so no usage row');
  const logged = [];
  const fast = { provider: async () => ({ entry: null, provider: { generate: async () => ({ text: '{"suggestions":[],"limitations":"x"}', usage: { inputTokens: 5, outputTokens: 1 }, truncated: false }), last: { status: 200, latencyMs: 1 } } }) };
  const svc2 = new AiAssistService(aiRepo, { config: { ...config, timeoutMs: 2000 }, provider: null, byok: fast, onError: e => logged.push(e),
    usage: { record: async () => { throw Object.assign(new Error('boom'), { code: '42501' }); } } });
  const r2 = await svc2.startRun(owner, ORG, PROJECT, { purpose: 'gap_review', approvalId: randomUUID() }, randomUUID());
  assert.equal(r2.usageRecorded, false);
  assert.deepEqual(logged, [{ code: 'AI_USAGE_WRITE_FAILED', runId, orgId: ORG, cause: '42501' }]);
  assert.ok(!JSON.stringify(logged).includes('boom'));
  // run.complete failing after a real call: the usage row is still written, then the error surfaces.
  const written = [];
  const failing = { ...aiRepo, async execute(actor, command, orgId, payload) { if (command === 'run.complete') throw Object.assign(new Error('gone'), { status: 404 }); return aiRepo.execute(actor, command, orgId, payload); } };
  const svc3 = new AiAssistService(failing, { config: { ...config, timeoutMs: 2000 }, provider: null, byok: fast, usage: { record: async (a, o, f) => { written.push(f); } } });
  await assert.rejects(svc3.startRun(owner, ORG, PROJECT, { purpose: 'gap_review', approvalId: randomUUID() }, randomUUID()), /gone/);
  assert.equal(written.length, 1); assert.equal(written[0].runId, runId); assert.equal(written[0].usage.inputTokens, 5);
});
