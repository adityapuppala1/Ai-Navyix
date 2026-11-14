#!/usr/bin/env node
// Navyix one-click local launcher: setup | start | stop | restart | status | doctor
// Zero dependencies (Node 22.16+). Runs ONE instance of the app (web + api) per checkout.
// It never creates branches, dispatches CI, migrates a database or deploys.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUN = path.join(ROOT, '.navyix');
const STATE = path.join(RUN, 'state.json');
const LOCK = path.join(RUN, 'start.lock');
const LOGS = path.join(RUN, 'logs');
const WIN = process.platform === 'win32';
const PNPM_VERSION = '9.15.9';
const MIN_NODE = [22, 16, 0];
const DEFAULTS = { web: 3000, api: 4000 };
let PNPM = 'pnpm';

const say = (m = '') => console.log(m);
const step = m => console.log(`\n==> ${m}`);
const ok = m => console.log(`  [ok]   ${m}`);
const warn = m => console.log(`  [warn] ${m}`);
const fail = m => console.error(`  [FAIL] ${m}`);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function run(cmd, { cwd = ROOT, quiet = false, env } = {}) {
  const r = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8', env: { ...process.env, ...env }, stdio: quiet ? 'pipe' : ['ignore', 'inherit', 'inherit'] });
  return { code: r.status ?? 1, out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

function loadEnv() {
  const file = path.join(ROOT, '.env');
  const env = {};
  if (!existsSync(file)) return env;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

const versionAtLeast = (v, min) => {
  const a = v.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((a[i] || 0) > min[i]) return true; if ((a[i] || 0) < min[i]) return false; }
  return true;
};

// ---------- process / port helpers ----------
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

function killTree(pid) {
  if (!pid) return;
  if (WIN) spawnSync(`taskkill /PID ${pid} /T /F`, { shell: true, stdio: 'ignore' });
  else { try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } } }
}

// Resolves true when bind succeeds; "unsupported address family" counts as free (e.g. no IPv6).
const canBind = (port, host) => new Promise(resolve => {
  const s = net.createServer();
  s.once('error', e => resolve(e.code === 'EAFNOSUPPORT' || e.code === 'EADDRNOTAVAIL'));
  s.once('listening', () => s.close(() => resolve(true)));
  s.listen({ port, host, exclusive: true });
});
// Free only when nothing holds it on loopback, any-IPv4 or IPv6 (catches 0.0.0.0 and :: listeners too).
async function isFree(port) {
  for (const host of ['127.0.0.1', '0.0.0.0', '::']) if (!(await canBind(port, host))) return false;
  return true;
}

async function pickPort(preferred, taken) {
  for (let p = preferred; p < preferred + 200 && p <= 65535; p++) {
    if (!taken.includes(p) && await isFree(p)) return p;
  }
  throw new Error(`No free port found from ${preferred}.`);
}

const httpOk = (url, timeout = 2000) => new Promise(resolve => {
  const req = httpGet(url, { timeout }, res => { res.resume(); resolve(res.statusCode < 500); });
  req.on('error', () => resolve(false));
  req.on('timeout', () => { req.destroy(); resolve(false); });
});

// ---------- state ----------
const readState = () => { try { return JSON.parse(readFileSync(STATE, 'utf8')); } catch { return null; } };
const clearState = () => rmSync(STATE, { force: true });
function runningState() {
  const s = readState();
  if (!s) return null;
  if (!(s.services || []).some(x => alive(x.pid))) { clearState(); return null; }
  return s;
}

// ---------- dependency checks ----------
function checkNode() {
  if (versionAtLeast(process.version, MIN_NODE)) { ok(`Node ${process.version}`); return true; }
  fail(`Node ${process.version} is too old; need >= ${MIN_NODE.join('.')}. Install Node LTS (Windows: winget install OpenJS.NodeJS.LTS) and rerun.`);
  return false;
}

