import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { RELEASES, APP_VERSION } from '../../apps/web/workbench/releases.mjs';
import { expectedFiles } from '../release-notes.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const normalise = text => text.replace(/\r\n/g, '\n');

test('CHANGELOG.md and docs/releases/*.md match the release data (run: node scripts/release-notes.mjs)', async () => {
  for (const file of await expectedFiles()) {
    const actual = normalise(await readFile(path.join(root, file.path), 'utf8').catch(() => ''));
    assert.equal(actual, file.text, `${file.path} drifted from apps/web/workbench/releases.mjs. Run: node scripts/release-notes.mjs`);
  }
});

test('the current version is the first release and every workspace package.json carries it', async () => {
  assert.equal(RELEASES[0].version, APP_VERSION);
  for (const manifest of ['package.json', 'apps/web/package.json', 'apps/api/package.json', 'packages/browser-session/package.json', 'packages/policy/package.json', 'packages/server/package.json']) {
    assert.equal(JSON.parse(await readFile(path.join(root, manifest), 'utf8')).version, APP_VERSION, `${manifest} version`);
  }
});

test('release data is well formed: semver, dates, newest first, and every entry lists what is not proven', () => {
  const key = v => v.split('.').map(Number);
  for (let i = 0; i < RELEASES.length; i++) {
    const r = RELEASES[i];
    assert.match(r.version, /^\d+\.\d+\.\d+$/); assert.match(r.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(r.highlights.length >= 1 && r.limits.length >= 1, `${r.version} needs highlights and limits`);
    if (i) { const a = key(RELEASES[i - 1].version), b = key(r.version); assert.ok(a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] > b[2]))), 'newest first'); assert.ok(RELEASES[i - 1].date >= r.date, 'dates do not go backwards'); }
  }
});

test('pre-1.0 releases never claim acceptance, and the current one keeps the honest limits visible', () => {
  const current = RELEASES[0];
  assert.ok(Number(current.version.split('.')[0]) < 1);
  const limits = current.limits.join(' ');
  for (const needle of [/gate/i, /No real AI provider/, /No real CI provider|real CI provider/, /Safari/, /screen reader/, /macOS/]) assert.match(limits, needle);
  for (const r of RELEASES) assert.doesNotMatch(r.highlights.join(' '), /production[- ]ready|production accepted|fully tested/i, `${r.version} must not overclaim`);
});
