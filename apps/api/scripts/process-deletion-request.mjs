// Explicit administrative operation only (docs/DATA_LIFECYCLE.md). Never called by the application,
// startup, CI or a schedule. Default is a read-only dry run; purging needs every confirmation below.
import { pathToFileURL } from 'node:url';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const USAGE = 'Usage: node scripts/process-deletion-request.mjs --request <deletion-request-uuid> [--execute --confirm-slug <org-slug> [--allow-early]]\n' +
  'Execution also requires CONFIRM_ORG_DELETION=<organization-uuid> and MIGRATION_DATABASE_URL (an RLS-exempt administrative login).';
export const COOLING_OFF_HOURS = 72;
/** Child-first order. Every statement is scoped by organization ID; nothing outside the organization is touched. */
export const PURGE = Object.freeze([
  ['navyix_ci.delivery', 'DELETE FROM navyix_ci.delivery WHERE org_id=$1::uuid'],
  ['navyix_ci.request', 'DELETE FROM navyix_ci.request WHERE org_id=$1::uuid'],
  ['navyix_ci.registration', 'DELETE FROM navyix_ci.registration WHERE org_id=$1::uuid'],
  ['navyix_byok.usage', 'DELETE FROM navyix_byok.usage WHERE org_id=$1::uuid'],
  ['navyix_byok.request', 'DELETE FROM navyix_byok.request WHERE org_id=$1::uuid'],
  ['navyix_byok.price', 'DELETE FROM navyix_byok.price WHERE org_id=$1::uuid'],
  ['navyix_ai.decision', 'DELETE FROM navyix_ai.decision WHERE org_id=$1::uuid'],
  ['navyix_ai.run', 'DELETE FROM navyix_ai.run WHERE org_id=$1::uuid'],
  ['navyix_ai.request', 'DELETE FROM navyix_ai.request WHERE org_id=$1::uuid'],
  ['navyix_ai.approval', 'DELETE FROM navyix_ai.approval WHERE org_id=$1::uuid'],
  // After approvals (they reference credentials). Deleting the row removes the ciphertext with it.
  ['navyix_byok.credential', 'DELETE FROM navyix_byok.credential WHERE org_id=$1::uuid'],
  ['navyix_lifecycle.request', 'DELETE FROM navyix_lifecycle.request WHERE org_id=$1::uuid'],
  ['navyix_lifecycle.erasure_request', 'DELETE FROM navyix_lifecycle.erasure_request WHERE org_id=$1::uuid'],
  ['navyix_lifecycle.member_status', 'DELETE FROM navyix_lifecycle.member_status WHERE org_id=$1::uuid'],
  ['navyix_invitations.request', 'DELETE FROM navyix_invitations.request WHERE org_id=$1::uuid'],
  ['navyix_invitations.invitation', 'DELETE FROM navyix_invitations.invitation WHERE org_id=$1::uuid'],
  ['GitHubObservation', 'DELETE FROM public."GitHubObservation" WHERE "orgId"=$1::uuid'],
  ['WorkflowSnapshot', 'DELETE FROM public."WorkflowSnapshot" WHERE "orgId"=$1::uuid'],
  ['WorkflowCommand', 'DELETE FROM public."WorkflowCommand" WHERE "orgId"=$1::uuid'],
  ['WorkflowState', 'DELETE FROM public."WorkflowState" WHERE "orgId"=$1::uuid'],
  ['Assessment', 'DELETE FROM public."Assessment" WHERE "orgId"=$1::uuid'],
  ['PolicyVersion', 'DELETE FROM public."PolicyVersion" WHERE "orgId"=$1::uuid'],
  ['Evidence', 'DELETE FROM public."Evidence" WHERE "orgId"=$1::uuid'],
  ['Artifact', 'DELETE FROM public."Artifact" WHERE "orgId"=$1::uuid'],
  ['RequirementVersion', 'DELETE FROM public."RequirementVersion" WHERE "orgId"=$1::uuid'],
  ['Requirement', 'DELETE FROM public."Requirement" WHERE "orgId"=$1::uuid'],
  ['ProjectMembership', 'DELETE FROM public."ProjectMembership" WHERE "orgId"=$1::uuid'],
  ['Project', 'DELETE FROM public."Project" WHERE "orgId"=$1::uuid'],
  ['AiSourceGrant', 'DELETE FROM public."AiSourceGrant" WHERE "orgId"=$1::uuid'],
  ['Membership', 'DELETE FROM public."Membership" WHERE "orgId"=$1::uuid'],
  ['AuditEvent', 'DELETE FROM public."AuditEvent" WHERE "orgId"=$1::uuid'],
  ['navyix_lifecycle.deletion_request', 'DELETE FROM navyix_lifecycle.deletion_request WHERE org_id=$1::uuid'],
  ['Organization', 'DELETE FROM public."Organization" WHERE id=$1::uuid']
]);
// Identities are removed only when nothing in any remaining organization still refers to them.
const ORPHAN_USERS = `DELETE FROM public."User" u WHERE u.id = ANY($1::uuid[])
  AND NOT EXISTS (SELECT 1 FROM public."Membership" m WHERE m."userId"=u.id)
  AND NOT EXISTS (SELECT 1 FROM navyix_invitations.invitation i WHERE i.created_by=u.id OR i.accepted_by=u.id)
  AND NOT EXISTS (SELECT 1 FROM navyix_lifecycle.member_status s WHERE s.user_id=u.id OR s.changed_by=u.id)
  AND NOT EXISTS (SELECT 1 FROM navyix_lifecycle.deletion_request d WHERE d.requested_by=u.id OR d.cancelled_by=u.id)
  AND NOT EXISTS (SELECT 1 FROM navyix_lifecycle.erasure_request e WHERE e.user_id=u.id OR e.requested_by=u.id OR e.cancelled_by=u.id)
  AND NOT EXISTS (SELECT 1 FROM navyix_ai.approval a WHERE a.created_by=u.id OR a.revoked_by=u.id)
  AND NOT EXISTS (SELECT 1 FROM navyix_ai.run r WHERE r.actor_id=u.id)
  AND NOT EXISTS (SELECT 1 FROM navyix_ai.decision d WHERE d.actor_id=u.id)
  AND NOT EXISTS (SELECT 1 FROM navyix_ci.registration c WHERE c.created_by=u.id OR c.revoked_by=u.id)
  AND NOT EXISTS (SELECT 1 FROM navyix_byok.credential b WHERE b.created_by=u.id OR b.updated_by=u.id)
  AND NOT EXISTS (SELECT 1 FROM navyix_byok.usage x WHERE x.actor_id=u.id)
  AND NOT EXISTS (SELECT 1 FROM navyix_byok.price p WHERE p.updated_by=u.id)`;

