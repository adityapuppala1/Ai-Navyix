import test from 'node:test';
import assert from 'node:assert/strict';
import { kit } from '../../apps/web/workbench/ui-kit.mjs';

test('escapes untrusted text in every string component', () => {
  const evil = '<img src=x onerror=1>';
  for (const html of [kit.badge(evil), kit.emptyState({ title: evil, description: evil }), kit.breadcrumb([{ label: evil }]), kit.avatar(evil)]) assert.ok(!html.includes('<img'), html);
});
test('status badges always carry a text label and an icon', () => {
  const html = kit.badge('Blocked', 'bad');
  assert.match(html, /<span>Blocked<\/span>/); assert.match(html, /<svg/); assert.match(html, /pill bad/);
});
test('no component emits inline style attributes (CSP style-src self)', () => {
  const all = [kit.button({ label: 'A', variant: 'primary' }), kit.card({ title: 't', body: 'b' }), kit.progress({ value: 3, max: 4 }), kit.gauge({ value: 1, max: 2 }), kit.field({ label: 'L', name: 'n' }), kit.toggle({ label: 'T', name: 't' }), kit.tabs({ id: 'x', items: [{ id: 'a', label: 'A' }], active: 'a' }), kit.accordion({ id: 'y', items: [{ title: 'T' }] }), kit.dateField({ label: 'D', name: 'd' })].join('');
  assert.doesNotMatch(all, /\sstyle=/);
});
test('icon button without a label gets an accessible name', () => assert.match(kit.button({ icon: 'bell', title: 'Notifications' }), /aria-label="Notifications"/));
test('table model filters, sorts stably and paginates', () => {
  const rows = [{ n: 'b10' }, { n: 'a2' }, { n: 'b2' }, { n: 'a10' }, { n: 'c' }];
  const columns = [{ key: 'n' }];
  assert.deepEqual(kit.tableModel(rows, { sort: { key: 'n', dir: 'asc' }, columns, pageSize: 10 }).rows.map(r => r.n), ['a2', 'a10', 'b2', 'b10', 'c']);
  assert.deepEqual(kit.tableModel(rows, { sort: { key: 'n', dir: 'desc' }, columns, pageSize: 2, page: 2 }).rows.map(r => r.n), ['b2', 'a10']);
  const f = kit.tableModel(rows, { query: 'B', searchKeys: ['n'], pageSize: 1, page: 9 });
  assert.equal(f.total, 2); assert.equal(f.pages, 2); assert.equal(f.page, 2);
  assert.equal(kit.tableModel([], {}).from, 0);
});
test('table html has sortable headers with aria-sort and an empty state', () => {
  const t = kit.createTable({ id: 't', label: 'Things', rows: () => [], columns: [{ key: 'n', label: 'Name', sortable: true }], searchKeys: ['n'], empty: '<p>None</p>' });
  const html = t.html(); assert.match(html, /aria-sort="none"/); assert.match(html, /None/);
  t.state.query = 'zzz'; assert.match(t.html(), /No matches/);
});
test('date helpers validate real calendar dates', () => {
  assert.equal(kit.parseIso('2024-02-30'), null); assert.ok(kit.parseIso('2024-02-29'));
  const m = kit.monthMatrix(2024, 1); assert.equal(m.length, 6); assert.equal(m[0].length, 7); assert.equal(kit.isoDate(m[0][0]), '2024-01-29');
});
test('command palette ranking groups results and requires all tokens', () => {
  const items = [{ id: 1, group: 'Navigate', label: 'Builds' }, { id: 2, group: 'Requirements', label: 'REQ-001 · Reject reused codes', keywords: 'otp' }, { id: 3, group: 'Actions', label: 'Export project JSON' }];
  const g = kit.rankItems('reject codes', items); assert.equal(g.length, 1); assert.equal(g[0].items[0].id, 2);
  assert.equal(kit.rankItems('zzz', items).length, 0); assert.ok(kit.rankItems('', items).length >= 3);
});
test('icon set covers every shell icon', () => { for (const n of ['dashboard', 'search', 'bell', 'sun', 'moon', 'calendar', 'chevron-right', 'x']) assert.ok(kit.icons.includes(n), n); });

