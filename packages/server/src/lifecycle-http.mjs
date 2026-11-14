import { randomUUID } from 'node:crypto';
import { ApiError } from './errors.mjs';
const ID = '[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const LIMIT = 4096;
async function body(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '') || req.headers['content-encoding']) throw new ApiError(415, 'INVALID_MEDIA', 'Use uncompressed JSON.');
  const length = req.headers['content-length'];
  if (length && (!/^\d+$/.test(length) || Number(length) > LIMIT)) throw new ApiError(413, 'TOO_LARGE', 'Lifecycle requests are limited to 4 KB.');
  const value = await new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    const done = error => {
      clearTimeout(timer); req.off('data', data); req.off('end', end); req.off('error', fail); req.off('aborted', fail);
      if (error) { req.resume(); reject(error); } else resolve(Buffer.concat(chunks));
    };
    const fail = () => done(new ApiError(400, 'INVALID_BODY', 'Request was interrupted.'));
    const data = chunk => { if ((size += chunk.length) > LIMIT) done(new ApiError(413, 'TOO_LARGE', 'Lifecycle requests are limited to 4 KB.')); else chunks.push(chunk); };
    const end = () => done(); const timer = setTimeout(() => done(new ApiError(408, 'BODY_TIMEOUT', 'Upload timed out.')), 5000);
    req.on('data', data); req.on('end', end); req.on('error', fail); req.on('aborted', fail);
  });
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(value)); }
  catch { throw new ApiError(400, 'INVALID_BODY', 'Use valid UTF-8 JSON.'); }
}
/** Route table. Returns null for unrelated paths so other /v1 handlers run unchanged. */
export function lifecycleRoute(pathname) {
  const m = new RegExp(`^/v1/orgs/(${ID})/lifecycle/(?:(members)(?:/(${ID})/(suspend|reactivate|remove|restore|transfer-ownership|erasure-requests))?|(usage)|(export)|(deletion-requests)(?:/(${ID})/cancel)?|(erasure-requests)/(${ID})/cancel)$`, 'i').exec(pathname);
  if (!m) return null;
  const [, orgId, members, userId, action, usage, exportPath, deletion, deletionId, erasure, erasureId] = m;
  if (members && !userId) return { orgId, kind: 'members', method: 'GET' };
  if (members && action.toLowerCase() === 'erasure-requests') return { orgId, kind: 'erasure.request', userId, method: 'POST' };
  if (members) return { orgId, kind: 'member', userId, action, method: 'POST' };
  if (erasure) return { orgId, kind: 'erasure.cancel', erasureId, method: 'POST' };
  if (usage) return { orgId, kind: 'usage', method: 'GET' };
  if (exportPath) return { orgId, kind: 'export', method: 'POST' };
  if (deletion && deletionId) return { orgId, kind: 'deletion.cancel', deletionId, method: 'POST' };
  return { orgId, kind: 'deletion.request', method: 'POST' };
}
export function createLifecycleHandler({ service, authenticate, onError = () => {} }) {
  return async (req, res, next = () => {}) => {
    const url = new URL(req.originalUrl || req.url, 'http://navyix.internal');
    const route = lifecycleRoute(url.pathname);
    if (!route) return next();
    const requestId = randomUUID();
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Request-Id', requestId);
    const send = (status, value) => { if (!res.destroyed && !res.writableEnded) { res.statusCode = status; res.end(JSON.stringify(value)); } };
    try {
      for (const name of ['authorization', 'idempotency-key']) {
        if ((req.rawHeaders || []).filter((value, i) => i % 2 === 0 && value.toLowerCase() === name).length > 1) throw new ApiError(400, 'DUPLICATE_HEADER', 'Use one authentication and request identifier header.');
      }
      const principal = await authenticate(req.headers.authorization);
      if (req.method !== route.method) throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Use the supported method for this lifecycle operation.');
      if (route.method === 'GET') {
        const options = {};
        for (const [key, value] of url.searchParams) {
          if (route.kind !== 'members' || !['after', 'limit'].includes(key) || Object.hasOwn(options, key)) throw new ApiError(400, 'INVALID_QUERY', 'Unexpected or repeated query parameter.');
          if (key === 'limit' && !/^(?:[1-9]|[1-4]\d|50)$/.test(value)) throw new ApiError(400, 'INVALID_QUERY', 'Limit must be 1–50.');
          options[key] = key === 'limit' ? Number(value) : value;
        }
        return send(200, route.kind === 'members' ? await service.members(principal, route.orgId, options) : await service.usage(principal, route.orgId));
      }
      if (url.search) throw new ApiError(400, 'INVALID_QUERY', 'Do not put lifecycle data in the URL.');
      const value = await body(req), key = req.headers['idempotency-key'];
      if (route.kind === 'member') return send(200, await service.changeMember(principal, route.orgId, route.userId, route.action.toLowerCase(), value, key));
      if (route.kind === 'export') return send(200, await service.exportOrganization(principal, route.orgId, value, key));
      if (route.kind === 'deletion.cancel') return send(200, await service.cancelDeletion(principal, route.orgId, route.deletionId, value, key));
      if (route.kind === 'erasure.request') return send(201, await service.requestErasure(principal, route.orgId, route.userId, value, key));
      if (route.kind === 'erasure.cancel') return send(200, await service.cancelErasure(principal, route.orgId, route.erasureId, value, key));
      return send(201, await service.requestDeletion(principal, route.orgId, value, key));
    } catch (error) {
      req.resume();
      if (error instanceof ApiError) return send(error.status, { error: { code: error.code, message: error.message, requestId } });
      try { onError({ code: 'LIFECYCLE_SERVICE_ERROR', requestId }); } catch { /* no raw error, member or export logging */ }
      return send(503, { error: { code: 'LIFECYCLE_SERVICE_ERROR', message: 'Lifecycle operation could not be confirmed. Retry the same request.', requestId } });
    }
  };
}
