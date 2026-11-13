import { randomUUID } from 'node:crypto';
import { ApiError } from './errors.mjs';
const ID = '[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const LIMIT = 8192;
async function body(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '') || req.headers['content-encoding']) throw new ApiError(415, 'INVALID_MEDIA', 'Use uncompressed JSON.');
  const length = req.headers['content-length'];
  if (length && (!/^\d+$/.test(length) || Number(length) > LIMIT)) throw new ApiError(413, 'TOO_LARGE', 'AI requests are limited to 8 KB.');
  const value = await new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    const done = error => {
      clearTimeout(timer); req.off('data', data); req.off('end', end); req.off('error', fail); req.off('aborted', fail);
      if (error) { req.resume(); reject(error); } else resolve(Buffer.concat(chunks));
    };
    const fail = () => done(new ApiError(400, 'INVALID_BODY', 'Request was interrupted.'));
    const data = chunk => { if ((size += chunk.length) > LIMIT) done(new ApiError(413, 'TOO_LARGE', 'AI requests are limited to 8 KB.')); else chunks.push(chunk); };
    const end = () => done(); const timer = setTimeout(() => done(new ApiError(408, 'BODY_TIMEOUT', 'Upload timed out.')), 5000);
    req.on('data', data); req.on('end', end); req.on('error', fail); req.on('aborted', fail);
  });
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(value)); }
  catch { throw new ApiError(400, 'INVALID_BODY', 'Use valid UTF-8 JSON.'); }
}
/** Route table. Returns null for unrelated paths so other /v1 handlers run unchanged. */
export function aiRoute(pathname) {
  const m = new RegExp(`^/v1/orgs/(${ID})/ai/(?:(status)|(approvals)(?:/(${ID})/(revoke))?|projects/(${ID})/runs(?:/(${ID})(?:/(decisions))?)?)$`, 'i').exec(pathname);
  if (!m) return null;
  const [, orgId, status, approvals, approvalId, , projectId, runId, decisions] = m;
  if (status) return { orgId, kind: 'status', method: 'GET' };
  if (approvals && approvalId) return { orgId, kind: 'approval.revoke', approvalId, method: 'POST' };
  if (approvals) return { orgId, kind: 'approvals', methods: ['GET', 'POST'] };
  if (runId && decisions) return { orgId, kind: 'decision', projectId, runId, method: 'POST' };
  if (runId) return { orgId, kind: 'run', projectId, runId, method: 'GET' };
  return { orgId, kind: 'runs', projectId, methods: ['GET', 'POST'] };
}
export function createAiHandler({ service, authenticate, onError = () => {} }) {
  return async (req, res, next = () => {}) => {
    const url = new URL(req.originalUrl || req.url, 'http://navyix.internal');
    const route = aiRoute(url.pathname);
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
      if (!(route.methods || [route.method]).includes(req.method)) throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Use the supported method for this AI operation.');
      if (req.method === 'GET') {
        const options = {};
        for (const [key, value] of url.searchParams) {
          if (route.kind !== 'approvals' || key !== 'projectId' || Object.hasOwn(options, key)) throw new ApiError(400, 'INVALID_QUERY', 'Unexpected or repeated query parameter.');
          options[key] = value;
        }
        if (route.kind === 'status') return send(200, await service.status(principal, route.orgId));
        if (route.kind === 'approvals') return send(200, await service.approvals(principal, route.orgId, options));
        if (route.kind === 'runs') return send(200, await service.runs(principal, route.orgId, route.projectId));
        return send(200, await service.run(principal, route.orgId, route.projectId, route.runId));
      }
      if (url.search) throw new ApiError(400, 'INVALID_QUERY', 'Do not put AI request data in the URL.');
      const value = await body(req), key = req.headers['idempotency-key'];
      if (route.kind === 'approvals') return send(201, await service.createApproval(principal, route.orgId, value, key));
      if (route.kind === 'approval.revoke') return send(200, await service.revokeApproval(principal, route.orgId, route.approvalId, value, key));
      if (route.kind === 'runs') return send(201, await service.startRun(principal, route.orgId, route.projectId, value, key));
      return send(201, await service.decide(principal, route.orgId, route.projectId, route.runId, value, key));
    } catch (error) {
      req.resume();
      if (error instanceof ApiError) return send(error.status, { error: { code: error.code, message: error.message, requestId } });
      try { onError({ code: 'AI_SERVICE_ERROR', requestId }); } catch { /* no raw error, prompt or draft logging */ }
      return send(503, { error: { code: 'AI_SERVICE_ERROR', message: 'The AI operation could not be confirmed. Retry the same request.', requestId } });
    }
  };
}
