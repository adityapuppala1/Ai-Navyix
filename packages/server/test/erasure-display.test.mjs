import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
const dir = new URL('../../../apps/api/prisma/migrations/', import.meta.url);
const sql = await readFile(new URL('202611140011_erasure_display/migration.sql', dir), 'utf8');
const previous = name => readFile(new URL(`${name}/migration.sql`, dir), 'utf8');
const fn = (text, head) => { const i = text.indexOf(head); assert.ok(i >= 0, head); return text.slice(i, text.indexOf('END $$;', i)); };

test('erasure display migration: additive, after 202611140010, one guarded helper, no table/policy/data change', async () => {
  const names = (await readdir(dir)).filter(n => /^\d{12}_/.test(n)).sort();
  const at = names.indexOf('202611140011_erasure_display');
  assert.ok(at > 0, 'migration present');
  assert.equal(names[at - 1], '202611140010_lifecycle_remainders');
  // Outside the function bodies the migration only creates the helper and re-asserts owners and grants.
  const outside = sql.replace(/AS \$\$[\s\S]*?END \$\$;/g, '');
  assert.doesNotMatch(outside, /\bDROP\b|DELETE FROM|\bTRUNCATE\b|CREATE TABLE|ALTER TABLE|CREATE POLICY|\bUPDATE\b|\bINSERT\b/i);
  assert.match(sql, /CREATE FUNCTION navyix_lifecycle\.member_email\(p_org uuid, p_user uuid, p_email text\) RETURNS text\s*LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET row_security=on/);
  assert.match(sql, /REVOKE ALL ON FUNCTION navyix_lifecycle\.member_email\(uuid,uuid,text\) FROM PUBLIC;/);
  assert.match(sql, /ALTER FUNCTION navyix_lifecycle\.member_email\(uuid,uuid,text\) OWNER TO navyix_lifecycle_executor;/);
  // EXECUTE only for the two NOLOGIN executors whose definer functions need it - never the runtime role or PUBLIC.
  const grants = sql.match(/GRANT EXECUTE ON FUNCTION navyix_lifecycle\.member_email[^;]*;/g);
  assert.deepEqual(grants, ['GRANT EXECUTE ON FUNCTION navyix_lifecycle.member_email(uuid,uuid,text) TO navyix_team_executor,navyix_ai_executor;']);
  assert.doesNotMatch(sql, /GRANT [^;]*ON (TABLE )?navyix_lifecycle\.erasure_request/);
  assert.doesNotMatch(sql, /GRANT [^;]*navyix_\w+_executor TO/);
  assert.match(sql, /GRANT USAGE ON SCHEMA navyix_lifecycle TO navyix_team_executor,navyix_ai_executor;/);
  // Refuses an organization other than the one bound in this transaction, so it can never probe another tenant.
  const helper = fn(sql, 'CREATE FUNCTION navyix_lifecycle.member_email');
  assert.match(helper, /p_org::text IS DISTINCT FROM current_setting\('navyix\.org_id',true\)[\s\S]*ERRCODE='42501'/);
  assert.match(helper, /e\.org_id=p_org AND e\.user_id=p_user AND e\.state='completed'/);
  assert.match(helper, /RETURN 'erased-'\|\|replace\(p_user::text,'-',''\)\|\|'@erased\.invalid';/);
});

test('every replaced function keeps owner, signature, SECURITY DEFINER, search_path and the single runtime EXECUTE grant', () => {
  for (const [name, args, owner, path] of [['navyix_team.directory', 'uuid,uuid,integer', 'navyix_team_executor', 'pg_catalog'],
    ['navyix_ai.execute', 'text,uuid,jsonb,uuid', 'navyix_ai_executor', 'pg_catalog,pg_temp'],
    ['navyix_lifecycle.execute', 'text,uuid,jsonb,uuid', 'navyix_lifecycle_executor', 'pg_catalog,pg_temp']]) {
    const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(sql, new RegExp(`CREATE OR REPLACE FUNCTION ${esc(name)}\\([^)]*\\) RETURNS jsonb\\s*LANGUAGE plpgsql SECURITY DEFINER SET search_path=${esc(path)} SET row_security=on`), name);
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION ${esc(name)}\\(${args}\\) FROM PUBLIC;`), name);
    assert.match(sql, new RegExp(`ALTER FUNCTION ${esc(name)}\\(${args}\\) OWNER TO ${owner};`), name);
    assert.deepEqual(sql.match(new RegExp(`GRANT EXECUTE ON FUNCTION ${esc(name)}\\(${args}\\)[^;]*;`, 'g')), [`GRANT EXECUTE ON FUNCTION ${name}(${args}) TO navyix_runtime;`]);
  }
});

test('the replaced bodies differ from their previous definitions ONLY by the email expressions', async () => {
  const pairs = [
    [await previous('202611120003_project_team'), 'CREATE FUNCTION navyix_team.directory(', 'CREATE OR REPLACE FUNCTION navyix_team.directory(', 1],
    [await previous('202611130009_ai_assist'), 'CREATE FUNCTION navyix_ai.execute(', 'CREATE OR REPLACE FUNCTION navyix_ai.execute(', 4],
    [await previous('202611140010_lifecycle_remainders'), 'CREATE OR REPLACE FUNCTION navyix_lifecycle.execute(', 'CREATE OR REPLACE FUNCTION navyix_lifecycle.execute(', 2]];
  for (const [old, oldHead, newHead, uses] of pairs) {
    const before = fn(old.replace(/\r\n/g, '\n'), oldHead).replace(oldHead, newHead), after = fn(sql.replace(/\r\n/g, '\n'), newHead);
    assert.equal((after.match(/navyix_lifecycle\.member_email\(/g) || []).length, uses, newHead);
    const strip = s => s.replace(/navyix_lifecycle\.member_email\([^,]+,[^,]+,([^)]+)\)/g, '$1')
      .replace(/CASE WHEN EXISTS \(SELECT 1 FROM navyix_lifecycle\.erasure_request ce [^)]*\)\s*THEN 'erased-'\|\|replace\(m."userId"::text,'-',''\)\|\|'@erased\.invalid' ELSE (u\.email) END/g, '$1');
    assert.equal(strip(after), strip(before), `${newHead} changed beyond the email expressions`);
  }
});

test('no read of a member email in the replaced functions bypasses the helper', () => {
  for (const head of ['CREATE OR REPLACE FUNCTION navyix_team.directory(', 'CREATE OR REPLACE FUNCTION navyix_ai.execute(', 'CREATE OR REPLACE FUNCTION navyix_lifecycle.execute(']) {
    const body = fn(sql, head).replace(/navyix_lifecycle\.member_email\([^)]*\)/g, 'HELPER');
    // Allowed: x.email (the member list's derived column, itself HELPER) and invitation rows' own email column, which the
    // operator script pseudonymises in place for this organization (apps/api/scripts/process-member-erasure.mjs).
    assert.doesNotMatch(body, /'(email|createdBy|decidedBy)',(?!HELPER|\(SELECT HELPER|x\.email,|email,'role',role,'state',state)/, head);
  }
});