function ensurePnpm() {
  const tries = [
    ['pnpm', null],
    ['pnpm', `corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate`],
    // No global install: npx runs the pinned version without changing the machine's own pnpm.
    [`npx --yes pnpm@${PNPM_VERSION}`, null]
  ];
  for (const [cmd, fix] of tries) {
    if (fix) { warn(`pnpm not usable; trying: ${fix}`); run(fix, { quiet: true }); }
    const v = run(`${cmd} --version`, { quiet: true });
    // pnpm may print warnings around the version; accept any line that is a bare version.
    const version = v.out.split(/\r?\n/).map(l => l.trim()).find(l => /^\d+\.\d+\.\d+/.test(l));
    if (v.code === 0 && version) { PNPM = cmd; ok(`pnpm ${version}${cmd !== 'pnpm' ? ` (via ${cmd})` : ''}`); return true; }
  }
  fail(`Could not provision pnpm automatically. Install pnpm ${PNPM_VERSION} (https://pnpm.io/installation) and rerun.`);
  return false;
}

async function checkRegistry() {
  const host = 'registry.npmjs.org';
  const reachable = await new Promise(res => {
    const s = net.connect({ host, port: 443, timeout: 5000 }, () => { s.destroy(); res(true); });
    s.on('error', () => res(false));
    s.on('timeout', () => { s.destroy(); res(false); });
  });
  reachable ? ok('npm registry reachable') : warn('npm registry not reachable; install only works from the local pnpm store.');
}

const binExists = (dir, name) => ['', '.cmd', '.CMD', '.ps1'].some(x => existsSync(path.join(ROOT, dir, 'node_modules', '.bin', name + x)));
const depsReady = () => existsSync(path.join(ROOT, 'node_modules')) && binExists('apps/web', 'next') && binExists('apps/api', 'nest');

function ensureEnvFile() {
  const env = path.join(ROOT, '.env');
  if (existsSync(env)) return ok('.env present');
  copyFileSync(path.join(ROOT, '.env.example'), env);
  ok('created .env from .env.example (local development values only; no secrets)');
}

function installDeps() {
  const hasLock = existsSync(path.join(ROOT, 'pnpm-lock.yaml'));
  const attempts = [
    { label: hasLock ? 'install (frozen lockfile)' : 'install', cmd: `${PNPM} install ${hasLock ? '--frozen-lockfile' : '--no-frozen-lockfile'}` },
    ...(hasLock ? [{ label: 'install (refresh lockfile)', cmd: `${PNPM} install --no-frozen-lockfile` }] : []),
    { label: 'prune store, then install', pre: `${PNPM} store prune`, cmd: `${PNPM} install --no-frozen-lockfile` },
    { label: 'clean node_modules, then force install', clean: true, cmd: `${PNPM} install --no-frozen-lockfile --force` }
  ];
  for (const a of attempts) {
    say(`  -> ${a.label}`);
    if (a.pre) run(a.pre, { quiet: true });
    if (a.clean) for (const d of ['.', 'apps/web', 'apps/api', 'packages/policy', 'packages/workflow', 'packages/server', 'packages/browser-session']) rmSync(path.join(ROOT, d, 'node_modules'), { recursive: true, force: true });
    const r = run(a.cmd);
    if (r.code === 0 && depsReady()) { ok('dependencies installed'); return true; }
    warn(`${a.label} did not succeed (exit ${r.code}); trying next fix`);
  }
  fail('Dependency installation failed after all automatic fixes. See the output above.');
  return false;
}

function generatePrisma() {
  for (let i = 1; i <= 2; i++) {
    const r = run(`${PNPM} --filter @navyix/api db:generate`, { quiet: true });
    if (r.code === 0) { ok('prisma client generated'); return true; }
    warn(`prisma generate attempt ${i} failed: ${r.out.split(/\r?\n/).slice(-3).join(' | ')}`);
  }
  warn('prisma client not generated; default (API disabled) mode still runs. Opt-in API mode needs it.');
  return false;
}

