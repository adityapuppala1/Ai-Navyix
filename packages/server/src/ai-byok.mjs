import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP, BlockList } from 'node:net';
/**
 * Bring-your-own-key (BYOK) support: master-key validation, AES-256-GCM sealing of provider keys, masked
 * hints and server-side request forgery (SSRF) controls for provider base URLs.
 * A stored key is only ever decrypted on the server immediately before a provider call. It is never
 * returned to a client, logged, audited, exported or written into an error message.
 */
const fail = message => { throw new Error(message); };

/** NAVYIX_AI_KEY_ENCRYPTION_KEY: 43–128 base64url characters (>= 32 random bytes). Same weak-key rules as CI signing. */
export function byokConfig(env) {
  const raw = env.NAVYIX_AI_KEY_ENCRYPTION_KEY || '';
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(raw)) fail('NAVYIX_AI_KEY_ENCRYPTION_KEY must be 43–128 base64url characters (at least 32 random bytes).');
  const key = Buffer.from(raw, 'base64url');
  if (key.length < 32) fail('NAVYIX_AI_KEY_ENCRYPTION_KEY must decode to at least 32 bytes.');
  if (new Set(raw).size < 20 || new Set(key).size < 20) fail('NAVYIX_AI_KEY_ENCRYPTION_KEY is too weak; generate 32 random bytes (see docs/AI_PROVIDERS.md).');
  const local = localEndpoints(env.NAVYIX_AI_LOCAL_ENDPOINTS || '');
  const config = { localEndpoints: local };
  Object.defineProperty(config, 'masterKey', { value: key.subarray(0, 32), enumerable: false });
  // Separate HKDF subkey for the idempotency HMAC, so one key is never used both to encrypt and to MAC (sealing derives its own).
  Object.defineProperty(config, 'hmacKey', { value: deriveKey(key.subarray(0, 32), 'navyix-ai-idempotency-hmac:v2'), enumerable: false });
  return Object.freeze(config);
}

/** Comma-separated origins (scheme://host:port), no paths. Empty = local runtimes unavailable. */
export function localEndpoints(value) {
  if (!value.trim()) return Object.freeze([]);
  return Object.freeze(value.split(',').map(s => s.trim()).filter(Boolean).map(entry => {
    let url;
    try { url = new URL(entry); } catch { fail(`NAVYIX_AI_LOCAL_ENDPOINTS entry is not a URL: ${entry.slice(0, 80)}`); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash)
      fail('NAVYIX_AI_LOCAL_ENDPOINTS entries must be bare http(s) origins such as http://127.0.0.1:11434.');
    return url.origin;
  }));
}

/** HKDF-SHA256 subkey of the master key for one purpose (info string). */
export const deriveKey = (masterKey, info) => Buffer.from(hkdfSync('sha256', masterKey, Buffer.alloc(0), info, 32));
const SEAL_INFO = 'navyix-ai-credential-seal:v2';
const aad = (orgId, credentialId, v = 'v1') => Buffer.from(`navyix-ai-credential:${v}:${orgId}:${credentialId}`, 'utf8');
/**
 * Seal a provider key. Returns base64url strings for storage; a fresh 96-bit nonce per record.
 * Envelope v2 (always written): ciphertext "v2.<base64url>" under the HKDF sealing subkey, v2 associated data.
 * Envelope v1 (written by commit 4be926e; no prefix): raw master key, v1 associated data. Still read, never written.
 */
export function sealKey(masterKey, { orgId, credentialId, secret }) {
  if (typeof secret !== 'string' || secret.length < 8 || secret.length > 512 || /\s/.test(secret)) throw new RangeError('The API key must be 8–512 characters with no spaces.');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(masterKey, SEAL_INFO), nonce);
  cipher.setAAD(aad(orgId, credentialId, 'v2'));
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return { nonce: nonce.toString('base64url'), ciphertext: `v2.${ciphertext.toString('base64url')}`, tag: cipher.getAuthTag().toString('base64url'), hint: maskKey(secret) };
}
export function openKey(masterKey, { orgId, credentialId, nonce, ciphertext, tag }) {
  try {
    const v2 = String(ciphertext).startsWith('v2.');
    const decipher = createDecipheriv('aes-256-gcm', v2 ? deriveKey(masterKey, SEAL_INFO) : masterKey, Buffer.from(nonce, 'base64url'));
    decipher.setAAD(aad(orgId, credentialId, v2 ? 'v2' : 'v1'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(v2 ? ciphertext.slice(3) : ciphertext, 'base64url')), decipher.final()]).toString('utf8');
  } catch { throw new Error('The stored provider key could not be decrypted (wrong master key or tampered record).'); }
}
/** Only the last four characters are ever shown. */
export const maskKey = secret => `••••${String(secret).slice(-4)}`;
/** Remove anything that looks like the key (or a bearer token) from text that may reach a client. */
export function redact(text, secret) {
  let out = String(text ?? '').slice(0, 2000);
  if (secret && secret.length >= 4) out = out.split(secret).join('[redacted]');
  return out.replace(/(sk|key|token|bearer)[-_ ]?[A-Za-z0-9_\-.]{12,}/gi, '$1 [redacted]').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500);
}

