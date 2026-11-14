import test from 'node:test';
import assert from 'node:assert/strict';
import { options, prerequisites, credentials, secretsOf, endpoints, realmDefinition, tlsCommands, databaseUrls,
  apiEnvironment, webEnvironment, membershipSql, verdict, execute, AUDIENCE, SCOPE, CLIENT_ID } from '../lib/connected-lab.mjs';

const RUN = '11111111-2222-4333-8444-555555555555';

test('options: preflight by default, explicit --run, official Keycloak images only', () => {
  assert.deepEqual(options([]), { run: false, report: null, keycloakImage: 'quay.io/keycloak/keycloak:26.4', python: 'python' });
  assert.equal(options(['--run', '--report', 'out.json']).run, true);
  assert.equal(options(['--keycloak-image', 'quay.io/keycloak/keycloak@sha256:' + 'a'.repeat(64)]).keycloakImage.includes('@sha256:'), true);
  for (const bad of [['--keycloak-image', 'evil/keycloak:26.4'], ['--keycloak-image', 'quay.io/keycloak/keycloak:latest'], ['--run', '--run'], ['--report'], ['--python', 'py; rm -rf /'], ['--pull']])
    assert.throws(() => options(bad));
});

test('prerequisites block when builds or dependencies are missing', () => {
  const checks = prerequisites('/repo', { version: '24.0.0', exists: () => false, dependency: () => false });
  assert.ok(checks.some(c => c.name === 'File: apps/web/.next/BUILD_ID' && !c.passed));
  assert.ok(checks.some(c => c.name.startsWith('Installed: apps/web → next') && !c.passed));
  assert.ok(prerequisites('/repo', { version: '24.0.0', exists: () => true, dependency: () => true }).every(c => c.passed));
});

test('credentials are random per run, distinct and all redactable', () => {
  const a = credentials(RUN), b = credentials(RUN);
  assert.notEqual(a.clientSecret, b.clientSecret);
  assert.notEqual(a.users.ownerA.subject, b.users.ownerA.subject);
  assert.match(a.sessionKey, /^[a-f0-9]{64}$/);
  assert.notEqual(a.sessionKey, a.invitationKey);
  const secrets = secretsOf(a);
  assert.equal(new Set(secrets).size, secrets.length);
  assert.equal(secrets.length, 9 + Object.keys(a.users).length);
  // BYOK: the per-run AI key-encryption master key is random, 32 bytes and redacted like every other secret.
  assert.equal(Buffer.from(a.aiKeyEncryptionKey, 'base64url').length, 32); assert.ok(secrets.includes(a.aiKeyEncryptionKey));
  // G5 part 2: the per-run CI master signing key is random, at least 32 bytes and redacted like every other secret.
  assert.match(a.ciSigningKey, /^[A-Za-z0-9_-]{43}$/); assert.notEqual(a.ciSigningKey, b.ciSigningKey); assert.ok(secrets.includes(a.ciSigningKey));
  assert.deepEqual(Object.values(a.users).filter(u => !u.invite).map(u => `${u.org}:${u.role}`).sort(), ['A:CONTRIBUTOR', 'A:OWNER', 'A:REVIEWER', 'A:VIEWER', 'B:OWNER']);
  // G4 invitees start with no organization and no role; only the product invitation flow can add them.
  assert.deepEqual(Object.values(a.users).filter(u => u.invite).map(u => [u.key, u.org, u.role]), [['inviteeA', null, null], ['revokedA', null, null], ['expiredA', null, null]]);
  const sql = membershipSql(a, 'https://issuer.test', RUN);
  for (const key of ['inviteeA', 'revokedA', 'expiredA']) assert.ok(!sql.includes(a.users[key].subject), key);
  assert.throws(() => credentials('not-a-uuid'));
});

test('realm issues what the API validates: PKCE S256, at+jwt, audience, scope, sub; no password grant', () => {
  const c = credentials(RUN), realm = realmDefinition(c, { webOrigin: 'http://127.0.0.1:4100' });
  const client = realm.clients[0];
  assert.equal(client.clientId, CLIENT_ID);
  assert.equal(client.publicClient, false);
  assert.equal(client.directAccessGrantsEnabled, false);
  assert.equal(client.implicitFlowEnabled, false);
  assert.equal(client.attributes['pkce.code.challenge.method'], 'S256');
  assert.equal(client.attributes['access.token.header.type.rfc9068'], 'true');
  assert.deepEqual(client.redirectUris, ['http://127.0.0.1:4100/api/browser/callback']);
  const scope = realm.clientScopes.find(s => s.name === SCOPE);
  assert.equal(scope.protocolMappers[0].config['included.custom.audience'], AUDIENCE);
  assert.ok(realm.clientScopes.find(s => s.name === 'basic').protocolMappers.some(m => m.protocolMapper === 'oidc-sub-mapper'));
  assert.ok(realm.accessTokenLifespan <= 3600);
  assert.equal(realm.registrationAllowed, false);
  assert.deepEqual(realm.users.map(u => u.id).sort(), Object.values(c.users).map(u => u.subject).sort());
  assert.throws(() => realmDefinition(c, { webOrigin: 'http://example.com:80' }));
  assert.throws(() => realmDefinition(c, { webOrigin: 'http://127.0.0.1:1', accessTokenSeconds: 7200 }));
});

