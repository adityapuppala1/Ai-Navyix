/** G3 connected lab: disposable local Keycloak + PostgreSQL, real Nest API and real Next build.
 * Loopback only, explicit --run, per-run random secrets held in memory, self-cleaning. No cloud,
 * CI, customer data or product authentication bypass. See docs/CONNECTED_LAB.md.
 */
import { randomBytes, randomUUID, X509Certificate, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';
import { join, resolve } from 'node:path';
import { runProcess, redact, sanitize, localEndpoint, isolatedEnvironment, databasePort } from './integration-lab.mjs';

export const LABEL = 'io.navyix.connected-lab.run';
export const POSTGRES_IMAGE = 'postgres:17-alpine';
export const KEYCLOAK_IMAGE = 'quay.io/keycloak/keycloak:26.4';
export const REALM = 'navyix-lab';
export const CLIENT_ID = 'navyix-web-lab';
export const AUDIENCE = 'navyix-api';
export const SCOPE = 'navyix/workflow';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const HEX_ID = /^[a-f0-9]{64}$/;
const USAGE = 'Usage: node scripts/connected-lab.mjs [--run] [--report PATH] [--keycloak-image quay.io/keycloak/keycloak:MAJOR.MINOR[.PATCH]|quay.io/keycloak/keycloak@sha256:DIGEST] [--python PATH]';
const fail = message => { throw new Error(message); };

/** Test users: org A covers every non-admin role; org B is the foreign tenant; invitees start with no organization. */
export const USERS = Object.freeze([
  { key: 'ownerA', org: 'A', role: 'OWNER', first: 'Avery', last: 'Owner' },
  { key: 'contributorA', org: 'A', role: 'CONTRIBUTOR', first: 'Casey', last: 'Contributor' },
  { key: 'reviewerA', org: 'A', role: 'REVIEWER', first: 'Riley', last: 'Reviewer' },
  { key: 'viewerA', org: 'A', role: 'VIEWER', first: 'Val', last: 'Viewer' },
  { key: 'ownerB', org: 'B', role: 'OWNER', first: 'Blake', last: 'Foreign' },
  // G4: verified identities with NO membership row. They join only through an owner's invitation.
  { key: 'inviteeA', org: null, role: null, invite: true, first: 'Indy', last: 'Invitee' },
  { key: 'revokedA', org: null, role: null, invite: true, first: 'Rory', last: 'Revoked' },
  { key: 'expiredA', org: null, role: null, invite: true, first: 'Eden', last: 'Expired' }
]);

export function options(args) {
  const result = { run: false, report: null, keycloakImage: KEYCLOAK_IMAGE, python: 'python' };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (seen.has(key)) fail(`Repeated option: ${key}`);
    seen.add(key);
    const value = args[i + 1];
    if (key === '--run') result.run = true;
    else if (key === '--report' && value && !value.startsWith('--')) { result.report = value; i++; }
    else if (key === '--keycloak-image' && value && !value.startsWith('--')) { result.keycloakImage = value; i++; }
    else if (key === '--python' && value && !value.startsWith('--')) { result.python = value; i++; }
    else fail(USAGE);
  }
  // Only the official Keycloak repository, by version tag or reviewed digest. No arbitrary images.
  if (!/^quay\.io\/keycloak\/keycloak:\d{2}\.\d+(?:\.\d+)?$/.test(result.keycloakImage) &&
      !/^quay\.io\/keycloak\/keycloak@sha256:[a-f0-9]{64}$/.test(result.keycloakImage)) fail('Use an official quay.io/keycloak/keycloak version tag or @sha256 digest.');
  if (/[\s"'`$;&|<>]/.test(result.python)) fail('Invalid --python path.');
  return result;
}

const REQUIRED = [
  'apps/api/dist/main.js', 'apps/web/.next/BUILD_ID', 'apps/web/public/workbench/connected.mjs', 'apps/web/public/workbench/members.mjs', 'apps/web/public/workbench/assistant.mjs',
  'apps/web/public/workbench/ai-providers.mjs', 'apps/web/public/workbench/ai-usage.mjs', 'apps/web/public/workbench/provider-logos.mjs',
  'apps/api/prisma/schema.prisma', 'apps/api/prisma/roles.sql', 'apps/api/prisma/browser-roles.sql',
  'apps/api/scripts/bootstrap-organization.mjs', 'tests/connected_lab_browser.py', 'tests/browser_path.py'
];
const DEPENDENCIES = [['apps/api', 'prisma'], ['apps/api', '@prisma/client'], ['apps/api', 'jose'], ['apps/web', 'next'], ['apps/web', 'pg']];
export function prerequisites(root, { version = process.versions.node, exists = existsSync, dependency } = {}) {
  const checks = [{ name: 'Node.js >= 22', passed: Number(version.split('.')[0]) >= 22 }];
  for (const file of REQUIRED) checks.push({ name: `File: ${file}`, passed: exists(resolve(root, file)) });
  for (const [directory, name] of DEPENDENCIES) {
    let passed = false;
    try {
      if (dependency) passed = Boolean(dependency(directory, name));
      else {
        const req = createRequire(resolve(root, directory, 'package.json'));
        try { passed = Boolean(req.resolve(name)); } catch { passed = Boolean(req.resolve(`${name}/package.json`)); }
      }
    } catch { /* blocked, never skipped */ }
    checks.push({ name: `Installed: ${directory} → ${name}`, passed });
  }
  return checks;
}

const hex = bytes => randomBytes(bytes).toString('hex');
/** All secrets are random per run and exist only in memory (and in short-lived 0600 files inside the containers). */
export function credentials(runId = randomUUID()) {
  if (!UUID.test(runId)) fail('Invalid lab run identifier.');
  const short = runId.slice(0, 8);
  const users = Object.fromEntries(USERS.map(u => [u.key, { ...u, subject: randomUUID(),
    username: `${u.key.toLowerCase()}-${short}`, email: `${u.key.toLowerCase()}.${short}@navyix-lab.test`,
    password: `Lab-${hex(18)}` }]));
  return { runId, database: 'navyix_connected_lab', dbName: `navyix-connected-db-${runId}`, idpName: `navyix-connected-idp-${runId}`,
    adminPassword: hex(32), runtimePassword: hex(32), browserPassword: hex(32), sessionKey: hex(32), invitationKey: hex(32),
    clientSecret: hex(32), ciSigningKey: randomBytes(32).toString('base64url'), aiKeyEncryptionKey: randomBytes(32).toString('base64url'),
    // Bearer token the journey's MOCK provider requires; redacted from every report like the other secrets.
    aiMockToken: `lab-${hex(24)}`, users };
}
export function secretsOf(c) {
  return [c.adminPassword, c.runtimePassword, c.browserPassword, c.sessionKey, c.invitationKey, c.clientSecret, c.ciSigningKey, c.aiKeyEncryptionKey, c.aiMockToken,
    ...Object.values(c.users).map(u => u.password)];
}

export function endpoints(idpPort) {
  if (!Number.isInteger(idpPort) || idpPort < 1 || idpPort > 65535) fail('Invalid identity-provider port.');
  const issuer = `https://127.0.0.1:${idpPort}/realms/${REALM}`, oidc = `${issuer}/protocol/openid-connect`;
  return { issuer, jwks: `${oidc}/certs`, authorize: `${oidc}/auth`, token: `${oidc}/token`, userinfo: `${oidc}/userinfo`,
    discovery: `${issuer}/.well-known/openid-configuration` };
}

/** Keycloak realm import. Users map to app memberships only by the verified (issuer, sub) pair. */
export function realmDefinition(c, { webOrigin, accessTokenSeconds = 1800 }) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(webOrigin)) fail('The lab web origin must be loopback.');
  if (!Number.isInteger(accessTokenSeconds) || accessTokenSeconds < 60 || accessTokenSeconds > 3600) fail('Access token lifetime must be 60..3600 seconds.');
  const mapper = (name, protocolMapper, config) => ({ name, protocol: 'openid-connect', protocolMapper, consentRequired: false, config });
  const claim = (attr, name, type = 'String') => ({ 'user.attribute': attr, 'claim.name': name, 'jsonType.label': type,
    'id.token.claim': 'true', 'access.token.claim': 'false', 'userinfo.token.claim': 'true', 'introspection.token.claim': 'true' });
  return {
    realm: REALM, enabled: true, sslRequired: 'all', registrationAllowed: false, resetPasswordAllowed: false,
    rememberMe: false, loginWithEmailAllowed: false, duplicateEmailsAllowed: false, editUsernameAllowed: false,
    bruteForceProtected: true, accessTokenLifespan: accessTokenSeconds, ssoSessionIdleTimeout: 1800, ssoSessionMaxLifespan: 3600,
    defaultSignatureAlgorithm: 'RS256', requiredActions: [],
    clientScopes: [
      { name: 'basic', protocol: 'openid-connect', attributes: { 'include.in.token.scope': 'false', 'display.on.consent.screen': 'false' },
        protocolMappers: [mapper('sub', 'oidc-sub-mapper', { 'access.token.claim': 'true', 'introspection.token.claim': 'true' })] },
      { name: SCOPE, protocol: 'openid-connect', attributes: { 'include.in.token.scope': 'true', 'display.on.consent.screen': 'false' },
        protocolMappers: [mapper('navyix-api-audience', 'oidc-audience-mapper', { 'included.custom.audience': AUDIENCE,
          'access.token.claim': 'true', 'id.token.claim': 'false', 'introspection.token.claim': 'true' })] },
      { name: 'email', protocol: 'openid-connect', attributes: { 'include.in.token.scope': 'true', 'display.on.consent.screen': 'false' },
        protocolMappers: [mapper('email', 'oidc-usermodel-property-mapper', claim('email', 'email')),
          mapper('email verified', 'oidc-usermodel-property-mapper', claim('emailVerified', 'email_verified', 'boolean'))] }
    ],
    defaultDefaultClientScopes: ['basic'], defaultOptionalClientScopes: [SCOPE, 'email'],
    clients: [{
      clientId: CLIENT_ID, name: 'Navyix connected lab (disposable)', enabled: true, protocol: 'openid-connect',
      publicClient: false, clientAuthenticatorType: 'client-secret', secret: c.clientSecret,
      standardFlowEnabled: true, implicitFlowEnabled: false, directAccessGrantsEnabled: false, serviceAccountsEnabled: false,
      frontchannelLogout: false, consentRequired: false, fullScopeAllowed: false,
      redirectUris: [`${webOrigin}/api/browser/callback`], webOrigins: [], rootUrl: webOrigin,
      attributes: { 'pkce.code.challenge.method': 'S256', 'access.token.header.type.rfc9068': 'true',
        'post.logout.redirect.uris': webOrigin, 'require.pushed.authorization.requests': 'false' },
      defaultClientScopes: ['basic'], optionalClientScopes: [SCOPE, 'email']
    }],
    users: Object.values(c.users).map(u => ({ id: u.subject, username: u.username, email: u.email, emailVerified: true,
      firstName: u.first, lastName: u.last, enabled: true, requiredActions: [],
      credentials: [{ type: 'password', value: u.password, temporary: false }] }))
  };
}

