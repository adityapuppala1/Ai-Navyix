# AI providers: bring your own key (BYOK)

Status: built behind `NAVYIX_AI_ENABLED`, which is off by default. Provider keys also need `NAVYIX_AI_KEY_ENCRYPTION_KEY`.

**No real provider has been called.** Every adapter is tested only against local mock servers that copy the provider's documented request and response shapes. Executed evidence is in `docs/BYOK_VALIDATION_2026-11-14.md`.

## What is built

| Part | File |
|---|---|
| Provider catalogue: docs URL, auth, model listing, usage fields, curated models, verified prices, logo slug | `packages/server/src/ai-catalogue.mjs` |
| One adapter per provider, written to that provider's own API | `packages/server/src/ai-adapters.mjs` |
| Master key, AES-256-GCM sealing, masked hint, redaction, SSRF controls, DNS pinning | `packages/server/src/ai-byok.mjs` |
| Credential, connection-test, price and usage service; usage recorder; Prisma repository | `packages/server/src/ai-byok-service.mjs` |
| Run path: approval-bound credential, one call, usage row for every call | `packages/server/src/ai-assist.mjs` |
| HTTP routes | `packages/server/src/ai-http.mjs` |
| Browser proxy routes | `packages/browser-session/src/ai-route.mjs` |
| Browser client (`AiAdminClient`) | `packages/browser-session/src/ai-client.mjs` |
| Tables, guarded function; regenerated `navyix_ai.execute` and `navyix_lifecycle.execute` | `apps/api/prisma/migrations/202611140013_ai_byok` |
| Screens: AI providers (`/workspace/assistant/providers`), AI usage (`/workspace/assistant/usage`) and the approval form on AI drafts | `apps/web/workbench/ai-providers.mjs`, `ai-usage.mjs`, `assistant.mjs` |

## Configuration

Operators set these on the API server:

- **`NAVYIX_AI_KEY_ENCRYPTION_KEY`** is 32 random bytes, base64url-encoded, for example `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. Without it, credential operations return `KEYS_DISABLED`; usage and prices still work. The server refuses to start if the key is weak.
- **`NAVYIX_AI_LOCAL_ENDPOINTS`** is a comma-separated list of bare origins, for example `http://127.0.0.1:11434,http://127.0.0.1:1234`. The default is empty, which means local runtimes are off, and the screen says so.
- **`NAVYIX_AI_PROVIDER=byok`** runs with organization keys only, with no environment provider. `anthropic` (environment key) and `fake-lab` still work as before.

## SDK or plain HTTP

Every adapter uses native HTTP. No provider SDK was added, for three reasons:

- The server package stays dependency-free.
- `pnpm audit --prod` is unchanged.
- One transport can enforce the same rules for every provider:
  - one attempt, with no retry and no model fallback;
  - no redirects;
  - an abort signal;
  - a streamed 1 MB response cap;
  - key redaction in error text;
  - the validated-address connection described under SSRF controls.

Each adapter has its own request builder, response parser, model-list parser and error extractor. There is no shared "OpenAI-compatible" shim.

## Provider table

Facts were read from the official pages listed below on 2026-11-14. The unclear fields were re-checked the same day.

- **Verified** means the reference page states the field.
- **Unverified** means the reference does not state it. In that case the adapter accepts both likely names, and only there.

