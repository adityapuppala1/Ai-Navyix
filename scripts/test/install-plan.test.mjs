/**
 * Detection and plan logic of the one-click installers, exercised with --dry-run and injected platform data
 * (NAVYIX_INSTALL_TEST=1 hooks). Dry runs change nothing. This proves the plan the scripts print for each
 * platform shape; it does not prove that macOS or any specific Linux distribution installed Node for real.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const has = (cmd, args = ['--version']) => spawnSync(cmd, args, { encoding: 'utf8' }).status === 0;
const HAS_SH = has('sh', ['-c', 'exit 0']);
const PWSH = ['pwsh', 'powershell'].find(c => has(c, ['-NoProfile', '-Command', 'exit 0']));

const osrelease = (text) => { const file = path.join(mkdtempSync(path.join(tmpdir(), 'navyix-osr-')), 'os-release'); writeFileSync(file, text); return file; };
const UBUNTU = osrelease('ID=ubuntu\nID_LIKE=debian\nPRETTY_NAME="Ubuntu 24.04 LTS"\n');
const FEDORA = osrelease('ID=fedora\nPRETTY_NAME="Fedora Linux 41"\n');
const ARCH = osrelease('ID=arch\nPRETTY_NAME="Arch Linux"\n');
const ALPINE = osrelease('ID=alpine\nPRETTY_NAME="Alpine Linux v3.20"\n');

function sh(env, ...args) {
  const r = spawnSync('sh', ['install.sh', ...args], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, NAVYIX_INSTALL_TEST: '1', ...env }, input: '' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const linux = (extra = {}) => ({ NAVYIX_INSTALL_OS: 'Linux', NAVYIX_INSTALL_ARCH: 'x86_64', NAVYIX_OS_RELEASE: UBUNTU, NAVYIX_FAKE_HAVE: 'apt-get sudo curl tar sha256sum', NAVYIX_FAKE_UID: '1000', NAVYIX_FAKE_NODE_VERSION: '', NAVYIX_FAKE_CANDIDATE: '18.19.1', NAVYIX_FAKE_WSL: '0', ...extra });
const NOT_ON_PATH = '.navyix/runtime';

test('install.sh: Ubuntu whose apt only offers an old Node falls back to the verified official tarball', { skip: !HAS_SH }, () => {
  const r = sh(linux(), '--dry-run');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Ubuntu 24\.04 LTS, x86_64 \(linux\/x64\)/); assert.match(r.out, /Package manager: apt/); assert.match(r.out, /sudo is available/);
  assert.match(r.out, /not found \(needs >= 22\.\d+\.\d+\)/);
  assert.match(r.out, /node-v22\.x-linux-x64\.tar\.gz from https:\/\/nodejs\.org\/dist\/latest-v22\.x\//); assert.match(r.out, /SHASUMS256/); assert.match(r.out, /apt offers Node 18\.19\.1 which is older/);
  assert.match(r.out, /Dry run: nothing was changed/);
  assert.ok(!r.out.includes('apt-get install'));
});
test('install.sh: apt with a recent enough candidate uses sudo apt-get; root does not need sudo', { skip: !HAS_SH }, () => {
  const viaSudo = sh(linux({ NAVYIX_FAKE_CANDIDATE: '22.17.0' }), '--dry-run');
  assert.match(viaSudo.out, /sudo apt-get update && sudo apt-get install -y nodejs npm/);
  const asRoot = sh(linux({ NAVYIX_FAKE_CANDIDATE: '22.17.0', NAVYIX_FAKE_UID: '0', NAVYIX_FAKE_HAVE: 'apt-get curl tar sha256sum' }), '--dry-run');
  assert.match(asRoot.out, /running as root/); assert.match(asRoot.out, /1\. Install Node\.js with apt:   apt-get update && apt-get install -y nodejs npm/);
});
test('install.sh: dnf, pacman and zypper families are recognised', { skip: !HAS_SH }, () => {
  const dnf = sh(linux({ NAVYIX_OS_RELEASE: FEDORA, NAVYIX_FAKE_HAVE: 'dnf sudo', NAVYIX_FAKE_CANDIDATE: '22.20.0' }), '--dry-run');
  assert.match(dnf.out, /Package manager: dnf/); assert.match(dnf.out, /sudo dnf install -y nodejs npm/);
  const pac = sh(linux({ NAVYIX_OS_RELEASE: ARCH, NAVYIX_FAKE_HAVE: 'pacman sudo', NAVYIX_FAKE_CANDIDATE: '24.1.0' }), '--dry-run');
  assert.match(pac.out, /sudo pacman -S --noconfirm --needed nodejs npm/);
  const zyp = sh(linux({ NAVYIX_OS_RELEASE: osrelease('ID=opensuse-leap\nID_LIKE="suse opensuse"\n'), NAVYIX_FAKE_HAVE: 'zypper sudo', NAVYIX_FAKE_CANDIDATE: '22.16.0' }), '--dry-run');
  assert.match(zyp.out, /Package manager: zypper/); assert.match(zyp.out, /zypper --non-interactive install nodejs22 npm22/);
});
test('install.sh: no package manager, or no root and no sudo, or --user-local, all use the user-local tarball', { skip: !HAS_SH }, () => {
  const none = sh(linux({ NAVYIX_OS_RELEASE: ALPINE, NAVYIX_FAKE_HAVE: 'curl tar sha256sum' }), '--dry-run');
  assert.match(none.out, /Package manager: none/); assert.match(none.out, /no supported package manager found/); assert.match(none.out, new RegExp(NOT_ON_PATH.replace('/', '[\\\\/]')));
  const noAdmin = sh(linux({ NAVYIX_FAKE_HAVE: 'apt-get curl tar sha256sum', NAVYIX_FAKE_CANDIDATE: '22.17.0' }), '--dry-run');
  assert.match(noAdmin.out, /not root, no sudo/); assert.match(noAdmin.out, /no root access and no sudo/);
  const local = sh(linux({ NAVYIX_FAKE_CANDIDATE: '22.17.0' }), '--dry-run', '--user-local');
  assert.match(local.out, /--user-local requested/); assert.ok(!local.out.includes('apt-get install'));
});
test('install.sh: arm64 selects the arm64 build and WSL is reported', { skip: !HAS_SH }, () => {
  const r = sh(linux({ NAVYIX_INSTALL_ARCH: 'aarch64', NAVYIX_FAKE_WSL: '1' }), '--dry-run');
  assert.match(r.out, /linux\/arm64/); assert.match(r.out, /node-v22\.x-linux-arm64\.tar\.gz/); assert.match(r.out, /running under WSL/);
});
test('install.sh: macOS uses Homebrew when present and the darwin tarball otherwise', { skip: !HAS_SH }, () => {
  const mac = { NAVYIX_INSTALL_OS: 'Darwin', NAVYIX_INSTALL_ARCH: 'arm64', NAVYIX_FAKE_UID: '501', NAVYIX_FAKE_NODE_VERSION: '', NAVYIX_FAKE_WSL: '0' };
  const brew = sh({ ...mac, NAVYIX_FAKE_HAVE: 'brew curl tar shasum' }, '--dry-run');
  assert.match(brew.out, /Package manager: brew/); assert.match(brew.out, /brew install node/); assert.match(brew.out, /\(macos\/arm64\)/);
  const bare = sh({ ...mac, NAVYIX_FAKE_HAVE: 'curl tar shasum' }, '--dry-run');
  assert.match(bare.out, /node-v22\.x-darwin-arm64\.tar\.gz/);
});
test('install.sh: an adequate Node means nothing to install; an old Node is called out', { skip: !HAS_SH }, () => {
  const ok = sh(linux({ NAVYIX_FAKE_NODE_VERSION: '24.18.0' }), '--dry-run');
  assert.match(ok.out, /v24\.18\.0 \(needs >= 22\.\d+\.\d+\): OK/); assert.match(ok.out, /nothing to install/); assert.ok(!ok.out.includes('Download Node.js'));
  const old = sh(linux({ NAVYIX_FAKE_NODE_VERSION: '20.11.0' }), '--dry-run');
  assert.match(old.out, /v20\.11\.0 is too old/);
  const edge = sh(linux({ NAVYIX_FAKE_NODE_VERSION: '22.16.0' }), '--dry-run');
  assert.match(edge.out, /OK/);
});
test('install.sh: Docker is only reported, never installed', { skip: !HAS_SH }, () => {
  const without = sh(linux(), '--dry-run');
  assert.match(without.out, /Docker:\s+not found\. Optional/); assert.match(without.out, /NOT installed by this script/); assert.ok(!/docker\s+(install|run)/.test(without.out.replace(/docker\.com[^\n]*/g, '')));
  const withDocker = sh(linux({ NAVYIX_FAKE_HAVE: 'apt-get sudo curl tar sha256sum docker' }), '--dry-run');
  assert.match(withDocker.out, /Docker:\s+found/);
});
test('install.sh: clear exit codes for unsupported platforms, bad options and missing consent', { skip: !HAS_SH }, () => {
  assert.equal(sh(linux({ NAVYIX_INSTALL_ARCH: 'riscv64' }), '--dry-run').code, 3);
  assert.equal(sh(linux({ NAVYIX_INSTALL_OS: 'FreeBSD' }), '--dry-run').code, 3);
  assert.equal(sh(linux(), '--nonsense').code, 2);
  const noConsent = sh(linux());
  assert.equal(noConsent.code, 4); assert.match(noConsent.out, /Re-run with --yes/);
  assert.equal(sh(linux(), '--help').code, 0);
});
test('install.sh --dry-run creates nothing and the plan never mentions npm -g, secrets or other projects', { skip: !HAS_SH }, () => {
  const before = existsSync(path.join(root, '.navyix/runtime/node'));
  const r = sh(linux(), '--dry-run');
  assert.equal(existsSync(path.join(root, '.navyix/runtime/node')), before);
  assert.ok(!/npm (install|i) (-g|--global)/.test(r.out)); assert.match(r.out, /Not touched: other projects' containers or ports/);
});

function ps(env, ...args) {
  const r = spawnSync(PWSH, ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'install.ps1', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, NAVYIX_INSTALL_TEST: '1', ...env }, input: '' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const win = (extra = {}) => ({ NAVYIX_FAKE_ARCH: 'AMD64', NAVYIX_FAKE_HAVE: 'winget docker', NAVYIX_FAKE_ADMIN: '0', NAVYIX_FAKE_NODE_VERSION: '', ...extra });
test('install.ps1: winget path, zip fallback without winget, arm64 and admin reporting', { skip: !PWSH }, () => {
  const w = ps(win(), '--dry-run');
  assert.equal(w.code, 0, w.out); assert.match(w.out, /\(windows\/x64\)/); assert.match(w.out, /winget install -e --id OpenJS\.NodeJS\.LTS/); assert.match(w.out, /Dry run: nothing was changed/); assert.match(w.out, /Docker:\s+found/);
  const z = ps(win({ NAVYIX_FAKE_HAVE: '' }), '--dry-run');
  assert.match(z.out, /node-v22\.x-win-x64\.zip/); assert.match(z.out, /winget is not available/); assert.match(z.out, /SHASUMS256/); assert.match(z.out, /Docker:\s+not found\. Optional/);
  const arm = ps(win({ NAVYIX_FAKE_ARCH: 'ARM64', NAVYIX_FAKE_ADMIN: '1' }), '--dry-run');
  assert.match(arm.out, /windows\/arm64/); assert.match(arm.out, /administrator/);
  const local = ps(win(), '--dry-run', '--user-local');
  assert.match(local.out, /--user-local requested/);
});
test('install.ps1: adequate Node, old Node, and exit codes', { skip: !PWSH }, () => {
  assert.match(ps(win({ NAVYIX_FAKE_NODE_VERSION: '24.18.0' }), '--dry-run').out, /nothing to install/);
  assert.match(ps(win({ NAVYIX_FAKE_NODE_VERSION: '20.1.0' }), '--dry-run').out, /v20\.1\.0 is too old/);
  assert.equal(ps(win({ NAVYIX_FAKE_ARCH: 'x86' }), '--dry-run').code, 3);
  assert.equal(ps(win(), '--bogus').code, 2);
  assert.equal(ps(win()).code, 4);
});