test('tour steps are filtered and worded by role; an unknown role (local preview) sees every step', () => {
  const steps = [
    { id: 'a', title: 'A', text: 'for all' },
    { id: 'b', title: 'B', text: 'owner step', roles: ['OWNER'] },
    { id: 'c', title: 'C', text: 'default', byRole: { VIEWER: 'viewer wording' } }
  ];
  assert.deepEqual(kit.tourFilter(steps, 'OWNER').map(s => s.id), ['a', 'b', 'c']);
  assert.deepEqual(kit.tourFilter(steps, 'VIEWER').map(s => s.id), ['a', 'c']);
  assert.equal(kit.tourFilter(steps, 'viewer').find(s => s.id === 'c').text, 'viewer wording');
  assert.equal(kit.tourFilter(steps, 'OWNER').find(s => s.id === 'c').text, 'default');
  assert.deepEqual(kit.tourFilter(steps, null).map(s => s.id), ['a', 'b', 'c']);
  assert.deepEqual(kit.tourFilter(undefined, 'OWNER'), []);
});
test('tour memory works without storage and offers a page once per user', () => {
  assert.equal(kit.tourStore.shouldOffer('team', 'ana@northwind.example'), true);
  kit.tourStore.set('team', 'ana@northwind.example', 'offered');
  assert.equal(kit.tourStore.shouldOffer('team', 'ana@northwind.example'), false);
  assert.equal(kit.tourStore.shouldOffer('team', 'li@northwind.example'), true);
  assert.equal(kit.tourStore.shouldOffer('members', 'ana@northwind.example'), true);
  kit.tourStore.clear('team', 'ana@northwind.example');
  assert.equal(kit.tourStore.shouldOffer('team', 'ana@northwind.example'), true);
  globalThis.__navyixTourOff = true;
  try { assert.equal(kit.tourStore.shouldOffer('new-page', 'x'), false); } finally { delete globalThis.__navyixTourOff; }
});
test('version comparison drives the What is new dot', () => {
  assert.equal(kit.isNewer('0.9.0', null), true);
  assert.equal(kit.isNewer('0.9.0', '0.4.0'), true);
  assert.equal(kit.isNewer('0.9.0', '0.9.0'), false);
  assert.equal(kit.isNewer('0.9.1', '0.9.0'), true);
  assert.equal(kit.isNewer('0.9.0', '1.0.0'), false);
  assert.equal(kit.isNewer('0.10.0', '0.9.0'), true);
});
test('release notes render escaped text with a not-proven list', () => {
  const html = kit.releaseNotes([{ version: '1.2.3', date: '2026-01-02', name: 'N<b>', summary: 'S', highlights: ['<img src=x onerror=1>'], limits: ['L'] }], { current: '1.2.3' });
  assert.ok(!html.includes('<img') && !html.includes('N<b>'));
  assert.match(html, /Version 1\.2\.3/); assert.match(html, /What is not proven/); assert.match(html, /Current/);
});
test('whole-app tour chain only matches the current page and advances', () => {
  const store = new Map(); globalThis.sessionStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  try {
    assert.equal(kit.tourChain.at('/workspace'), null);
    kit.tourChain.start(['/workspace', '/workspace/team']);
    assert.deepEqual(kit.tourChain.at('/workspace'), { next: '/workspace/team' });
    assert.equal(kit.tourChain.at('/workspace/team'), null);
    kit.tourChain.advance();
    assert.deepEqual(kit.tourChain.at('/workspace/team'), { next: null });
    kit.tourChain.clear(); assert.equal(kit.tourChain.at('/workspace/team'), null);
  } finally { delete globalThis.sessionStorage; }
});
