/**
 * BYOK provider catalogue. Facts recorded here were read from each provider's official docs on 2026-11-14
 * (see docs/AI_PROVIDERS.md). Curated models are a fallback only; the live model-list endpoint is preferred.
 * Prices are USD per million tokens, seeded ONLY where the official pricing page showed them on that date.
 * Every price is an estimate; the owner can edit them in the usage screen.
 */
const p = (input, output, source) => ({ input, output, currency: 'USD', source, verifiedOn: '2026-11-14' });
const ANTHROPIC_PRICING = 'https://platform.claude.com/docs/en/about-claude/pricing';
const OPENAI_PRICING = 'https://developers.openai.com/api/docs/pricing';
const GEMINI_PRICING = 'https://aistudio.google.com/docs/pricing';

export const CATALOGUE = Object.freeze([
  { id: 'anthropic', name: 'Anthropic', icon: 'anthropic', baseUrl: 'https://api.anthropic.com', local: false, default: true,
    docs: 'https://platform.claude.com/docs/en/api/messages', auth: 'x-api-key header + anthropic-version: 2026-10-21',
    modelList: 'GET /v1/models (max_input_tokens = context window)', usage: 'usage.input_tokens (+cache fields), usage.output_tokens',
    fields: ['apiKey'], defaultModel: 'claude-opus-5-5',
    models: [{ id: 'claude-opus-5-5', contextWindow: 1000000 }, { id: 'claude-sonnet-5-5', contextWindow: 1000000 }, { id: 'claude-haiku-5-5', contextWindow: 1000000 }, { id: 'claude-fable-5-2', contextWindow: 1000000 }],
    // Haiku 5.5 is listed as "From $0.10 / From $0.50" (tiered); left unpriced rather than guessed.
    prices: { 'claude-opus-5-5': p(4, 20, ANTHROPIC_PRICING), 'claude-sonnet-5-5': p(2, 10, ANTHROPIC_PRICING), 'claude-fable-5-2': p(8, 40, ANTHROPIC_PRICING) } },
  { id: 'openai', name: 'OpenAI', icon: null, monogram: 'OA', baseUrl: 'https://api.openai.com', local: false,
    docs: 'https://developers.openai.com/api/reference/resources/responses/methods/create', auth: 'Authorization: Bearer',
    modelList: 'GET /v1/models (no context window field)', usage: 'usage.input_tokens / usage.output_tokens (Responses)', fields: ['apiKey'],
    models: [{ id: 'gpt-6-astra' }, { id: 'gpt-6.1-sol' }, { id: 'gpt-6.1-terra' }],
    prices: { 'gpt-6-astra': p(10, 50, OPENAI_PRICING), 'gpt-6.1-sol': p(2, 10, OPENAI_PRICING), 'gpt-6.1-terra': p(1, 5, OPENAI_PRICING) } },
  { id: 'gemini', name: 'Google Gemini', icon: 'googlegemini', baseUrl: 'https://generativelanguage.googleapis.com', local: false,
    docs: 'https://aistudio.google.com/api-reference/generate-content', auth: 'x-goog-api-key header',
    modelList: 'GET /v1beta/models (inputTokenLimit = context window)', usage: 'usageMetadata.promptTokenCount / candidatesTokenCount', fields: ['apiKey'],
    models: [{ id: 'gemini-4-carbon' }, { id: 'gemini-3.8-flash' }, { id: 'gemini-3.1-pro-preview' }],
    // Prompt-length tiers and date-bound promotional prices exist; only the <=200k tier of 3.1 Pro is seeded.
    prices: { 'gemini-3.1-pro-preview': p(2, 12, GEMINI_PRICING) } },
  { id: 'azure-openai', name: 'Azure OpenAI', icon: null, monogram: 'Az', baseUrl: null, local: false,
    docs: 'https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle', auth: 'api-key header',
    modelList: 'none on the data plane (deployments are ARM resources): enter the deployment name', usage: 'usage.prompt_tokens / completion_tokens',
    fields: ['apiKey', 'resource', 'deployment', 'apiVersion'], models: [], prices: {} },
  { id: 'mistral', name: 'Mistral AI', icon: 'mistralai', baseUrl: 'https://api.mistral.ai', local: false,
    docs: 'https://docs.mistral.ai/api/endpoint/chat', auth: 'Authorization: Bearer',
    modelList: 'GET /v1/models (max_context_length)', usage: 'usage.prompt_tokens / completion_tokens (field names not shown on the page)', fields: ['apiKey'],
    models: [{ id: 'mistral-small-latest' }], prices: {} },
  { id: 'groq', name: 'Groq', icon: null, monogram: 'Gq', baseUrl: 'https://api.groq.com', local: false,
    docs: 'https://console.groq.com/docs/api-reference', auth: 'Authorization: Bearer',
    modelList: 'GET /openai/v1/models (context_window)', usage: 'usage.prompt_tokens / completion_tokens', fields: ['apiKey'],
    models: [{ id: 'openai/gpt-oss-120b' }, { id: 'openai/gpt-oss-20b' }, { id: 'llama-3.3-70b-versatile' }],
    prices: { 'openai/gpt-oss-120b': p(0.15, 0.6, 'https://console.groq.com/docs/models'), 'openai/gpt-oss-20b': p(0.075, 0.3, 'https://console.groq.com/docs/models') } },
  { id: 'cohere', name: 'Cohere', icon: null, monogram: 'Co', baseUrl: 'https://api.cohere.com', local: false,
    docs: 'https://docs.cohere.com/reference/chat', auth: 'Authorization: Bearer',
    modelList: 'GET /v1/models?endpoint=chat (context_length)', usage: 'usage.tokens.input_tokens / output_tokens', fields: ['apiKey'],
    models: [{ id: 'command-a-plus-05-2026', contextWindow: 128000 }, { id: 'command-a-03-2025', contextWindow: 256000 }],
    prices: { 'command-r-plus-08-2024': p(2.5, 10, 'https://cohere.com/pricing') } },
  { id: 'xai', name: 'xAI', icon: null, monogram: 'xAI', baseUrl: 'https://api.x.ai', local: false,
    docs: 'https://docs.x.ai/docs/api-reference', auth: 'Authorization: Bearer',
    modelList: 'GET /v1/models (not verified on the fetched pages; curated fallback used)', usage: 'usage.input_tokens / output_tokens (Responses)', fields: ['apiKey'],
    models: [{ id: 'grok-4.7', contextWindow: 500000 }], prices: { 'grok-4.7': p(2, 6, 'https://docs.x.ai/docs/models') } },
  { id: 'deepseek', name: 'DeepSeek', icon: 'deepseek', baseUrl: 'https://api.deepseek.com', local: false,
    docs: 'https://api-docs.deepseek.com/api/create-chat-completion', auth: 'Authorization: Bearer',
    modelList: 'GET /models (context_window, optional)', usage: 'usage.prompt_tokens / completion_tokens', fields: ['apiKey'],
    models: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro', contextWindow: 1000000 }],
    // Peak prices (the higher of peak / off-peak), as the estimate cannot know the billing window.
    prices: { 'deepseek-flash': p(0.3, 1.2, 'https://api-docs.deepseek.com/quick_start/pricing'), 'deepseek-v4-pro': p(1.32, 3.96, 'https://api-docs.deepseek.com/quick_start/pricing') } },
  { id: 'openrouter', name: 'OpenRouter', icon: 'openrouter', baseUrl: 'https://openrouter.ai', local: false,
    docs: 'https://openrouter.ai/docs/api-reference/overview', auth: 'Authorization: Bearer',
    modelList: 'GET /api/v1/models (context_length, pricing per token)', usage: 'usage.prompt_tokens / completion_tokens', fields: ['apiKey'],
    models: [{ id: 'meta-llama/llama-3.3-70b-instruct' }], prices: {} },
  { id: 'huggingface', name: 'Hugging Face Inference', icon: 'huggingface', baseUrl: 'https://router.huggingface.co', local: false,
    docs: 'https://huggingface.co/docs/inference-providers/tasks/chat-completion', auth: 'Authorization: Bearer (fine-grained HF token)',
    modelList: 'GET /v1/models', usage: 'usage.prompt_tokens / completion_tokens', fields: ['apiKey'],
    models: [{ id: 'openai/gpt-oss-120b' }, { id: 'deepseek-ai/DeepSeek-R1' }], prices: {} },
  { id: 'ollama', name: 'Ollama (local)', icon: 'ollama', baseUrl: null, local: true,
    docs: 'https://github.com/ollama/ollama/blob/main/docs/api.md', auth: 'none (local)',
    modelList: 'GET /api/tags; context via POST /api/show model_info.<arch>.context_length', usage: 'prompt_eval_count / eval_count', fields: ['baseUrl'], models: [], prices: {} },
  { id: 'lmstudio', name: 'LM Studio (local)', icon: 'lmstudio', baseUrl: null, local: true,
    docs: 'https://lmstudio.ai/docs/developer/rest/chat', auth: 'optional Authorization: Bearer (LM API token)',
    modelList: 'GET /api/v1/models (max_context_length)', usage: 'stats.input_tokens / stats.total_output_tokens', fields: ['baseUrl', 'optionalApiKey'], models: [], prices: {} },
  { id: 'tgi', name: 'Hugging Face TGI (local)', icon: 'huggingface', baseUrl: null, local: true,
    docs: 'https://huggingface.co/docs/text-generation-inference/basic_tutorials/consuming_tgi', auth: 'none by default (optional Bearer)',
    modelList: 'GET /info (model_id, max_input_tokens)', usage: 'usage.prompt_tokens / completion_tokens', fields: ['baseUrl', 'optionalApiKey'], models: [], prices: {} }
]);
export const NOT_BUILT = Object.freeze([{ id: 'bedrock', name: 'Amazon Bedrock', reason: 'Converse requires SigV4 signing (or region-bound short-term API keys); not built in this increment.' }]);
export const providerEntry = id => CATALOGUE.find(e => e.id === id) || null;
/** Public catalogue for the browser: no secrets exist here, but keep the shape explicit. */
export const publicCatalogue = () => CATALOGUE.map(({ prices, ...e }) => ({ ...e, pricedModels: Object.keys(prices) }));
