import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { byokConfig, sealKey, openKey, maskKey, redact, resolveBase, privateAddress, localEndpoints } from '../src/ai-byok.mjs';
import { ByokProvider, ADAPTERS } from '../src/ai-adapters.mjs';
import { CATALOGUE, providerEntry } from '../src/ai-catalogue.mjs';
import { usageRecord, summarize, breakdown, series, toCsv, estimateCost } from '../src/ai-usage.mjs';

// MOCK provider servers: each reproduces the DOCUMENTED response shape of that provider (docs/AI_PROVIDERS.md).
// They are not the real providers and prove only that the adapters speak the documented contract.
const KEY = 'test-only-not-a-real-key-0000WXYZ';
const context = { system: 'SYS', prompt: 'PROMPT', schema: { type: 'object' } };
const approvalFor = (provider, model) => ({ provider, model, region: 'global', retention: 'none' });
async function mock(handler) {
  const seen = [];
  const server = createServer((req, res) => {
    let raw = ''; req.on('data', c => { raw += c; }); req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      const [status, body, headers = {}] = handler(req, seen.at(-1));
      res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise(r => server.close(r)) };
}
const chatOk = (model, text = '{"ok":true}') => ({ id: 'chatcmpl-1', object: 'chat.completion', model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } });
const CASES = {
  anthropic: { model: 'claude-opus-5-5', path: '/v1/messages', auth: h => h['x-api-key'] === KEY && h['anthropic-version'] === '2026-10-21',
    reply: m => [200, { id: 'msg_1', type: 'message', role: 'assistant', model: m, content: [{ type: 'text', text: '{"ok":true}' }], stop_reason: 'end_turn', usage: { input_tokens: 9, output_tokens: 7, cache_read_input_tokens: 2 } }, { 'request-id': 'req_abc' }],
    body: b => b.max_tokens === 100 && b.system === 'SYS' && b.messages[0].content === 'PROMPT' && b.output_config.format.type === 'json_schema', requestId: 'req_abc' },
  openai: { model: 'gpt-6.1-sol', path: '/v1/responses', auth: h => h.authorization === `Bearer ${KEY}`,
    reply: m => [200, { id: 'resp_1', object: 'response', status: 'completed', model: m, output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '{"ok":true}' }] }], usage: { input_tokens: 11, output_tokens: 7 } }, { 'x-request-id': 'req_oa' }],
    body: b => b.instructions === 'SYS' && b.input === 'PROMPT' && b.max_output_tokens === 100 && b.text.format.type === 'json_schema' && b.store === false, requestId: 'req_oa' },
  gemini: { model: 'gemini-3.8-flash', path: '/v1beta/models/gemini-3.8-flash:generateContent', auth: h => h['x-goog-api-key'] === KEY,
    reply: m => [200, { candidates: [{ content: { role: 'model', parts: [{ text: '{"ok":true}' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 7 }, modelVersion: m, responseId: 'gem_1' }],
    body: b => b.systemInstruction.parts[0].text === 'SYS' && b.contents[0].parts[0].text === 'PROMPT' && b.generationConfig.maxOutputTokens === 100 && b.generationConfig.responseMimeType === 'application/json', requestId: 'gem_1' },
  'azure-openai': { model: 'my-deployment', path: '/openai/v1/chat/completions', auth: h => h['api-key'] === KEY && !h.authorization,
    reply: () => [200, chatOk('gpt-4o'), { 'apim-request-id': 'az_1' }], body: b => b.model === 'my-deployment' && b.max_completion_tokens === 100 && b.messages[0].role === 'system', requestId: 'az_1' },
  mistral: { model: 'mistral-small-latest', path: '/v1/chat/completions', auth: h => h.authorization === `Bearer ${KEY}`, reply: m => [200, chatOk(m)],
    body: b => b.max_tokens === 100 && b.response_format.type === 'json_object', requestId: 'chatcmpl-1' },
  groq: { model: 'openai/gpt-oss-20b', path: '/openai/v1/chat/completions', auth: h => h.authorization === `Bearer ${KEY}`, reply: m => [200, { ...chatOk(m), x_groq: { id: 'req_groq' } }],
    body: b => b.max_completion_tokens === 100, requestId: 'req_groq' },
  cohere: { model: 'command-a-03-2025', path: '/v2/chat', auth: h => h.authorization === `Bearer ${KEY}`,
    reply: () => [200, { id: 'co_1', finish_reason: 'COMPLETE', message: { role: 'assistant', content: [{ type: 'text', text: '{"ok":true}' }] }, usage: { billed_units: { input_tokens: 11, output_tokens: 7 }, tokens: { input_tokens: 11, output_tokens: 7 } } }],
    body: b => b.messages[0].role === 'system' && b.max_tokens === 100 && b.response_format.type === 'json_object', requestId: 'co_1' },
  xai: { model: 'grok-4.7', path: '/v1/responses', auth: h => h.authorization === `Bearer ${KEY}`,
    reply: m => [200, { id: 'xai_1', object: 'response', status: 'completed', model: m, output: [{ type: 'message', content: [{ type: 'output_text', text: '{"ok":true}' }] }], usage: { input_tokens: 11, output_tokens: 7 } }],
    body: b => b.instructions === 'SYS' && b.max_output_tokens === 100, requestId: 'xai_1' },
  deepseek: { model: 'deepseek-flash', path: '/chat/completions', auth: h => h.authorization === `Bearer ${KEY}`, reply: m => [200, chatOk(m)],
    body: b => b.max_tokens === 100 && b.stream === false && /JSON/.test(b.messages[0].content), requestId: 'chatcmpl-1' },
  openrouter: { model: 'meta-llama/llama-3.3-70b-instruct', path: '/api/v1/chat/completions', auth: h => h.authorization === `Bearer ${KEY}`, reply: m => [200, chatOk(m)],
    body: b => b.max_tokens === 100 && !('models' in b), requestId: 'chatcmpl-1' },
  huggingface: { model: 'openai/gpt-oss-120b', path: '/v1/chat/completions', auth: h => h.authorization === `Bearer ${KEY}`, reply: m => [200, chatOk(m)],
    body: b => b.response_format.type === 'json_schema' && b.max_tokens === 100, requestId: 'chatcmpl-1' },
  ollama: { model: 'llama3.2', path: '/api/chat', key: '', auth: h => !h.authorization,
    reply: m => [200, { model: m, created_at: '2026-11-14T00:00:00Z', message: { role: 'assistant', content: '{"ok":true}' }, done: true, done_reason: 'stop', prompt_eval_count: 11, eval_count: 7 }],
    body: b => b.stream === false && b.options.num_predict === 100 && b.format.type === 'object', requestId: null },
  lmstudio: { model: 'google/gemma-4-26b-a4b', path: '/api/v1/chat', key: '', auth: h => !h.authorization,
    reply: () => [200, { model_instance_id: 'google/gemma-4-26b-a4b', output: [{ type: 'message', content: '{"ok":true}' }], stats: { input_tokens: 11, total_output_tokens: 7 }, response_id: 'resp_lm' }],
    body: b => b.system_prompt === 'SYS' && b.input === 'PROMPT' && b.max_output_tokens === 100, requestId: 'resp_lm' },
  tgi: { model: 'HuggingFaceH4/zephyr-7b-beta', path: '/v1/chat/completions', key: '', auth: () => true, reply: () => [200, chatOk('tgi')],
    body: b => b.model === 'tgi' && b.max_tokens === 100, requestId: 'chatcmpl-1' }
};

test('every catalogue provider has a provider-specific adapter and a mock case', () => {
  for (const e of CATALOGUE) { assert.ok(ADAPTERS[e.id], e.id); assert.ok(CASES[e.id], e.id); assert.match(e.docs, /^https:\/\//); }
  assert.equal(providerEntry('anthropic').defaultModel, 'claude-opus-5-5');
});
for (const [id, c] of Object.entries(CASES)) {
  test(`MOCK ${id}: exact outbound request and documented response parsing`, async () => {
    const m = await mock(() => c.reply(c.model));
    try {
      const key = c.key ?? KEY;
      const provider = new ByokProvider({ providerId: id, base: m.base, key, model: c.model });
      const reply = await provider.generate({ context, approval: approvalFor(id, c.model), maxOutputTokens: 100 });
      const req = m.seen[0];
      assert.equal(req.method, 'POST'); assert.equal(req.url, c.path); assert.ok(c.auth(req.headers), 'auth headers'); assert.ok(c.body(req.body), 'body shape');
      assert.equal(reply.text, '{"ok":true}'); assert.ok(reply.usage.outputTokens === 7);
      assert.equal(provider.last.status, 200); assert.equal(provider.last.requestId, c.requestId); assert.ok(provider.last.latencyMs >= 0);
    } finally { await m.close(); }
  });
}
test('MOCK error mapping never leaks the key and reports status', async () => {
  const m = await mock(() => [401, { type: 'error', error: { type: 'authentication_error', message: `invalid x-api-key ${KEY}` } }]);
  try {
    const p = new ByokProvider({ providerId: 'anthropic', base: m.base, key: KEY, model: 'claude-opus-5-5' });
    await assert.rejects(p.generate({ context, approval: approvalFor('anthropic', 'claude-opus-5-5'), maxOutputTokens: 10 }), e => e.code === 'PROVIDER_AUTH' && !e.message.includes(KEY));
    assert.equal(p.last.status, 401); assert.ok(!p.last.providerMessage.includes(KEY));
  } finally { await m.close(); }
});
test('MOCK model mismatch, refusal, no approval, oversized response and timeout', async () => {
  const m = await mock((req) => req.url === '/big' ? [200, 'x'.repeat(1_100_000)] : [200, chatOk('other-model')]);
  try {
    const p = new ByokProvider({ providerId: 'mistral', base: m.base, key: KEY, model: 'mistral-small-latest' });
    await assert.rejects(p.generate({ context, approval: approvalFor('mistral', 'mistral-small-latest'), maxOutputTokens: 10 }), { code: 'MODEL_MISMATCH' });
    await assert.rejects(p.generate({ context, approval: null, maxOutputTokens: 10 }), { code: 'APPROVAL_REQUIRED' });
    const big = new ByokProvider({ providerId: 'tgi', base: `${m.base}/big#`, key: '', model: 'x' });
    big.adapter = { ...big.adapter, chat: () => ({ url: `${m.base}/big`, headers: {}, body: {} }) };
    await assert.rejects(big.generate({ context, approval: approvalFor('tgi', 'x'), maxOutputTokens: 10 }), /too large/);
    const ac = new AbortController(); ac.abort();
    await assert.rejects(p.generate({ context, approval: approvalFor('mistral', 'mistral-small-latest'), maxOutputTokens: 10, signal: ac.signal }), { code: 'TIMEOUT' });
  } finally { await m.close(); }
});
test('MOCK model lists and context windows from documented endpoints', async () => {
  const m = await mock(req => {
    if (req.url === '/v1/models?limit=1000') return [200, { data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', max_input_tokens: 1000000 }], has_more: false }];
    if (req.url === '/api/tags') return [200, { models: [{ name: 'llama3.2:latest', model: 'llama3.2:latest' }] }];
    if (req.url === '/api/show') return [200, { model_info: { 'llama.context_length': 131072 } }];
    if (req.url === '/info') return [200, { model_id: 'HuggingFaceH4/zephyr-7b-beta', max_input_tokens: 4095 }];
    if (req.url === '/v1/models' && req.headers.host) return [200, { object: 'list', data: [{ id: 'openai/gpt-oss-120b', object: 'model', providers: [{ provider: 'groq', status: 'live', context_length: 131072 }, { provider: 'x', status: 'error', context_length: 999999 }] }] }];
    return [404, { error: 'not found' }];
  });
  try {
    const a = await new ByokProvider({ providerId: 'anthropic', base: m.base, key: KEY, model: 'claude-opus-5-5' }).listModels();
    assert.deepEqual(a.models, [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5', contextWindow: 1000000 }]);
    assert.equal(m.seen[0].headers['x-api-key'], KEY);
    const o = new ByokProvider({ providerId: 'ollama', base: m.base, key: '', model: 'llama3.2:latest' });
    assert.equal((await o.listModels()).models[0].id, 'llama3.2:latest');
    assert.equal(await o.contextWindow(), 131072);
    assert.equal((await new ByokProvider({ providerId: 'tgi', base: m.base, key: '', model: 'x' }).listModels()).models[0].contextWindow, 4095);
    // HF router: the context window comes from live providers only (documented per-provider field).
    assert.deepEqual((await new ByokProvider({ providerId: 'huggingface', base: m.base, key: KEY, model: 'x' }).listModels()).models, [{ id: 'openai/gpt-oss-120b', name: 'openai/gpt-oss-120b', contextWindow: 131072 }]);
    await assert.rejects(new ByokProvider({ providerId: 'anthropic', base: m.base + '/nope', key: KEY, model: 'x' }).listModels(), { code: 'PROVIDER_NOT_FOUND' });
  } finally { await m.close(); }
});

test('master key validation fails closed on missing or weak keys', () => {
  assert.throws(() => byokConfig({}), /NAVYIX_AI_KEY_ENCRYPTION_KEY/);
  assert.throws(() => byokConfig({ NAVYIX_AI_KEY_ENCRYPTION_KEY: 'a'.repeat(43) }), /weak|bytes/);
  const c = byokConfig({ NAVYIX_AI_KEY_ENCRYPTION_KEY: randomBytes(32).toString('base64url') });
  assert.equal(JSON.stringify(c).includes('masterKey'), false); assert.equal(c.masterKey.length, 32);
  assert.throws(() => localEndpoints('http://127.0.0.1:11434/api'), /bare/);
  assert.deepEqual(localEndpoints('http://127.0.0.1:11434, http://localhost:1234'), ['http://127.0.0.1:11434', 'http://localhost:1234']);
});
test('AES-256-GCM sealing binds organization and credential and uses unique nonces', () => {
  const mk = randomBytes(32), org = '11111111-1111-4111-8111-111111111111', cred = '22222222-2222-4222-8222-222222222222';
  const a = sealKey(mk, { orgId: org, credentialId: cred, secret: KEY }), b = sealKey(mk, { orgId: org, credentialId: cred, secret: KEY });
  assert.notEqual(a.nonce, b.nonce); assert.notEqual(a.ciphertext, b.ciphertext); assert.ok(!a.ciphertext.includes(KEY));
  assert.equal(openKey(mk, { orgId: org, credentialId: cred, ...a }), KEY);
  assert.throws(() => openKey(mk, { orgId: '33333333-3333-4333-8333-333333333333', credentialId: cred, ...a }), /decrypted/);
  assert.throws(() => openKey(randomBytes(32), { orgId: org, credentialId: cred, ...a }), /decrypted/);
  assert.equal(a.hint, '••••WXYZ'); assert.equal(maskKey('abcd1234'), '••••1234');
  assert.ok(!redact(`bad key ${KEY}`, KEY).includes(KEY));
});
test('SSRF controls: allowlist for local runtimes, fixed hosts, Azure suffix, private resolution refused', async () => {
  const ollama = providerEntry('ollama'), openai = providerEntry('openai'), azure = providerEntry('azure-openai');
  await assert.rejects(resolveBase(ollama, { baseUrl: 'http://127.0.0.1:11434' }, { localEndpoints: [] }), /NAVYIX_AI_LOCAL_ENDPOINTS/);
  await assert.rejects(resolveBase(ollama, { baseUrl: 'http://169.254.169.254' }, { localEndpoints: ['http://127.0.0.1:11434'] }), /allowlist/);
  await assert.rejects(resolveBase(ollama, { baseUrl: 'http://127.0.0.1:11434/x' }, { localEndpoints: ['http://127.0.0.1:11434'] }), /allowlist/);
  assert.equal(await resolveBase(ollama, { baseUrl: 'http://127.0.0.1:11434/' }, { localEndpoints: ['http://127.0.0.1:11434'] }), 'http://127.0.0.1:11434');
  const publicDns = async () => [{ address: '93.184.216.34', family: 4 }], metadata = async () => [{ address: '169.254.169.254', family: 4 }];
  assert.equal(await resolveBase(openai, {}, { resolver: publicDns }), 'https://api.openai.com');
  await assert.rejects(resolveBase(openai, {}, { resolver: metadata }), /private/);
  await assert.rejects(resolveBase(azure, { resource: 'https://evil.example.com' }, { resolver: publicDns }), /Azure/);
  assert.equal(await resolveBase(azure, { resource: 'https://contoso.openai.azure.com/' }, { resolver: publicDns }), 'https://contoso.openai.azure.com');
  for (const a of ['10.0.0.1', '127.0.0.1', '172.16.0.1', '192.168.1.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '100.64.0.1']) assert.ok(privateAddress(a), a);
  assert.ok(!privateAddress('8.8.8.8'));
});
test('usage records, cost estimates, summaries and CSV', () => {
  assert.equal(estimateCost({ inputTokens: 1e6, outputTokens: 1e6 }, { input: 4, output: 20 }).amount, 24);
  assert.equal(estimateCost({ inputTokens: 10, outputTokens: 10 }, null), null);
  assert.equal(estimateCost({ inputTokens: 10, outputTokens: 10, local: true }, null).amount, 0);
  const ok = usageRecord({ at: Date.UTC(2026, 10, 14), projectId: 'p', purpose: 'gap_review', provider: 'anthropic', model: 'claude-opus-5-5', usage: { inputTokens: 1000, outputTokens: 500 },
    contextWindow: 1000000, meta: { status: 200, latencyMs: 120, requestId: 'req_1', finishReason: 'end_turn' }, outcome: 'succeeded', price: { input: 4, output: 20 } });
  const bad = usageRecord({ at: Date.UTC(2026, 10, 13), projectId: 'p', purpose: 'gap_review', provider: 'openai', model: 'gpt-6.1-sol', usage: null, meta: { status: 429, latencyMs: 40 },
    outcome: 'failed', error: { code: 'PROVIDER_RATE_LIMITED', message: 'rate' } });
  assert.equal(ok.totalTokens, 1500); assert.equal(ok.contextShare, 0.001); assert.equal(ok.estimatedCost, 0.014);
  const s = summarize([ok, bad]);
  assert.equal(s.calls, 2); assert.equal(s.errorRate, 0.5); assert.equal(s.p95LatencyMs, 120); assert.equal(s.unpricedCalls, 1);
  assert.equal(breakdown([ok, bad], 'provider').length, 2); assert.deepEqual(series([ok, bad]).map(d => d.day), ['2026-11-13', '2026-11-14']);
  const csv = toCsv([{ ...ok, model: '=HYPERLINK("x")' }]);
  assert.match(csv, /'=HYPERLINK/); assert.equal(csv.split('\n').length, 2);
});
