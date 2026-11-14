import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { parseCiDelivery, associateCiDelivery, CI_SOURCES, CI_PAYLOAD_LIMIT } from '../../workflow/src/workflow.mjs';
import { ApiError, object, uuid } from './errors.mjs';

/**
 * G5 part 2: durable CI evidence ingestion (docs/CI_EVIDENCE.md).
 * - Off unless NAVYIX_CI_EVIDENCE_ENABLED=true (and the authenticated API is enabled).
 * - Only the clearly labelled local fake source exists ("fake-lab"); it is refused in production and its
 *   deliveries are never independent evidence (packages/workflow/src/workflow.mjs CI_SOURCES).
 * - Each registration's signing key is HMAC(NAVYIX_CI_SIGNING_KEY, org + registration + nonce). Only a SHA-256
 *   fingerprint is stored; the key is shown once to an owner/admin and never logged.
 */
export const CI_HEADERS = Object.freeze({ delivery: 'x-navyix-delivery', timestamp: 'x-navyix-timestamp', signature: 'x-navyix-signature' });
export const CI_LIMITS = Object.freeze({ payloadBytes: CI_PAYLOAD_LIMIT, skewSeconds: 300, perRegistrationPerMinute: 60, globalPerMinute: 600, concurrent: 8,
  // Unverified traffic has its own budget (per client address + overall) so it can never use the verified one.
  unverifiedPerAddressPerMinute: 120, unverifiedPerMinute: 1200, unverifiedConcurrent: 64, unverifiedConcurrentPerAddress: 4 });
// 64 overall with 4 per address: a few addresses sending slowly cannot hold every slot (worst case 64 x 256 KiB buffered).
const SIGNATURE = /^v1=([a-f0-9]{64})$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fingerprint = value => sha256(JSON.stringify(value));
const input = message => new ApiError(400, 'INVALID_INPUT', message);
const CONTROL = /[\u0000-\u001f\u007f]/;
/** One message for every authentication failure, so callers cannot probe which registrations exist. */
const unauthenticated = () => new ApiError(401, 'SIGNATURE_INVALID', 'The delivery signature, timestamp or registration is not valid.');

export function ciConfig(env = process.env) {
  const flag = env.NAVYIX_CI_EVIDENCE_ENABLED;
  if (flag !== undefined && flag !== '' && !['true', 'false'].includes(flag)) throw new Error('NAVYIX_CI_EVIDENCE_ENABLED must be true or false.');
  if (flag !== 'true') return null;
  if (env.NAVYIX_API_ENABLED !== 'true') throw new Error('CI evidence requires the authenticated API.');
  const source = env.NAVYIX_CI_SOURCE;
  // Real providers are not implemented. Only the labelled local fake source can be configured.
  if (source !== 'fake-lab') throw new Error('NAVYIX_CI_SOURCE must be fake-lab; no real CI provider is implemented.');
  if (env.NODE_ENV === 'production') throw new Error('The fake CI source cannot run with NODE_ENV=production.');
  const raw = env.NAVYIX_CI_SIGNING_KEY || '';
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(raw)) throw new Error('NAVYIX_CI_SIGNING_KEY must be 43–128 base64url characters (at least 32 random bytes).');
  const key = Buffer.from(raw, 'base64url');
  if (key.length < 32) throw new Error('NAVYIX_CI_SIGNING_KEY must decode to at least 32 bytes.');
  // Fail closed on obviously weak keys (repeated characters, short alphabets, few distinct bytes). Random 32 bytes
  // encoded as base64url have ~30 distinct characters; generate with:
  // node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  if (new Set(raw).size < 20 || new Set(key).size < 20) throw new Error('NAVYIX_CI_SIGNING_KEY is too weak; generate 32 random bytes (see docs/CI_EVIDENCE.md).');
  return Object.freeze({ source, sources: ['fake-lab'], fake: true, label: CI_SOURCES['fake-lab'].label, key });
}

