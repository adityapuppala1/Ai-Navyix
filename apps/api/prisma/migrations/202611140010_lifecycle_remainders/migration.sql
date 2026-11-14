-- Opt-in G4 lifecycle remainders (docs/DATA_LIFECYCLE.md): owner-to-member ownership transfer, owner restore
-- of a removed member, owner-recorded member personal-data ERASURE REQUESTS (processing is the operator script
-- apps/api/scripts/process-member-erasure.mjs only) and a paged export that removes the 3.5 MB document limit.
-- Additive: one new forced-RLS table, one column grant, the audit-insert policy re-created with the new actions,
-- and the same guarded function replaced in place (same owner, same signature, same single EXECUTE grant).
-- No billing, email, hard delete or promotion other than the atomic ownership hand-over.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='navyix_lifecycle_executor' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
      AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication)
    OR pg_has_role('navyix_app','navyix_lifecycle_executor','member') THEN
    RAISE EXCEPTION 'Unsafe or missing lifecycle executor';
  END IF;
END $$;

-- One row per owner request to erase a removed member's personal data. "completed" is written only by the
-- RLS-exempt operator script; the executor can create and cancel requests, never complete them.
CREATE TABLE navyix_lifecycle.erasure_request (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES public."Organization"(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  state text NOT NULL CHECK (state IN ('requested','cancelled','completed')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  requested_by uuid NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL,
  cancelled_by uuid REFERENCES public."User"(id) ON DELETE RESTRICT,
  cancelled_at timestamptz,
  completed_at timestamptz,
  FOREIGN KEY (org_id,user_id) REFERENCES public."Membership"("orgId","userId") ON DELETE RESTRICT,
  CHECK ((state='requested' AND cancelled_by IS NULL AND cancelled_at IS NULL AND completed_at IS NULL)
    OR (state='cancelled' AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL AND completed_at IS NULL)
    OR (state='completed' AND cancelled_by IS NULL AND cancelled_at IS NULL AND completed_at IS NOT NULL))
);
-- At most one open-or-completed erasure per member; a cancelled request can be followed by a new one.
CREATE UNIQUE INDEX erasure_request_live ON navyix_lifecycle.erasure_request(org_id,user_id) WHERE state IN ('requested','completed');
CREATE INDEX erasure_request_user ON navyix_lifecycle.erasure_request(user_id);
ALTER TABLE navyix_lifecycle.erasure_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE navyix_lifecycle.erasure_request FORCE ROW LEVEL SECURITY;
REVOKE ALL ON navyix_lifecycle.erasure_request FROM PUBLIC,navyix_runtime;
GRANT SELECT,INSERT ON navyix_lifecycle.erasure_request TO navyix_lifecycle_executor;
GRANT UPDATE(state,cancelled_by,cancelled_at) ON navyix_lifecycle.erasure_request TO navyix_lifecycle_executor;
CREATE POLICY lifecycle_erasure_rw ON navyix_lifecycle.erasure_request FOR ALL TO navyix_lifecycle_executor
  USING (org_id::text=current_setting('navyix.org_id',true))
  WITH CHECK (org_id::text=current_setting('navyix.org_id',true) AND state IN ('requested','cancelled'));

-- Ownership transfer and restore change Membership.role; the existing organization-scoped update policy applies.
GRANT UPDATE(role) ON public."Membership" TO navyix_lifecycle_executor;

DROP POLICY lifecycle_audit_insert ON public."AuditEvent";
CREATE POLICY lifecycle_audit_insert ON public."AuditEvent" FOR INSERT TO navyix_lifecycle_executor WITH CHECK (
  "orgId"::text=current_setting('navyix.org_id',true)
  AND action IN ('organization.member.suspend','organization.member.reactivate','organization.member.remove',
    'organization.export','organization.deletion.request','organization.deletion.cancel',
    'organization.ownership.transfer','organization.member.restore',
    'organization.member.erasure.request','organization.member.erasure.cancel')
  AND EXISTS (SELECT 1 FROM public."User" u WHERE u.id::text="actorId" AND u."oidcIssuer"=current_setting('navyix.issuer',true)
    AND u."oidcSubject"=current_setting('navyix.subject',true) AND u.active));

CREATE OR REPLACE FUNCTION navyix_lifecycle.execute(command text, organization uuid, payload jsonb, p_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET row_security=on AS $$
DECLARE
  v_issuer text:=current_setting('navyix.issuer',true); v_subject text:=current_setting('navyix.subject',true);
  actor public."User"%ROWTYPE; member public."Membership"%ROWTYPE; target public."Membership"%ROWTYPE; target_user public."User"%ROWTYPE;
  receipt navyix_lifecycle.request%ROWTYPE; item navyix_lifecycle.deletion_request%ROWTYPE; erasure navyix_lifecycle.erasure_request%ROWTYPE;
  org public."Organization"%ROWTYPE; now_at timestamptz:=clock_timestamp();
  result jsonb; items jsonb; cursor_id uuid; page_size integer; target_id uuid; expected integer; section text; after_key text;
  current_status text; current_revision integer; next_status text; stored_bytes bigint; last_owner boolean; actor_revision integer;
BEGIN
  IF v_issuer IS NULL OR v_issuer='' OR v_subject IS NULL OR v_subject='' OR length(v_subject)>255 OR organization IS NULL OR
     command IS NULL OR command NOT IN ('members','usage','export','export.page','member.suspend','member.reactivate','member.remove',
       'member.restore','ownership.transfer','erasure.request','erasure.cancel','deletion.request','deletion.cancel')
     OR payload IS NULL OR jsonb_typeof(payload)<>'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid lifecycle request';
  END IF;
  PERFORM set_config('navyix.org_id',organization::text,true);
  -- Mutations serialize per organization (the same row lock invitation acceptance takes), so the
  -- last-owner check cannot race another suspension, removal or ownership transfer.
  -- Reads and the export take no organization row lock: the serializable snapshot keeps an export consistent,
  -- and a long export must not block member changes or invitation acceptance. Mutations keep FOR UPDATE.
  IF command IN ('members','usage','export','export.page') THEN
    SELECT * INTO org FROM public."Organization" WHERE id=organization AND active;
  ELSE
    SELECT * INTO org FROM public."Organization" WHERE id=organization AND active FOR UPDATE;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Organization access unavailable'; END IF;
  -- Authorization only from stored identity + membership rows, never token/browser role claims.
  SELECT * INTO actor FROM public."User" WHERE "oidcIssuer"=v_issuer AND "oidcSubject"=v_subject AND active FOR SHARE;
  IF FOUND THEN
    SELECT * INTO member FROM public."Membership" WHERE "orgId"=organization AND "userId"=actor.id AND active FOR SHARE;
  END IF;
  IF actor.id IS NULL OR member.id IS NULL OR member.role NOT IN ('OWNER','ADMIN')
     OR (command IN ('export','export.page','deletion.request','deletion.cancel','member.restore','ownership.transfer',
       'erasure.request','erasure.cancel') AND member.role<>'OWNER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Organization access unavailable';
  END IF;

  IF command='members' THEN
    page_size:=(payload->>'limit')::integer; cursor_id:=(payload->>'after')::uuid;
    IF page_size IS NULL OR page_size<1 OR page_size>50 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid page'; END IF;
    SELECT coalesce(jsonb_agg(row_data ORDER BY user_id),'[]'::jsonb) INTO items FROM (
      SELECT x.user_id, jsonb_build_object('userId',x.user_id,'email',x.email,'role',x.role,'status',x.status,
        'accountActive',x.account_active,'revision',x.revision,'self',x.user_id=actor.id,
        'changeable',x.user_id<>actor.id AND x.status<>'removed' AND NOT (member.role='ADMIN' AND x.role IN ('OWNER','ADMIN')),
        'transferable',member.role='OWNER' AND x.user_id<>actor.id AND x.role<>'OWNER' AND x.status='active' AND x.membership_active AND x.account_active,
        'restorable',member.role='OWNER' AND x.status='removed' AND x.account_active AND x.erasure IS NULL,
        'erasable',member.role='OWNER' AND x.status='removed' AND x.erasure IS NULL,
        'erasure',x.erasure) row_data
      FROM (
        -- After a completed erasure this organization only ever sees the pseudonym, even if the identity is still
        -- shared with another organization (which keeps seeing its own, unchanged view).
        SELECT m."userId" AS user_id, CASE WHEN EXISTS (SELECT 1 FROM navyix_lifecycle.erasure_request ce WHERE ce.org_id=m."orgId" AND ce.user_id=m."userId" AND ce.state='completed')
            THEN 'erased-'||replace(m."userId"::text,'-','')||'@erased.invalid' ELSE u.email END AS email, m.role, m.active AS membership_active, u.active AS account_active,
          coalesce(s.status,CASE WHEN m.active THEN 'active' ELSE 'suspended' END) AS status, coalesce(s.revision,0) AS revision,
          (SELECT jsonb_build_object('id',e.id,'state',e.state,'requestedAt',e.requested_at) FROM navyix_lifecycle.erasure_request e
            WHERE e.org_id=m."orgId" AND e.user_id=m."userId" AND e.state IN ('requested','completed')) AS erasure
        FROM public."Membership" m JOIN public."User" u ON u.id=m."userId"
          LEFT JOIN navyix_lifecycle.member_status s ON s.org_id=m."orgId" AND s.user_id=m."userId"
        WHERE m."orgId"=organization AND (cursor_id IS NULL OR m."userId">cursor_id)
        ORDER BY m."userId" LIMIT page_size+1) x) page;
    result:=jsonb_build_object('orgId',organization,'actorRole',member.role,'members',items,'next',NULL);
    IF jsonb_array_length(items)>page_size THEN
      result:=jsonb_build_object('orgId',organization,'actorRole',member.role,'members',items-page_size,'next',items->(page_size-1)->>'userId');
    END IF;
    RETURN result;
  END IF;

  IF command='usage' THEN
    -- Counts from real rows. "limit" is null where no limit is enforced; nothing here is billing.
    SELECT * INTO item FROM navyix_lifecycle.deletion_request WHERE org_id=organization AND state='requested';
    RETURN jsonb_build_object('orgId',organization,'organizationName',org.name,'actorRole',member.role,'measuredAt',now_at,
      'usage',jsonb_build_array(
        jsonb_build_object('key','projects','used',(SELECT count(*) FROM public."Project" WHERE "orgId"=organization),'limit',100),
        jsonb_build_object('key','activeMembers','used',(SELECT count(*) FROM public."Membership" m JOIN public."User" u ON u.id=m."userId"
          WHERE m."orgId"=organization AND m.active AND u.active),'limit',NULL),
        jsonb_build_object('key','inactiveMembers','used',(SELECT count(*) FROM public."Membership" m JOIN public."User" u ON u.id=m."userId"
          WHERE m."orgId"=organization AND NOT (m.active AND u.active)),'limit',NULL),
        jsonb_build_object('key','pendingInvitations','used',(SELECT count(*) FROM navyix_invitations.invitation
          WHERE org_id=organization AND state='pending' AND expires_at>now_at),'limit',50),
        jsonb_build_object('key','invitationRecords','used',(SELECT count(*) FROM navyix_invitations.invitation WHERE org_id=organization),'limit',200),
        jsonb_build_object('key','savedAssessments','used',(SELECT count(*) FROM public."WorkflowSnapshot" WHERE "orgId"=organization),'limit',NULL),
        jsonb_build_object('key','githubObservations','used',(SELECT count(*) FROM public."GitHubObservation" WHERE "orgId"=organization),'limit',NULL),
        jsonb_build_object('key','auditEvents','used',(SELECT count(*) FROM public."AuditEvent" WHERE "orgId"=organization),'limit',NULL)),
      'deletionRequest',CASE WHEN item.id IS NULL THEN NULL ELSE jsonb_build_object('id',item.id,'requestedAt',item.requested_at,'reason',item.reason) END);
  END IF;

  IF command='export' THEN
    -- Paged export, part 1 of N: bounded small sections plus the audit row. The API reads the large sections with
    -- export.page in the SAME transaction (one consistent snapshot) and assembles the document; see DATA_LIFECYCLE.md.
    SELECT coalesce((SELECT sum(octet_length(data::text)) FROM public."WorkflowState" WHERE "orgId"=organization),0)
      + coalesce((SELECT sum(octet_length(data::text)) FROM public."WorkflowSnapshot" WHERE "orgId"=organization),0)
      + coalesce((SELECT sum(octet_length(observation::text)) FROM public."GitHubObservation" WHERE "orgId"=organization),0)
      INTO stored_bytes;
    IF stored_bytes>12000000 THEN RAISE EXCEPTION USING ERRCODE='NXL04',MESSAGE='Export too large'; END IF;
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,'organization.export','Organization',organization::text,
        jsonb_build_object('requestId',p_request_id,'format','navyix-organization-export/2','storedBytes',stored_bytes),now_at);
    RETURN jsonb_build_object('format','navyix-organization-export/2','exportedAt',now_at,'requestId',p_request_id,
      'organization',jsonb_build_object('id',org.id,'name',org.name,'slug',org.slug,'createdAt',org."createdAt"),
      -- Invitation token hashes are never exported.
      'invitations',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'email',email,'role',role,'state',state,'createdAt',created_at,'expiresAt',expires_at) ORDER BY id),'[]'::jsonb)
        FROM navyix_invitations.invitation WHERE org_id=organization),
      'deletionRequests',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'state',state,'reason',reason,'requestedAt',requested_at,'cancelledAt',cancelled_at) ORDER BY requested_at),'[]'::jsonb)
        FROM navyix_lifecycle.deletion_request WHERE org_id=organization),
      'erasureRequests',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'userId',user_id,'state',state,'requestedAt',requested_at,'cancelledAt',cancelled_at,'completedAt',completed_at) ORDER BY requested_at),'[]'::jsonb)
        FROM navyix_lifecycle.erasure_request WHERE org_id=organization),
      'auditEvents',(SELECT coalesce(jsonb_agg(row_data ORDER BY created_at DESC),'[]'::jsonb) FROM (
        SELECT "createdAt" AS created_at,jsonb_build_object('id',id,'actorId',"actorId",'action',action,'entityType',"entityType",'entityId',"entityId",'createdAt',"createdAt") row_data
        FROM public."AuditEvent" WHERE "orgId"=organization ORDER BY "createdAt" DESC LIMIT 2000) a),
      'limits',jsonb_build_object('auditEvents','latest 2000','storedBytes',12000000));
  END IF;

  IF command='export.page' THEN
    -- Only inside a transaction that already wrote this caller's audited export header: the row must carry
    -- this request ID and this transaction's own ID (xmin), so pages can never be read without an audit row.
    IF p_request_id IS NULL OR NOT EXISTS (SELECT 1 FROM public."AuditEvent" a WHERE a."orgId"=organization AND a.action='organization.export'
        AND a."actorId"=actor.id::text AND a."createdAt">=now()-interval '1 second' AND a.metadata->>'requestId'=p_request_id::text
        AND a.xmin::text::bigint=(pg_current_xact_id()::text::bigint % 4294967296)) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Export page without an audited export';
    END IF;
    section:=payload->>'section'; page_size:=(payload->>'limit')::integer; after_key:=payload->>'after';
    IF page_size IS NULL OR page_size<1 OR page_size>500 OR section IS NULL
       OR section NOT IN ('members','projects','savedAssessments','githubObservations') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid export page';
    END IF;
    IF section='members' THEN
      SELECT coalesce(jsonb_agg(row_data ORDER BY k),'[]'::jsonb) INTO items FROM (
        SELECT m."userId"::text AS k, jsonb_build_object('userId',m."userId",'email',CASE WHEN EXISTS (SELECT 1 FROM navyix_lifecycle.erasure_request ce WHERE ce.org_id=m."orgId" AND ce.user_id=m."userId" AND ce.state='completed')
            THEN 'erased-'||replace(m."userId"::text,'-','')||'@erased.invalid' ELSE u.email END,'role',m.role,
          'status',coalesce(s.status,CASE WHEN m.active THEN 'active' ELSE 'suspended' END)) row_data
        FROM public."Membership" m JOIN public."User" u ON u.id=m."userId"
          LEFT JOIN navyix_lifecycle.member_status s ON s.org_id=m."orgId" AND s.user_id=m."userId"
        WHERE m."orgId"=organization AND (after_key IS NULL OR m."userId">after_key::uuid)
        ORDER BY m."userId" LIMIT page_size) x;
      after_key:=items->-1->>'userId';
    ELSIF section='projects' THEN
      SELECT coalesce(jsonb_agg(row_data ORDER BY k),'[]'::jsonb) INTO items FROM (
        SELECT p.id::text AS k, jsonb_build_object('id',p.id,'name',p.name,'createdAt',p."createdAt",'revision',w.revision,'workflow',w.data,
          'access',(SELECT coalesce(jsonb_agg(jsonb_build_object('userId',pm."userId",'role',pm.role,'active',pm.active) ORDER BY pm."userId"),'[]'::jsonb)
            FROM public."ProjectMembership" pm WHERE pm."orgId"=p."orgId" AND pm."projectId"=p.id)) row_data
        FROM public."Project" p LEFT JOIN public."WorkflowState" w ON w."orgId"=p."orgId" AND w."projectId"=p.id
        WHERE p."orgId"=organization AND (after_key IS NULL OR p.id>after_key::uuid)
        ORDER BY p.id LIMIT page_size) x;
      after_key:=items->-1->>'id';
    ELSIF section='savedAssessments' THEN
      -- Composite cursor "<projectId>/<snapshotId>"; snapshot IDs (ASM-nnn) never contain '/'.
      IF after_key IS NOT NULL AND after_key !~ '^[0-9a-f-]{36}/[^/]{1,200}$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid cursor'; END IF;
      SELECT coalesce(jsonb_agg(row_data ORDER BY pk,sk),'[]'::jsonb) INTO items FROM (
        SELECT "projectId" AS pk, id AS sk, jsonb_build_object('projectId',"projectId",'id',id,'createdAt',"createdAt",'data',data) row_data
        FROM public."WorkflowSnapshot" WHERE "orgId"=organization
          AND (after_key IS NULL OR ("projectId",id)>(split_part(after_key,'/',1)::uuid,split_part(after_key,'/',2)))
        ORDER BY "projectId",id LIMIT page_size) x;
      after_key:=CASE WHEN jsonb_array_length(items)>0 THEN (items->-1->>'projectId')||'/'||(items->-1->>'id') END;
    ELSE
      SELECT coalesce(jsonb_agg(row_data ORDER BY k),'[]'::jsonb) INTO items FROM (
        SELECT id::text AS k, jsonb_build_object('id',id,'projectId',"projectId",'recordedAt',"recordedAt",'observation',observation) row_data
        FROM public."GitHubObservation" WHERE "orgId"=organization AND (after_key IS NULL OR id>after_key::uuid)
        ORDER BY id LIMIT page_size) x;
      after_key:=items->-1->>'id';
    END IF;
    RETURN jsonb_build_object('section',section,'items',items,'next',CASE WHEN jsonb_array_length(items)=page_size THEN after_key END);
  END IF;

  IF p_request_id IS NULL OR payload->>'requestHash' IS NULL OR (payload->>'requestHash') !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Request identifier required';
  END IF;
  -- Authority was rechecked above BEFORE replay: a suspended administrator cannot recover results.
  SELECT * INTO receipt FROM navyix_lifecycle.request r WHERE r.issuer=v_issuer AND r.subject=v_subject AND r.request_id=p_request_id;
  IF FOUND THEN
    IF receipt.request_hash<>payload->>'requestHash' OR receipt.org_id<>organization OR receipt.command<>command THEN
      RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Request conflict';
    END IF;
    RETURN receipt.result;
  END IF;

  IF command IN ('ownership.transfer','member.restore','erasure.request') THEN
    target_id:=(payload->>'userId')::uuid; expected:=(payload->>'expectedRevision')::integer;
    IF target_id IS NULL OR expected IS NULL OR expected<0 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid member change'; END IF;
    SELECT * INTO target FROM public."Membership" WHERE "orgId"=organization AND "userId"=target_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Member unavailable'; END IF;
    SELECT * INTO target_user FROM public."User" WHERE id=target_id;
    SELECT status,revision INTO current_status,current_revision FROM navyix_lifecycle.member_status
      WHERE org_id=organization AND user_id=target_id FOR UPDATE;
    current_status:=coalesce(current_status,CASE WHEN target.active THEN 'active' ELSE 'suspended' END);
    current_revision:=coalesce(current_revision,0);
    IF current_revision<>expected THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Member revision conflict'; END IF;
    IF target_id=actor.id THEN RAISE EXCEPTION USING ERRCODE='NXL02',MESSAGE='Self change'; END IF;
    SELECT * INTO erasure FROM navyix_lifecycle.erasure_request
      WHERE org_id=organization AND user_id=target_id AND state IN ('requested','completed') FOR UPDATE;
    IF command='ownership.transfer' THEN
      -- Hand-over: the target becomes OWNER and the acting owner becomes ADMIN in one statement pair under the
      -- organization row lock. The target is an active owner afterwards, so the organization never has zero owners.
      IF target.role='OWNER' OR current_status<>'active' OR NOT target.active OR NOT target_user.active THEN
        RAISE EXCEPTION USING ERRCODE='NXL06',MESSAGE='Invalid transition';
      END IF;
      UPDATE public."Membership" SET role='OWNER' WHERE "orgId"=organization AND "userId"=target_id;
      UPDATE public."Membership" SET role='ADMIN' WHERE "orgId"=organization AND "userId"=actor.id;
      SELECT revision INTO actor_revision FROM navyix_lifecycle.member_status WHERE org_id=organization AND user_id=actor.id FOR UPDATE;
      actor_revision:=coalesce(actor_revision,0)+1;
      INSERT INTO navyix_lifecycle.member_status(org_id,user_id,status,revision,changed_by,changed_at)
        VALUES(organization,actor.id,'active',actor_revision,actor.id,now_at)
        ON CONFLICT (org_id,user_id) DO UPDATE SET revision=EXCLUDED.revision,changed_by=EXCLUDED.changed_by,changed_at=EXCLUDED.changed_at;
      next_status:='active';
      result:=jsonb_build_object('orgId',organization,'userId',target_id,'status','active','role','OWNER','revision',current_revision+1,
        'previousOwnerId',actor.id,'previousOwnerRole','ADMIN','requestId',p_request_id);
    ELSIF command='member.restore' THEN
      -- Only removed members with an active account and no erasure request; restored with the least organization
      -- role (VIEWER). Project grants stay revoked and must be granted again on Team access.
      IF current_status<>'removed' OR NOT target_user.active THEN RAISE EXCEPTION USING ERRCODE='NXL06',MESSAGE='Invalid transition'; END IF;
      IF erasure.id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='NXL07',MESSAGE='Erasure recorded'; END IF;
      UPDATE public."Membership" SET active=true,role='VIEWER' WHERE "orgId"=organization AND "userId"=target_id;
      next_status:='active';
      result:=jsonb_build_object('orgId',organization,'userId',target_id,'status','active','role','VIEWER','revision',current_revision+1,'requestId',p_request_id);
    ELSE
      -- Erasure only after removal, so the person has no access while the request waits for the operator.
      IF current_status<>'removed' THEN RAISE EXCEPTION USING ERRCODE='NXL06',MESSAGE='Invalid transition'; END IF;
      IF erasure.id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='NXL07',MESSAGE='Erasure recorded'; END IF;
      IF payload->>'reason' IS NULL OR length(btrim(payload->>'reason')) NOT BETWEEN 1 AND 500 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid erasure request';
      END IF;
      INSERT INTO navyix_lifecycle.erasure_request(id,org_id,user_id,state,reason,requested_by,requested_at)
        VALUES(gen_random_uuid(),organization,target_id,'requested',btrim(payload->>'reason'),actor.id,now_at) RETURNING * INTO erasure;
      next_status:='removed';
      result:=jsonb_build_object('orgId',organization,'userId',target_id,'status','removed','revision',current_revision+1,
        'erasureRequestId',erasure.id,'state','requested','requestedAt',erasure.requested_at,'requestId',p_request_id);
    END IF;
    INSERT INTO navyix_lifecycle.member_status(org_id,user_id,status,revision,changed_by,changed_at)
      VALUES(organization,target_id,next_status,current_revision+1,actor.id,now_at)
      ON CONFLICT (org_id,user_id) DO UPDATE SET status=EXCLUDED.status,revision=EXCLUDED.revision,
        changed_by=EXCLUDED.changed_by,changed_at=EXCLUDED.changed_at;
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,
        CASE command WHEN 'ownership.transfer' THEN 'organization.ownership.transfer' WHEN 'member.restore' THEN 'organization.member.restore'
          ELSE 'organization.member.erasure.request' END,
        CASE WHEN command='erasure.request' THEN 'MemberErasureRequest' ELSE 'Membership' END,
        CASE WHEN command='erasure.request' THEN erasure.id::text ELSE target_id::text END,
        jsonb_build_object('requestId',p_request_id,'requestHash',payload->>'requestHash','userId',target_id,'roleBefore',target.role,
          'roleAfter',CASE command WHEN 'ownership.transfer' THEN 'OWNER' WHEN 'member.restore' THEN 'VIEWER' ELSE target.role::text END,
          'before',current_status,'after',next_status,'revision',current_revision+1)
          || CASE WHEN command='ownership.transfer' THEN jsonb_build_object('previousOwnerId',actor.id,'previousOwnerRoleAfter','ADMIN') ELSE '{}'::jsonb END,
        now_at);
  ELSIF command='erasure.cancel' THEN
    SELECT * INTO erasure FROM navyix_lifecycle.erasure_request WHERE id=(payload->>'erasureRequestId')::uuid AND org_id=organization FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Erasure request unavailable'; END IF;
    IF erasure.state<>'requested' THEN RAISE EXCEPTION USING ERRCODE='NXL06',MESSAGE='Invalid transition'; END IF;
    UPDATE navyix_lifecycle.erasure_request SET state='cancelled',cancelled_by=actor.id,cancelled_at=now_at WHERE id=erasure.id;
    UPDATE navyix_lifecycle.member_status SET revision=revision+1,changed_by=actor.id,changed_at=now_at
      WHERE org_id=organization AND user_id=erasure.user_id;
    result:=jsonb_build_object('orgId',organization,'erasureRequestId',erasure.id,'userId',erasure.user_id,'state','cancelled','requestId',p_request_id);
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,'organization.member.erasure.cancel','MemberErasureRequest',erasure.id::text,
        jsonb_build_object('requestId',p_request_id,'requestHash',payload->>'requestHash','userId',erasure.user_id),now_at);
  ELSIF command LIKE 'member.%' THEN
    target_id:=(payload->>'userId')::uuid; expected:=(payload->>'expectedRevision')::integer;
    IF target_id IS NULL OR expected IS NULL OR expected<0 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid member change'; END IF;
    SELECT * INTO target FROM public."Membership" WHERE "orgId"=organization AND "userId"=target_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Member unavailable'; END IF;
    SELECT status,revision INTO current_status,current_revision FROM navyix_lifecycle.member_status
      WHERE org_id=organization AND user_id=target_id FOR UPDATE;
    current_status:=coalesce(current_status,CASE WHEN target.active THEN 'active' ELSE 'suspended' END);
    current_revision:=coalesce(current_revision,0);
    IF current_revision<>expected THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Member revision conflict'; END IF;
    -- The organization must always keep one active owner; nobody suspends or removes themselves;
    -- administrators never act on owners or other administrators.
    last_owner:=command IN ('member.suspend','member.remove') AND target.role='OWNER' AND NOT EXISTS (
        SELECT 1 FROM public."Membership" m JOIN public."User" u ON u.id=m."userId"
        WHERE m."orgId"=organization AND m.role='OWNER' AND m.active AND u.active AND m."userId"<>target_id);
    IF target_id=actor.id AND last_owner THEN RAISE EXCEPTION USING ERRCODE='NXL01',MESSAGE='Last owner'; END IF;
    IF target_id=actor.id THEN RAISE EXCEPTION USING ERRCODE='NXL02',MESSAGE='Self change'; END IF;
    IF member.role='ADMIN' AND target.role IN ('OWNER','ADMIN') THEN RAISE EXCEPTION USING ERRCODE='NXL05',MESSAGE='Role forbidden'; END IF;
    IF last_owner THEN RAISE EXCEPTION USING ERRCODE='NXL01',MESSAGE='Last owner'; END IF;
    next_status:=CASE command WHEN 'member.suspend' THEN 'suspended' WHEN 'member.reactivate' THEN 'active' ELSE 'removed' END;
    IF (command='member.suspend' AND current_status<>'active') OR (command='member.reactivate' AND current_status<>'suspended')
       OR (command='member.remove' AND current_status='removed') THEN
      RAISE EXCEPTION USING ERRCODE='NXL06',MESSAGE='Invalid transition';
    END IF;
    -- Removal must not orphan a project without an active project owner/administrator.
    IF command='member.remove' AND EXISTS (
        SELECT 1 FROM public."ProjectMembership" pm WHERE pm."orgId"=organization AND pm."userId"=target_id AND pm.active
          AND pm.role IN ('OWNER','ADMIN') AND NOT EXISTS (
            SELECT 1 FROM public."ProjectMembership" o JOIN public."Membership" om ON om."orgId"=o."orgId" AND om."userId"=o."userId"
            WHERE o."orgId"=organization AND o."projectId"=pm."projectId" AND o."userId"<>target_id AND o.active
              AND o.role IN ('OWNER','ADMIN') AND om.active)) THEN
      RAISE EXCEPTION USING ERRCODE='NXL03',MESSAGE='Sole project administrator';
    END IF;
    UPDATE public."Membership" SET active=(next_status='active') WHERE "orgId"=organization AND "userId"=target_id;
    IF next_status='removed' THEN
      UPDATE public."ProjectMembership" SET active=false WHERE "orgId"=organization AND "userId"=target_id AND active;
    END IF;
    INSERT INTO navyix_lifecycle.member_status(org_id,user_id,status,revision,changed_by,changed_at)
      VALUES(organization,target_id,next_status,current_revision+1,actor.id,now_at)
      ON CONFLICT (org_id,user_id) DO UPDATE SET status=EXCLUDED.status,revision=EXCLUDED.revision,
        changed_by=EXCLUDED.changed_by,changed_at=EXCLUDED.changed_at;
    result:=jsonb_build_object('orgId',organization,'userId',target_id,'status',next_status,'revision',current_revision+1,'requestId',p_request_id);
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,'organization.'||command,'Membership',target_id::text,
        jsonb_build_object('requestId',p_request_id,'requestHash',payload->>'requestHash','role',target.role,
          'before',current_status,'after',next_status,'revision',current_revision+1),now_at);
  ELSIF command='deletion.request' THEN
    IF payload->>'reason' IS NULL OR length(btrim(payload->>'reason')) NOT BETWEEN 1 AND 500 OR payload->>'confirmSlug' IS DISTINCT FROM org.slug THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid deletion request';
    END IF;
    IF EXISTS (SELECT 1 FROM navyix_lifecycle.deletion_request WHERE org_id=organization AND state='requested') THEN
      RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Deletion already requested';
    END IF;
    INSERT INTO navyix_lifecycle.deletion_request(id,org_id,state,reason,requested_by,requested_at)
      VALUES(gen_random_uuid(),organization,'requested',btrim(payload->>'reason'),actor.id,now_at) RETURNING * INTO item;
    result:=jsonb_build_object('orgId',organization,'deletionRequestId',item.id,'state',item.state,'requestedAt',item.requested_at,'requestId',p_request_id);
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,'organization.deletion.request','OrganizationDeletionRequest',item.id::text,
        jsonb_build_object('requestId',p_request_id,'requestHash',payload->>'requestHash'),now_at);
  ELSE
    SELECT * INTO item FROM navyix_lifecycle.deletion_request WHERE id=(payload->>'deletionRequestId')::uuid AND org_id=organization FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Deletion request unavailable'; END IF;
    IF item.state<>'requested' THEN RAISE EXCEPTION USING ERRCODE='NXL06',MESSAGE='Invalid transition'; END IF;
    UPDATE navyix_lifecycle.deletion_request SET state='cancelled',cancelled_by=actor.id,cancelled_at=now_at WHERE id=item.id;
    result:=jsonb_build_object('orgId',organization,'deletionRequestId',item.id,'state','cancelled','requestId',p_request_id);
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,'organization.deletion.cancel','OrganizationDeletionRequest',item.id::text,
        jsonb_build_object('requestId',p_request_id,'requestHash',payload->>'requestHash'),now_at);
  END IF;
  INSERT INTO navyix_lifecycle.request(issuer,subject,request_id,request_hash,org_id,command,result)
    VALUES(v_issuer,v_subject,p_request_id,payload->>'requestHash',organization,command,result);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION navyix_lifecycle.execute(text,uuid,jsonb,uuid) FROM PUBLIC;
-- Re-assert the restricted owner (CREATE OR REPLACE keeps it; this fails closed if it was ever changed).
GRANT CREATE ON SCHEMA navyix_lifecycle TO navyix_lifecycle_executor;
ALTER FUNCTION navyix_lifecycle.execute(text,uuid,jsonb,uuid) OWNER TO navyix_lifecycle_executor;
REVOKE CREATE ON SCHEMA navyix_lifecycle FROM navyix_lifecycle_executor;
GRANT EXECUTE ON FUNCTION navyix_lifecycle.execute(text,uuid,jsonb,uuid) TO navyix_runtime;
COMMIT;
