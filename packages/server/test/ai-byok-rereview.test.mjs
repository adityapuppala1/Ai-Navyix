import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHmac, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { byokConfig, sealKey, openKey, privateAddress } from '../src/ai-byok.mjs';
import { ByokService } from '../src/ai-byok-service.mjs';
import { AiAssistService } from '../src/ai-assist.mjs';
import { aiConfig } from '../src/ai-providers.mjs';
import { toCsv, USAGE_FIELDS } from '../src/ai-usage.mjs';

// Independent security re-review follow-ups (2026-11-14). Every provider here is a MOCK; no real provider is called.
const ORG = '11111111-1111-4111-8111-111111111111', PROJECT = '22222222-2222-4222-8222-222222222222';
const owner = { issuer: 'https://idp.test', subject: 'owner' };
const SECRET = 'mock-only-key-not-real-ABCD';
const MIGRATIONS = new URL('../../../apps/api/prisma/migrations/', import.meta.url);
const NAME = '202611140014_byok_hardening';
const migration = () => readFile(new URL(`${NAME}/migration.sql`, MIGRATIONS), 'utf8');
const memory = () => {
  const creds = new Map(), calls = [];
  return { creds, calls, secret: null, async execute(actor, command, orgId, payload) {
    calls.push({ command, payload: JSON.parse(JSON.stringify(payload)) });
    if (command === 'credential.create') { creds.set(payload.credentialId, payload); return { credentialId: payload.credentialId, keyHint: payload.hint }; }
    if (command === 'credentials') return { credentials: [...creds.values()].map(c => ({ id: c.credentialId, provider: c.provider, settings: c.settings, state: 'active' })) };
    if (command === 'credential.secret') { if (this.secret) return this.secret(payload); const c = creds.get(payload.credentialId); return { provider: c.provider, model: payload.model ?? null, settings: c.settings, nonce: c.nonce, ciphertext: c.ciphertext, tag: c.tag }; }
    return { ok: true };
  } };
};

test('A: new migration is ordered after 202611140013, keeps forced RLS and grants nothing new to the app role', async () => {
  const names = (await readdir(MIGRATIONS)).filter(n => /^\d{12}_/.test(n)).sort();
  assert.equal(names[names.indexOf(NAME) - 1], '202611140013_ai_byok');
  const sql = await migration();
  assert.match(sql, /SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET row_security=on/);
  assert.match(sql, /ALTER FUNCTION navyix_byok\.execute\(text,uuid,jsonb,uuid\) OWNER TO navyix_byok_executor/);
  assert.doesNotMatch(sql, /NO FORCE ROW LEVEL SECURITY|DISABLE ROW LEVEL SECURITY/);
  // The only grants to the runtime role are the existing EXECUTE grants on the regenerated guarded functions.
  for (const g of sql.match(/GRANT [^;]*TO [^;]*navyix_(?:runtime|app)[^;]*;/g) || []) assert.match(g, /^GRANT EXECUTE ON FUNCTION navyix_(?:byok|lifecycle)\.execute\(text,uuid,jsonb,uuid\) TO navyix_runtime;$/, g);
  assert.doesNotMatch(sql, /GRANT [^;]*(?:UPDATE|DELETE)[^;]*ON navyix_byok\.usage/);
});

test('A: exactly one usage row per run, and usage references its run and credential with RESTRICT (history survives credential delete)', async () => {
  const sql = await migration();
  assert.match(sql, /ADD CONSTRAINT usage_one_per_run UNIQUE \(org_id,run_id\)/);
  assert.match(sql, /ADD CONSTRAINT usage_credential_fk FOREIGN KEY \(org_id,credential_id\) REFERENCES navyix_byok\.credential\(org_id,id\) ON DELETE RESTRICT/);
  assert.match(sql, /ADD CONSTRAINT usage_run_fk FOREIGN KEY \(org_id,run_id\) REFERENCES navyix_ai\.run\(org_id,id\) ON DELETE RESTRICT/);
  // "Delete" in the product is a soft delete (key erased, row kept), so RESTRICT never blocks it; only the operator purge
  // removes credential rows, and it deletes usage rows first.
  const { PURGE } = await import('../../../apps/api/scripts/process-deletion-request.mjs');
  const order = PURGE.map(([t]) => t);
  assert.ok(order.indexOf('navyix_byok.usage') < order.indexOf('navyix_byok.credential') && order.indexOf('navyix_byok.usage') < order.indexOf('navyix_ai.run'));
});