| Provider | Endpoint used | Auth | Model list (context window) | Usage fields | Docs |
|---|---|---|---|---|---|
| Anthropic (default `claude-opus-5-5`) | `POST /v1/messages`, `output_config.format` | `x-api-key` + `anthropic-version: 2026-10-21` | `GET /v1/models` (`max_input_tokens`) | `input_tokens` (+ cache fields), `output_tokens`; `request-id` header | platform.claude.com/docs/en/api/messages |
| OpenAI | `POST /v1/responses` | Bearer | `GET /v1/models` (no context field) | Output `message` / `output_text` verified. **Usage names unverified** (`input_tokens`, `prompt_tokens` accepted). | developers.openai.com/api/reference/resources/responses/methods/create |
| Google Gemini | `POST /v1beta/models/{m}:generateContent` | `x-goog-api-key` | `GET /v1beta/models` (`inputTokenLimit`) | `usageMetadata.promptTokenCount` / `candidatesTokenCount` | aistudio.google.com/api-reference/generate-content |
| Azure OpenAI | v1 `POST {resource}/openai/v1/chat/completions` (`model` = deployment), or dated `api-version` | `api-key` | None on the data plane; the test is a 16-token fixed request | `prompt_tokens` / `completion_tokens` | learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle |
| Mistral | `POST /v1/chat/completions` | Bearer | `GET /v1/models` (`max_context_length`; list or `{data}` accepted) | **Unverified** (the reference shows `"usage": {}`); `prompt_tokens` / `completion_tokens` assumed | docs.mistral.ai/api/ |
| Groq | `POST /openai/v1/chat/completions` | Bearer | `GET /openai/v1/models` (`context_window`) | `prompt_tokens` / `completion_tokens`; `x_groq.id` | console.groq.com/docs/api-reference |
| Cohere | `POST /v2/chat` | Bearer | `GET /v1/models?endpoint=chat` (`context_length`) | `usage.tokens.input_tokens` / `output_tokens` | docs.cohere.com/reference/chat |
| xAI | `POST /v1/responses` | Bearer | `GET /v1/models` (`data[].context_length`, verified) | `input_tokens` / `output_tokens` verified; docs also show `prompt_tokens` in one example, so both are accepted | docs.x.ai/docs/api-reference |
| DeepSeek | `POST /chat/completions` | Bearer | `GET /models` (`context_window`) | `prompt_tokens` / `completion_tokens` | api-docs.deepseek.com/api/create-chat-completion |
| OpenRouter | `POST /api/v1/chat/completions` (no `models` fallback) | Bearer | `GET /api/v1/models` (`context_length`) | `prompt_tokens` / `completion_tokens` | openrouter.ai/docs/api-reference/overview |
| Hugging Face Inference | `POST router.huggingface.co/v1/chat/completions` | Bearer | `GET /v1/models` (`data[].providers[].context_length`, verified; live providers only) | **Unverified**; `prompt_tokens` / `completion_tokens` assumed | huggingface.co/docs/inference-providers/en/hub-api |
| Ollama (local) | `POST /api/chat` (`stream:false`) | None | `GET /api/tags`; `POST /api/show` (`model_info.<arch>.context_length`) | `prompt_eval_count` / `eval_count` | github.com/ollama/ollama/blob/main/docs/api.md |
| LM Studio (local) | `POST /api/v1/chat` (`system_prompt`, `input`, `max_output_tokens`, `store:false`, all verified) | Optional Bearer | `GET /api/v1/models` (`models[]`, `type == "llm"`, `max_context_length`, verified) | `stats.input_tokens` / `stats.total_output_tokens` (verified); no finish-reason field is documented, so none is recorded | lmstudio.ai/docs/developer/rest/chat |
| Hugging Face TGI (local) | `POST /v1/chat/completions` (`model:"tgi"`) | None by default | `GET /info` (`model_id`, `max_input_tokens`, verified in the OpenAPI) | `prompt_tokens` / `completion_tokens` (verified, OpenAPI `Usage`) | huggingface.github.io/text-generation-inference/openapi.json |
| Amazon Bedrock | **Not built.** Converse needs SigV4 signing or region-bound short-term keys. | | | | docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html |

## Key storage

- **Key separation (HKDF).** Two 32-byte subkeys are derived from `NAVYIX_AI_KEY_ENCRYPTION_KEY` with HKDF-SHA256 (empty salt): `navyix-ai-credential-seal:v2` seals keys and `navyix-ai-idempotency-hmac:v2` keys the idempotency HMAC. No key is used both to encrypt and to MAC.
- **Encryption.** Each key is encrypted with AES-256-GCM:
  - a fresh 96-bit nonce per record;
  - **envelope v2 (written for every create and rotate since migration 202611140014):** ciphertext stored as `v2.<base64url>` under the sealing subkey, associated data `navyix-ai-credential:v2:<orgId>:<credentialId>`;
  - **envelope v1 (written by commit 4be926e):** no prefix, the raw master key, associated data `navyix-ai-credential:v1:<orgId>:<credentialId>`. It is still read, so existing keys keep decrypting; it is never written again. A v1 record becomes v2 when an owner rotates it. There is no bulk re-encryption tool.
- **What the database holds.** Only the nonce, ciphertext, tag and masked hint (`••••` plus the last 4 characters). No database role sees plaintext; only the API process holds the master key.
- **Who can read key columns.** The runtime role holds no table privileges. The AI and lifecycle executors may read only non-key columns. Key columns are reachable only through `navyix_byok.execute` (`credential.secret`), and the SQL itself enforces when:
  - **for a run:** the caller must name a run id. The function checks that the run is this actor's *pending* run in this organization and project, under an *active* approval whose `credential_id` is the requested credential, whose `model` is the requested model and whose `provider` is the credential's provider (202611140014), and that the actor still has project access. Calling code is not trusted for this. The API also refuses (`APPROVAL_MISMATCH`) if the released record names another model.
  - **for a connection test:** owner or admin only, with no project.
  - A viewer, a member without such a run, another organization, or a completed or unknown run id gets nothing (live-tested).
- **Where the key never appears:**
  - API responses and request hashes;
  - audit rows (id, provider, state and hint only);
  - exports (no hint, no ciphertext);
  - error messages (passed through `redact()`);
  - serialized provider objects (the key property is non-enumerable).
