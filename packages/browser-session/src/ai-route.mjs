import { reject } from './config.mjs';
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const USAGE_QUERY = ['from', 'to', 'provider', 'model', 'projectId', 'user', 'status'];
/**
 * Fixed G5 AI routes only. Identity comes from the HttpOnly session; roles and prompts are never forwarded.
 * Provider credentials, prices and usage are owner/admin operations; the API and database enforce that.
 * The JSON usage list is proxied; the API's CSV route is not (the browser builds its CSV from the JSON rows).
 */
export function aiProxyTarget(url, method) {
  const m = new RegExp(`^/api/browser/api/orgs/(${UUID})/ai/(status|approvals(?:/(${UUID})/revoke)?|projects/(${UUID})/runs(?:/(${UUID})(/decisions)?)?|catalogue|credentials(?:/(${UUID})/(rotate|disable|enable|delete|test|model))?|prices|usage)$`).exec(url.pathname);
  if (!m) return null;
  const [, , tail, approvalId, , runId, decisions, credentialId] = m;
  const allowed = tail === 'status' || tail === 'catalogue' || tail === 'usage' || (runId && !decisions) ? ['GET'] : approvalId || decisions || credentialId ? ['POST'] : ['GET', 'POST'];
  if (!allowed.includes(method)) reject(405, 'METHOD_NOT_ALLOWED', 'Unsupported AI operation.');
  if (method === 'POST' && url.search) reject(400, 'INVALID_QUERY', 'AI request data must not be put in URLs.');
  const keys = [...url.searchParams.keys()];
  if (tail === 'usage') {
    if (new Set(keys).size !== keys.length || keys.some(k => !USAGE_QUERY.includes(k)) || [...url.searchParams.values()].some(v => v.length > 200 || /[\u0000-\u001f]/.test(v)))
      reject(400, 'INVALID_QUERY', 'Invalid AI usage query.');
  } else if (keys.length && (tail !== 'approvals' || method !== 'GET' || keys.length !== 1 || keys[0] !== 'projectId' || !new RegExp(`^${UUID}$`).test(url.searchParams.get('projectId'))))
    reject(400, 'INVALID_QUERY', 'Invalid AI query.');
  return '/v1/' + url.pathname.slice('/api/browser/api/'.length) + url.search;
}
