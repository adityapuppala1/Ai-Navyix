// Explicit administrative operation only (docs/DATA_LIFECYCLE.md, "Member personal-data erasure"). Never called by
// the application, startup, CI or a schedule. Default is a read-only dry run; erasing needs every confirmation below.
import { pathToFileURL } from 'node:url';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const USAGE = 'Usage: node scripts/process-member-erasure.mjs --request <erasure-request-uuid> [--execute --confirm-user <member-user-uuid> [--allow-early]]\n' +
  'Execution also requires CONFIRM_MEMBER_ERASURE=<organization-uuid> and MIGRATION_DATABASE_URL (an RLS-exempt administrative login).';
export const COOLING_OFF_HOURS = 72;
/** Pseudonyms are derived from internal UUIDs only, so they are unique and reveal nothing about the person. */
export const ERASED_DOMAIN = 'erased.invalid';
export const ERASED_ISSUER = 'urn:navyix:erased';

export function parseArgs(args, env) {
  const value = { request: null, execute: false, confirmUser: null, allowEarly: false };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (seen.has(key)) throw new Error(USAGE);
    seen.add(key);
    if (key === '--request' && UUID.test(args[i + 1] || '')) value.request = args[++i];
    else if (key === '--confirm-user' && UUID.test(args[i + 1] || '')) value.confirmUser = args[++i];
    else if (key === '--execute') value.execute = true;
    else if (key === '--allow-early') value.allowEarly = true;
    else throw new Error(USAGE);
  }
  if (!value.request || !env.MIGRATION_DATABASE_URL) throw new Error(USAGE);
  if (value.execute && (!value.confirmUser || !UUID.test(env.CONFIRM_MEMBER_ERASURE || ''))) throw new Error(USAGE);
  if (!value.execute && (value.confirmUser || value.allowEarly)) throw new Error(USAGE);
  return value;
}

/**
 * Erases one removed member's personal data in one organization while the organization continues.
 * Erased: the member's email on invitation rows of THIS organization (pseudonymised). If the person has no membership in
 * any other organization, the identity row is pseudonymised too (email, OIDC issuer/subject) and disabled, so the
 * identity provider account no longer maps to it. Kept unchanged: Membership row (role, inactive), member status,
 * audit events, workflow records and receipts — they reference the internal UUID only, which becomes a pseudonym.
 * Audit rows are never edited or deleted; one new audit row records the erasure.
 */