export function parseArgs(args, env) {
  const value = { request: null, execute: false, confirmSlug: null, allowEarly: false };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (seen.has(key)) throw new Error(USAGE);
    seen.add(key);
    if (key === '--request' && UUID.test(args[i + 1] || '')) value.request = args[++i];
    else if (key === '--confirm-slug' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(args[i + 1] || '')) value.confirmSlug = args[++i];
    else if (key === '--execute') value.execute = true;
    else if (key === '--allow-early') value.allowEarly = true;
    else throw new Error(USAGE);
  }
  if (!value.request || !env.MIGRATION_DATABASE_URL) throw new Error(USAGE);
  if (value.execute && (!value.confirmSlug || !UUID.test(env.CONFIRM_ORG_DELETION || ''))) throw new Error(USAGE);
  if (!value.execute && (value.confirmSlug || value.allowEarly)) throw new Error(USAGE);
  return value;
}

export async function processDeletion(db, options, { confirmOrg, now = new Date() } = {}) {
  return db.$transaction(async tx => {
    const [role] = await tx.$queryRawUnsafe('SELECT rolsuper OR rolbypassrls AS exempt FROM pg_roles WHERE rolname=current_user');
    if (!role?.exempt) throw new Error('Use an RLS-exempt administrative login; the application role must never run this.');
    const [request] = await tx.$queryRawUnsafe(`SELECT d.id,d.org_id::text AS "orgId",d.state,d.requested_at AS "requestedAt",o.slug
      FROM navyix_lifecycle.deletion_request d JOIN public."Organization" o ON o.id=d.org_id WHERE d.id=$1::uuid FOR UPDATE OF d,o`, options.request);
    if (!request) throw new Error('Deletion request not found.');
    if (request.state !== 'requested') throw new Error('Only an open (not cancelled) deletion request can be processed.');
    const counts = {};
    for (const [name, statement] of PURGE) {
      const select = statement.replace(/^DELETE FROM/, 'SELECT count(*)::int AS count FROM');
      counts[name] = (await tx.$queryRawUnsafe(select, request.orgId))[0].count;
    }
    const receipt = { deletionRequestId: request.id, organizationId: request.orgId, requestedAt: new Date(request.requestedAt).toISOString(), counts };
    if (!options.execute) return { mode: 'dry-run', ...receipt };
    if (confirmOrg !== request.orgId || options.confirmSlug !== request.slug) throw new Error('Confirmation does not match this request’s organization ID and slug.');
    const ageHours = (now.getTime() - new Date(request.requestedAt).getTime()) / 3_600_000;
    if (ageHours < COOLING_OFF_HOURS && !options.allowEarly) throw new Error(`The ${COOLING_OFF_HOURS}-hour cooling-off period has not elapsed. Use --allow-early only with documented owner confirmation.`);
    const users = (await tx.$queryRawUnsafe('SELECT "userId"::text AS id FROM public."Membership" WHERE "orgId"=$1::uuid', request.orgId)).map(r => r.id);
    const deleted = {};
    for (const [name, statement] of PURGE) deleted[name] = await tx.$executeRawUnsafe(statement, request.orgId);
    deleted.orphanedUsers = await tx.$executeRawUnsafe(ORPHAN_USERS, users);
    return { mode: 'executed', ...receipt, deleted, executedAt: now.toISOString() };
  }, { isolationLevel: 'Serializable', timeout: 120000, maxWait: 10000 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let options;
  try { options = parseArgs(process.argv.slice(2), process.env); }
  catch (error) { console.error(error.message); process.exit(1); }
  const { PrismaClient } = await import('@prisma/client');
  const db = new PrismaClient({ datasourceUrl: process.env.MIGRATION_DATABASE_URL });
  try {
    // The receipt holds IDs and counts only: no emails, names or record contents.
    console.log(JSON.stringify(await processDeletion(db, options, { confirmOrg: process.env.CONFIRM_ORG_DELETION })));
  } catch (error) {
    // Messages above are fixed strings; database errors could contain connection details.
    console.error(/^[A-Z][\w\s’.,()-]*\.$/.test(error?.message || '') && error.message.length < 300 ? error.message : 'Deletion processing failed; the transaction was rolled back and nothing was deleted.');
    process.exitCode = 1;
  } finally { await db.$disconnect(); }
}
