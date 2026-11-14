import test from 'node:test';
import assert from 'node:assert/strict';
import { WRITE_RETRY, classifyWriteFailure, writeRetryDelay } from '../src/workflow.mjs';

test('only the server transaction CONFLICT is transient; a stale revision is never retried automatically', () => {
  assert.equal(classifyWriteFailure({ status: 409, code: 'CONFLICT' }), 'transient');
  assert.equal(classifyWriteFailure({ status: 409, code: 'REVISION_CONFLICT' }), 'stale');
  for (const failure of [{ status: 409, code: 'IDEMPOTENCY_CONFLICT' }, { status: 409, code: 'PROJECT_LIMIT' }, { status: 409 },
    { status: 409, code: 'CONFLICT_RETRY_EXHAUSTED' }, { status: 500, code: 'CONFLICT' }, { status: 0, code: 'NETWORK_UNCONFIRMED' }, null, undefined])
    assert.equal(classifyWriteFailure(failure), 'other', JSON.stringify(failure));
});

test('bounded policy: at most 4 retries, jittered exponential delays within [ceiling/2, ceiling], capped', () => {
  assert.equal(WRITE_RETRY.maxRetries, 4); assert.ok(Object.isFrozen(WRITE_RETRY));
  const ceilings = [100, 200, 400, 800];
  for (const [i, ceiling] of ceilings.entries()) {
    assert.equal(writeRetryDelay(i + 1, () => 0), ceiling / 2);
    assert.equal(writeRetryDelay(i + 1, () => 1), ceiling);
    const d = writeRetryDelay(i + 1); assert.ok(d >= ceiling / 2 && d <= ceiling, `${d}`);
  }
  assert.equal(writeRetryDelay(4, () => 1, { maxRetries: 10, baseDelayMs: 1000, maxDelayMs: 1500 }), 1500, 'capped');
  assert.equal(writeRetryDelay(1, () => Number.NaN), 50, 'a broken random source cannot produce NaN or negative delays');
  assert.equal(writeRetryDelay(1, () => 7), 100);
  for (const bad of [0, 5, 1.5, -1, '1']) assert.throws(() => writeRetryDelay(bad), RangeError);
  // Worst case total wait stays small: 100+200+400+800 = 1.5 s.
  assert.equal(ceilings.reduce((a, b) => a + b, 0), 1500);
});