/** Per-registration signing secret; deterministic so an exact create replay can re-show it, never stored. */
export function deriveSigningSecret(masterKey, orgId, registrationId, nonce) {
  return 'nvci1_' + createHmac('sha256', masterKey).update(`navyix-ci-v1:${orgId}:${registrationId}:${nonce}`).digest('base64url');
}
export function signDelivery(secret, { timestamp, deliveryId, body }) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  return 'v1=' + createHmac('sha256', secret).update(`${timestamp}.${deliveryId}.`).update(bytes).digest('hex');
}
function verifySignature(secret, { timestamp, deliveryId, body }, presented) {
  const m = SIGNATURE.exec(presented || '');
  const expected = Buffer.from(signDelivery(secret, { timestamp, deliveryId, body }).slice(3), 'hex');
  const actual = m ? Buffer.from(m[1], 'hex') : Buffer.alloc(32);
  // Constant-time comparison over equal-length buffers; a malformed header still costs one comparison.
  return timingSafeEqual(expected, actual) && Boolean(m);
}

const limited = () => Object.assign(new ApiError(429, 'RATE_LIMITED', 'Too many deliveries. Retry later with the same delivery ID.'), { retryAfter: 60 });
/**
 * In-memory, per-process sliding-window budget (not shared across instances; see docs/CI_EVIDENCE.md).
 * acquire(key) charges one request to `key` and to the whole budget and holds one concurrency slot until released.
 */
export class IngestLimiter {
  constructor({ perKey = CI_LIMITS.perRegistrationPerMinute, global = CI_LIMITS.globalPerMinute, concurrent = CI_LIMITS.concurrent,
    concurrentPerKey = Infinity, clock = Date.now, maxKeys = 10_000 } = {}) {
    Object.assign(this, { perKey, global, concurrent, concurrentPerKey, clock, maxKeys }); this.keys = new Map(); this.all = []; this.active = 0; this.activeByKey = new Map();
  }
  acquire(key) {
    const now = this.clock(), since = now - 60_000;
    this.all = this.all.filter(t => t > since);
    const list = (this.keys.get(key) || []).filter(t => t > since), busy = this.activeByKey.get(key) || 0;
    if (this.active >= this.concurrent || busy >= this.concurrentPerKey || this.all.length >= this.global || list.length >= this.perKey) throw limited();
    if (!this.keys.has(key) && this.keys.size >= this.maxKeys) {
      for (const [k, v] of this.keys) if (!v.some(t => t > since) && !this.activeByKey.get(k)) this.keys.delete(k);
      if (this.keys.size >= this.maxKeys) throw limited();
    }
    list.push(now); this.keys.set(key, list); this.all.push(now); this.active++; this.activeByKey.set(key, busy + 1);
    let released = false;
    return () => {
      if (released) return; released = true; this.active--;
      const left = (this.activeByKey.get(key) || 1) - 1; if (left) this.activeByKey.set(key, left); else this.activeByKey.delete(key);
    };
  }
}
/** Budget for traffic whose signature has not been verified yet, keyed by the socket's client address. */
export const unverifiedLimiter = clock => new IngestLimiter({ perKey: CI_LIMITS.unverifiedPerAddressPerMinute, global: CI_LIMITS.unverifiedPerMinute,
  concurrent: CI_LIMITS.unverifiedConcurrent, concurrentPerKey: CI_LIMITS.unverifiedConcurrentPerAddress, clock });

const principalOf = principal => {
  if (!principal || typeof principal.issuer !== 'string' || !principal.issuer || principal.issuer.length > 2048 ||
      typeof principal.subject !== 'string' || !principal.subject || principal.subject.length > 255) throw new ApiError(401, 'UNAUTHENTICATED', 'A verified account is required.');
  return { issuer: principal.issuer, subject: principal.subject };
};
const header = (headers, name) => {
  const value = headers[name];
  if (Array.isArray(value)) throw new ApiError(400, 'DUPLICATE_HEADER', 'Send each signature header once.');
  return typeof value === 'string' ? value : '';
};

