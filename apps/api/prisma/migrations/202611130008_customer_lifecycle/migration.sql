-- Opt-in G4 customer lifecycle: organization member suspension/reactivation/removal, read-only usage,
-- owner-only bounded export, and owner-requested deletion RECORDS. No hard delete, billing, email,
-- project grants or owner/admin promotion. Destructive processing is an operator script only
-- (docs/DATA_LIFECYCLE.md). Apply with the separate migration administrator.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='navyix_lifecycle_executor') THEN
    CREATE ROLE navyix_lifecycle_executor NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='navyix_lifecycle_executor' AND
    (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication))
    OR pg_has_role('navyix_app','navyix_lifecycle_executor','member') THEN
    RAISE EXCEPTION 'Unsafe lifecycle executor';
  END IF;
END $$;
CREATE SCHEMA navyix_lifecycle;
REVOKE ALL ON SCHEMA navyix_lifecycle FROM PUBLIC;
GRANT USAGE ON SCHEMA navyix_lifecycle TO navyix_runtime,navyix_lifecycle_executor;
GRANT USAGE ON SCHEMA public TO navyix_lifecycle_executor;
GRANT USAGE ON SCHEMA navyix_invitations TO navyix_lifecycle_executor;

-- Absent row = never changed through this feature (status follows Membership.active, revision 0).
CREATE TABLE navyix_lifecycle.member_status (
  org_id uuid NOT NULL REFERENCES public."Organization"(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('active','suspended','removed')),
  revision integer NOT NULL CHECK (revision > 0),
  changed_by uuid NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL,
  PRIMARY KEY (org_id,user_id),
  FOREIGN KEY (org_id,user_id) REFERENCES public."Membership"("orgId","userId") ON DELETE RESTRICT
);
CREATE TABLE navyix_lifecycle.deletion_request (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES public."Organization"(id) ON DELETE RESTRICT,
  state text NOT NULL CHECK (state IN ('requested','cancelled')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  requested_by uuid NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL,
  cancelled_by uuid REFERENCES public."User"(id) ON DELETE RESTRICT,
  cancelled_at timestamptz,
  CHECK ((state='requested' AND cancelled_by IS NULL AND cancelled_at IS NULL)
    OR (state='cancelled' AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL))
);
CREATE UNIQUE INDEX deletion_request_open ON navyix_lifecycle.deletion_request(org_id) WHERE state='requested';
CREATE TABLE navyix_lifecycle.request (
  issuer text NOT NULL, subject text NOT NULL, request_id uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  org_id uuid NOT NULL REFERENCES public."Organization"(id) ON DELETE RESTRICT,
  command text NOT NULL,
  result jsonb NOT NULL CHECK (jsonb_typeof(result)='object'),
  PRIMARY KEY (issuer,subject,request_id)
);
ALTER TABLE navyix_lifecycle.member_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE navyix_lifecycle.member_status FORCE ROW LEVEL SECURITY;
ALTER TABLE navyix_lifecycle.deletion_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE navyix_lifecycle.deletion_request FORCE ROW LEVEL SECURITY;
ALTER TABLE navyix_lifecycle.request ENABLE ROW LEVEL SECURITY;
ALTER TABLE navyix_lifecycle.request FORCE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA navyix_lifecycle FROM PUBLIC,navyix_runtime;
GRANT SELECT,INSERT ON navyix_lifecycle.member_status,navyix_lifecycle.deletion_request,navyix_lifecycle.request TO navyix_lifecycle_executor;
GRANT UPDATE(status,revision,changed_by,changed_at) ON navyix_lifecycle.member_status TO navyix_lifecycle_executor;
GRANT UPDATE(state,cancelled_by,cancelled_at) ON navyix_lifecycle.deletion_request TO navyix_lifecycle_executor;
CREATE POLICY lifecycle_status_rw ON navyix_lifecycle.member_status FOR ALL TO navyix_lifecycle_executor
  USING (org_id::text=current_setting('navyix.org_id',true)) WITH CHECK (org_id::text=current_setting('navyix.org_id',true));
CREATE POLICY lifecycle_deletion_rw ON navyix_lifecycle.deletion_request FOR ALL TO navyix_lifecycle_executor
  USING (org_id::text=current_setting('navyix.org_id',true)) WITH CHECK (org_id::text=current_setting('navyix.org_id',true));
CREATE POLICY lifecycle_receipt_read ON navyix_lifecycle.request FOR SELECT TO navyix_lifecycle_executor USING (
  issuer=current_setting('navyix.issuer',true) AND subject=current_setting('navyix.subject',true));
CREATE POLICY lifecycle_receipt_insert ON navyix_lifecycle.request FOR INSERT TO navyix_lifecycle_executor WITH CHECK (
  issuer=current_setting('navyix.issuer',true) AND subject=current_setting('navyix.subject',true)
  AND org_id::text=current_setting('navyix.org_id',true));

-- The NOLOGIN owner is never granted to application logins; the function below is the only way to
-- exercise these privileges. Every read policy is scoped to the transaction-local organization.
GRANT SELECT ON public."User",public."Organization",public."Membership",public."Project",public."ProjectMembership",
  public."WorkflowState",public."WorkflowSnapshot",public."GitHubObservation",public."AuditEvent" TO navyix_lifecycle_executor;
GRANT SELECT ON navyix_invitations.invitation TO navyix_lifecycle_executor;
GRANT INSERT ON public."AuditEvent" TO navyix_lifecycle_executor;
GRANT UPDATE(active) ON public."User",public."Organization",public."Membership",public."ProjectMembership" TO navyix_lifecycle_executor;
GRANT USAGE ON SCHEMA navyix_team TO navyix_lifecycle_executor;
GRANT EXECUTE ON FUNCTION navyix_team.bump_revision() TO navyix_lifecycle_executor;
CREATE POLICY lifecycle_user_read ON public."User" FOR SELECT TO navyix_lifecycle_executor USING (
  ("oidcIssuer"=current_setting('navyix.issuer',true) AND "oidcSubject"=current_setting('navyix.subject',true))
  OR EXISTS (SELECT 1 FROM public."Membership" m WHERE m."userId"="User".id AND m."orgId"::text=current_setting('navyix.org_id',true)));
CREATE POLICY lifecycle_org_read ON public."Organization" FOR SELECT TO navyix_lifecycle_executor USING (id::text=current_setting('navyix.org_id',true));
CREATE POLICY lifecycle_membership_read ON public."Membership" FOR SELECT TO navyix_lifecycle_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY lifecycle_project_read ON public."Project" FOR SELECT TO navyix_lifecycle_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY lifecycle_access_read ON public."ProjectMembership" FOR SELECT TO navyix_lifecycle_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY lifecycle_state_read ON public."WorkflowState" FOR SELECT TO navyix_lifecycle_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY lifecycle_snapshot_read ON public."WorkflowSnapshot" FOR SELECT TO navyix_lifecycle_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY lifecycle_observation_read ON public."GitHubObservation" FOR SELECT TO navyix_lifecycle_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY lifecycle_audit_read ON public."AuditEvent" FOR SELECT TO navyix_lifecycle_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY lifecycle_invitation_read ON navyix_invitations.invitation FOR SELECT TO navyix_lifecycle_executor USING (org_id::text=current_setting('navyix.org_id',true));
-- Row locks need UPDATE privilege; identity and organization rows can never actually change.
CREATE POLICY lifecycle_user_lock ON public."User" FOR UPDATE TO navyix_lifecycle_executor USING (true) WITH CHECK (false);
CREATE POLICY lifecycle_org_lock ON public."Organization" FOR UPDATE TO navyix_lifecycle_executor USING (id::text=current_setting('navyix.org_id',true)) WITH CHECK (false);
CREATE POLICY lifecycle_membership_update ON public."Membership" FOR UPDATE TO navyix_lifecycle_executor
  USING ("orgId"::text=current_setting('navyix.org_id',true)) WITH CHECK ("orgId"::text=current_setting('navyix.org_id',true));
-- Project access can only be switched OFF here (removal); grants stay with the project-team feature.
CREATE POLICY lifecycle_access_update ON public."ProjectMembership" FOR UPDATE TO navyix_lifecycle_executor
  USING ("orgId"::text=current_setting('navyix.org_id',true)) WITH CHECK ("orgId"::text=current_setting('navyix.org_id',true) AND NOT active);
CREATE POLICY lifecycle_audit_insert ON public."AuditEvent" FOR INSERT TO navyix_lifecycle_executor WITH CHECK (
  "orgId"::text=current_setting('navyix.org_id',true)
  AND action IN ('organization.member.suspend','organization.member.reactivate','organization.member.remove',
    'organization.export','organization.deletion.request','organization.deletion.cancel')
  AND EXISTS (SELECT 1 FROM public."User" u WHERE u.id::text="actorId" AND u."oidcIssuer"=current_setting('navyix.issuer',true)
    AND u."oidcSubject"=current_setting('navyix.subject',true) AND u.active));

CREATE FUNCTION navyix_lifecycle.execute(command text, organization uuid, payload jsonb, p_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET row_security=on AS $$
DECLARE
  v_issuer text:=current_setting('navyix.issuer',true); v_subject text:=current_setting('navyix.subject',true);
  actor public."User"%ROWTYPE; member public."Membership"%ROWTYPE; target public."Membership"%ROWTYPE;
  receipt navyix_lifecycle.request%ROWTYPE; item navyix_lifecycle.deletion_request%ROWTYPE;
  org public."Organization"%ROWTYPE; now_at timestamptz:=clock_timestamp();
  result jsonb; items jsonb; cursor_id uuid; page_size integer; target_id uuid; expected integer;
  current_status text; current_revision integer; next_status text; stored_bytes bigint; last_owner boolean;
BEGIN
  IF v_issuer IS NULL OR v_issuer='' OR v_subject IS NULL OR v_subject='' OR length(v_subject)>255 OR organization IS NULL OR
     command IS NULL OR command NOT IN ('members','usage','export','member.suspend','member.reactivate','member.remove',
       'deletion.request','deletion.cancel') OR payload IS NULL OR jsonb_typeof(payload)<>'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid lifecycle request';
  END IF;
  PERFORM set_config('navyix.org_id',organization::text,true);
  -- Mutations serialize per organization (the same row lock invitation acceptance takes), so the
  -- last-owner check cannot race another suspension or removal.
  IF command IN ('members','usage') THEN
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
     OR (command IN ('export','deletion.request','deletion.cancel') AND member.role<>'OWNER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Organization access unavailable';
  END IF;

  IF command='members' THEN
    page_size:=(payload->>'limit')::integer; cursor_id:=(payload->>'after')::uuid;
    IF page_size IS NULL OR page_size<1 OR page_size>50 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid page'; END IF;
    SELECT coalesce(jsonb_agg(row_data ORDER BY user_id),'[]'::jsonb) INTO items FROM (
      SELECT m."userId" AS user_id, jsonb_build_object('userId',m."userId",'email',u.email,'role',m.role,
        'status',coalesce(s.status,CASE WHEN m.active THEN 'active' ELSE 'suspended' END),
        'accountActive',u.active,'revision',coalesce(s.revision,0),'self',m."userId"=actor.id,
        'changeable',m."userId"<>actor.id AND coalesce(s.status,'')<>'removed'
          AND NOT (member.role='ADMIN' AND m.role IN ('OWNER','ADMIN'))) row_data
      FROM public."Membership" m JOIN public."User" u ON u.id=m."userId"
        LEFT JOIN navyix_lifecycle.member_status s ON s.org_id=m."orgId" AND s.user_id=m."userId"
      WHERE m."orgId"=organization AND (cursor_id IS NULL OR m."userId">cursor_id)
      ORDER BY m."userId" LIMIT page_size+1) page;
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
    -- Bounded before building: the browser proxy accepts at most 4 MB of JSON.
    SELECT coalesce((SELECT sum(octet_length(data::text)) FROM public."WorkflowState" WHERE "orgId"=organization),0)
      + coalesce((SELECT sum(octet_length(data::text)) FROM public."WorkflowSnapshot" WHERE "orgId"=organization),0)
      + coalesce((SELECT sum(octet_length(observation::text)) FROM public."GitHubObservation" WHERE "orgId"=organization),0)
      INTO stored_bytes;
    IF stored_bytes>3000000 THEN RAISE EXCEPTION USING ERRCODE='NXL04',MESSAGE='Export too large'; END IF;
    result:=jsonb_build_object('format','navyix-organization-export/1','exportedAt',now_at,'requestId',p_request_id,
      'organization',jsonb_build_object('id',org.id,'name',org.name,'slug',org.slug,'createdAt',org."createdAt"),
      'members',(SELECT coalesce(jsonb_agg(jsonb_build_object('userId',m."userId",'email',u.email,'role',m.role,
          'status',coalesce(s.status,CASE WHEN m.active THEN 'active' ELSE 'suspended' END)) ORDER BY m."userId"),'[]'::jsonb)
        FROM public."Membership" m JOIN public."User" u ON u.id=m."userId"
          LEFT JOIN navyix_lifecycle.member_status s ON s.org_id=m."orgId" AND s.user_id=m."userId" WHERE m."orgId"=organization),
      'projects',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'createdAt',p."createdAt",
          'revision',w.revision,'workflow',w.data,
          'access',(SELECT coalesce(jsonb_agg(jsonb_build_object('userId',pm."userId",'role',pm.role,'active',pm.active) ORDER BY pm."userId"),'[]'::jsonb)
            FROM public."ProjectMembership" pm WHERE pm."orgId"=p."orgId" AND pm."projectId"=p.id)) ORDER BY p.id),'[]'::jsonb)
        FROM public."Project" p LEFT JOIN public."WorkflowState" w ON w."orgId"=p."orgId" AND w."projectId"=p.id WHERE p."orgId"=organization),
      'savedAssessments',(SELECT coalesce(jsonb_agg(jsonb_build_object('projectId',"projectId",'id',id,'createdAt',"createdAt",'data',data) ORDER BY "projectId",id),'[]'::jsonb)
        FROM public."WorkflowSnapshot" WHERE "orgId"=organization),
      'githubObservations',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'projectId',"projectId",'recordedAt',"recordedAt",'observation',observation) ORDER BY id),'[]'::jsonb)
        FROM public."GitHubObservation" WHERE "orgId"=organization),
      -- Invitation token hashes are never exported.
      'invitations',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'email',email,'role',role,'state',state,'createdAt',created_at,'expiresAt',expires_at) ORDER BY id),'[]'::jsonb)
        FROM navyix_invitations.invitation WHERE org_id=organization),
      'deletionRequests',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'state',state,'reason',reason,'requestedAt',requested_at,'cancelledAt',cancelled_at) ORDER BY requested_at),'[]'::jsonb)
        FROM navyix_lifecycle.deletion_request WHERE org_id=organization),
      'auditEvents',(SELECT coalesce(jsonb_agg(row_data ORDER BY created_at DESC),'[]'::jsonb) FROM (
        SELECT "createdAt" AS created_at,jsonb_build_object('id',id,'actorId',"actorId",'action',action,'entityType',"entityType",'entityId',"entityId",'createdAt',"createdAt") row_data
        FROM public."AuditEvent" WHERE "orgId"=organization ORDER BY "createdAt" DESC LIMIT 2000) a),
      'limits',jsonb_build_object('auditEvents','latest 2000','storedBytes',3000000));
    IF octet_length(result::text)>3500000 THEN RAISE EXCEPTION USING ERRCODE='NXL04',MESSAGE='Export too large'; END IF;
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,'organization.export','Organization',organization::text,
        jsonb_build_object('requestId',p_request_id,'bytes',octet_length(result::text)),now_at);
    RETURN result;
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

  IF command LIKE 'member.%' THEN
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
-- ALTER OWNER requires CREATE temporarily; it is revoked in this same transaction.
GRANT CREATE ON SCHEMA navyix_lifecycle TO navyix_lifecycle_executor;
ALTER FUNCTION navyix_lifecycle.execute(text,uuid,jsonb,uuid) OWNER TO navyix_lifecycle_executor;
REVOKE CREATE ON SCHEMA navyix_lifecycle FROM navyix_lifecycle_executor;
GRANT EXECUTE ON FUNCTION navyix_lifecycle.execute(text,uuid,jsonb,uuid) TO navyix_runtime;
COMMIT;
