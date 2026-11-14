import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { ByokService } from '../src/ai-byok-service.mjs';
import { byokConfig, pinnedFetch, resolvePinned } from '../src/ai-byok.mjs';
import { providerEntry } from '../src/ai-catalogue.mjs';

const ORG = '11111111-1111-4111-8111-111111111111', PROJECT = '22222222-2222-4222-8222-222222222222';
const owner = { issuer: 'https://idp.test', subject: 'owner' }, viewer = { issuer: 'https://idp.test', subject: 'viewer' };
const SECRET = 'mock-only-key-not-real-ABCD';
/** In-memory stand-in for navyix_byok.execute (role rule: OWNER/ADMIN only, except usage.record / credential.secret). */
function memoryRepo() {
  const creds = new Map(), usage = [], prices = [], calls = [];
  return { creds, usage, calls, async execute(actor, command, orgId, payload) {
    calls.push({ command, payload: JSON.parse(JSON.stringify(payload)) });
    const manage = actor.subject === 'owner';
    if (!['usage.record', 'credential.secret'].includes(command) && !manage) throw Object.assign(new Error('x'), { status: 403, code: 'ROLE_FORBIDDEN' });
    if (command === 'credential.create') { creds.set(payload.credentialId, { ...payload, state: 'active' }); return { credentialId: payload.credentialId, keyHint: payload.hint, state: 'active' }; }
    if (command === 'credentials') return { credentials: [...creds.values()].filter(c => c.state !== 'deleted').map(c => ({ id: c.credentialId, provider: c.provider, settings: c.settings, keyHint: c.hint, state: c.state })) };
    if (command === 'credential.secret') { const c = creds.get(payload.credentialId); return { provider: c.provider, model: payload.model ?? null, settings: c.settings, nonce: c.nonce, ciphertext: c.ciphertext, tag: c.tag }; }
    if (command === 'credential.delete') { const c = creds.get(payload.credentialId); Object.assign(c, { state: 'deleted', nonce: null, ciphertext: null, tag: null, hint: null }); return { state: 'deleted' }; }
    if (command === 'usage.record') {
      // Same rule as navyix_byok.execute: local = 0, else seed price, else not priced.
      const cost = payload.local ? 0 : payload.seedInput != null && payload.inputTokens != null ? (payload.inputTokens * payload.seedInput + payload.outputTokens * payload.seedOutput) / 1e6 : null;
      usage.push({ ...payload, estimatedCost: cost, currency: cost == null ? null : 'USD', occurredAt: new Date().toISOString(), actor: actor.subject }); return { id: randomUUID() };
    }
    if (command === 'usage.list') return { from: null, to: null, rows: usage };
    if (command === 'price.set') { prices.push(payload); return { ok: true }; }
    throw new Error(`unhandled ${command}`);
  } };
}
async function mockOllama() {
  const seen = [];
  const server = createServer((req, res) => { seen.push(req.url); res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ models: [{ name: 'llama3.2:latest', model: 'llama3.2:latest' }] })); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise(r => server.close(r)) };
}