export class CiEvidenceService {
  constructor(repository, { config, clock = Date.now, limiter = new IngestLimiter({ clock }), unverified = unverifiedLimiter(clock) }) {
    if (!config?.key) throw new Error('CI evidence configuration is missing.');
    Object.assign(this, { repository, config, clock, limiter, unverified });
  }
  async registrations(principal, orgId, projectId) {
    return this.repository.execute(principalOf(principal), 'registrations', uuid(orgId), { projectId: uuid(projectId) }, null);
  }
  async createRegistration(principal, orgId, projectId, value, requestId) {
    const actor = principalOf(principal); orgId = uuid(orgId); projectId = uuid(projectId); requestId = uuid(requestId);
    object(value, ['label']);
    if (typeof value.label !== 'string' || !value.label.trim() || value.label.trim().length > 80 || CONTROL.test(value.label)) throw input('Label must be 1–80 characters of plain text.');
    const label = value.label.trim(), registrationId = randomUUID(), keyNonce = randomBytes(32).toString('hex');
    const keyFingerprint = sha256(deriveSigningSecret(this.config.key, orgId, registrationId, keyNonce));
    const result = await this.repository.execute(actor, 'registration.create', orgId, { projectId, registrationId, label, source: this.config.source,
      keyNonce, keyFingerprint, requestHash: fingerprint({ operation: 'ci.registration.create', orgId, projectId, label }) }, requestId);
    // The guarded function returns key material only on first creation and on an exact replay within 15 minutes
    // while the registration is still active; otherwise the receipt comes back without it.
    const { keyNonce: nonce, ...rest } = result;
    const base = { ...rest, fake: true, sourceLabel: this.config.label, ingestPath: `/v1/ci/orgs/${orgId}/registrations/${result.registrationId}/deliveries` };
    if (typeof nonce !== 'string' || !/^[a-f0-9]{64}$/.test(nonce)) return { ...base, signingSecretAvailable: false,
      notice: 'The signing key is no longer available. Revoke this source and register a new one if the key was lost.' };
    return { ...base, signingSecretAvailable: true, signingSecret: deriveSigningSecret(this.config.key, orgId, result.registrationId, nonce),
      notice: 'Shown once. Store it in the CI system as a secret. Navyix stores only a fingerprint.' };
  }
  async revokeRegistration(principal, orgId, projectId, registrationId, value, requestId) {
    const actor = principalOf(principal); orgId = uuid(orgId); projectId = uuid(projectId); registrationId = uuid(registrationId); requestId = uuid(requestId);
    object(value, []);
    return this.repository.execute(actor, 'registration.revoke', orgId, { projectId, registrationId,
      requestHash: fingerprint({ operation: 'ci.registration.revoke', orgId, projectId, registrationId }) }, requestId);
  }
  async deliveries(principal, orgId, projectId) {
    return this.repository.execute(principalOf(principal), 'deliveries', uuid(orgId), { projectId: uuid(projectId) }, null);
  }
  async delivery(principal, orgId, projectId, recordId) {
    return (await this.repository.execute(principalOf(principal), 'delivery.get', uuid(orgId), { projectId: uuid(projectId), recordId: uuid(recordId) }, null)).delivery;
  }
  /** Stored deliveries for readiness; access is checked by the guarded function for the signed-in account. */
  async evidenceFor(principal, orgId, projectId) {
    return (await this.repository.execute(principalOf(principal), 'evidence', uuid(orgId), { projectId: uuid(projectId) }, null)).deliveries;
  }
  /**
   * Cheap admission for unverified traffic, taken by the HTTP layer BEFORE the body is read. Keyed by the
   * socket address (forwarded headers are never trusted). Separate from the verified budget.
   */
  admit(address) { return this.unverified.acquire(String(address || 'unknown')); }
  /**
   * Machine ingestion. Order matters: unverified admission -> bounded body (HTTP layer) -> header shape ->
   * timestamp window -> registration lookup bound to the URL organization -> constant-time HMAC check ->
   * verified per-registration/global budget -> payload validation -> exact association -> idempotent immutable insert.
   */
  async ingest({ orgId, registrationId, headers, body, address = 'direct', admitted = null }) {
    const releaseUnverified = admitted || this.admit(address);
    let releaseVerified = null;
    try {
      try { orgId = uuid(orgId); registrationId = uuid(registrationId); } catch { throw unauthenticated(); }
      if (!Buffer.isBuffer(body) || body.length < 2 || body.length > CI_LIMITS.payloadBytes) throw new ApiError(413, 'TOO_LARGE', `Deliveries are limited to ${CI_LIMITS.payloadBytes} bytes.`);
      const deliveryId = header(headers, CI_HEADERS.delivery), timestamp = header(headers, CI_HEADERS.timestamp), signature = header(headers, CI_HEADERS.signature);
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(deliveryId) || !/^\d{10}$/.test(timestamp) || !SIGNATURE.test(signature)) throw unauthenticated();
      const seconds = Number(timestamp), now = this.clock();
      if (Math.abs(now / 1000 - seconds) > CI_LIMITS.skewSeconds) throw new ApiError(401, 'SIGNATURE_EXPIRED', 'The delivery timestamp is outside the five-minute window. Re-sign and resend.');
      let lookup;
      try { lookup = await this.repository.execute(null, 'ingest.lookup', orgId, { registrationId }, null); }
      catch (error) { if (error instanceof ApiError && [404, 401].includes(error.status)) throw unauthenticated(); throw error; }
      if (lookup?.registrationId !== registrationId || lookup.orgId !== orgId) throw unauthenticated();
      const secret = deriveSigningSecret(this.config.key, orgId, registrationId, lookup.keyNonce);
      const drift = sha256(secret) !== lookup.keyFingerprint;
      if (!verifySignature(secret, { timestamp, deliveryId, body }, signature) || drift) throw Object.assign(unauthenticated(), { drift });
      // Only now is the request charged to the registration's and the global verified budget.
      releaseVerified = this.limiter.acquire(`${orgId}:${registrationId}`);
      releaseUnverified();
      let text, raw;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(body); raw = JSON.parse(text); } catch { throw new ApiError(400, 'INVALID_DELIVERY', 'Delivery must be valid UTF-8 JSON.'); }
      let delivery;
      try { delivery = parseCiDelivery(raw, now); } catch (error) { throw new ApiError(400, 'INVALID_DELIVERY', error.message); }
      if (!lookup.project || !Number.isSafeInteger(lookup.projectRevision)) throw new ApiError(409, 'PROJECT_UNAVAILABLE', 'The registered project has no workflow state.');
      const association = associateCiDelivery(lookup.project, delivery);
      // The function recomputes size, digest and the run/build columns from `raw` and checks signedAt itself.
      const request = { registrationId, deliveryId, signedAt: new Date(seconds * 1000).toISOString(), payloadSha256: `sha256:${sha256(body)}`,
        signatureVerified: true, projectRevision: lookup.projectRevision, association: association.status, reasons: association.reasons, raw: text };
      let stored;
      // A concurrent identical delivery can abort this SERIALIZABLE transaction (40001/23505 -> CONFLICT). Nothing was
      // written, so retrying lets the advisory-locked check return the documented duplicate or DELIVERY_REPLAY.
      for (let attempt = 0; ; attempt++) {
        try { stored = await this.repository.execute(null, 'ingest', orgId, request, null); break; }
        catch (error) { if (!(error instanceof ApiError && error.code === 'CONFLICT') || attempt >= 3) throw error; await new Promise(r => setTimeout(r, 20 * (attempt + 1))); }
      }
      return { ...stored, associationReasons: association.reasons, source: lookup.source, sourceLabel: this.config.label, independent: false,
        verified: false, readinessEffect: association.status === 'matched' ? 'cited as NOT independently verified CI evidence for the exact build' : 'none until it matches the project' };
    } finally { releaseUnverified(); releaseVerified?.(); }
  }
}

