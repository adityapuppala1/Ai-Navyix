/** Local load baseline against the REAL built API and a REAL disposable PostgreSQL, with REAL OIDC access tokens from the
 * connected lab's disposable Keycloak (authorization-code + PKCE; no authentication bypass of any kind).
 * Loopback only, explicit --run, per-run random secrets in memory, self-cleaning. Dependency-free (node:http workers).
 * These are single-developer-machine measurements: targets, not guarantees, and NOT a capacity claim. See docs/runbooks/load-baseline.md.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { cpus, totalmem, platform, release } from 'node:os';
import { request as httpRequest, Agent } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runProcess, redact, sanitize, localEndpoint, isolatedEnvironment, databasePort } from './integration-lab.mjs';
import { credentials, secretsOf, endpoints, realmDefinition, tlsCommands, TLS_EXTENSIONS, databaseUrls, apiEnvironment, membershipSql, freePort, probe, startService,
  POSTGRES_IMAGE, KEYCLOAK_IMAGE, CLIENT_ID, SCOPE } from './connected-lab.mjs';

export const LABEL = 'io.navyix.load-baseline.run';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const HEX_ID = /^[a-f0-9]{64}$/;
const USAGE = 'Usage: node scripts/load-baseline.mjs [--run] [--report PATH] [--duration SECONDS(2-60)] [--concurrency N,N,...(1-64)] [--keycloak-image quay.io/keycloak/keycloak:MAJOR.MINOR[.PATCH]]';
const fail = message => { throw new Error(message); };

export function options(args) {
  const result = { run: false, report: null, durationSeconds: 8, concurrency: [1, 4, 16], keycloakImage: KEYCLOAK_IMAGE };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = args[i], value = args[i + 1];
    if (seen.has(key)) fail(`Repeated option: ${key}`);
    seen.add(key);
    if (key === '--run') result.run = true;
    else if (key === '--report' && value && !value.startsWith('--')) { result.report = value; i++; }
    else if (key === '--duration' && /^\d+$/.test(value ?? '')) { result.durationSeconds = Number(value); i++; }
    else if (key === '--concurrency' && /^\d+(?:,\d+)*$/.test(value ?? '')) { result.concurrency = value.split(',').map(Number); i++; }
    else if (key === '--keycloak-image' && value && !value.startsWith('--')) { result.keycloakImage = value; i++; }
    else fail(USAGE);
  }
  if (result.durationSeconds < 2 || result.durationSeconds > 60) fail('--duration must be 2-60 seconds (short, fixed-length phases).');
  if (!result.concurrency.length || result.concurrency.length > 6 || result.concurrency.some(n => n < 1 || n > 64)) fail('--concurrency takes up to 6 levels between 1 and 64.');
  if (!/^quay\.io\/keycloak\/keycloak:\d{2}\.\d+(?:\.\d+)?$/.test(result.keycloakImage) && !/^quay\.io\/keycloak\/keycloak@sha256:[a-f0-9]{64}$/.test(result.keycloakImage)) fail('Use an official quay.io/keycloak/keycloak version tag or @sha256 digest.');
  return result;
}

const REQUIRED = ['apps/api/dist/main.js', 'apps/api/prisma/schema.prisma', 'apps/api/prisma/roles.sql', 'apps/api/prisma/browser-roles.sql', 'apps/api/scripts/bootstrap-organization.mjs'];
const DEPENDENCIES = [['apps/api', 'prisma'], ['apps/api', '@prisma/client'], ['apps/api', 'jose']];
export function prerequisites(root, { version = process.versions.node, exists = existsSync, dependency } = {}) {
  const checks = [{ name: 'Node.js >= 22', passed: Number(version.split('.')[0]) >= 22 }];
  for (const file of REQUIRED) checks.push({ name: `File: ${file}${file === 'apps/api/dist/main.js' ? ' (run pnpm build first)' : ''}`, passed: exists(resolve(root, file)) });
  for (const [directory, name] of DEPENDENCIES) {
    let passed = false;
    try {
      if (dependency) passed = Boolean(dependency(directory, name));
      else { const req = createRequire(resolve(root, directory, 'package.json')); try { passed = Boolean(req.resolve(name)); } catch { passed = Boolean(req.resolve(`${name}/package.json`)); } }
    } catch { /* blocked, never skipped */ }
    checks.push({ name: `Installed: ${directory} → ${name}`, passed });
  }
  return checks;
}

