import { reject } from './config.mjs';
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
/**
 * Fixed G5 part 2 CI evidence routes for signed-in people. Machine ingestion (/v1/ci/...) is never proxied
 * through the browser session: CI senders call the API directly and authenticate by signature.
 */
export function ciProxyTarget(url, method) {
  const m = new RegExp(`^/api/browser/api/orgs/(${UUID})/projects/(${UUID})/ci/(registrations(?:/(${UUID})/revoke)?|deliveries(?:/(${UUID}))?)$`).exec(url.pathname);
  if (!m) return null;
  const [, , , tail, registrationId, recordId] = m;
  const allowed = registrationId ? ['POST'] : tail === 'registrations' ? ['GET', 'POST'] : ['GET'];
  if (!allowed.includes(method) || (recordId && method !== 'GET')) reject(405, 'METHOD_NOT_ALLOWED', 'Unsupported CI evidence operation.');
  if (url.search) reject(400, 'INVALID_QUERY', 'CI evidence routes take no query parameters.');
  return '/v1/' + url.pathname.slice('/api/browser/api/'.length);
}