function checkDatabase() {
  step('Checking optional database (only needed when NAVYIX_API_ENABLED=true)');
  const env = { ...loadEnv(), ...process.env };
  if (env.NAVYIX_API_ENABLED !== 'true') return ok('API runs in default disabled mode: no database needed');
  try {
    const u = new URL(env.DATABASE_URL || '');
    const port = Number(u.port || 5432);
    const sock = net.connect({ host: u.hostname, port, timeout: 2000 });
    sock.on('connect', () => { ok(`database reachable at ${u.hostname}:${port}`); sock.destroy(); });
    sock.on('error', () => warn(`database not reachable at ${u.hostname}:${port}; start it (docker compose up -d db).`));
    sock.on('timeout', () => { warn('database check timed out'); sock.destroy(); });
  } catch { warn('DATABASE_URL missing or invalid in .env'); }
}

// ---------- doctor: diagnose, fix what is safe, say exactly what is left ----------
// Safe fixes only: regenerable files (.env from .env.example, generated assets, Prisma client, stale dev build output,
// stale state and lock files). It never kills another program, never touches containers or other projects' ports,
// never installs anything globally and never writes secrets.
const prismaReady = () => run(`node -e "const {PrismaClient}=require('@prisma/client');new PrismaClient({datasources:{db:{url:'postgresql://doctor:doctor@127.0.0.1:1/doctor'}}})"`, { cwd: path.join(ROOT, 'apps/api'), quiet: true }).code === 0;
const newestMtime = dir => { let t = 0; try { for (const f of readdirSync(dir)) { if (/\.(mjs|css|html)$/.test(f)) t = Math.max(t, statSync(path.join(dir, f)).mtimeMs); } } catch { /* missing */ } return t; };
const assetsFresh = () => {
  const pub = path.join(ROOT, 'apps/web/public/workbench');
  return existsSync(path.join(pub, 'releases.mjs')) && existsSync(path.join(pub, 'ui-kit.mjs')) && newestMtime(pub) >= newestMtime(path.join(ROOT, 'apps/web/workbench')) - 2000;
};
const bareVersion = out => out.split(/\r?\n/).map(l => l.trim()).find(l => /^\d+\.\d+\.\d+/.test(l));
async function diagnose({ fix = true } = {}) {
  const results = [];
  const add = (status, name, detail, next) => {
    results.push({ status, name, detail, next });
    const tag = { ok: '[ok]   ', fixed: '[fixed]', info: '[info] ', problem: '[FAIL] ' }[status];
    (status === 'problem' ? console.error : console.log)(`  ${tag} ${name}${detail ? `: ${detail}` : ''}${next ? `\n           next: ${next}` : ''}`);
  };
  const installer = WIN ? 'install.cmd' : './install.sh';

  step('Node.js and pnpm');
  if (versionAtLeast(process.version, MIN_NODE)) add('ok', 'Node.js', process.version);
  else add('problem', 'Node.js', `${process.version} is older than ${MIN_NODE.join('.')}`, `${installer}   (installs a supported Node, then sets up and starts Navyix)`);
  const first = run('pnpm --version', { quiet: true }), firstVersion = bareVersion(first.out);
  if (first.code === 0 && firstVersion) { PNPM = 'pnpm'; add('ok', 'pnpm', firstVersion); }
  else if (fix) {
    run(`corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate`, { quiet: true });
    const again = run('pnpm --version', { quiet: true }), v = bareVersion(again.out);
    if (again.code === 0 && v) { PNPM = 'pnpm'; add('fixed', 'pnpm', `enabled ${v} through corepack`); }
    else add('problem', 'pnpm', 'not usable and corepack could not provide it', `corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate   (or run ${installer})`);
  } else add('problem', 'pnpm', 'not usable', `corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate`);

  step('Configuration and files');
  const envFile = path.join(ROOT, '.env');
  if (existsSync(envFile)) add('ok', '.env', 'present');
  else if (existsSync(path.join(ROOT, '.env.example'))) {
    if (fix) { copyFileSync(path.join(ROOT, '.env.example'), envFile); add('fixed', '.env', 'created from .env.example (local development values, no secrets)'); }
    else add('problem', '.env', 'missing', 'node scripts/navyix.mjs doctor');
  } else add('problem', '.env', 'missing and .env.example is missing too', 'git checkout -- .env.example   (restore the example file), then rerun doctor');

  if (depsReady()) add('ok', 'dependencies', 'installed');
  else add('problem', 'dependencies', 'not installed or incomplete', 'node scripts/navyix.mjs setup');

  if (depsReady()) {
    if (prismaReady()) add('ok', 'Prisma client', 'generated');
    else if (fix) {
      const g = run(`${PNPM} --filter @navyix/api db:generate`, { quiet: true });
      if (g.code === 0 && prismaReady()) add('fixed', 'Prisma client', 'generated');
      else add('problem', 'Prisma client', 'could not be generated', `${PNPM} --filter @navyix/api db:generate`);
    } else add('problem', 'Prisma client', 'not generated', `${PNPM} --filter @navyix/api db:generate`);
  }

  if (assetsFresh()) add('ok', 'workbench assets', 'in sync with apps/web/workbench');
  else if (fix) {
    const s = run('node scripts/sync-workbench.mjs', { quiet: true });
    if (s.code === 0) add('fixed', 'workbench assets', 'synchronised from the canonical sources'); else add('problem', 'workbench assets', 'sync failed', 'node scripts/sync-workbench.mjs');
  } else add('problem', 'workbench assets', 'out of date', 'node scripts/sync-workbench.mjs');

  step('Running state and ports');
  const state = readState(), live = runningState();
  if (state && !live) add('fixed', 'state file', 'removed a stale state file (its processes had exited)');
  if (existsSync(LOCK)) {
    const other = Number(readFileSync(LOCK, 'utf8') || 0);
    if (other && alive(other)) add('info', 'start lock', `a start is in progress (pid ${other})`);
    else { rmSync(LOCK, { force: true }); add('fixed', 'start lock', 'removed a stale start lock'); }
  }
  const buildId = path.join(ROOT, 'apps/web/.next/BUILD_ID');
  if (existsSync(buildId) && !live) {
    if (fix) { rmSync(path.join(ROOT, 'apps/web/.next'), { recursive: true, force: true }); add('fixed', 'production build output', 'removed apps/web/.next (a production build makes the dev server answer HTTP 500); pnpm build recreates it'); }
    else add('problem', 'production build output', 'apps/web/.next holds a production build, which breaks the dev server', WIN ? 'rmdir /s /q apps\\web\\.next' : 'rm -rf apps/web/.next');
  } else add('ok', 'dev build output', existsSync(buildId) ? 'a production build exists and Navyix is running' : 'no stale production build');
  if (live) add('ok', 'services', `running: ${live.services.map(s => `${s.name} on ${s.port}`).join(', ')}`);
  else {
    const env = loadEnv(), want = { web: Number(env.WEB_PORT || DEFAULTS.web), api: Number(env.API_PORT || DEFAULTS.api) };
    for (const [name, port] of Object.entries(want)) {
      if (await isFree(port)) add('ok', `${name} port ${port}`, 'free');
      else {
        const alt = await pickPort(port + 1, Object.values(want));
        add('info', `${name} port ${port}`, `busy (another program holds it; it is left alone). Navyix will use ${alt} instead`, WIN ? `netstat -ano | findstr :${port}   (only to see who holds it)` : `lsof -i :${port}   (only to see who holds it)`);
      }
    }
  }

  step('Optional tools');
  const docker = run('docker --version', { quiet: true });
  add('info', 'Docker', docker.code === 0 ? `${docker.out.split(/\r?\n/)[0]} (only the acceptance labs and a local database need it; Navyix never touches containers it did not start)` : 'not installed (optional: only the acceptance labs and a local database need it)');
  checkDatabase();

  const problems = results.filter(r => r.status === 'problem'), fixed = results.filter(r => r.status === 'fixed');
  say(`\nDoctor summary: ${results.filter(r => r.status === 'ok').length} ok, ${fixed.length} fixed, ${problems.length} need you.`);
  if (problems.length) { say('Needs you:'); for (const p of problems) say(`  - ${p.name}: ${p.detail}${p.next ? `\n      run: ${p.next}` : ''}`); }
  return { results, code: problems.length ? 1 : 0 };
}

