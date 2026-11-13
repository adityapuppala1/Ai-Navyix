import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { options, prerequisites, pkcePair, authorizeUrl, parseLoginFormAction, parseCallback, percentile, summarize, classify, runPhase, httpClient, CAVEATS, execute } from '../lib/load-baseline.mjs';

test('options: preflight by default, bounded short phases and concurrency, official Keycloak images only', () => {
  const d = options([]);
  assert.equal(d.run, false); assert.equal(d.durationSeconds, 8); assert.deepEqual(d.concurrency, [1, 4, 16]);
  assert.deepEqual(options(['--run', '--duration', '5', '--concurrency', '2,8']).concurrency, [2, 8]);
  for (const bad of [['--duration', '1'], ['--duration', '61'], ['--duration', 'x'], ['--concurrency', '0'], ['--concurrency', '65'], ['--concurrency', '1,2,3,4,5,6,7'], ['--concurrency', '1;2'],
    ['--keycloak-image', 'evil/keycloak:26.4'], ['--run', '--run'], ['--report'], ['--other']]) assert.throws(() => options(bad), bad.join(' '));
});

test('prerequisites require the built API and installed dependencies', () => {
  const missing = prerequisites('/repo', { version: '20.1.0', exists: () => false, dependency: () => false });
  assert.ok(missing.every(c => !c.passed));
  assert.ok(missing.some(c => c.name.includes('pnpm build')));
  assert.ok(prerequisites('/repo', { version: '24.0.0', exists: () => true, dependency: () => true }).every(c => c.passed));
});

test('PKCE pair: S256 challenge of a high-entropy verifier', () => {
  const a = pkcePair(), b = pkcePair();
  assert.notEqual(a.verifier, b.verifier);
  assert.ok(a.verifier.length >= 43);
  assert.equal(a.challenge, createHash('sha256').update(a.verifier).digest('base64url'));
});

test('authorizeUrl asks for the code flow with PKCE S256 and the API scope', () => {
  const url = new URL(authorizeUrl({ authorize: 'https://127.0.0.1:8443/realms/x/protocol/openid-connect/auth' }, { redirectUri: 'http://127.0.0.1:1/api/browser/callback', state: 's', nonce: 'n', challenge: 'c' }));
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(url.searchParams.get('scope'), /^openid navyix\/workflow$/);
});

test('login form parsing accepts only the loopback identity provider and unescapes the action', () => {
  const html = '<form id="kc-form-login" onsubmit="x" action="https://127.0.0.1:8443/realms/r/login-actions/authenticate?session_code=a&amp;execution=b&amp;tab_id=c" method="post">';
  assert.equal(parseLoginFormAction(html), 'https://127.0.0.1:8443/realms/r/login-actions/authenticate?session_code=a&execution=b&tab_id=c');
  assert.throws(() => parseLoginFormAction('<form id="kc-form-login" action="https://evil.example/login">'), /loopback/);
  assert.throws(() => parseLoginFormAction('<p>no form</p>'), /not found/);
});

test('callback parsing verifies target, state and code', () => {
  const redirect = 'http://127.0.0.1:5000/api/browser/callback';
  assert.equal(parseCallback(`${redirect}?code=abc&state=s1`, redirect, 's1'), 'abc');
  assert.throws(() => parseCallback(`${redirect}?code=abc&state=other`, redirect, 's1'), /state/);
  assert.throws(() => parseCallback(`${redirect}?state=s1`, redirect, 's1'), /No authorization code/);
  assert.throws(() => parseCallback('http://127.0.0.1:5000/elsewhere?code=a&state=s1', redirect, 's1'), /Unexpected redirect/);
});

test('percentile uses nearest-rank and handles empty and single samples', () => {
  const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(percentile(ten, 50), 5); assert.equal(percentile(ten, 95), 10); assert.equal(percentile(ten, 99), 10); assert.equal(percentile(ten, 10), 1);
  assert.equal(percentile([42], 99), 42); assert.equal(percentile([], 50), null);
});