// ---- OIDC authorization-code + PKCE against the disposable Keycloak (the same flow the web session uses) ----
export function pkcePair() {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}
export function authorizeUrl(idp, { redirectUri, state, nonce, challenge }) {
  const url = new URL(idp.authorize);
  for (const [k, v] of Object.entries({ client_id: CLIENT_ID, redirect_uri: redirectUri, response_type: 'code', scope: `openid ${SCOPE}`, state, nonce, code_challenge: challenge, code_challenge_method: 'S256' })) url.searchParams.set(k, v);
  return url.href;
}
const unescapeHtml = value => value.replace(/&amp;/g, '&').replace(/&#x3D;/gi, '=').replace(/&#61;/g, '=').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
export function parseLoginFormAction(html) {
  const match = /<form[^>]*\bid="kc-form-login"[^>]*\baction="([^"]+)"/i.exec(html) ?? /<form[^>]*\baction="([^"]+)"[^>]*\bid="kc-form-login"/i.exec(html);
  if (!match) fail('Keycloak login form was not found.');
  const action = unescapeHtml(match[1]);
  if (!/^https:\/\/127\.0\.0\.1:\d+\//.test(action)) fail('Login form action is not the loopback identity provider.');
  return action;
}
export function parseCallback(location, redirectUri, state) {
  const url = new URL(location, redirectUri);
  if (url.origin + url.pathname !== redirectUri) fail('Unexpected redirect target after login.');
  if (url.searchParams.get('state') !== state) fail('OIDC state mismatch.');
  const code = url.searchParams.get('code');
  if (!code) fail('No authorization code was issued.');
  return code;
}
/** One HTTPS exchange trusting only the per-run CA. Returns status, headers and a bounded body. */
export function secureRequest(url, { method = 'GET', headers = {}, body, ca, timeout = 15_000 } = {}) {
  return new Promise((done, reject) => {
    const target = new URL(url);
    if (target.hostname !== '127.0.0.1') { reject(new Error('Refusing a non-loopback request.')); return; }
    const req = httpsRequest(target, { method, headers, ca, timeout }, res => {
      let text = ''; res.setEncoding('utf8');
      res.on('data', d => { if (text.length < 500_000) text += d; });
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, body: text }));
    });
    req.on('timeout', () => req.destroy(new Error('Identity provider request timed out.')));
    req.on('error', reject);
    req.end(body);
  });
}
const cookieHeader = jar => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
const absorb = (jar, response) => { for (const raw of response.headers['set-cookie'] ?? []) { const [pair] = raw.split(';'); const i = pair.indexOf('='); jar.set(pair.slice(0, i), pair.slice(i + 1)); } };
export async function obtainAccessToken({ idp, ca, user, redirectUri, clientSecret }) {
  const { verifier, challenge } = pkcePair(), state = randomUUID(), nonce = randomUUID(), jar = new Map();
  const first = await secureRequest(authorizeUrl(idp, { redirectUri, state, nonce, challenge }), { ca });
  if (first.status !== 200) fail(`Identity provider authorize returned ${first.status}.`);
  absorb(jar, first);
  const action = parseLoginFormAction(first.body);
  const form = new URLSearchParams({ username: user.username, password: user.password, credentialId: '' }).toString();
  const login = await secureRequest(action, { method: 'POST', ca, body: form, headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(form), cookie: cookieHeader(jar) } });
  if (login.status !== 302 || !login.headers.location) fail(`Login did not redirect (status ${login.status}).`);
  const code = parseCallback(login.headers.location, redirectUri, state);
  const payload = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier }).toString();
  const basic = Buffer.from(`${encodeURIComponent(CLIENT_ID)}:${encodeURIComponent(clientSecret)}`).toString('base64');
  const token = await secureRequest(idp.token, { method: 'POST', ca, body: payload, headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(payload), authorization: `Basic ${basic}` } });
  if (token.status !== 200) fail(`Token endpoint returned ${token.status}.`);
  const accessToken = JSON.parse(token.body).access_token;
  if (typeof accessToken !== 'string' || accessToken.split('.').length !== 3) fail('No access token was issued.');
  return accessToken;
}