/** openssl argument lists for a one-day per-run CA and a 127.0.0.1 server certificate. */
export function tlsCommands(dir, runId) {
  const p = name => join(dir, name);
  return [
    ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', p('ca.key'), '-out', p('ca.crt'),
      '-days', '1', '-subj', `/CN=Navyix disposable connected lab CA ${runId.slice(0, 8)}`,
      '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0', '-addext', 'keyUsage=critical,keyCertSign,cRLSign'],
    ['req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', p('tls.key'), '-out', p('tls.csr'), '-subj', '/CN=127.0.0.1'],
    ['x509', '-req', '-in', p('tls.csr'), '-CA', p('ca.crt'), '-CAkey', p('ca.key'), '-CAcreateserial', '-out', p('tls.crt'), '-days', '1', '-extfile', p('ext.cnf')]
  ];
}
export const TLS_EXTENSIONS = 'subjectAltName=IP:127.0.0.1,DNS:localhost\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n';
/** Chromium pin for exactly this run's leaf key (no global certificate-error bypass). */
export function spkiPin(certificatePem) {
  const der = new X509Certificate(certificatePem).publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('base64');
}

export function databaseUrls(c, port, caFile) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('Invalid local database port.');
  const url = (user, password, tls) => `postgresql://${user}:${password}@127.0.0.1:${port}/${c.database}?` +
    (tls ? `sslmode=verify-full&sslrootcert=${encodeURIComponent(caFile)}` : 'sslmode=disable');
  return { admin: url('postgres', c.adminPassword, false), runtime: url('navyix_app', c.runtimePassword, false),
    // The production Next build requires verify-full for the session login; the lab's CA makes that real.
    browser: url('navyix_browser', c.browserPassword, true) };
}

