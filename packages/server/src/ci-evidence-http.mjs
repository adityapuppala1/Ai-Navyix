import { randomUUID } from 'node:crypto';
import { ApiError } from './errors.mjs';
import { CI_LIMITS } from './ci-evidence.mjs';
const ID = '[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';

/** Raw bytes are kept: the signature covers the exact body. Oversized bodies are cut off while streaming. */
async function rawBody(req, limit, json = true) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '') || req.headers['content-encoding']) throw new ApiError(415, 'INVALID_MEDIA', 'Use uncompressed JSON.');
  const length = req.headers['content-length'];
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) throw new ApiError(413, 'TOO_LARGE', `Requests are limited to ${limit} bytes.`);
  const value = await new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    const done = error => {
      clearTimeout(timer); req.off('data', data); req.off('end', end); req.off('error', fail); req.off('aborted', fail);
      if (error) { req.resume(); reject(error); } else resolve(Buffer.concat(chunks));
    };
    const fail = () => done(new ApiError(400, 'INVALID_BODY', 'Request was interrupted.'));
    const data = chunk => { if ((size += chunk.length) > limit) done(new ApiError(413, 'TOO_LARGE', `Requests are limited to ${limit} bytes.`)); else chunks.push(chunk); };
    const end = () => done(); const timer = setTimeout(() => done(new ApiError(408, 'BODY_TIMEOUT', 'Upload timed out.')), 3000); // short: 256 KiB at most, and a slow body holds an unverified slot
    req.on('data', data); req.on('end', end); req.on('error', fail); req.on('aborted', fail);
  });
  if (!json) return value;
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(value)); }
  catch { throw new ApiError(400, 'INVALID_BODY', 'Use valid UTF-8 JSON.'); }
}
/** Route table. Returns null for unrelated paths so other /v1 handlers run unchanged. */
export function ciRoute(pathname) {
  const ingest = new RegExp(`^/v1/ci/orgs/(${ID})/registrations/(${ID})/deliveries$`).exec(pathname);
  if (ingest) return { kind: 'ingest', orgId: ingest[1], registrationId: ingest[2], method: 'POST' };
  if (pathname.startsWith('/v1/ci/')) return { kind: 'unknown' };
  const m = new RegExp(`^/v1/orgs/(${ID})/projects/(${ID})/ci/(?:(registrations)(?:/(${ID})/(revoke))?|(deliveries)(?:/(${ID}))?)$`).exec(pathname);
  if (!m) return /^\/v1\/orgs\/[^/]+\/projects\/[^/]+\/ci(?:\/|$)/.test(pathname) ? { kind: 'unknown' } : null;
  const [, orgId, projectId, registrations, registrationId, , deliveries, recordId] = m;
  if (registrations && registrationId) return { kind: 'revoke', orgId, projectId, registrationId, method: 'POST' };
  if (registrations) return { kind: 'registrations', orgId, projectId, methods: ['GET', 'POST'] };
  if (deliveries && recordId) return { kind: 'delivery', orgId, projectId, recordId, method: 'GET' };
  return { kind: 'deliveries', orgId, projectId, method: 'GET' };
}
export function createCiEvidenceHandler({ service, authenticate, onError = () => {} }) {
  return async (req, res, next = () => {}) => {
    const url = new URL(req.originalUrl || req.url, 'http://navyix.internal');
    const route = ciRoute(url.pathname);
    if (!route) return next();
    const requestId = randomUUID();
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Request-Id', requestId);
    const send = (status, value) => { if (!res.destroyed && !res.writableEnded) { res.statusCode = status; res.end(JSON.stringify(value)); } };
    try {
      if (route.kind === 'unknown') throw new ApiError(404, 'NOT_FOUND', 'Unknown CI evidence route.');
      const names = (req.rawHeaders || []).filter((_, i) => i % 2 === 0).map(v => v.toLowerCase());
      if (route.kind === 'ingest') {
        if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Deliveries use POST.'); }
        // Machine requests authenticate with the per-registration signature only. A bearer token is refused so a
        // user session can never be confused with a CI sender.
        if (names.includes('authorization') || names.includes('cookie')) throw new ApiError(400, 'UNEXPECTED_CREDENTIALS', 'Deliveries are authenticated by signature only.');
        if (url.search) throw new ApiError(400, 'INVALID_QUERY', 'Deliveries take no query parameters.');
        for (const name of ['x-navyix-delivery', 'x-navyix-timestamp', 'x-navyix-signature', 'content-type', 'content-length'])
          if (names.filter(n => n === name).length > 1) throw new ApiError(400, 'DUPLICATE_HEADER', 'Send each header once.');
        // Cheap bounded slot BEFORE buffering up to 256 KiB: keyed by the socket address only (no forwarded headers
        // are trusted), separate from the verified per-registration/global budget charged after the signature check.
        const admitted = service.admit(req.socket?.remoteAddress);
        let result;
        try {
          const body = await rawBody(req, CI_LIMITS.payloadBytes, false);
          result = await service.ingest({ orgId: route.orgId, registrationId: route.registrationId, headers: req.headers, body, admitted });
        } finally { admitted(); }
        return send(result.duplicate ? 200 : 202, result);
      }
      for (const name of ['authorization', 'idempotency-key'])
        if (names.filter(n => n === name).length > 1) throw new ApiError(400, 'DUPLICATE_HEADER', 'Use one authentication and request identifier header.');
      const principal = await authenticate(req.headers.authorization);
      if (!(route.methods || [route.method]).includes(req.method)) throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Use the supported method for this CI operation.');
      if (url.search) throw new ApiError(400, 'INVALID_QUERY', 'Unexpected query parameter.');
      if (req.method === 'GET') {
        if (route.kind === 'registrations') return send(200, await service.registrations(principal, route.orgId, route.projectId));
        if (route.kind === 'deliveries') return send(200, await service.deliveries(principal, route.orgId, route.projectId));
        return send(200, await service.delivery(principal, route.orgId, route.projectId, route.recordId));
      }
      const value = await rawBody(req, 4096), key = req.headers['idempotency-key'];
      if (route.kind === 'registrations') return send(201, await service.createRegistration(principal, route.orgId, route.projectId, value, key));
      return send(200, await service.revokeRegistration(principal, route.orgId, route.projectId, route.registrationId, value, key));
    } catch (error) {
      req.resume();
      if (error instanceof ApiError) {
        if (error.drift) { try { onError({ code: 'CI_KEY_DRIFT', requestId }); } catch { /* never log keys or payloads */ } }
        if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
        return send(error.status, { error: { code: error.code, message: error.message, requestId } });
      }
      try { onError({ code: 'CI_SERVICE_ERROR', requestId }); } catch { /* no raw error, payload or secret logging */ }
      return send(503, { error: { code: 'CI_SERVICE_ERROR', message: 'The CI evidence operation could not be confirmed. Retry the same request.', requestId } });
    }
  };
}
