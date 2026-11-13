import { createHash } from 'node:crypto';
import { ApiError, object, uuid } from './errors.mjs';

const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const input = message => new ApiError(400, 'INVALID_INPUT', message);
const MEMBER_ACTIONS = Object.freeze({ suspend: 'member.suspend', reactivate: 'member.reactivate', remove: 'member.remove' });
export function lifecyclePrincipal(principal) {
  if (!principal || typeof principal.issuer !== 'string' || !principal.issuer || principal.issuer.length > 2048 ||
      typeof principal.subject !== 'string' || !principal.subject || principal.subject.length > 255) throw new ApiError(401, 'UNAUTHENTICATED', 'A verified account is required.');
  return { issuer: principal.issuer, subject: principal.subject };
}
/**
 * Organization lifecycle (G4). Authorization, last-owner/self protections, audit and receipts are enforced
 * by one guarded database function inside the same transaction; this layer only validates shape.
 */
export class LifecycleService {
  constructor(repository) { this.repository = repository; }
  async members(principal, orgId, options = {}) {
    const actor = lifecyclePrincipal(principal); orgId = uuid(orgId); object(options, ['after', 'limit']);
    const limit = options.limit ?? 50, after = options.after === undefined ? null : uuid(options.after);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw input('Limit must be 1–50.');
    return this.repository.execute(actor, 'members', orgId, { limit, after }, null);
  }
  async usage(principal, orgId) {
    return this.repository.execute(lifecyclePrincipal(principal), 'usage', uuid(orgId), {}, null);
  }
  async changeMember(principal, orgId, userId, action, value, requestId) {
    const actor = lifecyclePrincipal(principal); orgId = uuid(orgId); userId = uuid(userId); requestId = uuid(requestId);
    if (!Object.hasOwn(MEMBER_ACTIONS, action)) throw input('Unknown member action.');
    object(value, ['expectedRevision']);
    const expectedRevision = value.expectedRevision;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision > 2147483646) throw input('expectedRevision must be the member revision shown in the list.');
    const command = MEMBER_ACTIONS[action];
    const requestHash = fingerprint({ operation: command, orgId, userId, expectedRevision });
    return this.repository.execute(actor, command, orgId, { userId, expectedRevision, requestHash }, requestId);
  }
  async exportOrganization(principal, orgId, value, requestId) {
    const actor = lifecyclePrincipal(principal); orgId = uuid(orgId); requestId = uuid(requestId);
    object(value, []);
    return this.repository.execute(actor, 'export', orgId, {}, requestId);
  }
  async requestDeletion(principal, orgId, value, requestId) {
    const actor = lifecyclePrincipal(principal); orgId = uuid(orgId); requestId = uuid(requestId);
    object(value, ['reason', 'confirmSlug']);
    const reason = typeof value.reason === 'string' ? value.reason.trim() : '';
    if (!reason || reason.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(reason)) throw input('Give a reason of 1–500 characters.');
    if (typeof value.confirmSlug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.confirmSlug) || value.confirmSlug.length > 255) throw input('Type the organization slug to confirm.');
    const requestHash = fingerprint({ operation: 'deletion.request', orgId, reason, confirmSlug: value.confirmSlug });
    return this.repository.execute(actor, 'deletion.request', orgId, { reason, confirmSlug: value.confirmSlug, requestHash }, requestId);
  }
  async cancelDeletion(principal, orgId, deletionRequestId, value, requestId) {
    const actor = lifecyclePrincipal(principal); orgId = uuid(orgId); deletionRequestId = uuid(deletionRequestId); requestId = uuid(requestId);
    object(value, []);
    const requestHash = fingerprint({ operation: 'deletion.cancel', orgId, deletionRequestId });
    return this.repository.execute(actor, 'deletion.cancel', orgId, { deletionRequestId, requestHash }, requestId);
  }
}

const sqlstate = error => error?.code === 'P2010' ? error.meta?.code : error?.code;
/** Stable, non-leaking mapping from the function's SQLSTATEs. Never echoes database messages. */
export function lifecycleError(error) {
  const code = sqlstate(error);
  if (code === '42501') return new ApiError(404, 'NOT_FOUND', 'Organization, member or request is unavailable for this account.');
  if (code === '22023' || code === '22P02') return new ApiError(400, 'INVALID_INPUT', 'Lifecycle input is invalid.');
  if (code === 'NXL01') return new ApiError(409, 'LAST_OWNER', 'The organization must keep at least one active owner.');
  if (code === 'NXL02') return new ApiError(409, 'SELF_CHANGE', 'You cannot suspend or remove your own membership.');
  if (code === 'NXL03') return new ApiError(409, 'SOLE_PROJECT_ADMIN', 'This member is the only active administrator of a project. Grant another project administrator first.');
  if (code === 'NXL04') return new ApiError(413, 'EXPORT_TOO_LARGE', 'This organization exceeds the self-service export limit. Ask an operator for the administrative export.');
  if (code === 'NXL05') return new ApiError(403, 'ROLE_FORBIDDEN', 'Administrators cannot change owners or other administrators.');
  if (code === 'NXL06') return new ApiError(409, 'INVALID_TRANSITION', 'That change does not apply to the current status. Reload the list.');
  if (['P2034', 'P2002'].includes(error?.code) || ['40001', '40P01', '23505'].includes(code))
    return new ApiError(409, 'CONFLICT', 'The member or request changed, or the request ID was reused. Reload; retry uncertain changes with the original request ID.');
  return null;
}
export class PrismaLifecycleRepository {
  constructor(prisma) { this.prisma = prisma; }
  async assertRuntime() {
    const [r] = await this.prisma.$queryRawUnsafe(`SELECT
      NOT r.rolsuper AND NOT r.rolbypassrls AND current_setting('row_security')='on'
      AND pg_has_role(current_user,'navyix_runtime','member') AS safe,
      NOT pg_has_role(current_user,'navyix_lifecycle_executor','member') AS isolated,
      NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.relkind='r' AND pg_has_role(current_user,c.relowner,'member')) AS nonowner,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='navyix_lifecycle' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity) AS tables,
      EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles o ON o.oid=p.proowner
        WHERE n.nspname='navyix_lifecycle' AND p.proname='execute' AND p.prosecdef
        AND o.rolname='navyix_lifecycle_executor' AND NOT o.rolsuper AND NOT o.rolbypassrls AND NOT o.rolcanlogin
        AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp','row_security=on']) AS guarded
      FROM pg_roles r WHERE r.rolname=current_user`);
    if (!r?.safe || !r.isolated || !r.nonowner || r.tables !== 3 || !r.guarded) throw new Error('Lifecycle migration or restricted function owner is unavailable.');
  }
  async execute(principal, command, orgId, payload, requestId) {
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRawUnsafe(`SELECT set_config('navyix.issuer',$1,true),set_config('navyix.subject',$2,true),set_config('navyix.org_id',$3,true)`,
          principal.issuer, principal.subject, orgId);
        const [row] = await tx.$queryRawUnsafe('SELECT navyix_lifecycle.execute($1,$2::uuid,$3::jsonb,$4::uuid) AS result', command, orgId, JSON.stringify(payload), requestId);
        if (!row?.result || typeof row.result !== 'object') throw new Error('Invalid lifecycle response.');
        return row.result;
      }, { isolationLevel: 'Serializable', maxWait: 3000, timeout: 15000 });
    } catch (error) {
      const mapped = lifecycleError(error);
      if (mapped) throw mapped;
      throw error;
    }
  }
}