const FLAGS = { NAVYIX_API_ENABLED: 'true', NAVYIX_TEAM_ENABLED: 'true', NAVYIX_JOURNAL_ENABLED: 'true',
  NAVYIX_DIRECTORY_ENABLED: 'true', NAVYIX_INVITATIONS_ENABLED: 'true', NAVYIX_LIFECYCLE_ENABLED: 'true', NAVYIX_GITHUB_ENABLED: 'false',
  // G5: the deterministic fake adapter only (refused in production); no provider key exists in the lab.
  NAVYIX_AI_ENABLED: 'true', NAVYIX_AI_PROVIDER: 'fake-lab',
  // G5 part 2: signed CI evidence from the labelled local fake source only (refused in production).
  NAVYIX_CI_EVIDENCE_ENABLED: 'true', NAVYIX_CI_SOURCE: 'fake-lab' };
export function apiEnvironment(base, c, { urls, idp, apiPort, caFile, aiMockPort }) {
  return { ...base, ...FLAGS, NODE_ENV: 'test', DATABASE_URL: urls.runtime, MIGRATION_DATABASE_URL: '',
    OIDC_ISSUER: idp.issuer, OIDC_JWKS_URL: idp.jwks, OIDC_TOKEN_PROFILE: 'jwt-access', OIDC_AUDIENCE: AUDIENCE,
    OIDC_CLIENT_ID: CLIENT_ID, OIDC_REQUIRED_SCOPE: SCOPE, NAVYIX_INVITATION_USERINFO_URL: idp.userinfo,
    NAVYIX_INVITATION_KEY: c.invitationKey, NAVYIX_CI_SIGNING_KEY: c.ciSigningKey,
    // BYOK: per-run master key; the only allowed local runtime is the journey's MOCK provider on loopback.
    NAVYIX_AI_KEY_ENCRYPTION_KEY: c.aiKeyEncryptionKey, ...(aiMockPort ? { NAVYIX_AI_LOCAL_ENDPOINTS: `http://127.0.0.1:${aiMockPort}` } : {}),
    API_PORT: String(apiPort), API_HOST: '127.0.0.1', NODE_EXTRA_CA_CERTS: caFile };
}
export function webEnvironment(base, c, { urls, idp, apiPort, webPort, caFile }) {
  return { ...base, ...FLAGS, NAVYIX_BROWSER_ENABLED: 'true', NODE_ENV: 'test', NAVYIX_ALLOW_HTTP_LOOPBACK: 'true',
    NAVYIX_PUBLIC_ORIGIN: `http://127.0.0.1:${webPort}`, NAVYIX_API_ORIGIN: `http://127.0.0.1:${apiPort}`,
    NAVYIX_SESSION_DATABASE_URL: urls.browser, NAVYIX_SESSION_KEY: c.sessionKey,
    OIDC_ISSUER: idp.issuer, OIDC_JWKS_URL: idp.jwks, OIDC_CLIENT_ID: CLIENT_ID, OIDC_TOKEN_PROFILE: 'jwt-access',
    OIDC_AUDIENCE: AUDIENCE, OIDC_REQUIRED_SCOPE: SCOPE, NAVYIX_OIDC_AUTHORIZATION_URL: idp.authorize,
    NAVYIX_OIDC_TOKEN_URL: idp.token, NAVYIX_OIDC_CLIENT_AUTH: 'client_secret_basic', NAVYIX_OIDC_CLIENT_SECRET: c.clientSecret,
    NODE_EXTRA_CA_CERTS: caFile, PORT: String(webPort), HOSTNAME: '127.0.0.1' };
}

