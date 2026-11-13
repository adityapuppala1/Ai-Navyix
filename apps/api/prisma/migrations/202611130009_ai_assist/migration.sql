-- Opt-in G5 part 1: approved-source AI drafts. Owner-created source approvals, server-built bounded
-- context, persisted runs with validated drafts, and recorded human decisions. Nothing here changes
-- workflow records, readiness, membership or project access. Additive; apply with the separate
-- migration administrator. Runtime access is only through navyix_ai.execute (SECURITY DEFINER,
-- NOLOGIN owner), exactly like the G4 lifecycle migration.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='navyix_ai_executor') THEN
    CREATE ROLE navyix_ai_executor NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='navyix_ai_executor' AND
    (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication))
    OR pg_has_role('navyix_app','navyix_ai_executor','member') THEN
    RAISE EXCEPTION 'Unsafe AI executor';
  END IF;
END $$;
CREATE SCHEMA navyix_ai;
REVOKE ALL ON SCHEMA navyix_ai FROM PUBLIC;
GRANT USAGE ON SCHEMA navyix_ai TO navyix_runtime,navyix_ai_executor;
GRANT USAGE ON SCHEMA public TO navyix_ai_executor;

-- An approval names exactly one project, the source types and purposes it covers, and the provider,
-- model, region and provider-side retention policy the owner accepted. Revocation is a state change.
CREATE TABLE navyix_ai.approval (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES public."Organization"(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL,
  sources text[] NOT NULL CHECK (cardinality(sources) BETWEEN 1 AND 4
    AND sources <@ ARRAY['requirements','designs','tests','assessment']::text[]),
  purposes text[] NOT NULL CHECK (cardinality(purposes) BETWEEN 1 AND 2
    AND purposes <@ ARRAY['gap_review','assessment_explanation']::text[]),
  provider text NOT NULL CHECK (provider IN ('anthropic','fake')),
  model text NOT NULL CHECK (model ~ '^[a-z0-9][a-z0-9.-]{0,79}$'),
  region text NOT NULL CHECK (region ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  retention text NOT NULL CHECK (length(retention) BETWEEN 1 AND 200),
  state text NOT NULL CHECK (state IN ('active','revoked')),
  created_by uuid NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  revoked_by uuid REFERENCES public."User"(id) ON DELETE RESTRICT,
  revoked_at timestamptz,
  FOREIGN KEY (org_id,project_id) REFERENCES public."Project"("orgId",id) ON DELETE RESTRICT,
  CHECK ((state='active' AND revoked_by IS NULL AND revoked_at IS NULL)
    OR (state='revoked' AND revoked_by IS NOT NULL AND revoked_at IS NOT NULL))
);
CREATE INDEX approval_project ON navyix_ai.approval(org_id,project_id,state);
-- A run stores references (record ID + revision), never copies of the source text.
CREATE TABLE navyix_ai.run (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES public."Organization"(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  approval_id uuid NOT NULL REFERENCES navyix_ai.approval(id) ON DELETE RESTRICT,
  purpose text NOT NULL CHECK (purpose IN ('gap_review','assessment_explanation')),
  provider text NOT NULL, model text NOT NULL, region text NOT NULL, retention text NOT NULL,
  assessment_id text CHECK (assessment_id ~ '^ASM-\d{3}$'),
  note text CHECK (length(note) <= 500),
  request_id uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  source_refs jsonb NOT NULL CHECK (jsonb_typeof(source_refs)='array'),
  source_chars integer NOT NULL CHECK (source_chars >= 0),
  token_estimate integer NOT NULL CHECK (token_estimate > 0),
  input_tokens integer CHECK (input_tokens >= 0), output_tokens integer CHECK (output_tokens >= 0),
  context_hash text CHECK (context_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL CHECK (status IN ('pending','completed','rejected','failed','revoked')),
  output jsonb CHECK (output IS NULL OR (jsonb_typeof(output)='object' AND octet_length(output::text) <= 100000)),
  issues jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(issues)='array'),
  created_at timestamptz NOT NULL,
  completed_at timestamptz,
  UNIQUE (org_id,actor_id,request_id),
  FOREIGN KEY (org_id,project_id) REFERENCES public."Project"("orgId",id) ON DELETE RESTRICT,
  CHECK ((status='pending') = (completed_at IS NULL)),
  CHECK (output IS NULL OR status='completed')
);
CREATE INDEX run_budget ON navyix_ai.run(org_id,created_at);
CREATE INDEX run_project ON navyix_ai.run(org_id,project_id,created_at DESC);
-- One human decision per draft item. Recording a decision changes nothing else.
CREATE TABLE navyix_ai.decision (
  run_id uuid NOT NULL REFERENCES navyix_ai.run(id) ON DELETE RESTRICT,
  item_id text NOT NULL CHECK (item_id ~ '^[SP]\d{1,2}$'),
  org_id uuid NOT NULL REFERENCES public."Organization"(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK (decision IN ('accepted','edited','rejected')),
  note text CHECK (length(note) <= 500),
  edited jsonb CHECK (edited IS NULL OR (jsonb_typeof(edited)='object' AND octet_length(edited::text) <= 4000)),
  decided_at timestamptz NOT NULL,
  PRIMARY KEY (run_id,item_id),
  CHECK ((decision='edited') = (edited IS NOT NULL))
);
CREATE TABLE navyix_ai.request (
  issuer text NOT NULL, subject text NOT NULL, request_id uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  org_id uuid NOT NULL REFERENCES public."Organization"(id) ON DELETE RESTRICT,
  command text NOT NULL,
  result jsonb NOT NULL CHECK (jsonb_typeof(result)='object'),
  PRIMARY KEY (issuer,subject,request_id)
);
ALTER TABLE navyix_ai.approval ENABLE ROW LEVEL SECURITY;
ALTER TABLE navyix_ai.approval FORCE ROW LEVEL SECURITY;
ALTER TABLE navyix_ai.run ENABLE ROW LEVEL SECURITY;
ALTER TABLE navyix_ai.run FORCE ROW LEVEL SECURITY;
ALTER TABLE navyix_ai.decision ENABLE ROW LEVEL SECURITY;
ALTER TABLE navyix_ai.decision FORCE ROW LEVEL SECURITY;
ALTER TABLE navyix_ai.request ENABLE ROW LEVEL SECURITY;
ALTER TABLE navyix_ai.request FORCE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA navyix_ai FROM PUBLIC,navyix_runtime;
GRANT SELECT,INSERT ON navyix_ai.approval,navyix_ai.run,navyix_ai.decision,navyix_ai.request TO navyix_ai_executor;
GRANT UPDATE(state,revoked_by,revoked_at) ON navyix_ai.approval TO navyix_ai_executor;
GRANT UPDATE(status,output,issues,input_tokens,output_tokens,context_hash,token_estimate,completed_at) ON navyix_ai.run TO navyix_ai_executor;
CREATE POLICY ai_approval_rw ON navyix_ai.approval FOR ALL TO navyix_ai_executor
  USING (org_id::text=current_setting('navyix.org_id',true)) WITH CHECK (org_id::text=current_setting('navyix.org_id',true));
CREATE POLICY ai_run_rw ON navyix_ai.run FOR ALL TO navyix_ai_executor
  USING (org_id::text=current_setting('navyix.org_id',true)) WITH CHECK (org_id::text=current_setting('navyix.org_id',true));
CREATE POLICY ai_decision_rw ON navyix_ai.decision FOR ALL TO navyix_ai_executor
  USING (org_id::text=current_setting('navyix.org_id',true)) WITH CHECK (org_id::text=current_setting('navyix.org_id',true));
CREATE POLICY ai_receipt_read ON navyix_ai.request FOR SELECT TO navyix_ai_executor USING (
  issuer=current_setting('navyix.issuer',true) AND subject=current_setting('navyix.subject',true));
CREATE POLICY ai_receipt_insert ON navyix_ai.request FOR INSERT TO navyix_ai_executor WITH CHECK (
  issuer=current_setting('navyix.issuer',true) AND subject=current_setting('navyix.subject',true)
  AND org_id::text=current_setting('navyix.org_id',true));

-- Read-only access to identity, membership and the project's own workflow records, scoped to the
-- transaction-local organization. The executor can write nothing outside navyix_ai except audit rows.
GRANT SELECT ON public."User",public."Organization",public."Membership",public."Project",public."ProjectMembership",
  public."WorkflowState",public."WorkflowSnapshot" TO navyix_ai_executor;
GRANT INSERT ON public."AuditEvent" TO navyix_ai_executor;
CREATE POLICY ai_user_read ON public."User" FOR SELECT TO navyix_ai_executor USING (
  ("oidcIssuer"=current_setting('navyix.issuer',true) AND "oidcSubject"=current_setting('navyix.subject',true))
  OR EXISTS (SELECT 1 FROM public."Membership" m WHERE m."userId"="User".id AND m."orgId"::text=current_setting('navyix.org_id',true)));
CREATE POLICY ai_org_read ON public."Organization" FOR SELECT TO navyix_ai_executor USING (id::text=current_setting('navyix.org_id',true));
CREATE POLICY ai_membership_read ON public."Membership" FOR SELECT TO navyix_ai_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY ai_project_read ON public."Project" FOR SELECT TO navyix_ai_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY ai_access_read ON public."ProjectMembership" FOR SELECT TO navyix_ai_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY ai_state_read ON public."WorkflowState" FOR SELECT TO navyix_ai_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY ai_snapshot_read ON public."WorkflowSnapshot" FOR SELECT TO navyix_ai_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY ai_audit_insert ON public."AuditEvent" FOR INSERT TO navyix_ai_executor WITH CHECK (
  "orgId"::text=current_setting('navyix.org_id',true)
  AND action IN ('ai.approval.create','ai.approval.revoke','ai.run.complete','ai.decision.record')
  AND EXISTS (SELECT 1 FROM public."User" u WHERE u.id::text="actorId" AND u."oidcIssuer"=current_setting('navyix.issuer',true)
    AND u."oidcSubject"=current_setting('navyix.subject',true) AND u.active));

CREATE FUNCTION navyix_ai.execute(command text, organization uuid, payload jsonb, p_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET row_security=on AS $$
DECLARE
  v_issuer text:=current_setting('navyix.issuer',true); v_subject text:=current_setting('navyix.subject',true);
  actor public."User"%ROWTYPE; member public."Membership"%ROWTYPE; access public."ProjectMembership"%ROWTYPE;
  org public."Organization"%ROWTYPE; appr navyix_ai.approval%ROWTYPE; item navyix_ai.run%ROWTYPE;
  receipt navyix_ai.request%ROWTYPE; now_at timestamptz:=clock_timestamp();
  v_project uuid; result jsonb; sources jsonb; refs jsonb; state_data jsonb; snap jsonb; chars integer; estimate integer;
  used_requests integer; used_tokens bigint; final_status text; v_purpose text; v_assessment text; v_note text;
BEGIN
  IF v_issuer IS NULL OR v_issuer='' OR v_subject IS NULL OR v_subject='' OR length(v_subject)>255 OR organization IS NULL OR
     command IS NULL OR command NOT IN ('status','approvals','approval.create','approval.revoke','runs','run.get','run.prepare',
       'run.complete','decision.record') OR payload IS NULL OR jsonb_typeof(payload)<>'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid AI request';
  END IF;
  PERFORM set_config('navyix.org_id',organization::text,true);
  SELECT * INTO org FROM public."Organization" WHERE id=organization AND active;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Organization access unavailable'; END IF;
  -- Authority only from stored identity + membership rows, never token or browser role claims.
  -- No row locks on public tables (the executor has no UPDATE there); the caller runs SERIALIZABLE.
  SELECT * INTO actor FROM public."User" WHERE "oidcIssuer"=v_issuer AND "oidcSubject"=v_subject AND active;
  IF FOUND THEN
    SELECT * INTO member FROM public."Membership" WHERE "orgId"=organization AND "userId"=actor.id AND active;
  END IF;
  IF actor.id IS NULL OR member.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Organization access unavailable'; END IF;

  IF payload ? 'projectId' AND payload->>'projectId' IS NOT NULL THEN
    v_project:=(payload->>'projectId')::uuid;
    SELECT * INTO access FROM public."ProjectMembership" WHERE "orgId"=organization AND "projectId"=v_project AND "userId"=actor.id AND active;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Project access unavailable'; END IF;
  ELSIF command IN ('runs','run.get','run.prepare','decision.record','approval.create') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Project required';
  END IF;

  IF command='status' THEN
    SELECT count(*),coalesce(sum(greatest(token_estimate,coalesce(input_tokens,0)+coalesce(output_tokens,0))),0)
      INTO used_requests,used_tokens FROM navyix_ai.run WHERE org_id=organization AND created_at>now_at-interval '1 day';
    RETURN jsonb_build_object('orgId',organization,'actorRole',member.role,'measuredAt',now_at,
      'usage',jsonb_build_object('requests',used_requests,'tokens',used_tokens,'window','rolling 24 hours'));
  END IF;

  IF command='approvals' THEN
    SELECT coalesce(jsonb_agg(row_data ORDER BY created_at DESC),'[]'::jsonb) INTO result FROM (
      SELECT a.created_at, jsonb_build_object('id',a.id,'projectId',a.project_id,'projectName',p.name,'sources',to_jsonb(a.sources),
        'purposes',to_jsonb(a.purposes),'provider',a.provider,'model',a.model,'region',a.region,'retention',a.retention,'state',a.state,
        'createdAt',a.created_at,'createdBy',cu.email,'revokedAt',a.revoked_at) row_data
      FROM navyix_ai.approval a JOIN public."Project" p ON p."orgId"=a.org_id AND p.id=a.project_id
        JOIN public."User" cu ON cu.id=a.created_by
      WHERE a.org_id=organization AND (v_project IS NULL OR a.project_id=v_project)
        AND (member.role='OWNER' OR EXISTS (SELECT 1 FROM public."ProjectMembership" pm WHERE pm."orgId"=organization
          AND pm."projectId"=a.project_id AND pm."userId"=actor.id AND pm.active))
      ORDER BY a.created_at DESC LIMIT 100) page;
    RETURN jsonb_build_object('orgId',organization,'actorRole',member.role,'approvals',result);
  END IF;

  IF command='runs' THEN
    SELECT coalesce(jsonb_agg(row_data ORDER BY created_at DESC),'[]'::jsonb) INTO result FROM (
      SELECT r.created_at, jsonb_build_object('id',r.id,'purpose',r.purpose,'status',r.status,'provider',r.provider,'model',r.model,
        'approvalId',r.approval_id,'assessmentId',r.assessment_id,'createdAt',r.created_at,'createdBy',u.email,
        'tokenEstimate',r.token_estimate,'issueCount',jsonb_array_length(r.issues),
        'itemCount',coalesce(jsonb_array_length(coalesce(r.output->'suggestions',r.output->'points')),0)) row_data
      FROM navyix_ai.run r JOIN public."User" u ON u.id=r.actor_id
      WHERE r.org_id=organization AND r.project_id=v_project ORDER BY r.created_at DESC LIMIT 20) page;
    RETURN jsonb_build_object('orgId',organization,'projectId',v_project,'projectRole',access.role,'runs',result);
  END IF;

  IF command IN ('run.get','run.complete') THEN
    SELECT * INTO item FROM navyix_ai.run WHERE id=(payload->>'runId')::uuid AND org_id=organization
      AND (v_project IS NULL OR project_id=v_project) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Run unavailable'; END IF;
    IF command='run.complete' THEN
      -- Only the actor who prepared the run can complete it, once. Approval and project access are
      -- re-checked now: a revocation during the provider call discards the draft.
      IF item.actor_id<>actor.id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Run unavailable'; END IF;
      IF item.status<>'pending' THEN RAISE EXCEPTION USING ERRCODE='NXA05',MESSAGE='Run already completed'; END IF;
      final_status:=payload->>'status';
      IF final_status IS NULL OR final_status NOT IN ('completed','rejected','failed') OR jsonb_typeof(payload->'issues') IS DISTINCT FROM 'array'
         OR (final_status='completed' AND jsonb_typeof(payload->'output') IS DISTINCT FROM 'object')
         OR (final_status<>'completed' AND coalesce(jsonb_typeof(payload->'output'),'null')<>'null') THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid completion';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM navyix_ai.approval a WHERE a.id=item.approval_id AND a.state='active')
         OR NOT EXISTS (SELECT 1 FROM public."ProjectMembership" pm WHERE pm."orgId"=organization AND pm."projectId"=item.project_id
           AND pm."userId"=actor.id AND pm.active AND pm.role IN ('OWNER','ADMIN','CONTRIBUTOR','REVIEWER')) THEN
        UPDATE navyix_ai.run SET status='revoked',output=NULL,completed_at=now_at,
          issues=jsonb_build_array(jsonb_build_object('code','APPROVAL_OR_ACCESS_REVOKED','message','The approval or project access ended during the run; the draft was discarded.'))
          WHERE id=item.id;
        final_status:='revoked';
      ELSE
        UPDATE navyix_ai.run SET status=final_status,
          output=CASE WHEN final_status='completed' THEN payload->'output' ELSE NULL END,
          issues=payload->'issues',input_tokens=(payload->>'inputTokens')::integer,output_tokens=(payload->>'outputTokens')::integer,
          context_hash=payload->>'contextHash',token_estimate=greatest(token_estimate,coalesce((payload->>'tokenEstimate')::integer,0)),
          completed_at=now_at WHERE id=item.id;
      END IF;
      INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
        VALUES(gen_random_uuid(),organization,actor.id::text,'ai.run.complete','AiRun',item.id::text,
          jsonb_build_object('requestId',item.request_id,'projectId',item.project_id,'approvalId',item.approval_id,'purpose',item.purpose,
            'provider',item.provider,'model',item.model,'status',final_status,'tokenEstimate',item.token_estimate),now_at);
      SELECT * INTO item FROM navyix_ai.run WHERE id=item.id;
    END IF;
    RETURN jsonb_build_object('orgId',organization,'run',jsonb_build_object('id',item.id,'projectId',item.project_id,'approvalId',item.approval_id,
      'purpose',item.purpose,'provider',item.provider,'model',item.model,'region',item.region,'retention',item.retention,
      'assessmentId',item.assessment_id,'note',item.note,'status',item.status,'sourceRefs',item.source_refs,'tokenEstimate',item.token_estimate,
      'inputTokens',item.input_tokens,'outputTokens',item.output_tokens,'output',item.output,'issues',item.issues,
      'createdAt',item.created_at,'completedAt',item.completed_at,'requestId',item.request_id,
      'createdBy',(SELECT email FROM public."User" WHERE id=item.actor_id),
      'decisions',(SELECT coalesce(jsonb_agg(jsonb_build_object('itemId',d.item_id,'decision',d.decision,'note',d.note,'edited',d.edited,
        'decidedAt',d.decided_at,'decidedBy',u.email) ORDER BY d.item_id),'[]'::jsonb)
        FROM navyix_ai.decision d JOIN public."User" u ON u.id=d.actor_id WHERE d.run_id=item.id)));
  END IF;

  IF p_request_id IS NULL OR payload->>'requestHash' IS NULL OR (payload->>'requestHash') !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Request identifier required';
  END IF;

  IF command='run.prepare' THEN
    IF access.role NOT IN ('OWNER','ADMIN','CONTRIBUTOR','REVIEWER') THEN RAISE EXCEPTION USING ERRCODE='NXA01',MESSAGE='Role cannot run'; END IF;
    -- Replay: same actor + request ID returns the stored run (authority was rechecked above).
    SELECT * INTO item FROM navyix_ai.run WHERE org_id=organization AND actor_id=actor.id AND request_id=p_request_id;
    IF FOUND THEN
      IF item.request_hash<>payload->>'requestHash' THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Request conflict'; END IF;
      RETURN jsonb_build_object('replay',true,'runId',item.id,'status',item.status);
    END IF;
    v_purpose:=payload->>'purpose'; v_assessment:=payload->>'assessmentId'; v_note:=payload->>'note';
    IF v_purpose IS NULL OR v_purpose NOT IN ('gap_review','assessment_explanation')
       OR (v_purpose='assessment_explanation' AND (v_assessment IS NULL OR v_assessment !~ '^ASM-\d{3}$'))
       OR (v_purpose='gap_review' AND v_assessment IS NOT NULL) OR coalesce(length(v_note),0)>500
       OR coalesce((payload->>'maxOutputTokens')::integer,0) NOT BETWEEN 256 AND 16000
       OR coalesce((payload->>'dailyRequests')::integer,0) NOT BETWEEN 1 AND 1000
       OR coalesce((payload->>'dailyTokens')::integer,0) NOT BETWEEN 1000 AND 2000000 THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid run';
    END IF;
    -- The approval is checked BEFORE any source record is read.
    SELECT * INTO appr FROM navyix_ai.approval WHERE id=(payload->>'approvalId')::uuid AND org_id=organization AND project_id=v_project
      AND state='active' AND v_purpose=ANY(purposes) FOR SHARE;
    IF NOT FOUND OR (v_purpose='gap_review' AND NOT 'requirements'=ANY(appr.sources))
       OR (v_purpose='assessment_explanation' AND NOT 'assessment'=ANY(appr.sources)) THEN
      RAISE EXCEPTION USING ERRCODE='NXA02',MESSAGE='Approval unavailable';
    END IF;
    IF appr.provider IS DISTINCT FROM payload->>'provider' OR appr.model IS DISTINCT FROM payload->>'model' THEN
      RAISE EXCEPTION USING ERRCODE='NXA07',MESSAGE='Approval names a different provider or model';
    END IF;
    -- Only the approved project's records of the approved source types are selected.
    IF v_purpose='gap_review' THEN
      SELECT data INTO state_data FROM public."WorkflowState" WHERE "orgId"=organization AND "projectId"=v_project;
      IF state_data IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Project unavailable'; END IF;
      IF jsonb_array_length(state_data->'requirements')>50 OR jsonb_array_length(state_data->'designs')>50
         OR jsonb_array_length(state_data->'testCases')>100 THEN
        RAISE EXCEPTION USING ERRCODE='NXA03',MESSAGE='Too many source records';
      END IF;
      sources:=jsonb_build_object(
        'requirements',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',r->>'id','revision',(r->>'revision')::integer,'title',r->>'title',
          'acceptance',r->>'acceptance','reviewed',(r->>'reviewedRevision') IS NOT DISTINCT FROM (r->>'revision')) ORDER BY ord),'[]'::jsonb)
          FROM jsonb_array_elements(state_data->'requirements') WITH ORDINALITY AS x(r,ord)),
        'designs',CASE WHEN 'designs'=ANY(appr.sources) THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',d->>'id','revision',1,'title',d->>'title',
          'decision',d->>'decision','requirements',d->'requirements','reviewed',d->>'reviewedAt' IS NOT NULL) ORDER BY ord),'[]'::jsonb)
          FROM jsonb_array_elements(state_data->'designs') WITH ORDINALITY AS x(d,ord)) ELSE NULL END,
        'tests',CASE WHEN 'tests'=ANY(appr.sources) THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',t->>'id','revision',(t->>'revision')::integer,
          'title',t->>'title','requirementId',t->>'requirementId','requirementRevision',(t->>'requirementRevision')::integer,
          'steps',t->>'steps','expected',t->>'expected') ORDER BY ord),'[]'::jsonb)
          FROM jsonb_array_elements(state_data->'testCases') WITH ORDINALITY AS x(t,ord)) ELSE NULL END);
      sources:=jsonb_strip_nulls(sources);
      refs:=(SELECT coalesce(jsonb_agg(jsonb_build_object('type',k,'recordId',e->>'id','revision',(e->>'revision')::integer)),'[]'::jsonb)
        FROM jsonb_each(sources) AS s(k,v), jsonb_array_elements(v) e);
    ELSE
      SELECT data INTO snap FROM public."WorkflowSnapshot" WHERE "orgId"=organization AND "projectId"=v_project AND id=v_assessment;
      IF snap IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Assessment unavailable'; END IF;
      IF jsonb_typeof(snap->'criteria') IS DISTINCT FROM 'array' OR jsonb_array_length(snap->'criteria')>200 THEN
        RAISE EXCEPTION USING ERRCODE='NXA03',MESSAGE='Too many criteria';
      END IF;
      sources:=jsonb_build_object('assessment',jsonb_build_object('id',snap->>'id','revision',(snap->>'projectRevision')::integer,
        'status',snap->>'status','stage',snap->>'stage','environment',snap->>'environment','buildId',snap->>'buildId',
        'artifactDigest',snap->>'artifactDigest','evaluatedAt',snap->>'evaluatedAt','met',snap->'met','total',snap->'total',
        'criteria',(SELECT coalesce(jsonb_agg(jsonb_build_object('key',c->>'key','title',c->>'title','status',c->>'status','reason',c->>'reason') ORDER BY ord),'[]'::jsonb)
          FROM jsonb_array_elements(snap->'criteria') WITH ORDINALITY AS x(c,ord))));
      refs:=jsonb_build_array(jsonb_build_object('type','assessment','recordId',snap->>'id','revision',(snap->>'projectRevision')::integer));
    END IF;
    chars:=octet_length(sources::text);
    IF chars>60000 THEN RAISE EXCEPTION USING ERRCODE='NXA03',MESSAGE='Source text too large'; END IF;
    estimate:=ceil((chars+coalesce(length(v_note),0))/3.0)::integer+1500+(payload->>'maxOutputTokens')::integer;
    -- Per-organization budget from real rows, serialized per organization.
    PERFORM pg_advisory_xact_lock(hashtextextended('navyix_ai:'||organization::text,0));
    SELECT count(*),coalesce(sum(greatest(token_estimate,coalesce(input_tokens,0)+coalesce(output_tokens,0))),0)
      INTO used_requests,used_tokens FROM navyix_ai.run WHERE org_id=organization AND created_at>now_at-interval '1 day';
    IF used_requests+1>(payload->>'dailyRequests')::integer OR used_tokens+estimate>(payload->>'dailyTokens')::integer THEN
      RAISE EXCEPTION USING ERRCODE='NXA04',MESSAGE='Budget exceeded';
    END IF;
    INSERT INTO navyix_ai.run(id,org_id,project_id,actor_id,approval_id,purpose,provider,model,region,retention,assessment_id,note,
      request_id,request_hash,source_refs,source_chars,token_estimate,status,created_at)
      VALUES(gen_random_uuid(),organization,v_project,actor.id,appr.id,v_purpose,appr.provider,appr.model,appr.region,appr.retention,
        v_assessment,v_note,p_request_id,payload->>'requestHash',refs,chars,estimate,'pending',now_at) RETURNING * INTO item;
    RETURN jsonb_build_object('replay',false,'runId',item.id,'tokenEstimate',estimate,'sourceChars',chars,'sourceRefs',refs,'sources',sources,
      'approval',jsonb_build_object('id',appr.id,'provider',appr.provider,'model',appr.model,'region',appr.region,'retention',appr.retention));
  END IF;

  SELECT * INTO receipt FROM navyix_ai.request r WHERE r.issuer=v_issuer AND r.subject=v_subject AND r.request_id=p_request_id;
  IF FOUND THEN
    IF receipt.request_hash<>payload->>'requestHash' OR receipt.org_id<>organization OR receipt.command<>command THEN
      RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Request conflict';
    END IF;
    -- Authority was rechecked above; approval changes also stay owner-only on replay.
    IF command LIKE 'approval.%' AND member.role<>'OWNER' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owner required'; END IF;
    RETURN receipt.result;
  END IF;

  IF command='approval.create' THEN
    IF member.role<>'OWNER' THEN RAISE EXCEPTION USING ERRCODE='NXA01',MESSAGE='Owner required'; END IF;
    IF jsonb_typeof(payload->'sources') IS DISTINCT FROM 'array' OR jsonb_typeof(payload->'purposes') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid approval';
    END IF;
    IF (SELECT count(*) FROM navyix_ai.approval WHERE org_id=organization AND project_id=v_project AND state='active')>=10 THEN
      RAISE EXCEPTION USING ERRCODE='NXA06',MESSAGE='Too many active approvals';
    END IF;
    INSERT INTO navyix_ai.approval(id,org_id,project_id,sources,purposes,provider,model,region,retention,state,created_by,created_at)
      VALUES(gen_random_uuid(),organization,v_project,
        ARRAY(SELECT jsonb_array_elements_text(payload->'sources')),ARRAY(SELECT jsonb_array_elements_text(payload->'purposes')),
        payload->>'provider',payload->>'model',payload->>'region',payload->>'retention','active',actor.id,now_at) RETURNING * INTO appr;
    result:=jsonb_build_object('orgId',organization,'approvalId',appr.id,'projectId',appr.project_id,'state',appr.state,'requestId',p_request_id);
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,'ai.approval.create','AiApproval',appr.id::text,
        jsonb_build_object('requestId',p_request_id,'requestHash',payload->>'requestHash','projectId',appr.project_id,
          'sources',to_jsonb(appr.sources),'purposes',to_jsonb(appr.purposes),'provider',appr.provider,'model',appr.model,
          'region',appr.region,'retention',appr.retention),now_at);
  ELSIF command='approval.revoke' THEN
    IF member.role<>'OWNER' THEN RAISE EXCEPTION USING ERRCODE='NXA01',MESSAGE='Owner required'; END IF;
    SELECT * INTO appr FROM navyix_ai.approval WHERE id=(payload->>'approvalId')::uuid AND org_id=organization FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Approval unavailable'; END IF;
    IF appr.state<>'active' THEN RAISE EXCEPTION USING ERRCODE='NXA05',MESSAGE='Already revoked'; END IF;
    UPDATE navyix_ai.approval SET state='revoked',revoked_by=actor.id,revoked_at=now_at WHERE id=appr.id;
    result:=jsonb_build_object('orgId',organization,'approvalId',appr.id,'state','revoked','requestId',p_request_id);
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,'ai.approval.revoke','AiApproval',appr.id::text,
        jsonb_build_object('requestId',p_request_id,'requestHash',payload->>'requestHash','projectId',appr.project_id),now_at);
  ELSE -- decision.record
    IF access.role NOT IN ('OWNER','ADMIN','CONTRIBUTOR','REVIEWER') THEN RAISE EXCEPTION USING ERRCODE='NXA01',MESSAGE='Role cannot decide'; END IF;
    SELECT * INTO item FROM navyix_ai.run WHERE id=(payload->>'runId')::uuid AND org_id=organization AND project_id=v_project;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Run unavailable'; END IF;
    IF item.status<>'completed' OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(item.output->'suggestions',item.output->'points')) e
         WHERE e->>'id'=payload->>'itemId') THEN
      RAISE EXCEPTION USING ERRCODE='NXA05',MESSAGE='Item unavailable';
    END IF;
    IF coalesce(payload->>'decision','') NOT IN ('accepted','edited','rejected')
       OR ((payload->>'decision')='edited') <> (coalesce(jsonb_typeof(payload->'edited'),'null')='object') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid decision';
    END IF;
    INSERT INTO navyix_ai.decision(run_id,item_id,org_id,actor_id,decision,note,edited,decided_at)
      VALUES(item.id,payload->>'itemId',organization,actor.id,payload->>'decision',nullif(payload->>'note',''),
        CASE WHEN jsonb_typeof(payload->'edited')='object' THEN payload->'edited' ELSE NULL END,now_at);
    result:=jsonb_build_object('orgId',organization,'runId',item.id,'itemId',payload->>'itemId','decision',payload->>'decision','requestId',p_request_id);
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,'ai.decision.record','AiRun',item.id::text,
        jsonb_build_object('requestId',p_request_id,'requestHash',payload->>'requestHash','itemId',payload->>'itemId','decision',payload->>'decision'),now_at);
  END IF;
  INSERT INTO navyix_ai.request(issuer,subject,request_id,request_hash,org_id,command,result)
    VALUES(v_issuer,v_subject,p_request_id,payload->>'requestHash',organization,command,result);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION navyix_ai.execute(text,uuid,jsonb,uuid) FROM PUBLIC;
-- ALTER OWNER requires CREATE temporarily; it is revoked in this same transaction.
GRANT CREATE ON SCHEMA navyix_ai TO navyix_ai_executor;
ALTER FUNCTION navyix_ai.execute(text,uuid,jsonb,uuid) OWNER TO navyix_ai_executor;
REVOKE CREATE ON SCHEMA navyix_ai FROM navyix_ai_executor;
GRANT EXECUTE ON FUNCTION navyix_ai.execute(text,uuid,jsonb,uuid) TO navyix_runtime;
COMMIT;
