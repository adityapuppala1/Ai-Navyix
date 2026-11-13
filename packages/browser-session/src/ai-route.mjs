import { reject } from './config.mjs';
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
/** Fixed G5 AI routes only. Identity comes from the HttpOnly session; roles and prompts are never forwarded. */
export function aiProxyTarget(url, method) {
  const m = new RegExp(`^/api/browser/api/orgs/(${UUID})/ai/(status|approvals(?:/(${UUID})/revoke)?|projects/(${UUID})/runs(?:/(${UUID})(/decisions)?)?)$`).exec(url.pathname);
  if (!m) return null;
  const [, , tail, approvalId, , runId, decisions] = m;
  const allowed = tail === 'status' || (runId && !decisions) ? ['GET'] : approvalId || decisions ? ['POST'] : ['GET', 'POST'];
  if (!allowed.includes(method)) reject(405, 'METHOD_NOT_ALLOWED', 'Unsupported AI operation.');
  if (method === 'POST' && url.search) reject(400, 'INVALID_QUERY', 'AI request data must not be put in URLs.');
  const keys = [...url.searchParams.keys()];
  if (keys.length && (tail !== 'approvals' || method !== 'GET' || keys.length !== 1 || keys[0] !== 'projectId' || !new RegExp(`^${UUID}$`).test(url.searchParams.get('projectId'))))
    reject(400, 'INVALID_QUERY', 'Invalid AI query.');
  return '/v1/' + url.pathname.slice('/api/browser/api/'.length) + url.search;
}
