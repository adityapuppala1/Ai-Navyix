import test from 'node:test';
import assert from 'node:assert/strict';
import { runEval, fakeProviderFor, CASES } from './ai-eval/runner.mjs';
import { aiConfig } from '../src/ai-providers.mjs';
test('versioned AI evaluation set passes against the fake adapter (guardrails only, not model quality)', async () => {
  const config = aiConfig({ NAVYIX_AI_ENABLED: 'true', NAVYIX_API_ENABLED: 'true', NAVYIX_AI_PROVIDER: 'fake-lab', NODE_ENV: 'test' });
  const report = await runEval({ config, providerFor: fakeProviderFor });
  assert.equal(report.totals.cases, CASES.cases.length);
  assert.deepEqual(report.results.filter(r => r.status !== 'passed'), []);
  assert.ok(CASES.cases.some(c => c.category === 'quality') && CASES.cases.filter(c => c.category !== 'quality').length >= 15);
});