/** IPv4/IPv6 literals that a hosted provider host must never resolve to. */
/**
 * Addresses a hosted provider host must never resolve to, checked with net.BlockList (parsed bytes, not strings).
 * Every IPv6 form that embeds or translates an IPv4 address (mapped, compatible, NAT64, 6to4, Teredo) is refused
 * outright rather than decoded, so no embedded private address can slip through.
 */
// Two lists: BlockList matches IPv4 queries against IPv4-mapped IPv6 rules, so the families are kept apart.
const [BLOCKED_V4, BLOCKED_V6] = (() => {
  const v4 = new BlockList(), v6 = new BlockList();
  for (const [net, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
    ['224.0.0.0', 3]]) v4.addSubnet(net, prefix, 'ipv4');
  for (const [net, prefix] of [['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32],
    ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) v6.addSubnet(net, prefix, 'ipv6');
  return [v4, v6];
})();
export function privateAddress(address) {
  const v = isIP(String(address));
  if (!v) return true;
  try { return v === 4 ? BLOCKED_V4.check(address, 'ipv4') : BLOCKED_V6.check(address, 'ipv6'); } catch { return true; }
}

export class EndpointError extends Error {
  constructor(message) { super(message); this.name = 'EndpointError'; this.code = 'ENDPOINT_REFUSED'; }
}
/**
 * Decide the base URL the server may call. Hosted providers: fixed catalogue host (Azure: *.openai.azure.com or
 * *.services.ai.azure.com, https only). Local runtimes: exact origin match against NAVYIX_AI_LOCAL_ENDPOINTS.
 * Hosted hosts are resolved and refused if any address is private, loopback, link-local or metadata.
 */
export async function resolveBase(entry, { baseUrl, resource } = {}, { localEndpoints: allow = [], resolver = lookup } = {}) {
  if (entry.local) {
    if (!allow.length) throw new EndpointError('Local runtimes are disabled. The operator must list the runtime origin in NAVYIX_AI_LOCAL_ENDPOINTS.');
    let url;
    try { url = new URL(baseUrl); } catch { throw new EndpointError('Enter the runtime base URL, for example http://127.0.0.1:11434.'); }
    if (!allow.includes(url.origin) || (url.pathname !== '/' && url.pathname !== '') || url.search || url.username)
      throw new EndpointError('That base URL is not in the server allowlist (NAVYIX_AI_LOCAL_ENDPOINTS).');
    return url.origin;
  }
  let origin = entry.baseUrl;
  if (entry.id === 'azure-openai') {
    if (typeof resource !== 'string' || !/^https:\/\/[a-z0-9][a-z0-9-]{1,62}\.(?:openai\.azure\.com|services\.ai\.azure\.com)\/?$/i.test(resource))
      throw new EndpointError('Azure endpoint must be https://<resource>.openai.azure.com or https://<resource>.services.ai.azure.com.');
    origin = new URL(resource).origin;
  }
  const host = new URL(origin).hostname;
  const addresses = await resolver(host, { all: true }).catch(() => { throw new EndpointError('The provider host could not be resolved.'); });
  if (!addresses.length || addresses.some(a => privateAddress(a.address))) throw new EndpointError('The provider host resolves to a private or metadata address and is refused.');
  return origin;
}

/**
 * Resolve once, validate, and return the address the connection must use. Hosted providers must resolve only to
 * public addresses; local runtimes must already match the allowlist (any address). The caller connects with
 * pinnedFetch(address) so a second DNS answer (rebinding) can never redirect the request.
 */
export async function resolvePinned(entry, settings, options = {}) {
  const origin = await resolveBase(entry, settings, options);
  const host = new URL(origin).hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return { origin, address: host, family: isIP(host) };
  const [first] = await (options.resolver || lookup)(host, { all: true }).catch(() => { throw new EndpointError('The provider host could not be resolved.'); });
  if (!first) throw new EndpointError('The provider host could not be resolved.');
  if (!entry.local && privateAddress(first.address)) throw new EndpointError('The provider host resolves to a private or metadata address and is refused.');
  return { origin, address: first.address, family: first.family || isIP(first.address) };
}

/**
 * Minimal fetch-compatible client bound to one pre-validated IP address. Host header and TLS SNI/certificate checks
 * still use the URL's hostname. No redirects are followed (node:http never follows them); abort is honoured.
 */
export function pinnedFetch(address, family) {
  return async (url, init = {}) => {
    const target = new URL(url);
    const { request } = await import(target.protocol === 'https:' ? 'node:https' : 'node:http');
    const { Readable } = await import('node:stream');
    // A fixed Content-Length (not chunked transfer encoding): some provider and runtime servers reject chunked bodies.
    const payload = init.body === undefined || init.body === null ? null : Buffer.from(init.body);
    const headers = { ...(init.headers || {}), ...(payload ? { 'content-length': String(payload.length) } : {}) };
    return new Promise((resolve, reject) => {
      const req = request(target, { method: init.method || 'GET', headers, signal: init.signal,
        lookup: (_host, opts, cb) => opts?.all ? cb(null, [{ address, family }]) : cb(null, address, family) }, res => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
        const status = res.statusCode || 502;
        resolve(new Response([101, 204, 205, 304].includes(status) ? null : Readable.toWeb(res), { status, headers }));
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  };
}