async function setup() {
  step('Checking prerequisites');
  if (!checkNode()) return 1;
  if (!ensurePnpm()) return 1;
  await checkRegistry();
  ensureEnvFile();
  step('Installing dependencies');
  if (depsReady()) ok('dependencies already present');
  else if (!installDeps()) return 1;
  step('Preparing generated assets');
  generatePrisma();
  const sync = run('node scripts/sync-workbench.mjs', { quiet: true });
  sync.code === 0 ? ok('workbench assets synced') : warn(`workbench sync failed: ${sync.out.slice(-200)}`);
  checkDatabase();
  say(`\nSetup complete. Start with: ${WIN ? 'start.cmd' : './navyix.sh start'}  (or: node scripts/navyix.mjs start)`);
  return 0;
}

// ---------- start / stop ----------
function acquireLock() {
  mkdirSync(RUN, { recursive: true });
  for (let i = 0; i < 2; i++) {
    try { writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); return true; }
    catch {
      const other = Number(readFileSync(LOCK, 'utf8') || 0);
      if (other && other !== process.pid && alive(other)) return false;
      rmSync(LOCK, { force: true });
    }
  }
  return false;
}
const releaseLock = () => rmSync(LOCK, { force: true });

function launch(name, cmd, cwd, env, port) {
  mkdirSync(LOGS, { recursive: true });
  const log = path.join(LOGS, `${name}.log`);
  const fd = openSync(log, 'w');
  const child = spawn(cmd, { cwd, shell: true, detached: true, windowsHide: true, stdio: ['ignore', fd, fd], env: { ...process.env, ...env } });
  child.unref();
  closeSync(fd);
  return { name, pid: child.pid, log, port, startedAt: new Date().toISOString() };
}