const sqlstate = error => error?.code === 'P2010' ? error.meta?.code : error?.code;
/** Stable, non-leaking mapping from the guarded function's SQLSTATEs. */
export function ciError(error) {
  const code = sqlstate(error);
  if (code === '42501') return new ApiError(404, 'NOT_FOUND', 'Organization, project, registration or delivery is unavailable for this account.');
  if (code === 'NXC01') return new ApiError(404, 'REGISTRATION_UNAVAILABLE', 'Registration unavailable.');
  if (code === '22023' || code === '22P02') return new ApiError(400, 'INVALID_INPUT', 'CI request input is invalid.');
  if (code === 'NXC02') return new ApiError(409, 'DELIVERY_REPLAY', 'This delivery ID was already used with a different payload. Use a new delivery ID.');
  if (code === 'NXC03') return new ApiError(429, 'DELIVERY_CAPACITY', 'This project reached the pilot limit of 1000 stored deliveries.');
  if (code === 'NXC04') return new ApiError(403, 'ROLE_FORBIDDEN', 'Only organization and project owners or admins can manage CI sources.');
  if (code === 'NXC05') return new ApiError(409, 'REGISTRATION_LIMIT', 'This project already has five active CI registrations.');
  if (code === 'NXC06') return new ApiError(409, 'INVALID_TRANSITION', 'That registration is already revoked.');
  if (['P2034', 'P2002'].includes(error?.code) || ['40001', '40P01', '23505'].includes(code))
    return new ApiError(409, 'CONFLICT', 'The record changed or the request ID was reused. Retry the same request.');
  return null;
}