test('A: the database binds a run usage row and the secret release to the approval provider, model and credential', async () => {
  const sql = await migration();
  // credential.secret: the requested model must be the approval model, and the credential provider the approval provider.
  assert.match(sql, /a\.credential_id=\(payload->>'credentialId'\)::uuid AND a\.model=payload->>'model' AND a\.provider=cred_provider/);
  // usage.record: a run row must name the run's approved provider, model and credential.
  assert.match(sql, /r\.provider=payload->>'provider' AND r\.model=payload->>'model'\s+AND a\.credential_id IS NOT DISTINCT FROM nullif\(payload->>'credentialId',''\)::uuid/);
});

test('A: the server sends the approved model with the secret request and refuses a mismatched answer', async () => {
  const repo = memory();
  const svc = new ByokService(repo, { config: byokConfig({ NAVYIX_AI_KEY_ENCRYPTION_KEY: randomBytes(32).toString('base64url') }), resolver: async () => [{ address: '93.184.216.34', family: 4 }] });
  const { credentialId } = await svc.createCredential(owner, ORG, { provider: 'anthropic', label: 'A', apiKey: SECRET }, randomUUID());
  const runId = randomUUID();
  await svc.provider(owner, ORG, PROJECT, credentialId, 'claude-opus-5-5', runId);
  assert.equal(repo.calls.find(c => c.command === 'credential.secret').payload.model, 'claude-opus-5-5');
  const c = repo.creds.get(credentialId);
  repo.secret = () => ({ provider: 'anthropic', model: 'claude-other', settings: {}, nonce: c.nonce, ciphertext: c.ciphertext, tag: c.tag });
  await assert.rejects(svc.provider(owner, ORG, PROJECT, credentialId, 'claude-opus-5-5', runId), e => e.code === 'APPROVAL_MISMATCH');
});

test('B: CSV export (server and browser) and the organization JSON export carry valuesClamped like the list API', async () => {
  assert.ok(USAGE_FIELDS.includes('valuesClamped'));
  const csv = toCsv([{ occurredAt: '2026-11-14T00:00:00Z', valuesClamped: true }, { occurredAt: '2026-11-14T00:00:01Z', valuesClamped: false }]);
  const [head, a, b] = csv.split('\n'), at = head.split(',').indexOf('valuesClamped');
  assert.ok(at >= 0); assert.equal(a.split(',')[at], 'true'); assert.equal(b.split(',')[at], 'false');
  const browser = await readFile(new URL('../../../apps/web/workbench/ai-usage.mjs', import.meta.url), 'utf8');
  assert.match(browser.match(/const FIELDS = \[[^\]]*\]/)[0], /'valuesClamped'/);
  assert.match(await migration(), /'errorMessage',error_message,'valuesClamped',values_clamped\) row_data/);
});

test('C: two HKDF keys (sealing, idempotency HMAC); new envelopes are versioned v2; legacy v1 envelopes still open', () => {
  const raw = randomBytes(32).toString('base64url'), config = byokConfig({ NAVYIX_AI_KEY_ENCRYPTION_KEY: raw });
  const master = Buffer.from(raw, 'base64url').subarray(0, 32);
  const expectSeal = Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'navyix-ai-credential-seal:v2', 32));
  const expectHmac = Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'navyix-ai-idempotency-hmac:v2', 32));
  assert.ok(!expectSeal.equals(expectHmac) && !expectSeal.equals(master));
  assert.ok(config.hmacKey.equals(expectHmac)); assert.equal(JSON.stringify(config).includes('hmacKey'), false);
  const org = ORG, cred = randomUUID();
  const sealed = sealKey(config.masterKey, { orgId: org, credentialId: cred, secret: SECRET });
  assert.match(sealed.ciphertext, /^v2\.[A-Za-z0-9_-]+$/);
  assert.equal(openKey(config.masterKey, { orgId: org, credentialId: cred, ...sealed }), SECRET);
  // The v2 ciphertext is under the derived sealing key, not the raw master key.
  assert.throws(() => openKey(config.masterKey, { orgId: org, credentialId: cred, ...sealed, ciphertext: sealed.ciphertext.slice(3) }), /decrypted/);
  // A record written by commit 4be926e (raw master key, v1 associated data, no prefix) still decrypts.
  const nonce = randomBytes(12), c = createCipheriv('aes-256-gcm', master, nonce);
  c.setAAD(Buffer.from(`navyix-ai-credential:v1:${org}:${cred}`));
  const legacy = { nonce: nonce.toString('base64url'), ciphertext: Buffer.concat([c.update(SECRET, 'utf8'), c.final()]).toString('base64url'), tag: c.getAuthTag().toString('base64url') };
  assert.equal(openKey(config.masterKey, { orgId: org, credentialId: cred, ...legacy }), SECRET);
  // Idempotency digests use the HMAC key, never the master or sealing key.
  const svc = new ByokService(memory(), { config });
  assert.equal(svc.secretDigest(org, cred, SECRET), createHmac('sha256', expectHmac).update(`navyix-ai-idempotency:v1:${org}:${cred}:`).update(SECRET).digest('hex'));
});