test('endpoints are HTTPS loopback; TLS is a one-day per-run CA for 127.0.0.1', () => {
  const e = endpoints(8443);
  assert.equal(e.issuer, 'https://127.0.0.1:8443/realms/navyix-lab');
  assert.ok(Object.values(e).every(u => u.startsWith('https://127.0.0.1:8443/')));
  assert.throws(() => endpoints(0));
  const commands = tlsCommands('/tmp/x', RUN);
  assert.equal(commands.length, 3);
  assert.ok(commands.flat().includes('-days') && commands.every(args => !args.includes('365')));
});

test('environments: flags only in the child env, distinct DB logins, verify-full session login', () => {
  const c = credentials(RUN), idp = endpoints(9000);
  const urls = databaseUrls(c, 5555, '/lab/ca.crt');
  assert.match(urls.browser, /^postgresql:\/\/navyix_browser:.*sslmode=verify-full&sslrootcert=/);
  assert.match(urls.runtime, /^postgresql:\/\/navyix_app:/);
  assert.match(urls.admin, /^postgresql:\/\/postgres:/);
  const base = { PATH: '/bin' };
  const api = apiEnvironment(base, c, { urls, idp, apiPort: 4001, caFile: '/lab/ca.crt' });
  const web = webEnvironment(base, c, { urls, idp, apiPort: 4001, webPort: 4002, caFile: '/lab/ca.crt' });
  assert.equal(api.DATABASE_URL, urls.runtime);
  assert.equal(api.MIGRATION_DATABASE_URL, '');
  assert.equal(api.OIDC_TOKEN_PROFILE, 'jwt-access');
  assert.equal(web.NAVYIX_SESSION_DATABASE_URL, urls.browser);
  assert.notEqual(web.NODE_ENV, 'production');
  assert.equal(web.NAVYIX_PUBLIC_ORIGIN, 'http://127.0.0.1:4002');
  assert.equal(web.NAVYIX_OIDC_CLIENT_AUTH, 'client_secret_basic');
  assert.equal(base.NAVYIX_API_ENABLED, undefined);
  assert.ok(!JSON.stringify(api).includes(c.clientSecret));
  assert.ok(!JSON.stringify(web).includes(urls.runtime) && !JSON.stringify(web).includes(urls.admin));
});

test('membership SQL provisions only org-A non-owner roles by issuer+subject', () => {
  const c = credentials(RUN);
  const sql = membershipSql(c, 'https://127.0.0.1:1/realms/navyix-lab', '99999999-9999-4999-8999-999999999999');
  assert.equal((sql.match(/INSERT INTO "Membership"/g) || []).length, 3);
  assert.ok(sql.includes(c.users.viewerA.subject) && !sql.includes(c.users.ownerB.subject));
  assert.ok(!sql.includes(c.users.viewerA.password));
  assert.throws(() => membershipSql(c, 'x', "x'; DROP TABLE"));
});

test('verdict never turns not-run or failed checks into acceptance', () => {
  const pass = { checks: [{ id: 'a', required: true, status: 'passed' }] };
  assert.equal(verdict(pass, true).status, 'requested-checks-passed');
  assert.equal(verdict(pass, false).status, 'failed');
  assert.equal(verdict({ checks: [{ id: 'a', required: true, status: 'not-run' }] }, true).status, 'incomplete');
  assert.equal(verdict({ checks: [{ id: 'a', required: true, status: 'failed' }] }, true).status, 'failed');
  assert.equal(verdict({ checks: [] }, true).status, 'failed');
  assert.equal(verdict({ ...pass, error: 'crash' }, true).status, 'failed');
});

test('execute: blocked prerequisites create nothing', async () => {
  const calls = [];
  const report = await execute('/repo', options([]), { checks: [{ name: 'x', passed: false }], run: async (...a) => { calls.push(a); return { status: 0 }; } });
  assert.equal(report.status, 'blocked');
  assert.equal(calls.length, 0);
});

test('execute: remote Docker endpoints are refused before any command', async () => {
  const calls = [];
  const report = await execute('/repo', options(['--run']), { checks: [], env: { DOCKER_HOST: 'tcp://10.0.0.1:2375' }, run: async (...a) => { calls.push(a); return { status: 0 }; } });
  assert.equal(report.status, 'blocked');
  assert.equal(calls.length, 0);
});

test('execute: preflight inspects images but never pulls or creates containers', async () => {
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, ...args]);
    if (args[0] === 'context') return { status: 0, stdout: JSON.stringify([{ Name: 'desktop-linux', Endpoints: { docker: { Host: 'npipe:////./pipe/dockerDesktopLinuxEngine' } } }]) };
    if (args[0] === 'info') return { status: 0, stdout: '29.0.0' };
    if (args[0] === 'image') return { status: 0, stdout: JSON.stringify([{ Id: 'sha256:' + 'c'.repeat(64), RepoDigests: [], Config: { Labels: {} } }]) };
    return { status: 0, stdout: 'tool 1.0' };
  };
  const report = await execute('/repo', options([]), { checks: [], env: {}, run });
  assert.equal(report.status, 'prerequisites-passed');
  assert.ok(!calls.some(c => c[0] === 'docker' && ['pull', 'create', 'run', 'start'].includes(c[1])));
});
