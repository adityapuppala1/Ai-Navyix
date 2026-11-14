import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseArgs, PURGE, COOLING_OFF_HOURS, processDeletion } from '../../apps/api/scripts/process-deletion-request.mjs';
import * as erasure from '../../apps/api/scripts/process-member-erasure.mjs';
const read = name => readFile(new URL('../../' + name, import.meta.url), 'utf8');
const id = '11111111-1111-4111-8111-111111111111', org = '22222222-2222-4222-8222-222222222222';
const env = { MIGRATION_DATABASE_URL: 'postgresql://admin@localhost/db' };

test('deletion script defaults to a dry run and needs every confirmation to execute', () => {
  assert.deepEqual(parseArgs(['--request', id], env), { request: id, execute: false, confirmSlug: null, allowEarly: false });
  const ok = parseArgs(['--request', id, '--execute', '--confirm-slug', 'acme-co'], { ...env, CONFIRM_ORG_DELETION: org });
  assert.equal(ok.execute, true); assert.equal(ok.confirmSlug, 'acme-co');
  for (const [args, extra] of [
    [[], {}], [['--request', 'nope'], {}], [['--request', id], { MIGRATION_DATABASE_URL: '' }],
    [['--request', id, '--execute'], { CONFIRM_ORG_DELETION: org }],
    [['--request', id, '--execute', '--confirm-slug', 'acme'], {}],
    [['--request', id, '--execute', '--confirm-slug', 'acme'], { CONFIRM_ORG_DELETION: 'yes' }],
    [['--request', id, '--confirm-slug', 'acme'], { CONFIRM_ORG_DELETION: org }],
    [['--request', id, '--allow-early'], {}], [['--request', id, '--request', id], {}], [['--request', id, '--force'], {}]
  ]) assert.throws(() => parseArgs(args, { ...env, ...extra }), /Usage/, JSON.stringify(args));
  assert.equal(COOLING_OFF_HOURS, 72);
});
test('every purge statement is scoped to one organization and ordered child-first', () => {
  for (const [, sql] of PURGE) assert.match(sql, /^DELETE FROM [\w."]+ WHERE (?:"orgId"|org_id|id)=\$1::uuid$/);
  const order = PURGE.map(([name]) => name);
  assert.ok(order.indexOf('Membership') > order.indexOf('WorkflowCommand'));
  assert.ok(order.indexOf('Membership') > order.indexOf('GitHubObservation'));
  assert.ok(order.indexOf('Project') > order.indexOf('WorkflowState'));
  for (const table of ['navyix_ci.delivery', 'navyix_ci.request', 'navyix_ci.registration']) assert.ok(order.indexOf(table) >= 0 && order.indexOf(table) < order.indexOf('Project'), table);
  assert.ok(order.indexOf('navyix_ci.delivery') < order.indexOf('navyix_ci.registration'), 'deliveries reference registrations');
  for (const table of ['navyix_byok.usage', 'navyix_byok.request', 'navyix_byok.price', 'navyix_byok.credential']) assert.ok(order.indexOf(table) >= 0 && order.indexOf(table) < order.indexOf('Project'), table);
  assert.ok(order.indexOf('navyix_ai.approval') < order.indexOf('navyix_byok.credential'), 'approvals reference BYOK credentials');
  assert.equal(order.at(-1), 'Organization');
  assert.ok(order.indexOf('navyix_lifecycle.erasure_request') >= 0 && order.indexOf('navyix_lifecycle.erasure_request') < order.indexOf('Membership'));
});
test('processing refuses an RLS-subject (application) login before reading any request', async () => {
  const calls = [];
  const db = { $transaction: async fn => fn({ $queryRawUnsafe: async sql => { calls.push(sql); return [{ exempt: false }]; }, $executeRawUnsafe: async () => { throw new Error('must not write'); } }) };
  await assert.rejects(processDeletion(db, { request: id, execute: true, confirmSlug: 'x' }, { confirmOrg: org }), /RLS-exempt/);
  assert.equal(calls.length, 1);
});
test('lifecycle routes are opt-in, require the authenticated API, and the page requires both web flags', async () => {
  const main = await read('apps/api/src/main.ts');
  assert.match(main, /NAVYIX_LIFECYCLE_ENABLED must be true or false/);
  assert.match(main, /if \(lifecycleEnabled === 'true' && enabled !== 'true'\) throw new Error/);
  assert.match(main, /await lifecycleRepository\.assertRuntime\(\);/);
  const page = await read('apps/web/app/workspace/members/page.tsx');
  assert.match(page, /NAVYIX_BROWSER_ENABLED !== 'true' \|\| process\.env\.NAVYIX_LIFECYCLE_ENABLED !== 'true'/);
  const sync = await read('scripts/sync-workbench.mjs');
  assert.match(sync, /lifecycle-client\.mjs/); assert.doesNotMatch(sync, /lifecycle-route|lifecycle\.mjs'/);
});

const user = '33333333-3333-4333-8333-333333333333';
test('member erasure script defaults to a dry run and needs the organization and member confirmations to execute', () => {
  assert.deepEqual(erasure.parseArgs(['--request', id], env), { request: id, execute: false, confirmUser: null, allowEarly: false });
  const ok = erasure.parseArgs(['--request', id, '--execute', '--confirm-user', user], { ...env, CONFIRM_MEMBER_ERASURE: org });
  assert.equal(ok.execute, true); assert.equal(ok.confirmUser, user);
  for (const [args, extra] of [
    [[], {}], [['--request', 'nope'], {}], [['--request', id], { MIGRATION_DATABASE_URL: '' }],
    [['--request', id, '--execute'], { CONFIRM_MEMBER_ERASURE: org }],
    [['--request', id, '--execute', '--confirm-user', user], {}],
    [['--request', id, '--execute', '--confirm-user', user], { CONFIRM_MEMBER_ERASURE: 'yes' }],
    [['--request', id, '--execute', '--confirm-user', 'someone@example.test'], { CONFIRM_MEMBER_ERASURE: org }],
    [['--request', id, '--confirm-user', user], { CONFIRM_MEMBER_ERASURE: org }],
    [['--request', id, '--allow-early'], {}], [['--request', id, '--request', id], {}], [['--request', id, '--force'], {}]
  ]) assert.throws(() => erasure.parseArgs(args, { ...env, ...extra }), /Usage/, JSON.stringify(args));
  assert.equal(erasure.COOLING_OFF_HOURS, 72);
});
test('member erasure refuses an RLS-subject login before reading any request, and never edits or deletes audit rows', async () => {
  const calls = [];
  const db = { $transaction: async fn => fn({ $queryRawUnsafe: async sql => { calls.push(sql); return [{ exempt: false }]; }, $executeRawUnsafe: async () => { throw new Error('must not write'); } }) };
  await assert.rejects(erasure.processErasure(db, { request: id, execute: true, confirmUser: user }, { confirmOrg: org }), /RLS-exempt/);
  assert.equal(calls.length, 1);
  const source = await read('apps/api/scripts/process-member-erasure.mjs');
  assert.doesNotMatch(source, /UPDATE public."AuditEvent"|DELETE FROM/i, 'audit history is append-only and nothing is deleted');
  assert.match(source, /INSERT INTO public."AuditEvent"/);
  assert.match(source, /FROM navyix_ci.registration/, 'CI registrations are accounted for in the erasure receipt');
  assert.doesNotMatch(source, /UPDATE navyix_ci./, 'CI provenance is never rewritten');
  assert.match(source, /FROM navyix_byok.credential/); assert.match(source, /FROM navyix_byok.usage/);
  assert.doesNotMatch(source, /UPDATE navyix_byok./, 'AI usage rows and keys are never rewritten by erasure');
});