test('D: connection test DNS resolution and secret fetch count against the same deadline as the HTTP call', { timeout: 8000 }, async () => {
  const config = byokConfig({ NAVYIX_AI_KEY_ENCRYPTION_KEY: randomBytes(32).toString('base64url') });
  let hang = false;
  const repo = memory();
  const svc = new ByokService(repo, { config, testTimeoutMs: 80, resolver: () => hang ? new Promise(() => {}) : Promise.resolve([{ address: '93.184.216.34', family: 4 }]) });
  const { credentialId } = await svc.createCredential(owner, ORG, { provider: 'anthropic', label: 'A', apiKey: SECRET }, randomUUID());
  hang = true;
  let t0 = Date.now();
  await assert.rejects(svc.testConnection(owner, ORG, credentialId), e => e.code === 'TIMEOUT' && e.status === 504);
  assert.ok(Date.now() - t0 < 2000, 'DNS hang is bounded');
  hang = false; repo.secret = () => new Promise(() => {});
  t0 = Date.now();
  await assert.rejects(svc.testConnection(owner, ORG, credentialId), e => e.code === 'TIMEOUT');
  assert.ok(Date.now() - t0 < 2000, 'secret fetch hang is bounded');
  assert.equal(repo.calls.filter(c => c.command === 'usage.record').length, 0, 'no provider call, so no usage row');
});

test('E: 3fff::/20 (documentation) is refused; addresses just outside it are not', () => {
  for (const a of ['3fff::1', '3fff:fff:ffff::1', '3fff:0abc::42']) assert.equal(privateAddress(a), true, a);
  for (const a of ['3fff:1000::1', '3ffe:ffff::1']) assert.equal(privateAddress(a), false, a);
});

test('E: when run.complete fails after a provider call, the usage row says completion failed', async () => {
  const config = { ...aiConfig({ NAVYIX_AI_ENABLED: 'true', NAVYIX_API_ENABLED: 'true', NAVYIX_AI_PROVIDER: 'byok', NAVYIX_AI_KEY_ENCRYPTION_KEY: randomBytes(32).toString('base64url') }), timeoutMs: 2000 };
  const runId = randomUUID();
  const repo = { async execute(actor, command) {
    if (command === 'run.prepare') return { replay: false, runId, sources: { requirements: [{ id: 'REQ-001', revision: 1, title: 'Login', acceptance: 'Must lock after 5 attempts within 60 seconds.', reviewed: true }] },
      approval: { id: randomUUID(), provider: 'ollama', model: 'llama3.2', region: 'local', retention: 'none', credentialId: randomUUID() } };
    throw Object.assign(new Error('gone'), { status: 404 });
  } };
  const byok = { provider: async () => ({ entry: null, provider: { generate: async () => ({ text: '{"suggestions":[],"limitations":"x"}', usage: { inputTokens: 5, outputTokens: 1 } }), last: { status: 200, latencyMs: 1 } } }) };
  const written = [];
  const svc = new AiAssistService(repo, { config, provider: null, byok, usage: { record: async (a, o, f) => { written.push(f); } } });
  await assert.rejects(svc.startRun(owner, ORG, PROJECT, { purpose: 'gap_review', approvalId: randomUUID() }, randomUUID()), /gone/);
  assert.equal(written.length, 1); assert.equal(written[0].outcome, 'completion_failed'); assert.equal(written[0].error.code, 'RUN_COMPLETE_FAILED');
  assert.match(await migration(), /outcome IN \('succeeded','rejected','failed','revoked','completion_failed'\)/);
});
