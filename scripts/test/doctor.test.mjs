/**
 * `navyix doctor` in a throw-away checkout: it fixes what is safe (missing .env, stale production build, stale state and
 * lock files), leaves a busy port and the program that holds it alone, and reports what it cannot fix with the exact
 * next command. Runs a copy of the launcher against fixtures; nothing in the real checkout is touched.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

function checkout() {
  const dir = mkdtempSync(path.join(tmpdir(), 'navyix-doctor-'));
  mkdirSync(path.join(dir, 'scripts'));
  copyFileSync(path.join(root, 'scripts/navyix.mjs'), path.join(dir, 'scripts/navyix.mjs'));
  return dir;
}
const doctor = (dir, ...args) => { const r = spawnSync(process.execPath, ['scripts/navyix.mjs', 'doctor', ...args], { cwd: dir, encoding: 'utf8', timeout: 120000 }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };

test('doctor creates .env from .env.example, removes a stale production build and stale state, and reports the rest with next commands', () => {
  const dir = checkout();
  try {
    writeFileSync(path.join(dir, '.env.example'), 'WEB_PORT=3000\nAPI_PORT=4000\n');
    mkdirSync(path.join(dir, 'apps/web/.next'), { recursive: true }); writeFileSync(path.join(dir, 'apps/web/.next/BUILD_ID'), 'stale');
    mkdirSync(path.join(dir, '.navyix'), { recursive: true });
    writeFileSync(path.join(dir, '.navyix/state.json'), JSON.stringify({ root: dir, services: [{ name: 'web', pid: 2147483000, port: 3000 }] }));
    writeFileSync(path.join(dir, '.navyix/start.lock'), '2147483000');
    const r = doctor(dir);
    assert.ok(existsSync(path.join(dir, '.env')), r.out);
    assert.equal(readFileSync(path.join(dir, '.env'), 'utf8'), 'WEB_PORT=3000\nAPI_PORT=4000\n');
    assert.ok(!existsSync(path.join(dir, 'apps/web/.next')), 'stale production build removed');
    assert.ok(!existsSync(path.join(dir, '.navyix/state.json')), 'stale state removed'); assert.ok(!existsSync(path.join(dir, '.navyix/start.lock')), 'stale lock removed');
    assert.match(r.out, /\[fixed\] \.env/); assert.match(r.out, /\[fixed\] production build output/); assert.match(r.out, /\[fixed\] state file/); assert.match(r.out, /\[fixed\] start lock/);
    assert.match(r.out, /\[FAIL\]\s+dependencies/); assert.match(r.out, /run: node scripts\/navyix\.mjs setup/);
    assert.equal(r.code, 1, 'exit 1 while something still needs the user');
    assert.match(r.out, /Doctor summary: \d+ ok, [1-9]\d* fixed, [1-9]\d* need you\./);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('doctor --check changes nothing', () => {
  const dir = checkout();
  try {
    writeFileSync(path.join(dir, '.env.example'), 'WEB_PORT=3000\n');
    mkdirSync(path.join(dir, 'apps/web/.next'), { recursive: true }); writeFileSync(path.join(dir, 'apps/web/.next/BUILD_ID'), 'stale');
    const r = doctor(dir, '--check');
    assert.ok(!existsSync(path.join(dir, '.env')) && existsSync(path.join(dir, 'apps/web/.next/BUILD_ID')), r.out);
    assert.match(r.out, /\[FAIL\]\s+production build output/); assert.match(r.out, /(rm -rf apps\/web\/\.next|rmdir \/s \/q apps\\web\\\.next)/);
    assert.equal(r.code, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('doctor leaves a busy port and its owner alone and says Navyix will use another port', async () => {
  const holder = net.createServer(); await new Promise(resolve => holder.listen(0, '127.0.0.1', resolve));
  const { port } = holder.address();
  const dir = checkout();
  try {
    writeFileSync(path.join(dir, '.env'), `WEB_PORT=${port}\nAPI_PORT=${port + 100}\n`);
    const r = await new Promise(resolve => {
      const child = spawnSync(process.execPath, ['scripts/navyix.mjs', 'doctor', '--check'], { cwd: dir, encoding: 'utf8', timeout: 120000 });
      resolve({ out: `${child.stdout}${child.stderr}` });
    });
    assert.match(r.out, new RegExp(`web port ${port}: busy \\(another program holds it; it is left alone\\)`));
    assert.ok(holder.listening, 'the other program was not disturbed');
  } finally { holder.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('doctor never installs anything globally or touches containers', () => {
  const source = readFileSync(path.join(root, 'scripts/navyix.mjs'), 'utf8');
  assert.ok(!/npm (install|i)\s+(-g|--global)/.test(source), 'no global npm install');
  assert.ok(!/run\(\s*[`'"]docker\s+(rm|stop|kill|run|compose|container|network|volume)/.test(source), 'no container commands are executed');
  assert.ok(/run\('docker --version'/.test(source), 'docker is only probed for its version');
});
