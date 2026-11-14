import { ProviderError } from './ai-providers.mjs';
import { redact } from './ai-byok.mjs';
/**
 * Provider-specific BYOK adapters. Each one is written against that provider's own documented HTTP API
 * (see docs/AI_PROVIDERS.md for the page used); there is no shared "OpenAI-compatible" shim. The only shared
 * code is the transport: one attempt, no redirects, abort signal, response-size cap, key redaction.
 *
 * Adapter shape: { id, chat(ctx) -> {url, headers, body}, parse(json, headers) -> reply, models? , parseModels? }
 * reply = { text, model, finishReason, truncated, requestId, usage: {inputTokens, outputTokens} | null }
 */
export const MAX_RESPONSE_BYTES = 1_000_000;

const bearer = key => key ? { authorization: `Bearer ${key}` } : {};
const json = { 'content-type': 'application/json' };
const int = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
const usageOf = (i, o) => int(i) === null && int(o) === null ? null : { inputTokens: int(i), outputTokens: int(o) };
const openAiChatText = d => typeof d?.choices?.[0]?.message?.content === 'string' ? d.choices[0].message.content : '';
const responsesText = d => (Array.isArray(d?.output) ? d.output : []).filter(i => i?.type === 'message')
  .flatMap(i => Array.isArray(i.content) ? i.content : []).filter(c => c?.type === 'output_text' && typeof c.text === 'string').map(c => c.text).join('');