test('classify: 409 is a conflict (not an error), 4xx/5xx/network are distinct', () => {
  assert.equal(classify(200), 'ok'); assert.equal(classify(201), 'ok'); assert.equal(classify(409), 'conflict'); assert.equal(classify(403), 'clientError');
  assert.equal(classify(503), 'serverError'); assert.equal(classify(0), 'networkError');
});

test('summarize computes throughput, rates and latency percentiles', () => {
  const s = summarize({ latencies: [10, 20, 30, 40], durationMs: 2000, counts: { ok: 2, conflict: 1, clientError: 0, serverError: 1, networkError: 0 } });
  assert.equal(s.requests, 4); assert.equal(s.throughputOkPerSecond, 1); assert.equal(s.throughputAllPerSecond, 2);
  assert.equal(s.errorRate, 0.25); assert.equal(s.conflictRate, 0.25); assert.equal(s.latencyMs.p50, 20); assert.equal(s.latencyMs.max, 40);
  assert.equal(summarize({ latencies: [], durationMs: 1000, counts: { ok: 0, conflict: 0, clientError: 0, serverError: 0, networkError: 0 } }).latencyMs.p50, null);
});

test('runPhase runs the requested concurrency until the deadline, classifies outcomes and tolerates thrown tasks', async () => {
  let inFlight = 0, peak = 0, n = 0;
  const result = await runPhase({ concurrency: 3, durationMs: 120, sample: async () => 2, sampleEveryMs: 20, task: async () => {
    inFlight++; peak = Math.max(peak, inFlight); n++;
    await new Promise(r => setTimeout(r, 5)); inFlight--;
    if (n % 10 === 0) throw new Error('boom');
    return { status: n % 7 === 0 ? 409 : 200, ms: 5, code: n % 7 === 0 ? 'CONFLICT' : undefined, retries: 1 };
  } });
  assert.equal(peak, 3);
  assert.ok(result.requests >= 6);
  assert.ok(result.networkErrors >= 1 && result.conflicts >= 1 && result.ok >= 1);
  assert.equal(result.clientRetries, result.requests - result.networkErrors);
  assert.ok(result.nonSuccessByStatusAndCode['409 CONFLICT'] >= 1);
  assert.equal(result.connectionSamples.max, 2);
});

test('httpClient talks to a local server, sends the bearer token and idempotency key, and reports network failure as status 0', async () => {
  const seen = [];
  const server = createServer((req, res) => { seen.push({ auth: req.headers.authorization, key: req.headers['idempotency-key'], method: req.method }); res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const client = httpClient(port);
  try {
    const response = await client.call('POST', '/x', { token: 'T', key: 'K', body: { a: 1 } });
    assert.equal(response.status, 200); assert.deepEqual(response.json, { ok: true });
    assert.deepEqual(seen[0], { auth: 'Bearer T', key: 'K', method: 'POST' });
  } finally { client.close(); await new Promise(r => server.close(r)); }
  const dead = httpClient(port, { timeout: 500 });
  assert.equal((await dead.call('GET', '/x')).status, 0);
  dead.close();
});

test('the report always states what the numbers are not', () => {
  const text = CAVEATS.join(' ');
  assert.match(text, /not a capacity claim/i); assert.match(text, /targets, not guarantees/i); assert.match(text, /one machine/i); assert.match(text, /unmeasured/i);
});

test('execute: blocked prerequisites or a remote Docker endpoint never reach Docker', async () => {
  const calls = [];
  const run = async (...args) => { calls.push(args); return { status: 0, stdout: '', stderr: '' }; };
  const settings = { run: true, durationSeconds: 3, concurrency: [1], keycloakImage: 'quay.io/keycloak/keycloak:26.4' };
  assert.equal((await execute('/repo', settings, { checks: [{ name: 'x', passed: false }], run })).status, 'blocked');
  const remote = await execute('/repo', settings, { checks: [{ name: 'x', passed: true }], run, env: { DOCKER_HOST: 'tcp://10.0.0.5:2375' } });
  assert.equal(remote.status, 'blocked'); assert.equal(calls.length, 0);
  assert.ok(remote.caveats.length >= 5);
});