test('BYOK service: key sealed, never returned, test connection via allowlisted MOCK Ollama, viewer refused, delete erases', async () => {
  const m = await mockOllama();
  try {
    const config = byokConfig({ NAVYIX_AI_KEY_ENCRYPTION_KEY: randomBytes(32).toString('base64url'), NAVYIX_AI_LOCAL_ENDPOINTS: m.origin });
    const repo = memoryRepo();
    const svc = new ByokService(repo, { config, resolver: async () => [{ address: '93.184.216.34', family: 4 }] });
    const made = await svc.createCredential(owner, ORG, { provider: 'anthropic', label: 'Prod', apiKey: SECRET }, randomUUID());
    assert.equal(made.keyHint, '••••ABCD');
    assert.ok(!JSON.stringify(repo.calls).includes(SECRET), 'plaintext never reaches the database layer');
    assert.ok(!JSON.stringify(await svc.credentials(owner, ORG)).includes(SECRET));
    await assert.rejects(svc.credentials(viewer, ORG), { code: 'ROLE_FORBIDDEN' });
    await assert.rejects(svc.createCredential(owner, ORG, { provider: 'ollama', settings: { baseUrl: 'http://169.254.169.254' } }, randomUUID()), { code: 'ENDPOINT_REFUSED' });
    const local = await svc.createCredential(owner, ORG, { provider: 'ollama', label: 'Local', settings: { baseUrl: m.origin } }, randomUUID());
    const t = await svc.testConnection(owner, ORG, local.credentialId);
    assert.equal(t.ok, true); assert.equal(t.status, 200); assert.equal(t.models[0].id, 'llama3.2:latest'); assert.deepEqual(m.seen, ['/api/tags']);
    const { provider } = await svc.provider(owner, ORG, PROJECT, made.credentialId, 'claude-opus-5-5');
    assert.equal(provider.key, SECRET); assert.ok(!JSON.stringify(provider).includes(SECRET), 'key is non-enumerable');
    await svc.changeCredential(owner, ORG, made.credentialId, 'credential.delete', randomUUID());
    assert.equal(repo.creds.get(made.credentialId).ciphertext, null);
    await svc.record(owner, ORG, { projectId: PROJECT, purpose: 'gap_review', provider: 'ollama', model: 'llama3.2:latest', local: true, usage: { inputTokens: 10, outputTokens: 5 }, meta: { status: 200, latencyMs: 30 }, outcome: 'succeeded' });
    const u = await svc.usage(owner, ORG, {});
    // Two provider calls: the connection test (model list) and the recorded run call. Both are usage rows.
    assert.equal(u.summary.calls, 2);
    const testRow = u.rows.find(r => r.purpose === 'connection_test');
    assert.equal(testRow.httpStatus, 200); assert.equal(testRow.outcome, 'succeeded'); assert.equal(testRow.projectId, null);
    assert.equal(u.rows.find(r => r.purpose === 'gap_review').estimatedCost, 0);
    await assert.rejects(svc.usage(viewer, ORG, {}), { code: 'ROLE_FORBIDDEN' });
    assert.match((await svc.usage(owner, ORG, { format: 'csv' })).csv, /^occurredAt,/);
    await assert.rejects(svc.setPrice(owner, ORG, { provider: 'openai', model: 'gpt-6.1-sol', input: -1, output: 1 }, randomUUID()), { code: 'INVALID_INPUT' });
  } finally { await m.close(); }
});
test('BYOK service refuses to start without a valid master key', () => {
  assert.throws(() => new ByokService({}, { config: {} }), /NAVYIX_AI_KEY_ENCRYPTION_KEY/);
});
test('migration 202611140013_ai_byok is additive, ordered after CI evidence, forced RLS, guarded function, immutable usage', async () => {
  const dir = new URL('../../../apps/api/prisma/migrations/', import.meta.url);
  const names = (await readdir(dir)).filter(n => /^\d{12}_/.test(n)).sort();
  assert.equal(names[names.indexOf('202611140013_ai_byok') - 1], '202611140012_ci_evidence');
  const sql = await readFile(new URL('202611140013_ai_byok/migration.sql', dir), 'utf8');
  for (const t of ['credential', 'usage', 'price', 'request']) assert.match(sql, new RegExp(`ALTER TABLE navyix_byok\\.${t} FORCE ROW LEVEL SECURITY`));
  assert.match(sql, /REVOKE ALL ON ALL TABLES IN SCHEMA navyix_byok FROM PUBLIC,navyix_runtime/);
  assert.match(sql, /SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET row_security=on/);
  assert.match(sql, /ALTER FUNCTION navyix_byok\.execute\(text,uuid,jsonb,uuid\) OWNER TO navyix_byok_executor/);
  assert.match(sql, /BEFORE UPDATE ON navyix_byok.usage/);
  assert.doesNotMatch(sql, /GRANT [^;]*DELETE[^;]*ON navyix_byok.usage/);
  assert.doesNotMatch(sql, /DROP (?!CONSTRAINT approval_(?:provider|model)_check)|ALTER TABLE public\./);
  // navyix_ai.execute is regenerated from 202611140011; only BYOK credential lines may differ (reviewed by diff).
  assert.match(sql, /ADD CONSTRAINT approval_credential_fk FOREIGN KEY \(org_id,credential_id\) REFERENCES navyix_byok\.credential\(org_id,id\)/);
  assert.match(sql, /GRANT SELECT\(id,org_id,provider,label,state\) ON navyix_byok\.credential TO navyix_ai_executor/);
  assert.doesNotMatch(sql, /GRANT [^;]*UPDATE[^;]*ON navyix_byok\.usage/);
});

