import { randomUUID } from 'node:crypto';
import { CI_HEADERS, signDelivery } from './ci-evidence.mjs';

/**
 * FAKE LAB SOURCE. A local stand-in for a CI system, used only by tests and the labs. It signs a delivery
 * with a registration's secret exactly as a real sender would, and posts it to a Navyix API origin given
 * by the caller (never a public endpoint). It is not GitHub Actions or any real CI provider, and what it
 * sends is never independent evidence.
 */
export class FakeCiSource {
  constructor({ apiOrigin, fetcher = fetch, clock = Date.now }) {
    const origin = new URL(apiOrigin);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)) throw new Error('The fake CI source only sends to a local API origin.');
    Object.assign(this, { origin: origin.origin, fetcher, clock }); this.label = 'FAKE LAB SOURCE'; this.fake = true;
  }
  /** Builds the exact signed request; `override` lets negative tests tamper with one part. */
  request({ orgId, registrationId, secret, payload, deliveryId = randomUUID(), timestamp = Math.floor(this.clock() / 1000), override = {} }) {
    const body = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload), 'utf8');
    const headers = { 'content-type': 'application/json', [CI_HEADERS.delivery]: deliveryId, [CI_HEADERS.timestamp]: String(timestamp),
      [CI_HEADERS.signature]: signDelivery(secret, { timestamp, deliveryId, body }), ...override.headers };
    return { url: `${this.origin}/v1/ci/orgs/${orgId}/registrations/${registrationId}/deliveries`, headers, body: override.body ?? body, deliveryId };
  }
  async deliver(options) {
    const r = this.request(options);
    const response = await this.fetcher(r.url, { method: 'POST', headers: r.headers, body: r.body, redirect: 'error' });
    let value = null;
    try { value = await response.json(); } catch { /* status is enough for negative cases */ }
    return { status: response.status, value, deliveryId: r.deliveryId };
  }
}