export const ADAPTERS = Object.freeze({
  // https://platform.claude.com/docs/en/api/messages ; /api/models-list
  anthropic: {
    chat: ({ base, key, model, context, maxOutputTokens }) => ({ url: `${base}/v1/messages`,
      headers: { ...json, 'x-api-key': key, 'anthropic-version': '2026-10-21' },
      body: { model, max_tokens: maxOutputTokens, system: context.system, messages: [{ role: 'user', content: context.prompt }],
        output_config: { format: { type: 'json_schema', schema: context.schema } } } }),
    parse: (d, h) => ({ text: (Array.isArray(d.content) ? d.content : []).filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join(''),
      model: d.model, finishReason: d.stop_reason ?? null, truncated: d.stop_reason === 'max_tokens', refused: d.stop_reason === 'refusal',
      requestId: h.get('request-id') || d.id || null,
      usage: usageOf((d.usage?.input_tokens ?? 0) + (d.usage?.cache_creation_input_tokens ?? 0) + (d.usage?.cache_read_input_tokens ?? 0), d.usage?.output_tokens) }),
    models: ({ base, key }) => ({ url: `${base}/v1/models?limit=1000`, headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21' } }),
    parseModels: d => (d.data || []).map(m => ({ id: m.id, name: m.display_name || m.id, contextWindow: int(m.max_input_tokens) })),
    error: d => d?.error?.message
  },
  // https://developers.openai.com/api/reference/resources/responses/methods/create (Responses API is recommended)
  openai: {
    chat: ({ base, key, model, context, maxOutputTokens }) => ({ url: `${base}/v1/responses`, headers: { ...json, ...bearer(key) },
      body: { model, instructions: context.system, input: context.prompt, max_output_tokens: maxOutputTokens, store: false,
        text: { format: { type: 'json_schema', name: 'navyix_draft', schema: context.schema, strict: false } } } }),
    parse: (d, h) => ({ text: responsesText(d), model: d.model, finishReason: d.incomplete_details?.reason || d.status || null,
      truncated: d.incomplete_details?.reason === 'max_output_tokens', refused: d.incomplete_details?.reason === 'content_filter',
      requestId: h.get('x-request-id') || d.id || null, usage: usageOf(d.usage?.input_tokens ?? d.usage?.prompt_tokens, d.usage?.output_tokens ?? d.usage?.completion_tokens) }),
    models: ({ base, key }) => ({ url: `${base}/v1/models`, headers: bearer(key) }),
    parseModels: d => (d.data || []).map(m => ({ id: m.id, name: m.id, contextWindow: null })),
    error: d => d?.error?.message
  },
  // https://aistudio.google.com/api-reference/generate-content ; /api-reference/models/list-models
  gemini: {
    chat: ({ base, key, model, context, maxOutputTokens }) => ({ url: `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      headers: { ...json, 'x-goog-api-key': key },
      body: { systemInstruction: { parts: [{ text: context.system }] }, contents: [{ role: 'user', parts: [{ text: context.prompt }] }],
        generationConfig: { maxOutputTokens, responseMimeType: 'application/json', responseJsonSchema: context.schema } } }),
    parse: d => { const c = d.candidates?.[0];
      return { text: (c?.content?.parts || []).filter(p => typeof p?.text === 'string').map(p => p.text).join(''), model: d.modelVersion,
        finishReason: c?.finishReason || d.promptFeedback?.blockReason || null, truncated: c?.finishReason === 'MAX_TOKENS',
        refused: !c || ['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(c.finishReason), requestId: d.responseId || null,
        usage: usageOf(d.usageMetadata?.promptTokenCount, d.usageMetadata?.candidatesTokenCount) }; },
    // Gemini may report a dated modelVersion for an alias; the approval check uses prefix equality for this provider.
    modelMatches: (approved, answered) => answered === approved || String(answered || '').startsWith(`${approved}-`),
    models: ({ base, key }) => ({ url: `${base}/v1beta/models?pageSize=1000`, headers: { 'x-goog-api-key': key } }),
    parseModels: d => (d.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => ({ id: String(m.name || '').replace(/^models\//, ''), name: m.displayName || m.name, contextWindow: int(m.inputTokenLimit) })),
    error: d => d?.error?.message
  },
  // https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle (v1 GA; classic dated api-version)
  'azure-openai': {
    chat: ({ base, key, model, context, maxOutputTokens, options }) => {
      const body = { messages: [{ role: 'system', content: context.system }, { role: 'user', content: context.prompt }],
        max_completion_tokens: maxOutputTokens, response_format: { type: 'json_object' } };
      const v = options?.apiVersion || 'v1';
      if (v === 'v1') return { url: `${base}/openai/v1/chat/completions`, headers: { ...json, 'api-key': key }, body: { model, ...body } };
      return { url: `${base}/openai/deployments/${encodeURIComponent(model)}/chat/completions?api-version=${encodeURIComponent(v)}`, headers: { ...json, 'api-key': key }, body };
    },
    parse: (d, h) => ({ text: openAiChatText(d), model: d.model, finishReason: d.choices?.[0]?.finish_reason ?? null,
      truncated: d.choices?.[0]?.finish_reason === 'length', refused: d.choices?.[0]?.finish_reason === 'content_filter',
      requestId: h.get('apim-request-id') || h.get('x-request-id') || d.id || null, usage: usageOf(d.usage?.prompt_tokens, d.usage?.completion_tokens) }),
    // Azure answers with the underlying model name, not the deployment name, so the deployment is the approved identity.
    modelMatches: () => true,
    models: null,
    error: d => d?.error?.message
  },
  // https://docs.mistral.ai/api/endpoint/chat ; https://docs.mistral.ai/api/endpoint/models
  mistral: {
    chat: ({ base, key, model, context, maxOutputTokens }) => ({ url: `${base}/v1/chat/completions`, headers: { ...json, ...bearer(key) },
      body: { model, messages: [{ role: 'system', content: context.system }, { role: 'user', content: context.prompt }], max_tokens: maxOutputTokens,
        response_format: { type: 'json_object' } } }),
    parse: d => ({ text: openAiChatText(d), model: d.model, finishReason: d.choices?.[0]?.finish_reason ?? null, truncated: d.choices?.[0]?.finish_reason === 'length',
      requestId: d.id || null, usage: usageOf(d.usage?.prompt_tokens, d.usage?.completion_tokens) }),
    models: ({ base, key }) => ({ url: `${base}/v1/models`, headers: bearer(key) }),
    parseModels: d => (Array.isArray(d) ? d : d.data || []).filter(m => !m.archived).map(m => ({ id: m.id, name: m.id, contextWindow: int(m.max_context_length) })),
    error: d => d?.message || d?.detail || d?.error?.message
  },
  // https://console.groq.com/docs/api-reference
  groq: {
    chat: ({ base, key, model, context, maxOutputTokens }) => ({ url: `${base}/openai/v1/chat/completions`, headers: { ...json, ...bearer(key) },
      body: { model, messages: [{ role: 'system', content: context.system }, { role: 'user', content: context.prompt }], max_completion_tokens: maxOutputTokens,
        response_format: { type: 'json_object' } } }),
    parse: d => ({ text: openAiChatText(d), model: d.model, finishReason: d.choices?.[0]?.finish_reason ?? null, truncated: d.choices?.[0]?.finish_reason === 'length',
      requestId: d.x_groq?.id || d.id || null, usage: usageOf(d.usage?.prompt_tokens, d.usage?.completion_tokens) }),
    models: ({ base, key }) => ({ url: `${base}/openai/v1/models`, headers: bearer(key) }),
    parseModels: d => (d.data || []).filter(m => m.active !== false).map(m => ({ id: m.id, name: m.id, contextWindow: int(m.context_window) })),
    error: d => d?.error?.message
  },
  // https://docs.cohere.com/reference/chat ; https://docs.cohere.com/reference/list-models
  cohere: {
    chat: ({ base, key, model, context, maxOutputTokens }) => ({ url: `${base}/v2/chat`, headers: { ...json, ...bearer(key) },
      body: { model, messages: [{ role: 'system', content: context.system }, { role: 'user', content: context.prompt }], max_tokens: maxOutputTokens,
        response_format: { type: 'json_object', json_schema: context.schema } } }),
    parse: (d, h, model) => ({ text: (d.message?.content || []).filter(c => c?.type === 'text' && typeof c.text === 'string').map(c => c.text).join(''),
      // Cohere v2 chat does not document a model field in the response; the requested model is recorded.
      model: d.model || model, finishReason: d.finish_reason ?? null, truncated: d.finish_reason === 'MAX_TOKENS', requestId: d.id || null,
      usage: usageOf(d.usage?.tokens?.input_tokens ?? d.usage?.billed_units?.input_tokens, d.usage?.tokens?.output_tokens ?? d.usage?.billed_units?.output_tokens) }),
    models: ({ base, key }) => ({ url: `${base}/v1/models?endpoint=chat&page_size=1000`, headers: bearer(key) }),
    parseModels: d => (d.models || []).filter(m => !m.is_deprecated).map(m => ({ id: m.name, name: m.name, contextWindow: int(m.context_length) })),
    error: d => d?.message
  },
  // https://docs.x.ai/docs/api-reference (Responses is the primary interface)
  xai: {
    chat: ({ base, key, model, context, maxOutputTokens }) => ({ url: `${base}/v1/responses`, headers: { ...json, ...bearer(key) },
      body: { model, instructions: context.system, input: context.prompt, max_output_tokens: maxOutputTokens, store: false } }),
    parse: d => ({ text: responsesText(d), model: d.model, finishReason: d.status || null, truncated: d.status === 'incomplete', requestId: d.id || null,
      // xAI docs show both naming styles on Responses objects; accept either.
      usage: usageOf(d.usage?.input_tokens ?? d.usage?.prompt_tokens, d.usage?.output_tokens ?? d.usage?.completion_tokens) }),
    models: ({ base, key }) => ({ url: `${base}/v1/models`, headers: bearer(key) }),
    // GET /v1/models: data[].id and data[].context_length (verified 2026-11-14 on docs.x.ai models reference).
    parseModels: d => (d.data || []).map(m => ({ id: m.id, name: m.id, contextWindow: int(m.context_length) })),
    error: d => d?.error?.message || d?.error
  },
  // https://api-docs.deepseek.com/api/create-chat-completion ; /api/list-models
  deepseek: {
    chat: ({ base, key, model, context, maxOutputTokens }) => ({ url: `${base}/chat/completions`, headers: { ...json, ...bearer(key) },
      body: { model, messages: [{ role: 'system', content: `${context.system}\nAnswer with JSON only.` }, { role: 'user', content: context.prompt }],
        max_tokens: maxOutputTokens, response_format: { type: 'json_object' }, stream: false } }),
    parse: d => ({ text: openAiChatText(d), model: d.model, finishReason: d.choices?.[0]?.finish_reason ?? null, truncated: d.choices?.[0]?.finish_reason === 'length',
      refused: d.choices?.[0]?.finish_reason === 'content_filter', requestId: d.id || null, usage: usageOf(d.usage?.prompt_tokens, d.usage?.completion_tokens) }),
    models: ({ base, key }) => ({ url: `${base}/models`, headers: bearer(key) }),
    parseModels: d => (d.data || []).map(m => ({ id: m.id, name: m.name || m.id, contextWindow: int(m.context_window) })),
    error: d => d?.error?.message
  },
  // https://openrouter.ai/docs/api-reference/overview ; /list-available-models ; /errors
  openrouter: {
    chat: ({ base, key, model, context, maxOutputTokens }) => ({ url: `${base}/api/v1/chat/completions`, headers: { ...json, ...bearer(key), 'X-OpenRouter-Title': 'Navyix' },
      // No "models" fallback list: the approval binds exactly one model.
      body: { model, messages: [{ role: 'system', content: context.system }, { role: 'user', content: context.prompt }], max_tokens: maxOutputTokens,
        response_format: { type: 'json_object' } } }),
    parse: d => ({ text: openAiChatText(d), model: d.model, finishReason: d.choices?.[0]?.finish_reason ?? null, truncated: d.choices?.[0]?.finish_reason === 'length',
      requestId: d.id || null, usage: usageOf(d.usage?.prompt_tokens, d.usage?.completion_tokens) }),
    models: ({ base, key }) => ({ url: `${base}/api/v1/models`, headers: bearer(key) }),
    parseModels: d => (d.data || []).map(m => ({ id: m.id, name: m.name || m.id, contextWindow: int(m.context_length) })),
    error: d => d?.error?.message
  },
  // https://huggingface.co/docs/inference-providers/tasks/chat-completion
  huggingface: {
    chat: ({ base, key, model, context, maxOutputTokens }) => ({ url: `${base}/v1/chat/completions`, headers: { ...json, ...bearer(key) },
      body: { model, messages: [{ role: 'system', content: context.system }, { role: 'user', content: context.prompt }], max_tokens: maxOutputTokens,
        response_format: { type: 'json_schema', json_schema: { name: 'navyix_draft', schema: context.schema, strict: false } } } }),
    parse: d => ({ text: openAiChatText(d), model: d.model, finishReason: d.choices?.[0]?.finish_reason ?? null, truncated: d.choices?.[0]?.finish_reason === 'length',
      requestId: d.id || null, usage: usageOf(d.usage?.prompt_tokens, d.usage?.completion_tokens) }),
    // The router may append a provider suffix; accept the approved id as prefix.
    modelMatches: (approved, answered) => !answered || String(answered).split(':')[0] === approved.split(':')[0],
    models: ({ base, key }) => ({ url: `${base}/v1/models`, headers: bearer(key) }),
    // GET /v1/models: context length is per serving provider (data[].providers[].context_length, "when available").
    parseModels: d => (d.data || []).map(m => ({ id: m.id, name: m.id,
      contextWindow: int(Math.max(0, ...(m.providers || []).filter(p => p?.status !== 'error').map(p => int(p.context_length) || 0))) || null })),
    error: d => d?.error?.message || d?.error
  },
  // https://github.com/ollama/ollama/blob/main/docs/api.md (native API)
  ollama: {
    chat: ({ base, model, context, maxOutputTokens }) => ({ url: `${base}/api/chat`, headers: json,
      body: { model, stream: false, format: context.schema, options: { num_predict: maxOutputTokens },
        messages: [{ role: 'system', content: context.system }, { role: 'user', content: context.prompt }] } }),
    parse: d => ({ text: typeof d.message?.content === 'string' ? d.message.content : '', model: d.model, finishReason: d.done_reason ?? null,
      truncated: d.done_reason === 'length', requestId: null, usage: usageOf(d.prompt_eval_count, d.eval_count) }),
    models: ({ base }) => ({ url: `${base}/api/tags`, headers: {} }),
    parseModels: d => (d.models || []).map(m => ({ id: m.model || m.name, name: m.name, contextWindow: null })),
    // POST /api/show -> model_info["<arch>.context_length"]
    contextWindow: ({ base, model }) => ({ url: `${base}/api/show`, headers: json, body: { model } }),
    parseContext: d => { const k = Object.keys(d.model_info || {}).find(x => x.endsWith('.context_length')); return k ? int(d.model_info[k]) : null; },
    error: d => d?.error
  },
  // https://lmstudio.ai/docs/developer/rest/chat ; /rest/list (native v1 REST API, LM Studio 0.4.0+)
  lmstudio: {
    chat: ({ base, key, model, context, maxOutputTokens }) => ({ url: `${base}/api/v1/chat`, headers: { ...json, ...bearer(key) },
      body: { model, system_prompt: context.system, input: context.prompt, max_output_tokens: maxOutputTokens, store: false } }),
    parse: (d, h, model) => ({ text: (d.output || []).filter(o => o?.type === 'message').map(o => typeof o.content === 'string' ? o.content : '').join(''),
      // The native chat response documents no stop/finish reason field, so none is reported (verified 2026-11-14).
      model: d.model_instance_id || d.model || model, finishReason: null, truncated: false, requestId: d.response_id || null,
      usage: usageOf(d.stats?.input_tokens, d.stats?.total_output_tokens) }),
    modelMatches: () => true,
    models: ({ base, key }) => ({ url: `${base}/api/v1/models`, headers: bearer(key) }),
    parseModels: d => (d.models || []).filter(m => m.type === 'llm').map(m => ({ id: m.key, name: m.display_name || m.key, contextWindow: int(m.max_context_length) })),
    error: d => d?.error?.message || d?.error
  },
  // https://huggingface.co/docs/text-generation-inference/basic_tutorials/consuming_tgi (Messages API + /info)
  tgi: {
    chat: ({ base, key, context, maxOutputTokens }) => ({ url: `${base}/v1/chat/completions`, headers: { ...json, ...bearer(key) },
      body: { model: 'tgi', messages: [{ role: 'system', content: context.system }, { role: 'user', content: context.prompt }], max_tokens: maxOutputTokens, stream: false } }),
    parse: (d, h, model) => ({ text: openAiChatText(d), model, finishReason: d.choices?.[0]?.finish_reason ?? null, truncated: d.choices?.[0]?.finish_reason === 'length',
      requestId: d.id || null, usage: usageOf(d.usage?.prompt_tokens, d.usage?.completion_tokens) }),
    modelMatches: () => true,
    models: ({ base, key }) => ({ url: `${base}/info`, headers: bearer(key) }),
    parseModels: d => d?.model_id ? [{ id: d.model_id, name: d.model_id, contextWindow: int(d.max_input_tokens) }] : [],
    error: d => d?.error
  }
});

async function transport(fetcher, { url, headers, body, method }, { signal, key }) {
  const started = performance.now();
  let response;
  try {
    response = await fetcher(url, { method: method || (body ? 'POST' : 'GET'), headers, body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal });
  } catch {
    const latencyMs = Math.round(performance.now() - started);
    throw Object.assign(signal?.aborted ? new ProviderError('TIMEOUT', 'The provider did not answer in time.') : new ProviderError('PROVIDER_UNAVAILABLE', 'The provider could not be reached.'), { meta: { status: null, latencyMs } });
  }
  const reader = response.body?.getReader?.();
  const chunks = []; let size = 0;
  if (reader) {
    for (;;) {
      let step;
      try { step = await reader.read(); }
      catch {
        // Abort or connection error while the body streams: classified, with metadata, never an unclassified throw.
        await reader.cancel().catch(() => {});
        const meta = { status: response.status, latencyMs: Math.round(performance.now() - started) };
        throw Object.assign(signal?.aborted ? new ProviderError('TIMEOUT', 'The provider did not answer in time.')
          : new ProviderError('PROVIDER_UNAVAILABLE', 'The provider connection failed while reading the response.'), { meta });
      }
      const { done, value } = step;
      if (done) break;
      size += value.length;
      if (size > MAX_RESPONSE_BYTES) { await reader.cancel().catch(() => {}); throw Object.assign(new ProviderError('PROVIDER_ERROR', 'The provider response is too large.'), { meta: { status: response.status, latencyMs: Math.round(performance.now() - started) } }); }
      chunks.push(value);
    }
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  const latencyMs = Math.round(performance.now() - started);
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { /* handled below */ }
  return { status: response.status, ok: response.ok, headers: response.headers, data, latencyMs, key };
}
const providerError = (adapter, r) => {
  const detail = redact(typeof adapter.error === 'function' ? adapter.error(r.data) : '', r.key);
  const code = r.status === 401 || r.status === 403 ? 'PROVIDER_AUTH' : r.status === 429 ? 'PROVIDER_RATE_LIMITED' : r.status === 404 ? 'PROVIDER_NOT_FOUND' : 'PROVIDER_ERROR';
  return Object.assign(new ProviderError(code, `The provider returned HTTP ${r.status}.`), { meta: { status: r.status, latencyMs: r.latencyMs, providerMessage: detail || null } });
};

/**
 * A configured BYOK provider bound to one credential and one exact model. `generate` matches the existing
 * provider interface (approval required, no fallback). `last` holds the metadata of the most recent call for usage.
 */
export class ByokProvider {
  constructor({ providerId, base, key, model, options = {}, fetcher = globalThis.fetch }) {
    const adapter = ADAPTERS[providerId];
    if (!adapter) throw new Error('Unknown provider.');
    Object.defineProperty(this, 'key', { value: key || '', enumerable: false });
    this.adapter = adapter; this.provider = providerId; this.model = model; this.base = base; this.options = options; this.fetcher = fetcher; this.fake = false; this.last = null;
  }
  async generate({ context, approval, maxOutputTokens, signal }) {
    if (!approval || approval.provider !== this.provider || approval.model !== this.model) throw new ProviderError('APPROVAL_REQUIRED', 'The provider requires an approval naming this provider and model.');
    const req = this.adapter.chat({ base: this.base, key: this.key, model: this.model, context, maxOutputTokens, options: this.options });
    let r;
    try { r = await transport(this.fetcher, req, { signal, key: this.key }); } catch (e) { this.last = e.meta || null; throw e; }
    this.last = { status: r.status, latencyMs: r.latencyMs };
    if (!r.ok) { const e = providerError(this.adapter, r); this.last = e.meta; throw e; }
    if (!r.data || typeof r.data !== 'object') throw new ProviderError('PROVIDER_ERROR', 'The provider response is not JSON.');
    const reply = this.adapter.parse(r.data, r.headers, this.model);
    Object.assign(this.last, { requestId: reply.requestId ? String(reply.requestId).slice(0, 200) : null, finishReason: reply.finishReason ? String(reply.finishReason).slice(0, 60) : null });
    const matches = this.adapter.modelMatches ? this.adapter.modelMatches(this.model, reply.model) : reply.model === this.model;
    if (!matches) throw new ProviderError('MODEL_MISMATCH', 'The provider answered with a model other than the approved one.');
    if (reply.refused) throw new ProviderError('REFUSED', 'The provider declined this request.');
    return { text: reply.text, usage: reply.usage, model: this.model, truncated: reply.truncated === true };
  }
  /** Minimal real call for "Test connection": the documented model-list (or /info) endpoint. Never a chat with org data. */
  async listModels({ signal } = {}) {
    if (!this.adapter.models) return { status: null, latencyMs: 0, models: [], note: 'This provider has no data-plane model list; enter the deployment name.' };
    const r = await transport(this.fetcher, this.adapter.models({ base: this.base, key: this.key }), { signal, key: this.key });
    if (!r.ok) throw providerError(this.adapter, r);
    const models = this.adapter.parseModels(r.data || {}).filter(m => typeof m.id === 'string' && m.id).slice(0, 500);
    return { status: r.status, latencyMs: r.latencyMs, requestId: r.headers.get('request-id') || r.headers.get('x-request-id') || null, models };
  }
  async contextWindow({ signal } = {}) {
    if (!this.adapter.contextWindow) return null;
    const r = await transport(this.fetcher, this.adapter.contextWindow({ base: this.base, model: this.model }), { signal, key: this.key });
    return r.ok ? this.adapter.parseContext(r.data || {}) : null;
  }
}