const sqlText = value => `'${String(value).replace(/'/g, "''")}'`;
/** Additional org-A members, provisioned administratively (the documented path); never at runtime. */
export function membershipSql(c, issuer, orgA) {
  if (!UUID.test(orgA)) fail('Invalid organization identifier.');
  const lines = ['BEGIN;'];
  // Invitees are never provisioned here: G4 requires that they onboard through the product invitation flow.
  for (const u of Object.values(c.users).filter(u => u.org === 'A' && u.role !== 'OWNER' && !u.invite)) {
    const userId = randomUUID();
    lines.push(`INSERT INTO "User"(id,"oidcIssuer","oidcSubject",email) VALUES (${sqlText(userId)},${sqlText(issuer)},${sqlText(u.subject)},${sqlText(u.email)});`,
      `INSERT INTO "Membership"(id,"orgId","userId",role) VALUES (${sqlText(randomUUID())},${sqlText(orgA)},${sqlText(userId)},${sqlText(u.role)});`,
      `INSERT INTO "AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata) VALUES (${sqlText(randomUUID())},${sqlText(orgA)},${sqlText(userId)},'organization.member.provisioned','Membership',${sqlText(userId)},'{"administrativeOperation":true,"lab":"connected"}'::jsonb);`);
  }
  lines.push('COMMIT;');
  return lines.join('\n') + '\n';
}