// ---- Measurement ----
export function percentile(sortedAscending, p) {
  if (!sortedAscending.length) return null;
  const rank = Math.ceil((p / 100) * sortedAscending.length);
  return sortedAscending[Math.min(sortedAscending.length - 1, Math.max(0, rank - 1))];
}
export function summarize({ latencies, durationMs, counts }) {
  const sorted = [...latencies].sort((a, b) => a - b);
  const total = counts.ok + counts.conflict + counts.clientError + counts.serverError + counts.networkError;
  const round = value => value === null ? null : Math.round(value * 100) / 100;
  return {
    requests: total, ok: counts.ok, conflicts: counts.conflict, clientErrors: counts.clientError, serverErrors: counts.serverError, networkErrors: counts.networkError,
    throughputOkPerSecond: round(counts.ok / (durationMs / 1000)), throughputAllPerSecond: round(total / (durationMs / 1000)),
    errorRate: total ? round((counts.clientError + counts.serverError + counts.networkError) / total) : null, conflictRate: total ? round(counts.conflict / total) : null,
    latencyMs: { min: round(sorted[0] ?? null), p50: round(percentile(sorted, 50)), p95: round(percentile(sorted, 95)), p99: round(percentile(sorted, 99)), max: round(sorted.at(-1) ?? null),
      mean: sorted.length ? round(sorted.reduce((s, x) => s + x, 0) / sorted.length) : null }
  };
}
/** Classify one HTTP outcome. 409 is a conflict (expected under contention), not an error. */
export function classify(status) {
  if (status === 0) return 'networkError';
  if (status >= 200 && status < 300) return 'ok';
  if (status === 409) return 'conflict';
  return status >= 500 ? 'serverError' : 'clientError';
}
/** `concurrency` workers loop `task(workerIndex)` until the deadline. task resolves { status, ms }. */
export async function runPhase({ concurrency, durationMs, task, now = () => performance.now(), sample = async () => null, sampleEveryMs = 1000 }) {
  const counts = { ok: 0, conflict: 0, clientError: 0, serverError: 0, networkError: 0 }, latencies = [], samples = [], codes = {};
  let retries = 0;
  const started = now(), deadline = started + durationMs;
  let sampling = true;
  const sampler = (async () => { while (sampling) { const value = await sample(); if (value !== null) samples.push(value); await new Promise(r => setTimeout(r, sampleEveryMs)); } })();
  await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
    while (now() < deadline) {
      let outcome;
      try { outcome = await task(worker); } catch { outcome = { status: 0, ms: 0 }; }
      counts[classify(outcome.status)]++; retries += outcome.retries ?? 0;
      if (outcome.status >= 300 || outcome.status === 0) { const key = `${outcome.status} ${outcome.code ?? ''}`.trim(); codes[key] = (codes[key] ?? 0) + 1; }
      latencies.push(outcome.ms);
    }
  }));
  sampling = false; await sampler;
  return { ...summarize({ latencies, durationMs: now() - started, counts }), nonSuccessByStatusAndCode: codes, clientRetries: retries, connectionSamples: samples.length ? { min: Math.min(...samples), max: Math.max(...samples), mean: Math.round(samples.reduce((s, x) => s + x, 0) / samples.length * 10) / 10, samples: samples.length } : null };
}
export function httpClient(port, { agent = new Agent({ keepAlive: true, maxSockets: 128 }), timeout = 20_000 } = {}) {
  const call = (method, path, { token, body, key } = {}) => new Promise(done => {
    const t = performance.now();
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers = { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(key ? { 'idempotency-key': key } : {}),
      ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }) };
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers, agent, timeout }, res => {
      let text = ''; res.setEncoding('utf8');
      res.on('data', d => { if (text.length < 2_000_000) text += d; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* non-JSON body */ } done({ status: res.statusCode, json, ms: performance.now() - t }); });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => done({ status: 0, json: null, ms: performance.now() - t }));
    req.end(payload);
  });
  return { call, close: () => agent.destroy() };
}
export function environmentDescription() {
  const cpu = cpus();
  return { os: `${platform()} ${release()}`, cpuModel: cpu[0]?.model?.trim() ?? 'unknown', logicalCpus: cpu.length, memoryGiB: Math.round(totalmem() / 1073741824 * 10) / 10, node: process.versions.node,
    topology: 'load generator, API (node dist/main.js), Keycloak and PostgreSQL all share ONE machine; database in a 1-CPU/768 MB Docker container on tmpfs' };
}
export const CAVEATS = Object.freeze([
  'Single-developer-machine numbers from short fixed-length phases (seconds). Targets, not guarantees, and not a capacity claim.',
  'Load generator, API, PostgreSQL (tmpfs, 1 CPU, 768 MB) and Keycloak share one machine and compete for CPU; results are not comparable to any deployment.',
  'One identity and one organization generate the load; multi-tenant mix, large projects (up to the 3 MB project limit), webhook bursts, AI calls and file uploads were NOT exercised.',
  'No think time or realistic user behaviour: a worker issues its next request immediately. Concurrency is requests in flight, not "users".',
  'The proposed pilot targets in docs/TEST_STRATEGY.md (150 active users, 50 normal RPS, 500 webhook/min burst) remain unmeasured by this baseline.',
  'The access token is verified by the API on every request through the real JOSE/JWKS path; Keycloak itself was not under load.'
]);