const tail = (file, n = 12) => { try { return readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).slice(-n).join('\n'); } catch { return ''; } };

async function waitReady(svc, url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(svc.pid)) return 'exited';
    if (await httpOk(url)) return 'ready';
    await sleep(1000);
  }
  return 'timeout';
}

async function start() {
  const running = runningState();
  if (running) {
    say('Navyix is already running. Only one instance is allowed; not starting another.');
    return printStatus(running);
  }
  if (!acquireLock()) { fail('Another start is in progress. Wait for it to finish.'); return 1; }
  try {
    if (!depsReady()) { warn('Dependencies missing; running setup first.'); const c = await setup(); if (c) return c; }
    else ensureEnvFile();
    const env = loadEnv();
    const want = { web: Number(env.WEB_PORT || DEFAULTS.web), api: Number(env.API_PORT || DEFAULTS.api) };
    for (let attempt = 1; attempt <= 3; attempt++) {
      step(`Starting services (attempt ${attempt}/3)`);
      const web = await pickPort(want.web, []);
      const api = await pickPort(want.api, [web]);
      if (web !== want.web) warn(`web port ${want.web} busy; using ${web}`);
      if (api !== want.api) warn(`api port ${want.api} busy; using ${api}`);
      const apiEnv = { API_PORT: String(api), API_HOST: '127.0.0.1', NODE_ENV: 'development' };
      const webEnv = { PORT: String(web), NEXT_PUBLIC_API_BASE_URL: `http://127.0.0.1:${api}`, NEXT_TELEMETRY_DISABLED: '1' };
      run('node scripts/sync-workbench.mjs', { quiet: true });
      // A production build (pnpm build) leaves BUILD_ID in .next; next dev then serves HTTP 500 from it.
      if (existsSync(path.join(ROOT, 'apps/web/.next/BUILD_ID'))) { warn('removing production build output in apps/web/.next so the dev server can start'); rmSync(path.join(ROOT, 'apps/web/.next'), { recursive: true, force: true }); }
      const services = [
        launch('api', `${PNPM} exec nest start --watch`, path.join(ROOT, 'apps/api'), apiEnv, api),
        launch('web', `${PNPM} exec next dev -p ${web}`, path.join(ROOT, 'apps/web'), webEnv, web)
      ];
      writeFileSync(STATE, JSON.stringify({ root: ROOT, startedAt: new Date().toISOString(), services }, null, 2));
      const [a, w] = await Promise.all([
        waitReady(services[0], `http://127.0.0.1:${api}/v1/health`, 90000),
        waitReady(services[1], `http://127.0.0.1:${web}/`, 120000)
      ]);
      if (a === 'ready' && w === 'ready') {
        ok(`api ready  http://127.0.0.1:${api}/v1/health`);
        ok(`web ready  http://127.0.0.1:${web}/   (workspace: /workspace)`);
        say(`\nStop with: ${WIN ? 'stop.cmd' : './navyix.sh stop'}  (or: node scripts/navyix.mjs stop)`);
        return 0;
      }
      const logs = `${tail(services[0].log)}\n${tail(services[1].log)}`;
      fail(`api: ${a}, web: ${w}`);
      for (const s of services) killTree(s.pid);
      clearState();
      await sleep(1500);
      // Automatic fixes keyed on what the logs say.
      if (/EADDRINUSE|address already in use/i.test(logs)) { warn('port conflict detected; choosing new ports'); want.web = web + 1; want.api = api + 1; continue; }
      if (/Cannot find module|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|nest: not found|next: not found/i.test(logs)) { warn('missing modules; reinstalling dependencies'); if (!installDeps()) return 1; continue; }
      if (/@prisma\/client|Prisma Client|did not initialize/i.test(logs)) { warn('prisma client problem; regenerating'); generatePrisma(); continue; }
      say(logs);
      if (attempt < 3) warn('unknown failure; retrying');
    }
    fail(`Startup failed. Logs: ${LOGS}`);
    return 1;
  } finally { releaseLock(); }
}

