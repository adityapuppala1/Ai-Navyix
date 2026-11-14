import { reject } from './config.mjs';
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
/** Fixed G4 lifecycle routes only. Identity still comes from the HttpOnly session; roles are never forwarded. */
export function lifecycleProxyTarget(url, method) {
  const m = new RegExp(`^/api/browser/api/orgs/(${UUID})/lifecycle/(?:members(?:/(${UUID})/(suspend|reactivate|remove|restore|transfer-ownership|erasure-requests))?|usage|export|deletion-requests(?:/(${UUID})/cancel)?|erasure-requests/(${UUID})/cancel)$`).exec(url.pathname);
  if (!m) return null;
  const tail = url.pathname.split('/lifecycle/')[1];
  const read = tail === 'members' || tail === 'usage';
  if (method !== (read ? 'GET' : 'POST')) reject(405, 'METHOD_NOT_ALLOWED', 'Unsupported lifecycle operation.');
  if (!read && url.search) reject(400, 'INVALID_QUERY', 'Lifecycle data must not be put in URLs.');
  const seen = new Set();
  for (const [key, value] of url.searchParams) {
    if (tail !== 'members' || seen.has(key) || !['after', 'limit'].includes(key) ||
        (key === 'after' && !new RegExp(`^${UUID}$`).test(value)) ||
        (key === 'limit' && !/^(?:[1-9]|[1-4]\d|50)$/.test(value))) reject(400, 'INVALID_QUERY', 'Invalid lifecycle query.');
    seen.add(key);
  }
  return '/v1/' + url.pathname.slice('/api/browser/api/'.length) + url.search;
}