export function freePort() {
  return new Promise((done, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => done(port)); });
  });
}
/** Fetch over loopback, trusting only the per-run CA for HTTPS. */
export function probe(url, { ca, timeout = 5000 } = {}) {
  return new Promise(done => {
    const u = new URL(url);
    if (u.hostname !== '127.0.0.1') { done({ status: 0, body: '' }); return; }
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, { method: 'GET', timeout, ...(u.protocol === 'https:' ? { ca } : {}) }, res => {
      let body = ''; res.setEncoding('utf8');
      res.on('data', d => { if (body.length < 200_000) body += d; });
      res.on('end', () => done({ status: res.statusCode, body }));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => done({ status: 0, body: '' }));
    req.end();
  });
}
/** Long-running child with bounded, never-streamed output (it can contain secrets). */
export function startService(command, args, { cwd, env }) {
  let output = '';
  const child = spawn(command, args, { cwd, env, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const capture = data => { output = (output + data.toString()).slice(-200_000); };
  child.stdout.on('data', capture); child.stderr.on('data', capture);
  let exited = null; child.once('exit', code => { exited = code ?? -1; });
  child.once('error', () => { exited = -1; });
  return {
    get exited() { return exited; }, output: () => output,
    stop: () => new Promise(done => {
      if (exited !== null || !child.pid) { done(); return; }
      child.once('exit', () => done());
      try {
        if (process.platform === 'win32') spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        else process.kill(-child.pid, 'SIGKILL');
      } catch { child.kill('SIGKILL'); }
      setTimeout(done, 10_000);
    })
  };
}

/** Status of the whole run. Accepted only when every required check executed and passed and cleanup succeeded. */
export function verdict(journey, cleanupOk) {
  const checks = Array.isArray(journey?.checks) ? journey.checks : [];
  const counts = { passed: 0, failed: 0, notRun: 0 };
  for (const check of checks) {
    if (check.status === 'passed') counts.passed++; else if (check.status === 'failed') counts.failed++; else counts.notRun++;
  }
  const requiredMissing = checks.filter(check => check.required && check.status !== 'passed').map(check => check.id);
  const status = !cleanupOk || counts.failed || !checks.length || journey?.error ? 'failed' : requiredMissing.length ? 'incomplete' : 'requested-checks-passed';
  return { status, counts, requiredMissing };
}

export async function execute(root, settings, dependencies = {}) {
  const { run = runProcess, signal, env = process.env, progress = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)),
    makeCredentials = credentials, pickPort = freePort, service = startService, fetchUrl = probe } = dependencies;
  const checks = dependencies.checks ?? prerequisites(root);
  const report = { schemaVersion: 1, gate: 'G3+G4+G5.1+G5.2', scope: 'disposable Keycloak + PostgreSQL, real Nest API and Next production build, Chromium',
    startedAt: new Date().toISOString(), status: 'blocked', checks, steps: [], cleanup: { status: 'not-created' },
    notProven: ['Production identity provider (e.g. Cognito) and its claim profile', 'Firefox/WebKit and mobile browsers', 'HTTPS public origin with __Host- cookies behind a real proxy',
      'Load, availability, backup/recovery', 'Container images of the app', 'Real GitHub evidence collection (disabled in the lab)',
      'Expired invitation is simulated by shifting its stored timestamps with administrative SQL (no wall-clock wait)',
      'Organization deletion processing (operator script) is exercised by the strict integration lab, not this browser journey',
      'Member erasure runs the operator script with --allow-early (the 72-hour cooling-off is not waited out) as the disposable postgres superuser',
      'G5 AI drafts use the deterministic fake adapter: no real provider call, model quality or provider retention/region behaviour is exercised',
      'G5.2 CI evidence uses the labelled FAKE LAB SOURCE posting to the loopback API: no real CI provider, GitHub webhook, internet delivery or multi-instance rate limiting is exercised'] };
  let c, safeEnv, secrets = [], workDir, completed = false;
  const containers = [];
  const services = [];
  const finish = () => { report.finishedAt = new Date().toISOString(); return sanitize(report, secrets); };
  const step = async (name, command, args, configuration = {}, { optional = false, cleanup = false } = {}) => {
    if (!cleanup && signal?.aborted) fail('Interrupted.');
    progress(name);
    let result;
    try { result = await run(command, args, { cwd: root, env: safeEnv, timeout: 120_000, signal: cleanup ? undefined : signal, ...configuration }); }
    catch (error) { result = { status: null, error: error.message, stdout: '', stderr: '' }; }
    const passed = result.status === 0 && !result.error;
    report.steps.push({ name, status: passed ? 'passed' : optional ? 'pending' : 'failed', exitCode: result.status ?? null,
      ...(passed ? {} : { diagnostic: redact(result.error || result.stderr || result.stdout || 'Command failed', secrets).slice(-3000) }) });
    if (!passed && !optional) fail(`${name} failed.`);
    return result;
  };
  const inspectImage = async (label, image) => {
    const inspected = await step(`${label} image available locally (never pulled by the lab)`, 'docker', ['image', 'inspect', image]);
    const data = JSON.parse(inspected.stdout);
    if (!Array.isArray(data) || data.length !== 1 || !/^sha256:[a-f0-9]{64}$/.test(data[0]?.Id)) fail(`Could not identify the local ${label} image.`);
    return { requested: image, id: data[0].Id, repoDigests: data[0].RepoDigests || [], created: data[0].Created,
      version: data[0].Config?.Labels?.version || data[0].Config?.Labels?.['org.opencontainers.image.version'] || null };
  };
  const createContainer = async (name, args, configuration) => {
    const created = await step(`Create ${name}`, 'docker', args, configuration);
    const id = created.stdout.trim();
    if (!HEX_ID.test(id)) fail('Invalid container ID; no unverified container will be removed.');
    containers.push(id); report.cleanup = { status: 'required' };
    return id;
  };
  try {
    if (checks.some(check => !check.passed)) return finish();
    if (env.DOCKER_HOST && !localEndpoint(env.DOCKER_HOST)) { checks.push({ name: 'Local Docker endpoint (remote DOCKER_HOST refused)', passed: false }); return finish(); }
    if (env.DOCKER_HOST) { checks.push({ name: 'Use a named local Docker context instead of DOCKER_HOST override', passed: false }); return finish(); }
    if (env.DOCKER_TLS_VERIFY || env.DOCKER_CERT_PATH) { checks.push({ name: 'No remote Docker TLS overrides', passed: false }); return finish(); }
    safeEnv = isolatedEnvironment(env);
    const context = JSON.parse((await step('Inspect local Docker context', 'docker', ['context', 'inspect'])).stdout);
    if (!Array.isArray(context) || context.length !== 1 || !localEndpoint(context[0]?.Endpoints?.docker?.Host)) fail('Docker context is not a local Unix socket or Windows named pipe.');
    report.dockerContext = String(context[0].Name || 'local');
    const engine = (await step('Docker daemon available', 'docker', ['info', '--format', '{{.ServerVersion}}'])).stdout.trim();
    if (!/^\d+\.\d+\.\d+/.test(engine) || Number(engine.split('.')[0]) < 28) fail('Docker Engine 28+ is required for the loopback publishing security fix.');
    report.dockerEngine = engine;
    report.images = { postgres: await inspectImage('PostgreSQL', POSTGRES_IMAGE), keycloak: await inspectImage('Keycloak', settings.keycloakImage) };
    report.tools = {
      openssl: (await step('OpenSSL available for the per-run CA', 'openssl', ['version'])).stdout.trim(),
      python: (await step('Python Playwright available', settings.python, ['-c', 'import playwright, sys; from importlib.metadata import version; print(sys.version.split()[0], version("playwright"))'])).stdout.trim(),
      node: process.versions.node
    };
    if (!settings.run) { report.status = 'prerequisites-passed'; return finish(); }

    c = makeCredentials(); secrets = secretsOf(c);
    report.runId = c.runId;
    workDir = resolve(root, '.navyix', 'connected-lab', c.runId);
    const tlsDir = join(workDir, 'tls'), artifacts = join(workDir, 'artifacts');
    mkdirSync(tlsDir, { recursive: true }); mkdirSync(artifacts, { recursive: true });
    report.artifacts = artifacts;
    writeFileSync(join(tlsDir, 'ext.cnf'), TLS_EXTENSIONS);
    for (const [index, args] of tlsCommands(tlsDir, c.runId).entries()) await step(`Generate per-run TLS material ${index + 1}/3`, 'openssl', args, { timeout: 30_000 });
    rmSync(join(tlsDir, 'ca.key'), { force: true }); // The CA can sign nothing else after this run.
    const caFile = join(tlsDir, 'ca.crt'), certificate = readFileSync(join(tlsDir, 'tls.crt'), 'utf8');
    const pin = spkiPin(certificate);
    report.tls = { leafSpkiSha256: pin, caKeyDeleted: !existsSync(join(tlsDir, 'ca.key')) };

    const [idpPort, apiPort, webPort, aiMockPort] = [await pickPort(), await pickPort(), await pickPort(), await pickPort()];
    if (new Set([idpPort, apiPort, webPort]).size !== 3) fail('Could not allocate distinct loopback ports.');
    const webOrigin = `http://127.0.0.1:${webPort}`, idp = endpoints(idpPort);
    report.origins = { web: webOrigin, api: `http://127.0.0.1:${apiPort}`, issuer: idp.issuer };

    // PostgreSQL with TLS (the production web build enforces verify-full for the session login).
    const db = await createContainer('isolated database container', ['create', '--pull', 'never', '--name', c.dbName, '--label', `${LABEL}=${c.runId}`,
      '--publish', '127.0.0.1::5432', '--memory', '768m', '--cpus', '1', '--pids-limit', '256',
      '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=268435456',
      '--env', 'POSTGRES_DB', '--env', 'POSTGRES_USER', '--env', 'POSTGRES_PASSWORD', '--entrypoint', 'sh', report.images.postgres.id, '-c',
      'install -o postgres -g postgres -m 0600 /run/lab-tls/tls.key /tmp/server.key && install -o postgres -g postgres -m 0644 /run/lab-tls/tls.crt /tmp/server.crt && rm -f /run/lab-tls/tls.key && exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key'],
      { env: { ...safeEnv, POSTGRES_DB: c.database, POSTGRES_USER: 'postgres', POSTGRES_PASSWORD: c.adminPassword } });
    await step('Copy database TLS material', 'docker', ['cp', tlsDir + '/.', `${db}:/run/lab-tls`]);
    await step('Start disposable PostgreSQL', 'docker', ['start', db]);
    const dbPort = databasePort((await step('Verify loopback-only database binding', 'docker', ['port', db, '5432/tcp'])).stdout);
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      const health = await step(`PostgreSQL readiness ${attempt + 1}`, 'docker', ['exec', db, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', c.database], { timeout: 5000 }, { optional: true });
      ready = health.status === 0 && !health.error;
      if (!ready) await sleep(500);
    }
    if (!ready) fail('Disposable PostgreSQL did not become ready.');
    const psql = (name, sql) => step(name, 'docker', ['exec', '-i', db, 'psql', '-X', '--set', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', c.database], { input: sql });
    await psql('Create restricted runtime and browser roles', readFileSync(resolve(root, 'apps/api/prisma/roles.sql'), 'utf8') + '\n' + readFileSync(resolve(root, 'apps/api/prisma/browser-roles.sql'), 'utf8'));
    await psql('Assign per-run disposable credentials', `ALTER ROLE navyix_app PASSWORD '${c.runtimePassword}';\nALTER ROLE navyix_browser PASSWORD '${c.browserPassword}';\n`);
    const urls = databaseUrls(c, dbPort, caFile);
    const migrationEnv = { ...safeEnv, DATABASE_URL: urls.runtime, MIGRATION_DATABASE_URL: urls.admin };
    const prismaManifest = createRequire(resolve(root, 'apps/api/package.json')).resolve('prisma/package.json');
    const prismaBin = resolve(prismaManifest, '..', JSON.parse(readFileSync(prismaManifest, 'utf8')).bin.prisma);
    const schema = resolve(root, 'apps/api/prisma/schema.prisma');
    await step('Migrate only the disposable database', process.execPath, [prismaBin, 'migrate', 'deploy', '--schema', schema], { env: migrationEnv, timeout: 180_000 });

    // Identity provider: realm imported from a short-lived file inside the container, then deleted on the host.
    const kc = await createContainer('disposable Keycloak container', ['create', '--pull', 'never', '--name', c.idpName, '--label', `${LABEL}=${c.runId}`,
      '--publish', `127.0.0.1:${idpPort}:8443`, '--memory', '1536m', '--cpus', '2', '--pids-limit', '512',
      report.images.keycloak.id, 'start-dev', '--import-realm', '--http-enabled=false', '--https-port=8443',
      `--hostname=https://127.0.0.1:${idpPort}`, '--https-certificate-file=/opt/keycloak/conf/lab-tls.crt',
      '--https-certificate-key-file=/opt/keycloak/conf/lab-tls.key', '--log-level=WARN']);
    const realmDir = join(workDir, 'realm-import');
    try {
      mkdirSync(realmDir, { recursive: true });
      writeFileSync(join(realmDir, `${REALM}.json`), JSON.stringify(realmDefinition(c, { webOrigin })), { mode: 0o600 });
      await step('Copy realm import (random client secret and user passwords)', 'docker', ['cp', realmDir, `${kc}:/opt/keycloak/data/import`]);
    } finally { rmSync(realmDir, { recursive: true, force: true }); }
    await step('Copy identity-provider TLS certificate', 'docker', ['cp', join(tlsDir, 'tls.crt'), `${kc}:/opt/keycloak/conf/lab-tls.crt`]);
    await step('Copy identity-provider TLS key', 'docker', ['cp', join(tlsDir, 'tls.key'), `${kc}:/opt/keycloak/conf/lab-tls.key`]);
    rmSync(join(tlsDir, 'tls.key'), { force: true });
    await step('Start disposable Keycloak', 'docker', ['start', kc]);
    const ca = readFileSync(caFile, 'utf8');
    let discovery = null;
    for (let attempt = 0; attempt < 120 && !discovery; attempt++) {
      if (signal?.aborted) fail('Interrupted.');
      const response = await fetchUrl(idp.discovery, { ca });
      if (response.status === 200) discovery = JSON.parse(response.body); else await sleep(1000);
    }
    if (!discovery) fail('Keycloak did not publish discovery over the per-run TLS certificate.');
    if (discovery.issuer !== idp.issuer || discovery.jwks_uri !== idp.jwks || discovery.authorization_endpoint !== idp.authorize || discovery.token_endpoint !== idp.token)
      fail('Discovery endpoints differ from the pinned lab configuration.');
    report.steps.push({ name: 'Identity provider discovery matches pinned issuer/JWKS/authorize/token endpoints (CA-verified TLS)', status: 'passed', exitCode: 0 });
    report.identityProvider = { product: 'Keycloak', image: report.images.keycloak, issuer: idp.issuer, clientAuth: 'client_secret_basic', pkce: 'S256',
      tokenProfile: 'jwt-access (at+jwt header)', audience: AUDIENCE, scope: SCOPE };

    // Organizations through the existing administrative bootstrap path, then additional members.
    const bootstrap = async (u, name, slug) => {
      const input = join(workDir, `bootstrap-${slug}.json`);
      try {
        writeFileSync(input, JSON.stringify({ name, slug, issuer: idp.issuer, subject: u.subject, email: u.email }), { mode: 0o600 });
        const out = await step(`Bootstrap ${name} through apps/api/scripts/bootstrap-organization.mjs`, process.execPath, ['scripts/bootstrap-organization.mjs', input],
          { cwd: resolve(root, 'apps/api'), env: { ...migrationEnv, CONFIRM_ORG_BOOTSTRAP: 'yes' }, timeout: 60_000 });
        const id = JSON.parse(out.stdout.trim().split('\n').pop()).organizationId;
        if (!UUID.test(id)) fail('Bootstrap did not return an organization ID.');
        return id;
      } finally { rmSync(input, { force: true }); }
    };
    const orgA = await bootstrap(c.users.ownerA, 'Lab Org A', `lab-org-a-${c.runId.slice(0, 8)}`);
    const orgB = await bootstrap(c.users.ownerB, 'Lab Org B', `lab-org-b-${c.runId.slice(0, 8)}`);
    await psql('Provision org A contributor, reviewer and viewer memberships (administrative SQL)', membershipSql(c, idp.issuer, orgA));
    report.organizations = { A: orgA, B: orgB, users: Object.values(c.users).map(u => ({ key: u.key, org: u.org, role: u.role, subject: u.subject })) };

    // Real API and real Next production build; feature flags exist only in these child environments.
    const api = service(process.execPath, ['dist/main.js'], { cwd: resolve(root, 'apps/api'), env: apiEnvironment(safeEnv, c, { urls, idp, apiPort, caFile, aiMockPort }) });
    services.push(['api', api]);
    const nextBin = resolve(createRequire(resolve(root, 'apps/web/package.json')).resolve('next/package.json'), '..', 'dist/bin/next');
    const web = service(process.execPath, [nextBin, 'start', '-p', String(webPort), '-H', '127.0.0.1'], { cwd: resolve(root, 'apps/web'), env: webEnvironment(safeEnv, c, { urls, idp, apiPort, webPort, caFile }) });
    services.push(['web', web]);
    const waitFor = async (name, url, svc) => {
      for (let attempt = 0; attempt < 120; attempt++) {
        if (signal?.aborted) fail('Interrupted.');
        if (svc.exited !== null) fail(`${name} exited during startup.`);
        if ((await fetchUrl(url)).status === 200) { report.steps.push({ name: `${name} ready`, status: 'passed', exitCode: 0 }); return; }
        await sleep(1000);
      }
      fail(`${name} did not become ready.`);
    };
    progress('Start API and web');
    await waitFor('Nest API (authenticated runtime enabled)', `http://127.0.0.1:${apiPort}/v1/health/ready`, api);
    await waitFor('Next production server', `${webOrigin}/workspace`, web);

    const config = { runId: c.runId, origin: webOrigin, apiOrigin: `http://127.0.0.1:${apiPort}`, issuer: idp.issuer, spkiPin: pin,
      artifacts, dbContainer: db, database: c.database, orgA, orgB, aiMockPort, aiMockToken: c.aiMockToken,
      // Only for the documented operator erasure script (RLS-exempt admin); redacted from every report.
      operatorDatabaseUrl: urls.admin,
      users: Object.fromEntries(Object.values(c.users).map(u => [u.key, { username: u.username, password: u.password, email: u.email, role: u.role, org: u.org, subject: u.subject }])) };
    const journey = await step('Rendered Chromium journey against the real origin', settings.python, ['tests/connected_lab_browser.py'],
      { input: JSON.stringify(config), timeout: 900_000, env: { ...safeEnv, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' } }, { optional: true });
    try { report.journey = JSON.parse(journey.stdout.trim().split('\n').pop()); }
    catch { report.journey = { checks: [], error: 'Journey produced no JSON result.', diagnostic: redact(journey.stderr || journey.stdout, secrets).slice(-4000) }; }
    if (journey.status !== 0 && journey.stderr) report.journey.stderr = redact(journey.stderr, secrets).slice(-4000);
    completed = true;
  } catch (error) {
    report.status = signal?.aborted ? 'interrupted' : report.runId ? 'failed' : 'blocked';
    report.error = redact(error.message, secrets);
  } finally {
    for (const [name, svc] of services) {
      const log = redact(svc.output(), secrets);
      if (!completed || report.journey?.checks?.some?.(check => check.status === 'failed')) report[`${name}LogTail`] = log.slice(-3000);
      await svc.stop();
    }
    let cleanupOk = true;
    for (const id of containers) {
      try {
        const inspection = await step('Verify ownership before cleanup', 'docker', ['inspect', id], { timeout: 20_000 }, { cleanup: true });
        const container = JSON.parse(inspection.stdout);
        if (!Array.isArray(container) || container.length !== 1 || container[0]?.Id !== id || container[0]?.Config?.Labels?.[LABEL] !== c.runId) fail('Container ownership label mismatch. Automatic removal refused.');
        await step('Remove only this run’s disposable container and anonymous volumes', 'docker', ['rm', '--force', '--volumes', id], { timeout: 60_000 }, { cleanup: true });
      } catch (error) { cleanupOk = false; report.cleanup = { status: 'failed', containerId: id, error: redact(error.message, secrets) }; }
    }
    if (c) {
      // Reconcile by the unpredictable per-run label (a lost create response may hide a container).
      try {
        const left = await step('Confirm no labelled containers remain', 'docker', ['container', 'ls', '--all', '--no-trunc', '--filter', `label=${LABEL}=${c.runId}`, '--format', '{{.ID}}'], { timeout: 20_000 }, { cleanup: true });
        if (left.stdout.trim()) { cleanupOk = false; report.cleanup = { status: 'failed', error: 'Labelled containers remain; remove them manually after review.' }; }
      } catch { cleanupOk = false; }
    }
    if (workDir) { try { rmSync(join(workDir, 'tls'), { recursive: true, force: true }); } catch { cleanupOk = false; } }
    if (containers.length && cleanupOk) report.cleanup = { status: 'removed', containers };
    if (completed) Object.assign(report, verdict(report.journey, cleanupOk));
    else if (report.cleanup.status === 'failed') report.status = 'failed';
  }
  return finish();
}