export async function processErasure(db, options, { confirmOrg, now = new Date() } = {}) {
  return db.$transaction(async tx => {
    const [role] = await tx.$queryRawUnsafe('SELECT rolsuper OR rolbypassrls AS exempt FROM pg_roles WHERE rolname=current_user');
    if (!role?.exempt) throw new Error('Use an RLS-exempt administrative login; the application role must never run this.');
    const [request] = await tx.$queryRawUnsafe(`SELECT e.id,e.org_id::text AS "orgId",e.user_id::text AS "userId",e.state,e.requested_at AS "requestedAt",
        m.active AS "membershipActive",s.status AS "memberStatus",u.email,u.active AS "accountActive"
      FROM navyix_lifecycle.erasure_request e
        JOIN public."Membership" m ON m."orgId"=e.org_id AND m."userId"=e.user_id
        JOIN public."User" u ON u.id=e.user_id
        LEFT JOIN navyix_lifecycle.member_status s ON s.org_id=e.org_id AND s.user_id=e.user_id
      WHERE e.id=$1::uuid FOR UPDATE OF e,m,u`, options.request);
    if (!request) throw new Error('Erasure request not found.');
    if (request.state !== 'requested') throw new Error('Only an open (not cancelled or completed) erasure request can be processed.');
    if (request.membershipActive || request.memberStatus !== 'removed') throw new Error('The member must still be removed from the organization.');
    const [{ count: otherMemberships }] = await tx.$queryRawUnsafe('SELECT count(*)::int AS count FROM public."Membership" WHERE "userId"=$1::uuid AND "orgId"<>$2::uuid',
      request.userId, request.orgId);
    const [{ count: invitations }] = await tx.$queryRawUnsafe(`SELECT count(*)::int AS count FROM navyix_invitations.invitation
      WHERE org_id=$1::uuid AND (lower(email)=lower($2) OR accepted_by=$3::uuid)`, request.orgId, request.email, request.userId);
    // CI registrations keep only the user ID (no email or free text); the app shows the erasure pseudonym through
    // navyix_lifecycle.member_email, so they are counted for the receipt and never rewritten (provenance stays immutable).
    const [{ count: ciRegistrations }] = await tx.$queryRawUnsafe(`SELECT count(*)::int AS count FROM navyix_ci.registration
      WHERE org_id=$1::uuid AND (created_by=$2::uuid OR revoked_by=$2::uuid)`, request.orgId, request.userId);
    // AI keys and usage rows also keep only the user ID; screens show the erasure pseudonym through member_email.
    // Usage rows are immutable metadata and are counted, never rewritten.
    const [{ count: aiCredentials }] = await tx.$queryRawUnsafe(`SELECT count(*)::int AS count FROM navyix_byok.credential
      WHERE org_id=$1::uuid AND (created_by=$2::uuid OR updated_by=$2::uuid)`, request.orgId, request.userId);
    const [{ count: aiUsageRows }] = await tx.$queryRawUnsafe(`SELECT count(*)::int AS count FROM navyix_byok.usage
      WHERE org_id=$1::uuid AND actor_id=$2::uuid`, request.orgId, request.userId);
    const identity = otherMemberships === 0 ? 'pseudonymise' : 'retain-shared';
    const receipt = { erasureRequestId: request.id, organizationId: request.orgId, userId: request.userId,
      requestedAt: new Date(request.requestedAt).toISOString(), plan: { identity, otherMemberships, invitations, ciRegistrations, aiCredentials, aiUsageRows } };
    if (!options.execute) return { mode: 'dry-run', ...receipt };
    if (confirmOrg !== request.orgId || options.confirmUser !== request.userId) throw new Error('Confirmation does not match this request’s organization ID and member ID.');
    const ageHours = (now.getTime() - new Date(request.requestedAt).getTime()) / 3_600_000;
    if (ageHours < COOLING_OFF_HOURS && !options.allowEarly) throw new Error(`The ${COOLING_OFF_HOURS}-hour cooling-off period has not elapsed. Use --allow-early only with documented owner confirmation.`);
    const erased = {};
    erased.invitations = await tx.$executeRawUnsafe(`UPDATE navyix_invitations.invitation
      SET email='erased-'||replace(id::text,'-','')||'@${ERASED_DOMAIN}'
      WHERE org_id=$1::uuid AND (lower(email)=lower($2) OR accepted_by=$3::uuid)`, request.orgId, request.email, request.userId);
    erased.identity = identity === 'pseudonymise' ? await tx.$executeRawUnsafe(`UPDATE public."User"
      SET email='erased-'||replace(id::text,'-','')||'@${ERASED_DOMAIN}', "oidcIssuer"='${ERASED_ISSUER}', "oidcSubject"=id::text, active=false
      WHERE id=$1::uuid`, request.userId) : 0;
    erased.request = await tx.$executeRawUnsafe(`UPDATE navyix_lifecycle.erasure_request SET state='completed',completed_at=$2::timestamptz
      WHERE id=$1::uuid AND state='requested'`, request.id, now.toISOString());
    // Audit history is append-only: a new row records the erasure (operator actor = NULL), nothing existing is changed.
    await tx.$executeRawUnsafe(`INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),$1::uuid,NULL,'organization.member.erasure.complete','MemberErasureRequest',$2,$3::jsonb,$4::timestamptz)`,
      request.orgId, request.id, JSON.stringify({ administrativeOperation: true, userId: request.userId, identity, invitations: erased.invitations }), now.toISOString());
    if (erased.request !== 1) throw new Error('The erasure request changed during processing; nothing was erased.');
    return { mode: 'executed', ...receipt, erased, executedAt: now.toISOString() };
  }, { isolationLevel: 'Serializable', timeout: 60000, maxWait: 10000 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let options;
  try { options = parseArgs(process.argv.slice(2), process.env); }
  catch (error) { console.error(error.message); process.exit(1); }
  const { PrismaClient } = await import('@prisma/client');
  const db = new PrismaClient({ datasourceUrl: process.env.MIGRATION_DATABASE_URL });
  try {
    // The receipt holds IDs and counts only: no emails, names or record contents.
    console.log(JSON.stringify(await processErasure(db, options, { confirmOrg: process.env.CONFIRM_MEMBER_ERASURE })));
  } catch (error) {
    // Messages above are fixed strings; database errors could contain connection details or personal data.
    console.error(/^[A-Z][\w\s’.,()-]*\.$/.test(error?.message || '') && error.message.length < 300 ? error.message : 'Erasure processing failed; the transaction was rolled back and nothing was erased.');
    process.exitCode = 1;
  } finally { await db.$disconnect(); }
}