test('BYOK run path: approval credential is decrypted at call time, one MOCK provider call, usage row for success and failure', async () => {
  const { AiAssistService } = await import('../src/ai-assist.mjs');
  const { aiConfig } = await import('../src/ai-providers.mjs');
  const env = { NAVYIX_AI_ENABLED: 'true', NAVYIX_API_ENABLED: 'true', NAVYIX_AI_PROVIDER: 'byok', NAVYIX_AI_KEY_ENCRYPTION_KEY: randomBytes(32).toString('base64url') };
  let status = 200, calls = 0;
  const server = createServer((req, res) => { let raw = ''; req.on('data', c => { raw += c; }); req.on('end', () => {
    calls++; const body = JSON.parse(raw);
    res.writeHead(status, { 'content-type': 'application/json', 'request-id': `req_${calls}` });
    res.end(JSON.stringify(status === 200 ? { id: 'msg', type: 'message', model: body.model, content: [{ type: 'text', text: '{"suggestions":[],"limitations":"none"}' }], stop_reason: 'end_turn', usage: { input_tokens: 1200, output_tokens: 300 } }
      : { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const config = aiConfig({ ...env, NAVYIX_AI_LOCAL_ENDPOINTS: origin });
    const byokRepo = memoryRepo();
    // The MOCK provider is an Anthropic-shaped server reached through the local allowlist; the adapter is pointed at it.
    const byok = new ByokService(byokRepo, { config: config.byok });
    const made = await byok.createCredential(owner, ORG, { provider: 'anthropic', label: 'Mock', apiKey: SECRET }, randomUUID());
    // Point the Anthropic adapter at the MOCK through the pinned client (connects to 127.0.0.1 regardless of DNS).
    byok.target = async () => ({ base: origin, fetcher: pinnedFetch('127.0.0.1', 4) });
    const aiCalls = [];
    const aiRepo = { async execute(actor, command, orgId, payload) {
      aiCalls.push(command);
      if (command === 'run.prepare') return { replay: false, runId: randomUUID(), sources: { requirements: [{ id: 'REQ-001', revision: 1, title: 'Login', acceptance: 'Must reject 3 failed attempts within 60 seconds.', reviewed: true }] },
        approval: { id: randomUUID(), provider: 'anthropic', model: 'claude-opus-5-5', region: 'global', retention: 'none', credentialId: made.credentialId } };
      if (command === 'run.complete') return { run: { id: payload.runId, status: payload.status } };
      throw new Error(command);
    } };
    const svc = new AiAssistService(aiRepo, { config, provider: null, byok });
    const ok = await svc.startRun(owner, ORG, PROJECT, { purpose: 'gap_review', approvalId: randomUUID() }, randomUUID());
    assert.equal(ok.run.status, 'completed'); assert.equal(ok.usageRecorded, true); assert.equal(calls, 1);
    const row = byokRepo.usage.at(-1);
    assert.equal(row.provider, 'anthropic'); assert.equal(row.model, 'claude-opus-5-5'); assert.equal(row.inputTokens, 1200); assert.equal(row.outputTokens, 300);
    assert.equal(row.httpStatus, 200); assert.equal(row.providerRequestId, 'req_1'); assert.equal(row.outcome, 'succeeded'); assert.equal(row.credentialId, made.credentialId);
    assert.equal(row.estimatedCost, (1200 * 4 + 300 * 20) / 1e6, 'seed price for claude-opus-5-5 (4 / 20 USD per 1M)');
    status = 401;
    const bad = await svc.startRun(owner, ORG, PROJECT, { purpose: 'gap_review', approvalId: randomUUID() }, randomUUID());
    assert.equal(bad.run.status, 'failed'); assert.equal(calls, 2, 'one attempt, no retry');
    const fail = byokRepo.usage.at(-1);
    assert.equal(fail.httpStatus, 401); assert.equal(fail.outcome, 'failed'); assert.equal(fail.errorCode, 'PROVIDER_AUTH'); assert.ok(!JSON.stringify(fail).includes(SECRET));
    // A deleted credential: nothing is sent and no usage row is written (no provider call happened).
    await byok.changeCredential(owner, ORG, made.credentialId, 'credential.delete', randomUUID());
    byokRepo.execute = (orig => async (a, c, o, p, r) => { if (c === 'credential.secret') throw Object.assign(new Error('x'), { status: 404, code: 'CREDENTIAL_UNAVAILABLE' }); return orig(a, c, o, p, r); })(byokRepo.execute);
    const before = byokRepo.usage.length;
    const gone = await svc.startRun(owner, ORG, PROJECT, { purpose: 'gap_review', approvalId: randomUUID() }, randomUUID());
    assert.equal(gone.run.status, 'failed'); assert.equal(calls, 2); assert.equal(byokRepo.usage.length, before);
  } finally { await new Promise(r => server.close(r)); }
});

test('DNS rebinding: the connection uses the validated address, not a second DNS answer', async () => {
  const seen = [];
  const server = createServer((req, res) => { seen.push(req.headers.host); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"data":[]}'); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    // A hostname that does not resolve at all: only the pinned address can make this request succeed.
    const r = await pinnedFetch('127.0.0.1', 4)(`http://rebind-test.invalid:${port}/v1/models`, { headers: { accept: 'application/json' } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { data: [] }); assert.deepEqual(seen, [`rebind-test.invalid:${port}`]);
    // Hosted: the first answer is validated and pinned; a later private answer is never consulted.
    let answers = 0;
    const flipping = async () => (answers++ === 0 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '169.254.169.254', family: 4 }]);
    const pinned = await resolvePinned(providerEntry('openai'), {}, { resolver: async () => [{ address: '93.184.216.34', family: 4 }] });
    assert.equal(pinned.address, '93.184.216.34'); assert.equal(pinned.origin, 'https://api.openai.com');
    await assert.rejects(resolvePinned(providerEntry('openai'), {}, { resolver: async () => [{ address: '10.0.0.5', family: 4 }] }), /private/);
    // resolveBase and the pin each resolve once; a flip between them is refused rather than followed.
    await assert.rejects(resolvePinned(providerEntry('openai'), {}, { resolver: flipping }), /private/);
    const ac = new AbortController(); ac.abort();
    await assert.rejects(pinnedFetch('127.0.0.1', 4)(`http://rebind-test.invalid:${port}/`, { signal: ac.signal }));
  } finally { await new Promise(r => server.close(r)); }
});

test('pinned client sends a JSON body with Content-Length (not chunked) and reads the response', async () => {
  const seen = [];
  const server = createServer((req, res) => { let raw = ''; req.on('data', c => { raw += c; }); req.on('end', () => {
    seen.push({ length: req.headers['content-length'], chunked: req.headers['transfer-encoding'] === 'chunked', body: raw });
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const body = JSON.stringify({ model: 'google/gemma-4-26b-a4b', system_prompt: 'SYS' });
    const r = await pinnedFetch('127.0.0.1', 4)(`http://lmstudio.invalid:${server.address().port}/api/v1/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    assert.deepEqual(await r.json(), { ok: true });
    assert.deepEqual(seen, [{ length: String(Buffer.byteLength(body)), chunked: false, body }]);
  } finally { await new Promise(r => server.close(r)); }
});