export async function execute(root, settings, dependencies = {}) {
  const { run = runProcess, signal, env = process.env, progress = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)), makeCredentials = credentials, pickPort = freePort,
    service = startService, fetchUrl = probe, obtainToken = obtainAccessToken, client = httpClient } = dependencies;
  const checks = dependencies.checks ?? prerequisites(root);
  const report = { schemaVersion: 1, scope: 'local load baseline: real built API, real PostgreSQL 17, real Keycloak OIDC tokens (disposable, loopback)', startedAt: new Date().toISOString(), status: 'blocked',
    checks, steps: [], phases: [], environment: environmentDescription(), settings: { durationSeconds: settings.durationSeconds, concurrency: settings.concurrency }, caveats: CAVEATS, cleanup: { status: 'not-created' } };
  let c, safeEnv, secrets = [], workDir, completed = false;
  const containers = [], services = [];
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
    const data = JSON.parse((await step(`${label} image available locally (never pulled)`, 'docker', ['image', 'inspect', image])).stdout);
    if (!Array.isArray(data) || data.length !== 1 || !/^sha256:[a-f0-9]{64}$/.test(data[0]?.Id)) fail(`Could not identify the local ${label} image.`);
    return { requested: image, id: data[0].Id, repoDigests: data[0].RepoDigests || [] };
  };
  const createContainer = async (name, args, configuration) => {
    const id = (await step(`Create ${name}`, 'docker', args, configuration)).stdout.trim();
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
    const engine = (await step('Docker daemon available', 'docker', ['info', '--format', '{{.ServerVersion}}'])).stdout.trim();
    if (!/^\d+\.\d+\.\d+/.test(engine) || Number(engine.split('.')[0]) < 28) fail('Docker Engine 28+ is required for the loopback publishing security fix.');
    report.dockerEngine = engine;
    report.images = { postgres: await inspectImage('PostgreSQL', POSTGRES_IMAGE), keycloak: await inspectImage('Keycloak', settings.keycloakImage) };
    report.tools = { openssl: (await step('OpenSSL available for the per-run CA', 'openssl', ['version'])).stdout.trim() };
    if (!settings.run) { report.status = 'prerequisites-passed'; return finish(); }

    c = makeCredentials(); secrets = secretsOf(c); report.runId = c.runId;
    workDir = resolve(root, '.navyix', 'load-baseline', c.runId);
    const tlsDir = join(workDir, 'tls');
    mkdirSync(tlsDir, { recursive: true });
    writeFileSync(join(tlsDir, 'ext.cnf'), TLS_EXTENSIONS);
    for (const [index, args] of tlsCommands(tlsDir, c.runId).entries()) await step(`Generate per-run TLS material ${index + 1}/3`, 'openssl', args, { timeout: 30_000 });
    rmSync(join(tlsDir, 'ca.key'), { force: true });
    const caFile = join(tlsDir, 'ca.crt'), ca = readFileSync(caFile, 'utf8');
    const [idpPort, apiPort, webPort] = [await pickPort(), await pickPort(), await pickPort()];
    if (new Set([idpPort, apiPort, webPort]).size !== 3) fail('Could not allocate distinct loopback ports.');
    const webOrigin = `http://127.0.0.1:${webPort}`, redirectUri = `${webOrigin}/api/browser/callback`, idp = endpoints(idpPort);

    const dbName = `navyix-load-db-${c.runId}`, idpName = `navyix-load-idp-${c.runId}`;
    const db = await createContainer('isolated database container', ['create', '--pull', 'never', '--name', dbName, '--label', `${LABEL}=${c.runId}`, '--publish', '127.0.0.1::5432',
      '--memory', '768m', '--cpus', '1', '--pids-limit', '256', '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=268435456',
      '--env', 'POSTGRES_DB', '--env', 'POSTGRES_USER', '--env', 'POSTGRES_PASSWORD', report.images.postgres.id],
      { env: { ...safeEnv, POSTGRES_DB: c.database, POSTGRES_USER: 'postgres', POSTGRES_PASSWORD: c.adminPassword } });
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
    await step('Migrate only the disposable database', process.execPath, [prismaBin, 'migrate', 'deploy', '--schema', resolve(root, 'apps/api/prisma/schema.prisma')], { env: migrationEnv, timeout: 180_000 });

    const kc = await createContainer('disposable Keycloak container', ['create', '--pull', 'never', '--name', idpName, '--label', `${LABEL}=${c.runId}`, '--publish', `127.0.0.1:${idpPort}:8443`,
      '--memory', '1536m', '--cpus', '2', '--pids-limit', '512', report.images.keycloak.id, 'start-dev', '--import-realm', '--http-enabled=false', '--https-port=8443',
      `--hostname=https://127.0.0.1:${idpPort}`, '--https-certificate-file=/opt/keycloak/conf/lab-tls.crt', '--https-certificate-key-file=/opt/keycloak/conf/lab-tls.key', '--log-level=WARN']);
    const realmDir = join(workDir, 'realm-import');
    try {
      mkdirSync(realmDir, { recursive: true });
      writeFileSync(join(realmDir, 'navyix-lab.json'), JSON.stringify(realmDefinition(c, { webOrigin })), { mode: 0o600 });
      await step('Copy realm import (random client secret and user passwords)', 'docker', ['cp', realmDir, `${kc}:/opt/keycloak/data/import`]);
    } finally { rmSync(realmDir, { recursive: true, force: true }); }
    await step('Copy identity-provider TLS certificate', 'docker', ['cp', join(tlsDir, 'tls.crt'), `${kc}:/opt/keycloak/conf/lab-tls.crt`]);
    await step('Copy identity-provider TLS key', 'docker', ['cp', join(tlsDir, 'tls.key'), `${kc}:/opt/keycloak/conf/lab-tls.key`]);
    rmSync(join(tlsDir, 'tls.key'), { force: true });
    await step('Start disposable Keycloak', 'docker', ['start', kc]);
    let discovery = null;
    for (let attempt = 0; attempt < 120 && !discovery; attempt++) {
      if (signal?.aborted) fail('Interrupted.');
      const response = await fetchUrl(idp.discovery, { ca });
      if (response.status === 200) discovery = JSON.parse(response.body); else await sleep(1000);
    }
    if (!discovery || discovery.issuer !== idp.issuer) fail('Keycloak did not publish matching discovery over the per-run TLS certificate.');
    report.identityProvider = { product: 'Keycloak', image: report.images.keycloak.requested, flow: 'authorization code + PKCE S256, client_secret_basic', tokenProfile: 'jwt-access' };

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
    const orgA = await bootstrap(c.users.ownerA, 'Load Org A', `load-org-a-${c.runId.slice(0, 8)}`);
    await bootstrap(c.users.ownerB, 'Load Org B', `load-org-b-${c.runId.slice(0, 8)}`);
    await psql('Provision org A members (administrative SQL)', membershipSql(c, idp.issuer, orgA));

    const api = service(process.execPath, ['dist/main.js'], { cwd: resolve(root, 'apps/api'), env: apiEnvironment(safeEnv, c, { urls, idp, apiPort, caFile }) });
    services.push(['api', api]);
    for (let attempt = 0; attempt < 120; attempt++) {
      if (signal?.aborted) fail('Interrupted.');
      if (api.exited !== null) fail('The API exited during startup.');
      if ((await fetchUrl(`http://127.0.0.1:${apiPort}/v1/health/ready`)).status === 200) break;
      if (attempt === 119) fail('The API did not become ready.');
      await sleep(1000);
    }
    report.steps.push({ name: 'Nest API ready (authenticated runtime enabled)', status: 'passed', exitCode: 0 });

    // Real access tokens for the organization owner (one per worker would only measure Keycloak; one shared token measures the API).
    const token = await obtainToken({ idp, ca, user: c.users.ownerA, redirectUri, clientSecret: c.clientSecret });
    report.steps.push({ name: 'Obtained a real access token through authorization code + PKCE', status: 'passed', exitCode: 0 });
    const http = client(apiPort);
    const org = `/v1/orgs/${orgA}`;
    const must = (response, label, ...ok) => { if (!ok.includes(response.status)) fail(`${label} returned ${response.status}.`); return response.json; };

    // Representative data through the real API: 10 projects, each with requirements, a build and a test.
    const projects = [];
    const projectCount = Math.max(10, Math.max(...settings.concurrency) + 1);
    for (let i = 0; i < projectCount; i++) {
      const created = must(await http.call('POST', `${org}/projects`, { token, key: randomUUID(), body: { name: `Load project ${i + 1}`, goal: 'Load baseline data', owner: 'Load owner', environment: 'staging' } }), 'create project', 201);
      let revision = created.revision;
      const apply = async (type, input) => { const r = must(await http.call('POST', `${org}/projects/${created.projectId}/commands`, { token, key: randomUUID(), body: { expectedRevision: revision, type, input } }), type, 200); revision = r.revision; };
      for (let r = 1; r <= 3; r++) await apply('requirement.add', { title: `Requirement ${r}`, acceptance: 'Observable acceptance criterion.' });
      await apply('build.add', { label: 'Load build', commitSha: 'a'.repeat(40), artifactDigest: `sha256:${'b'.repeat(64)}`, status: 'succeeded' });
      await apply('test.add', { title: 'Load test case', requirementId: 'REQ-001', steps: 'Exercise the feature.', expected: 'It works.' });
      projects.push({ id: created.projectId, revision });
    }
    report.data = { organizations: 1, projects: projects.length, requirementsPerProject: 3, via: 'real API with a real access token' };

    const connections = async () => {
      const r = await run('docker', ['exec', db, 'psql', '-X', '-A', '-t', '-U', 'postgres', '-d', c.database, '-c', `SELECT count(*) FROM pg_stat_activity WHERE datname='${c.database}' AND backend_type='client backend' AND pid <> pg_backend_pid()`], { cwd: root, env: safeEnv, timeout: 10_000 });
      const n = Number(String(r.stdout).trim());
      return Number.isInteger(n) ? n : null;
    };
    const target = '?stage=release&buildId=BLD-001&environment=staging';
    const workloads = [
      { name: 'read: project list', kind: 'read', make: () => async () => http.call('GET', `${org}/projects?limit=20`, { token }) },
      { name: 'read: readiness assessment', kind: 'read', make: () => { let i = 0; return async () => http.call('GET', `${org}/projects/${projects[i++ % projects.length].id}/readiness${target}`, { token }); } },
      ...[false, true].map(retry => ({ name: retry
        ? 'write: requirement.update, one project per worker, client retries CONFLICT with the SAME idempotency key (max 5)'
        : 'write: requirement.update, one project per worker, no client retry (409 CONFLICT counted)', kind: 'write',
        make: worker => {
          const p = projects[worker];
          return async () => {
            const key = randomUUID(), body = { expectedRevision: p.revision, type: 'requirement.update', input: { id: 'REQ-001', expectedRevision: p.reqRevision ?? 1, title: 'Requirement 1', acceptance: `Observable acceptance criterion ${randomUUID()}.` } };
            let response, retries = 0, ms = 0;
            for (let attempt = 0; attempt < (retry ? 5 : 1); attempt++) {
              response = await http.call('POST', `${org}/projects/${p.id}/commands`, { token, key, body }); ms += response.ms;
              if (!(response.status === 409 && response.json?.error?.code === 'CONFLICT')) break;
              if (!retry) break;
              retries++;
            }
            if (response.status === 200) { p.revision = response.json.revision; p.reqRevision = (p.reqRevision ?? 1) + 1; }
            else if (response.status === 409 || response.status === 400) { const fresh = await http.call('GET', `${org}/projects/${p.id}`, { token }); if (fresh.json) { p.revision = fresh.json.revision; p.reqRevision = fresh.json.requirements?.find(r => r.id === 'REQ-001')?.revision ?? p.reqRevision; } }
            return { ...response, ms, retries };
          };
        } })),
      { name: 'write: requirement.update on ONE shared project (contended: conflicts expected)', kind: 'write', shared: true,
        make: () => {
          const p = projects[projects.length - 1];
          return async () => {
            const fresh = p.local ?? { revision: p.revision, reqRevision: p.reqRevision ?? 1 };
            const response = await http.call('POST', `${org}/projects/${p.id}/commands`, { token, key: randomUUID(), body: { expectedRevision: fresh.revision, type: 'requirement.update', input: { id: 'REQ-001', expectedRevision: fresh.reqRevision, title: 'Requirement 1', acceptance: `Shared update ${randomUUID()}.` } } });
            if (response.status === 200) { p.local = { revision: response.json.revision, reqRevision: fresh.reqRevision + 1 }; }
            else { const reload = await http.call('GET', `${org}/projects/${p.id}`, { token }); if (reload.json) p.local = { revision: reload.json.revision, reqRevision: reload.json.requirements?.find(r => r.id === 'REQ-001')?.revision ?? fresh.reqRevision }; }
            return response;
          };
        } }
    ];
    // Warm-up so JIT, connection pool and TLS/JWKS caches are not charged to the first phase.
    for (let i = 0; i < 30; i++) await http.call('GET', `${org}/projects?limit=20`, { token });
    for (const workload of workloads) {
      for (const concurrency of settings.concurrency) {
        if (signal?.aborted) fail('Interrupted.');
        if (workload.kind === 'write' && !workload.shared && concurrency > projects.length) { report.phases.push({ workload: workload.name, concurrency, status: 'not-run', reason: `needs ${concurrency} separate projects; ${projects.length} prepared` }); continue; }
        progress(`Phase: ${workload.name} @ ${concurrency}`);
        const workers = Array.from({ length: concurrency }, (_, w) => workload.make(w));
        const result = await runPhase({ concurrency, durationMs: settings.durationSeconds * 1000, sample: connections,
          task: async worker => { const response = await workers[worker](); return { status: response.status, ms: response.ms, code: response.json?.error?.code, retries: response.retries }; } });
        report.phases.push({ workload: workload.name, concurrency, durationSeconds: settings.durationSeconds, status: 'measured', ...result });
      }
    }
    http.close();
    report.apiProcess = { exitedDuringRun: api.exited !== null };
    completed = true;
    report.status = report.phases.some(p => p.status === 'measured' && p.serverErrors > 0) ? 'completed-with-server-errors' : 'requested-checks-passed';
  } catch (error) {
    report.status = signal?.aborted ? 'interrupted' : report.runId ? 'failed' : 'blocked';
    report.error = redact(error.message, secrets);
  } finally {
    for (const [name, svc] of services) {
      if (!completed) report[`${name}LogTail`] = redact(svc.output(), secrets).slice(-3000);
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
      try {
        const left = await step('Confirm no labelled containers remain', 'docker', ['container', 'ls', '--all', '--no-trunc', '--filter', `label=${LABEL}=${c.runId}`, '--format', '{{.ID}}'], { timeout: 20_000 }, { cleanup: true });
        if (left.stdout.trim()) { cleanupOk = false; report.cleanup = { status: 'failed', error: 'Labelled containers remain; remove them manually after review.' }; }
      } catch { cleanupOk = false; }
    }
    if (workDir) { try { rmSync(workDir, { recursive: true, force: true }); } catch { cleanupOk = false; } }
    if (containers.length && cleanupOk) report.cleanup = { status: 'removed', containers };
    if ((completed && report.cleanup.status !== 'removed') || report.cleanup.status === 'failed') report.status = 'failed';
  }
  return finish();
}