function stop() {
  const targets = readState()?.services || [];
  if (!targets.length) { say('Navyix is not running.'); clearState(); return 0; }
  for (const x of targets) if (alive(x.pid)) { killTree(x.pid); ok(`stopped ${x.name} (pid ${x.pid})`); }
  clearState();
  releaseLock();
  return 0;
}

function printStatus(s = runningState()) {
  if (!s) { say('Navyix is not running.'); return 0; }
  for (const x of s.services) say(`  ${x.name.padEnd(4)} pid ${x.pid} ${alive(x.pid) ? 'running' : 'DEAD'}  port ${x.port}  started ${x.startedAt}`);
  const p = Object.fromEntries(s.services.map(x => [x.name, x.port]));
  say(`\n  web  http://127.0.0.1:${p.web}/\n  api  http://127.0.0.1:${p.api}/v1/health\n  logs ${LOGS}`);
  return 0;
}

const cmd = process.argv[2] || 'help';
const table = {
  setup, install: setup, start,
  stop: async () => stop(),
  restart: async () => { stop(); await sleep(1500); return start(); },
  status: async () => printStatus(),
  doctor: async () => (await diagnose({ fix: !process.argv.includes('--check') })).code
};
if (!table[cmd]) { say('Usage: node scripts/navyix.mjs <setup|start|stop|restart|status|doctor [--check]>'); process.exit(cmd === 'help' ? 0 : 2); }
if (['start', 'restart'].includes(cmd)) {
  if (!versionAtLeast(process.version, MIN_NODE)) { fail(`Node >= ${MIN_NODE.join('.')} required.`); process.exit(1); }
  if (!ensurePnpm()) process.exit(1);
}
table[cmd]().then(c => process.exit(c || 0), e => { fail(e?.message || String(e)); process.exit(1); });