- **Rotate, disable, enable, delete and default-model changes** are each audited. Delete erases the ciphertext and keeps the row as the audit anchor.
- **Idempotency.** The request hash for create and rotate includes an HMAC of the submitted key under the HMAC subkey, and never the key, its random nonce or an unkeyed hash. So:
  - a retried rotate with the same Idempotency-Key replays the stored receipt;
  - the same Idempotency-Key with a *different* key is refused as `CONFLICT`, so a new key is never silently dropped.

  The stored hash cannot be used to test guesses without the master key. Because the HMAC key changed in 202611140014, a create or rotate retried across that upgrade with the same Idempotency-Key gets `CONFLICT`; send it with a new Idempotency-Key.
- **Master-key rotation needs a re-encryption tool, which is not built.** Changing `NAVYIX_AI_KEY_ENCRYPTION_KEY` makes stored keys undecryptable. Runs then fail with nothing sent to any provider, and owners must re-enter their keys with Rotate.

## SSRF controls

- **Hosted providers.**
  - The host is fixed by the catalogue and must be https.
  - Azure accepts only `*.openai.azure.com` or `*.services.ai.azure.com`.
  - The host is refused if it resolves to a blocked address. The check uses `net.BlockList` on parsed bytes, with separate IPv4 and IPv6 lists. Blocked:
    - **IPv4:** 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24, 192.88.99/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24 and 224/3.
    - **IPv6:** every form that embeds or translates IPv4 is refused outright: `::/96` (unspecified, loopback and IPv4-compatible such as `::127.0.0.1`), `::ffff:0:0/96`, NAT64 `64:ff9b::/96` and `64:ff9b:1::/48`, 6to4 `2002::/16`, Teredo `2001::/32`. Also `2001:db8::/32`, `3fff::/20` (documentation), `100::/64`, `fc00::/7`, `fe80::/10`, `fec0::/10` and `ff00::/8`.
- **Local runtimes.** The origin must match the allowlist exactly. Paths, query strings and credentials in the URL are refused.
- **DNS rebinding.** `resolvePinned` resolves the host once and validates the answer. `pinnedFetch` then connects to that exact address through `node:http`/`node:https` with a fixed `lookup`. Host and TLS SNI/certificate checks still use the hostname. A second, different DNS answer is never used.
- **Requests.** Redirects are never followed. Request paths come only from the adapter. Bodies are sent with a fixed `Content-Length`.
- **Streaming failures.** An abort or connection error while the response body streams becomes a classified `TIMEOUT` or `PROVIDER_UNAVAILABLE` error with status and latency metadata. A failed connection test therefore still returns a clean result and still writes a usage row.
- **Test-connection deadline.** One 10-second deadline covers DNS resolution, the secret fetch and the provider call. If it expires before the call, the test returns `504 TIMEOUT`, nothing is sent and no usage row is written; after the call starts, a timeout is a recorded `TIMEOUT` result.
- **Test-connection rate limit.** It is in memory and **per API process**: 20 per organization and 5 per credential per minute, then `429 RATE_LIMITED`. Several processes each have their own budget; a shared limiter is not built.

## Approvals and runs

- **A key alone never enables a run.** An organization owner creates an approval that names the credential, its provider and one exact model. This is stored in `navyix_ai.approval.credential_id`.
- **What the database checks.**
  - When the approval is created: the credential is active, belongs to the same organization and matches the provider.
  - When the run starts: the same checks again, or the run fails with `CREDENTIAL_UNAVAILABLE`.
  - When the run completes: if the credential was disabled or deleted during the call, the draft is discarded.
- **What `startRun` does.**
  - It fetches and decrypts the key only after the approval and sources are authorised. The database releases the key only for that pending run.
  - The credential lookup, decrypt, DNS resolution and provider call all count against the one bounded run timeout (`NAVYIX_AI_TIMEOUT_MS`).
  - It calls the adapter once, with no retry and no fallback.
  - It writes one usage row for every call that was actually made, success or failure, even if completing the run fails afterwards; that row's outcome is `completion_failed` (error `RUN_COMPLETE_FAILED` when the call itself succeeded). The database allows exactly one usage row per run (`usage_one_per_run`) and accepts a run's row only if it names the run's approved provider, model and credential. A usage write that still fails is logged as `AI_USAGE_WRITE_FAILED` with the run id, never silently. No key, prompt or provider body is logged.
- **The existing paths still work.** The `fake-lab` and environment-key Anthropic paths are unchanged, and the evaluation set still passes 23/23.

## Logos

- Logos come from `simple-icons@16.36.0`, which is CC0 and pinned as a root devDependency. `scripts/sync-workbench.mjs` copies the path data at build time into `apps/web/workbench/provider-logos.mjs`, so there is no runtime fetch and no hotlinking.
- Providers that `simple-icons` does not contain get a neutral monogram: OpenAI, Azure OpenAI, Groq, Cohere and xAI. The `x` icon belongs to X Corp, not xAI, so it is not used for xAI.
- Logos are trademarks of their owners and are used only to identify the provider.
