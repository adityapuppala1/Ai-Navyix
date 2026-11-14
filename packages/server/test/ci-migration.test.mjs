import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
const dir = new URL('../../../apps/api/prisma/migrations/', import.meta.url);
const sql = await readFile(new URL('202611140012_ci_evidence/migration.sql', dir), 'utf8');

test('CI migration is additive, ordered after 202611140011, forced RLS on every new table, runtime only via the guarded function', async () => {
  const names = (await readdir(dir)).filter(n => /^\d{12}_/.test(n)).sort();
  assert.equal(names[names.indexOf('202611140012_ci_evidence') - 1], '202611140011_erasure_display');
  assert.doesNotMatch(sql.replace(/AS \$\$[\s\S]*?END \$\$;/g, '').replace(/--[^\n]*/g, ''),/\bDROP\b|DELETE FROM|\bTRUNCATE\b|ALTER TABLE public\./i);
  for (const table of ['registration', 'delivery', 'request']) {
    assert.match(sql, new RegExp(`ALTER TABLE navyix_ci\\.${table} ENABLE ROW LEVEL SECURITY;`));
    assert.match(sql, new RegExp(`ALTER TABLE navyix_ci\\.${table} FORCE ROW LEVEL SECURITY;`));
  }
  assert.match(sql, /REVOKE ALL ON ALL TABLES IN SCHEMA navyix_ci FROM PUBLIC,navyix_runtime;/);
  assert.match(sql, /CREATE ROLE navyix_ci_executor NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;/);
  assert.match(sql, /CREATE FUNCTION navyix_ci\.execute\(command text, organization uuid, payload jsonb, p_request_id uuid\) RETURNS jsonb\s*LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET row_security=on/);
  assert.match(sql, /ALTER FUNCTION navyix_ci\.execute\(text,uuid,jsonb,uuid\) OWNER TO navyix_ci_executor;/);
  assert.deepEqual(sql.match(/GRANT EXECUTE ON FUNCTION navyix_ci\.execute[^;]*;/g), ['GRANT EXECUTE ON FUNCTION navyix_ci.execute(text,uuid,jsonb,uuid) TO navyix_runtime;']);
  // Deliveries are immutable: no UPDATE grant on the table to anyone, and a trigger refuses UPDATE for every role.
  assert.doesNotMatch(sql, /GRANT [^;]*UPDATE[^;]*ON navyix_ci\.delivery/);
  assert.match(sql, /CREATE TRIGGER delivery_immutable BEFORE UPDATE ON navyix_ci\.delivery/);
  assert.match(sql, /UNIQUE \(registration_id,delivery_id\)/);
  assert.match(sql, /source text NOT NULL CHECK \(source IN \('fake-lab'\)\)/);
  // Machine audit rows carry no actor; human rows must name the signed-in actor.
  assert.match(sql, /\(action='ci\.delivery\.ingest' AND "actorId" IS NULL\)/);
  // The signing key is never stored: only a nonce and a fingerprint column exist.
  assert.doesNotMatch(sql, /\bsecret\s+text\b|signing_key|key_ciphertext/i);
});
test('lifecycle function replacement keeps owner, guarded settings and the single runtime grant, and adds CI to usage and export', () => {
  assert.match(sql, /CREATE OR REPLACE FUNCTION navyix_lifecycle\.execute\(command text, organization uuid, payload jsonb, p_request_id uuid\) RETURNS jsonb\s*LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET row_security=on/);
  assert.match(sql, /ALTER FUNCTION navyix_lifecycle\.execute\(text,uuid,jsonb,uuid\) OWNER TO navyix_lifecycle_executor;/);
  assert.deepEqual(sql.match(/GRANT EXECUTE ON FUNCTION navyix_lifecycle\.execute[^;]*;/g), ['GRANT EXECUTE ON FUNCTION navyix_lifecycle.execute(text,uuid,jsonb,uuid) TO navyix_runtime;']);
  assert.match(sql, /'key','ciDeliveries'/);
  assert.match(sql, /section NOT IN \('members','projects','savedAssessments','githubObservations','ciDeliveries'\)/);
  const header = sql.slice(sql.indexOf("'ciRegistrations'"), sql.indexOf("FROM navyix_ci.registration WHERE org_id=organization),"));
  assert.doesNotMatch(header, /key_nonce|key_fingerprint/);
});
