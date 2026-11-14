import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserWorkspace } from '../src/client.mjs';
import { WRITE_RETRY, classifyWriteFailure, writeRetryDelay } from '../../workflow/src/workflow.mjs';
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const conflict = code => Response.json({ error: { code, message: 'Synthetic ' + code } }, { status: 409 });
function fixture(replies, { policy = true, sleep } = {}) {
  const calls = [], waits = [], retries = []; let key = 100;
  const api = new BrowserWorkspace({
    uuid: () => id(key++),
    sleep: sleep || (async (ms, signal) => { waits.push(ms); if (signal.aborted) throw signal.reason; }),
    writeRetry: policy ? { classify: classifyWriteFailure, delay: a => writeRetryDelay(a, () => 0.5), maxRetries: WRITE_RETRY.maxRetries, onRetry: r => retries.push(r) } : null,
    fetcher: async (path, init) => {
      calls.push({ path, key: init.headers['idempotency-key'], body: init.body });
      const reply = replies.shift();
      if (reply) return reply;
      const input = JSON.parse(init.body);
      return Response.json({ projectId: id(2), revision: input.expectedRevision + 1, requestId: init.headers['idempotency-key'] });
    } });
  api.authenticated = true; api.csrf = 'synthetic'; api.generation = 3; api.orgId = id(1); api.project = { id: id(2), revision: 9 };
  return { api, calls, waits, retries };
}
const save = api => api.command('requirement.add', { title: 'Synthetic requirement', acceptance: 'Expected result' });

test('transient CONFLICT then success: same key and body, one acknowledgement, bounded jittered waits', async () => {
  const { api, calls, waits, retries } = fixture([conflict('CONFLICT'), conflict('CONFLICT')]);
  assert.deepEqual(await save(api), { projectId: id(2), revision: 10, requestId: id(100) });
  assert.equal(calls.length, 3); assert.deepEqual(new Set(calls.map(c => c.key)), new Set([id(100)]));
  assert.deepEqual(new Set(calls.map(c => c.body)).size, 1);
  assert.deepEqual(waits, [75, 150]); assert.deepEqual(retries.map(r => r.attempt), [1, 2]); assert.equal(api.pending, null);
});

test('retries exhausted after 4 automatic retries: retryable error, pending save kept with its key, manual retry succeeds', async () => {
  const { api, calls, waits } = fixture(Array.from({ length: 5 }, () => conflict('CONFLICT')));
  await assert.rejects(save(api), e => e.status === 409 && e.code === 'CONFLICT_RETRY_EXHAUSTED' && /Nothing was lost/.test(e.message));
  assert.equal(calls.length, 5); assert.equal(waits.length, 4);
  const pending = api.pending; assert.ok(pending); assert.equal(pending.key, id(100));
  assert.deepEqual(await api.retry(), { projectId: id(2), revision: 10, requestId: id(100) });
  assert.equal(calls.length, 6); assert.equal(calls[5].key, id(100)); assert.equal(calls[5].body, calls[0].body); assert.equal(api.pending, null);
});

test('stale REVISION_CONFLICT is never retried automatically and clears the pending save', async () => {
  const { api, calls, waits } = fixture([conflict('REVISION_CONFLICT')]);
  await assert.rejects(save(api), e => e.status === 409 && e.code === 'REVISION_CONFLICT');
  assert.equal(calls.length, 1); assert.equal(waits.length, 0); assert.equal(api.pending, null);
});

test('transient conflict that turns into a stale revision on retry stops immediately', async () => {
  const { api, calls } = fixture([conflict('CONFLICT'), conflict('REVISION_CONFLICT')]);
  await assert.rejects(save(api), e => e.code === 'REVISION_CONFLICT');
  assert.equal(calls.length, 2); assert.equal(api.pending, null);
});

for (const code of ['IDEMPOTENCY_CONFLICT', 'PROJECT_LIMIT', undefined]) test(`409 ${code ?? 'without code'} is not retried`, async () => {
  const { api, calls } = fixture([conflict(code)]);
  await assert.rejects(save(api), e => e.status === 409); assert.equal(calls.length, 1); assert.equal(api.pending, null);
});

test('without a retry policy the client behaves as before: one request, pending cleared', async () => {
  const { api, calls } = fixture([conflict('CONFLICT')], { policy: false });
  await assert.rejects(save(api), e => e.code === 'CONFLICT'); assert.equal(calls.length, 1); assert.equal(api.pending, null);
});

test('abortable: cancelRetry stops the wait, keeps the pending save, and sends nothing more', async () => {
  let release;
  const { api, calls } = fixture([conflict('CONFLICT')], { sleep: (ms, signal) => new Promise((resolve, reject) => {
    release = resolve; signal.addEventListener('abort', () => reject(signal.reason), { once: true }); }) });
  const result = save(api);
  while (!api.retrying) await new Promise(r => setImmediate(r));
  api.cancelRetry();
  await assert.rejects(result, e => e.code === 'RETRY_CANCELLED');
  assert.equal(calls.length, 1); assert.ok(api.pending); assert.equal(api.retrying, false); assert.ok(release);
});

test('context change during the wait (sign-out/clear) aborts without sending as another session', async () => {
  const { api, calls } = fixture([conflict('CONFLICT')], { sleep: (ms, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) });
  const result = save(api);
  while (!api.retrying) await new Promise(r => setImmediate(r));
  api.generation++; api.clear();
  await assert.rejects(result, e => ['STALE_CONTEXT', 'RETRY_CANCELLED'].includes(e.code));
  assert.equal(calls.length, 1); assert.equal(api.pending, null);
});