export class PrismaCiRepository {
  constructor(prisma) { this.prisma = prisma; }
  async assertRuntime() {
    const [r] = await this.prisma.$queryRawUnsafe(`SELECT
      NOT r.rolsuper AND NOT r.rolbypassrls AND current_setting('row_security')='on'
      AND pg_has_role(current_user,'navyix_runtime','member') AS safe,
      NOT pg_has_role(current_user,'navyix_ci_executor','member') AS isolated,
      NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.relkind='r' AND pg_has_role(current_user,c.relowner,'member')) AS nonowner,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='navyix_ci' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity) AS tables,
      EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles o ON o.oid=p.proowner
        WHERE n.nspname='navyix_ci' AND p.proname='execute' AND p.prosecdef
        AND o.rolname='navyix_ci_executor' AND NOT o.rolsuper AND NOT o.rolbypassrls AND NOT o.rolcanlogin
        AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp','row_security=on']) AS guarded
      FROM pg_roles r WHERE r.rolname=current_user`);
    if (!r?.safe || !r.isolated || !r.nonowner || r.tables !== 3 || !r.guarded) throw new Error('CI evidence migration or restricted function owner is unavailable.');
  }
  /** principal null = machine ingestion: no user identity is bound to the transaction. */
  async execute(principal, command, orgId, payload, requestId) {
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRawUnsafe(`SELECT set_config('navyix.issuer',$1,true),set_config('navyix.subject',$2,true),set_config('navyix.org_id',$3,true)`,
          principal?.issuer ?? '', principal?.subject ?? '', orgId);
        const [row] = await tx.$queryRawUnsafe('SELECT navyix_ci.execute($1,$2::uuid,$3::jsonb,$4::uuid) AS result', command, orgId, JSON.stringify(payload), requestId);
        if (!row?.result || typeof row.result !== 'object') throw new Error('Invalid CI response.');
        return row.result;
      }, { isolationLevel: 'Serializable', maxWait: 3000, timeout: 10000 });
    } catch (error) {
      const mapped = ciError(error);
      if (mapped) throw mapped;
      throw error;
    }
  }
}
