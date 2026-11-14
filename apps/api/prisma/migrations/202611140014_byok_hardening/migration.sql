-- BYOK hardening after the independent security re-review of 202611140013_ai_byok (docs/BYOK_VALIDATION_2026-11-14.md).
-- Additive; apply with the separate migration administrator. 202611140013 is not edited.
-- 1. Exactly one usage row per run (unique), and usage rows reference their run and credential. ON DELETE RESTRICT:
--    product "delete" of a credential is a soft delete (key erased, row kept), so usage history always keeps its
--    credential; only the operator organization purge hard-deletes, and it removes usage rows first.
-- 2. Secret release and run usage rows are bound to the approval's provider, exact model and credential.
-- 3. New usage outcome 'completion_failed': the provider was called but run.complete failed.
-- 4. The organization export's aiUsage rows carry valuesClamped like usage.list.
-- No new table access for navyix_runtime/navyix_app; new column grants go to the BYOK executor (NOLOGIN) only.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='navyix_byok_executor' AND
    (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication))
    OR pg_has_role('navyix_app','navyix_byok_executor','member') THEN
    RAISE EXCEPTION 'Unsafe BYOK executor';
  END IF;
  IF EXISTS (SELECT 1 FROM navyix_byok.usage WHERE run_id IS NOT NULL GROUP BY org_id,run_id HAVING count(*)>1) THEN
    RAISE EXCEPTION 'More than one AI usage row for a run; resolve before applying 202611140014';
  END IF;
END $$;
ALTER TABLE navyix_ai.run ADD CONSTRAINT run_org_id_key UNIQUE (org_id,id);
ALTER TABLE navyix_byok.usage DROP CONSTRAINT usage_outcome_check,
  ADD CONSTRAINT usage_outcome_check CHECK (outcome IN ('succeeded','rejected','failed','revoked','completion_failed')),
  ADD CONSTRAINT usage_one_per_run UNIQUE (org_id,run_id),
  ADD CONSTRAINT usage_credential_fk FOREIGN KEY (org_id,credential_id) REFERENCES navyix_byok.credential(org_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT usage_run_fk FOREIGN KEY (org_id,run_id) REFERENCES navyix_ai.run(org_id,id) ON DELETE RESTRICT;
CREATE INDEX usage_credential ON navyix_byok.usage(org_id,credential_id) WHERE credential_id IS NOT NULL;
-- The BYOK executor compares a run's and approval's provider and model (no other columns).
GRANT SELECT(provider,model) ON navyix_ai.run TO navyix_byok_executor;
GRANT SELECT(provider,model) ON navyix_ai.approval TO navyix_byok_executor;

-- navyix_byok.execute regenerated from 202611140013_ai_byok; only the lines marked 202611140014 changed.
CREATE OR REPLACE FUNCTION navyix_byok.execute(command text, organization uuid, payload jsonb, p_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET row_security=on AS $$
#variable_conflict use_variable
DECLARE
  v_issuer text:=current_setting('navyix.issuer',true); v_subject text:=current_setting('navyix.subject',true);
  actor public."User"%ROWTYPE; member public."Membership"%ROWTYPE; cred navyix_byok.credential%ROWTYPE;
  receipt navyix_byok.request%ROWTYPE; now_at timestamptz:=clock_timestamp(); result jsonb; v_from timestamptz; v_to timestamptz;
  manage boolean; v_action text; v_project uuid; price_row navyix_byok.price%ROWTYPE; v_cost numeric; v_currency text; v_clamped boolean;
  cred_provider text;
BEGIN
  IF organization IS NULL OR command IS NULL OR command NOT IN ('credentials','credential.secret','credential.create','credential.rotate',
       'credential.disable','credential.enable','credential.delete','credential.model','usage.record','usage.list','prices','price.set')
     OR payload IS NULL OR jsonb_typeof(payload)<>'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid BYOK request';
  END IF;
  PERFORM set_config('navyix.org_id',organization::text,true);
  IF NOT EXISTS (SELECT 1 FROM public."Organization" WHERE id=organization AND active) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Organization access unavailable';
  END IF;
  IF v_issuer IS NULL OR v_issuer='' OR v_subject IS NULL OR v_subject='' OR length(v_subject)>255 THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Organization access unavailable';
  END IF;
  SELECT * INTO actor FROM public."User" WHERE "oidcIssuer"=v_issuer AND "oidcSubject"=v_subject AND active;
  IF FOUND THEN SELECT * INTO member FROM public."Membership" WHERE "orgId"=organization AND "userId"=actor.id AND active; END IF;
  -- A run's usage row is still written if organization access ended during the provider call (authorised by the run below).
  IF actor.id IS NULL OR (member.id IS NULL AND NOT (command='usage.record' AND (payload->>'runId') IS NOT NULL)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Organization access unavailable';
  END IF;
  manage:=coalesce(member.role IN ('OWNER','ADMIN'),false);

  IF command='credential.secret' THEN
    -- Releases CIPHERTEXT only (the API alone holds the master key). Two paths, both enforced here:
    -- 1. Run: a PENDING navyix_ai.run of this actor, in this organization and project, under an ACTIVE approval
    --    that names exactly this credential, with live project access. The calling code is not trusted for this.
    -- 2. "Test connection": owner/admin only, no project, no organization data sent.
    -- 3. (202611140014) The run path also binds the exact approved model and the credential's provider to the approval.
    v_project:=nullif(payload->>'projectId','')::uuid;
    SELECT bc.provider INTO cred_provider FROM navyix_byok.credential bc WHERE bc.org_id=organization AND bc.id=(payload->>'credentialId')::uuid;
    IF (payload->>'testOnly')='true' THEN
      IF NOT manage OR v_project IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='NXB01',MESSAGE='Role forbidden'; END IF;
    ELSIF v_project IS NULL OR (payload->>'runId') IS NULL
       OR NOT EXISTS (SELECT 1 FROM public."ProjectMembership" WHERE "orgId"=organization AND "projectId"=v_project AND "userId"=actor.id AND active)
       OR NOT EXISTS (SELECT 1 FROM navyix_ai.run r JOIN navyix_ai.approval a ON a.id=r.approval_id AND a.org_id=r.org_id
         WHERE r.id=(payload->>'runId')::uuid AND r.org_id=organization AND r.project_id=v_project AND r.actor_id=actor.id
           AND r.status='pending' AND a.state='active' AND a.credential_id=(payload->>'credentialId')::uuid AND a.model=payload->>'model' AND a.provider=cred_provider) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Credential unavailable for this run';
    END IF;
    SELECT * INTO cred FROM navyix_byok.credential WHERE org_id=organization AND id=(payload->>'credentialId')::uuid AND state='active';
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NXB02',MESSAGE='Credential unavailable'; END IF;
    RETURN jsonb_build_object('credentialId',cred.id,'provider',cred.provider,'settings',cred.settings,
      'model',CASE WHEN (payload->>'testOnly')='true' THEN NULL ELSE payload->>'model' END,
      'nonce',cred.key_nonce,'ciphertext',cred.key_ciphertext,'tag',cred.key_tag);
  END IF;

  IF command='usage.record' THEN
    -- Written by the API for every provider call it made on behalf of this actor (success or failure).
    -- A run call is authorised by the run row itself (this actor, organization and project), NOT by live project
    -- access: if access ends during the call, the call was still made and must still be recorded. Connection tests
    -- (no run) stay owner/admin only.
    v_project:=nullif(payload->>'projectId','')::uuid;
    IF (payload->>'runId') IS NOT NULL THEN
      -- (202611140014) The row must name the run's approved provider, model and credential: nothing else can be recorded for it.
      IF NOT EXISTS (SELECT 1 FROM navyix_ai.run r JOIN navyix_ai.approval a ON a.id=r.approval_id AND a.org_id=r.org_id
           WHERE r.id=(payload->>'runId')::uuid AND r.org_id=organization AND r.actor_id=actor.id AND r.project_id IS NOT DISTINCT FROM v_project
           AND r.provider=payload->>'provider' AND r.model=payload->>'model'
           AND a.credential_id IS NOT DISTINCT FROM nullif(payload->>'credentialId','')::uuid) THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Run unavailable';
      END IF;
    ELSIF v_project IS NOT NULL OR NOT manage THEN
      RAISE EXCEPTION USING ERRCODE='NXB01',MESSAGE='Role forbidden';
    END IF;
    -- Estimated cost: the organization's price row wins; otherwise the API's catalogue seed price (verified on the
    -- cited page) is used; local runtimes are 0; with neither, cost stays NULL ("not priced").
    v_clamped:=coalesce((payload->>'clamped')='true',false);
    SELECT * INTO price_row FROM navyix_byok.price WHERE org_id=organization AND provider=payload->>'provider' AND model=payload->>'model';
    IF (payload->>'local')='true' THEN
      v_cost:=0; v_currency:='USD';
    ELSIF price_row.org_id IS NOT NULL AND (payload->>'inputTokens') IS NOT NULL AND (payload->>'outputTokens') IS NOT NULL THEN
      v_cost:=round(((payload->>'inputTokens')::numeric*price_row.input_per_million+(payload->>'outputTokens')::numeric*price_row.output_per_million)/1000000,6);
      IF v_cost>999999999999 THEN v_cost:=999999999999; v_clamped:=true; END IF;
      v_currency:=price_row.currency;
    ELSIF (payload->>'seedInput') IS NOT NULL AND (payload->>'inputTokens') IS NOT NULL AND (payload->>'outputTokens') IS NOT NULL THEN
      v_cost:=round(((payload->>'inputTokens')::numeric*(payload->>'seedInput')::numeric+(payload->>'outputTokens')::numeric*(payload->>'seedOutput')::numeric)/1000000,6);
      IF v_cost>999999999999 THEN v_cost:=999999999999; v_clamped:=true; END IF;
      v_currency:='USD';
    END IF;
    INSERT INTO navyix_byok.usage(id,org_id,project_id,actor_id,purpose,provider,model,credential_id,run_id,occurred_at,input_tokens,output_tokens,
        context_window,estimated_cost,currency,latency_ms,http_status,provider_request_id,finish_reason,outcome,error_code,error_message,values_clamped)
      VALUES(gen_random_uuid(),organization,v_project,actor.id,payload->>'purpose',payload->>'provider',payload->>'model',
        nullif(payload->>'credentialId','')::uuid,nullif(payload->>'runId','')::uuid,now_at,(payload->>'inputTokens')::integer,(payload->>'outputTokens')::integer,
        (payload->>'contextWindow')::integer,v_cost,v_currency,(payload->>'latencyMs')::integer,
        (payload->>'httpStatus')::integer,payload->>'providerRequestId',payload->>'finishReason',payload->>'outcome',payload->>'errorCode',payload->>'errorMessage',v_clamped)
      RETURNING jsonb_build_object('id',id,'occurredAt',occurred_at) INTO result;
    RETURN result;
  END IF;

  -- Everything else is owner/admin only: viewers and members never see credentials, usage or prices.
  IF NOT manage THEN RAISE EXCEPTION USING ERRCODE='NXB01',MESSAGE='Role forbidden'; END IF;

  IF command='credentials' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'provider',c.provider,'label',c.label,'settings',c.settings,'keyHint',c.key_hint,
        'hasKey',c.key_ciphertext IS NOT NULL,'state',c.state,'createdAt',c.created_at,'rotatedAt',c.rotated_at,'updatedAt',c.updated_at,
        'createdBy',navyix_lifecycle.member_email(c.org_id,c.created_by,u.email)) ORDER BY c.created_at DESC),'[]'::jsonb) INTO result
      FROM navyix_byok.credential c JOIN public."User" u ON u.id=c.created_by WHERE c.org_id=organization AND c.state<>'deleted';
    RETURN jsonb_build_object('orgId',organization,'actorRole',member.role,'credentials',result);
  END IF;
  IF command='usage.list' THEN
    v_from:=coalesce((payload->>'from')::timestamptz,now_at-interval '30 days'); v_to:=coalesce((payload->>'to')::timestamptz,now_at);
    IF v_to<v_from OR v_to-v_from>interval '366 days' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid range'; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'occurredAt',x.occurred_at,'projectId',x.project_id,'projectName',p.name,
        'actor',navyix_lifecycle.member_email(x.org_id,x.actor_id,u.email),'purpose',x.purpose,'provider',x.provider,'model',x.model,
        'credentialId',x.credential_id,'runId',x.run_id,'inputTokens',x.input_tokens,'outputTokens',x.output_tokens,
        'totalTokens',CASE WHEN x.input_tokens IS NULL AND x.output_tokens IS NULL THEN NULL ELSE coalesce(x.input_tokens,0)::bigint+coalesce(x.output_tokens,0) END,
        'contextWindow',x.context_window,'estimatedCost',x.estimated_cost,'currency',x.currency,'latencyMs',x.latency_ms,'httpStatus',x.http_status,
        'providerRequestId',x.provider_request_id,'finishReason',x.finish_reason,'outcome',x.outcome,'errorCode',x.error_code,'errorMessage',x.error_message,'valuesClamped',x.values_clamped)
        ORDER BY x.occurred_at DESC,x.id DESC),'[]'::jsonb) INTO result
      FROM (SELECT * FROM navyix_byok.usage WHERE org_id=organization AND occurred_at BETWEEN v_from AND v_to ORDER BY occurred_at DESC,id DESC LIMIT 5000) x
      LEFT JOIN public."Project" p ON p."orgId"=x.org_id AND p.id=x.project_id LEFT JOIN public."User" u ON u.id=x.actor_id;
    RETURN jsonb_build_object('orgId',organization,'from',v_from,'to',v_to,'rows',result);
  END IF;
  IF command='prices' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('provider',provider,'model',model,'input',input_per_million,'output',output_per_million,
        'currency',currency,'source',source,'updatedAt',updated_at) ORDER BY provider,model),'[]'::jsonb) INTO result
      FROM navyix_byok.price WHERE org_id=organization;
    RETURN jsonb_build_object('orgId',organization,'prices',result);
  END IF;

  IF p_request_id IS NULL OR coalesce(payload->>'requestHash','') !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Request identifier required';
  END IF;
  SELECT * INTO receipt FROM navyix_byok.request r WHERE r.issuer=v_issuer AND r.subject=v_subject AND r.request_id=p_request_id;
  IF FOUND THEN
    IF receipt.request_hash<>payload->>'requestHash' OR receipt.org_id<>organization OR receipt.command<>command THEN
      RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Request conflict';
    END IF;
    RETURN receipt.result;
  END IF;

  IF command='price.set' THEN
    INSERT INTO navyix_byok.price(org_id,provider,model,input_per_million,output_per_million,currency,source,updated_by,updated_at)
      VALUES(organization,payload->>'provider',payload->>'model',(payload->>'input')::numeric,(payload->>'output')::numeric,payload->>'currency',
        nullif(payload->>'source',''),actor.id,now_at)
      ON CONFLICT (org_id,provider,model) DO UPDATE SET input_per_million=excluded.input_per_million,output_per_million=excluded.output_per_million,
        currency=excluded.currency,source=excluded.source,updated_by=excluded.updated_by,updated_at=excluded.updated_at;
    result:=jsonb_build_object('provider',payload->>'provider','model',payload->>'model','updatedAt',now_at,'requestId',p_request_id);
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,'ai.price.set','AiPrice',(payload->>'provider')||':'||(payload->>'model'),
        jsonb_build_object('requestId',p_request_id,'input',payload->'input','output',payload->'output','currency',payload->>'currency'),now_at);
  ELSE
    IF command='credential.create' THEN
      IF (SELECT count(*) FROM navyix_byok.credential WHERE org_id=organization AND state<>'deleted')>=50 THEN
        RAISE EXCEPTION USING ERRCODE='NXB03',MESSAGE='Too many credentials';
      END IF;
      INSERT INTO navyix_byok.credential(id,org_id,provider,label,settings,key_nonce,key_ciphertext,key_tag,key_hint,state,created_by,created_at,updated_by,updated_at)
        VALUES((payload->>'credentialId')::uuid,organization,payload->>'provider',payload->>'label',payload->'settings',payload->>'nonce',
          payload->>'ciphertext',payload->>'tag',payload->>'hint','active',actor.id,now_at,actor.id,now_at) RETURNING * INTO cred;
    ELSE
      SELECT * INTO cred FROM navyix_byok.credential WHERE org_id=organization AND id=(payload->>'credentialId')::uuid AND state<>'deleted' FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NXB02',MESSAGE='Credential unavailable'; END IF;
      IF command='credential.rotate' THEN
        UPDATE navyix_byok.credential SET key_nonce=payload->>'nonce',key_ciphertext=payload->>'ciphertext',key_tag=payload->>'tag',key_hint=payload->>'hint',
          rotated_at=now_at,updated_by=actor.id,updated_at=now_at WHERE id=cred.id RETURNING * INTO cred;
      ELSIF command='credential.disable' THEN
        IF cred.state<>'active' THEN RAISE EXCEPTION USING ERRCODE='NXB05',MESSAGE='Invalid transition'; END IF;
        UPDATE navyix_byok.credential SET state='disabled',updated_by=actor.id,updated_at=now_at WHERE id=cred.id RETURNING * INTO cred;
      ELSIF command='credential.model' THEN
        -- The model picked after "Test connection" is a default for new approvals only; approvals bind their own model.
        IF length(coalesce(payload->>'model',''))>200 OR coalesce(payload->>'model','') !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$' THEN
          RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid model';
        END IF;
        UPDATE navyix_byok.credential SET settings=settings||jsonb_build_object('defaultModel',payload->>'model'),updated_by=actor.id,updated_at=now_at
          WHERE id=cred.id RETURNING * INTO cred;
      ELSIF command='credential.enable' THEN
        IF cred.state<>'disabled' THEN RAISE EXCEPTION USING ERRCODE='NXB05',MESSAGE='Invalid transition'; END IF;
        UPDATE navyix_byok.credential SET state='active',updated_by=actor.id,updated_at=now_at WHERE id=cred.id RETURNING * INTO cred;
      ELSE -- credential.delete erases the key material; the row remains as the audit anchor.
        UPDATE navyix_byok.credential SET state='deleted',key_nonce=NULL,key_ciphertext=NULL,key_tag=NULL,key_hint=NULL,updated_by=actor.id,updated_at=now_at
          WHERE id=cred.id RETURNING * INTO cred;
      END IF;
    END IF;
    v_action:='ai.'||command;
    result:=jsonb_build_object('credentialId',cred.id,'provider',cred.provider,'label',cred.label,'state',cred.state,'keyHint',cred.key_hint,'requestId',p_request_id);
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,v_action,'AiCredential',cred.id::text,
        jsonb_build_object('requestId',p_request_id,'provider',cred.provider,'state',cred.state,'keyHint',cred.key_hint),now_at);
  END IF;
  INSERT INTO navyix_byok.request(issuer,subject,request_id,request_hash,org_id,command,result)
    VALUES(v_issuer,v_subject,p_request_id,payload->>'requestHash',organization,command,result);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION navyix_byok.execute(text,uuid,jsonb,uuid) FROM PUBLIC;
GRANT CREATE ON SCHEMA navyix_byok TO navyix_byok_executor;
ALTER FUNCTION navyix_byok.execute(text,uuid,jsonb,uuid) OWNER TO navyix_byok_executor;
REVOKE CREATE ON SCHEMA navyix_byok FROM navyix_byok_executor;
GRANT EXECUTE ON FUNCTION navyix_byok.execute(text,uuid,jsonb,uuid) TO navyix_runtime;

-- navyix_lifecycle.execute regenerated from 202611140013_ai_byok; only the aiUsage export row gained valuesClamped.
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
        SELECT m."userId" AS user_id, navyix_lifecycle.member_email(m."orgId",m."userId",u.email) AS email, m.role, m.active AS membership_active, u.active AS account_active,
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
        jsonb_build_object('key','ciDeliveries','used',(SELECT count(*) FROM navyix_ci.delivery WHERE org_id=organization),'limit',NULL),
        jsonb_build_object('key','aiProviderKeys','used',(SELECT count(*) FROM navyix_byok.credential WHERE org_id=organization AND state<>'deleted'),'limit',50),
        jsonb_build_object('key','aiUsageRecords','used',(SELECT count(*) FROM navyix_byok.usage WHERE org_id=organization),'limit',NULL),
        jsonb_build_object('key','auditEvents','used',(SELECT count(*) FROM public."AuditEvent" WHERE "orgId"=organization),'limit',NULL)),
      'deletionRequest',CASE WHEN item.id IS NULL THEN NULL ELSE jsonb_build_object('id',item.id,'requestedAt',item.requested_at,'reason',item.reason) END);
  END IF;

  IF command='export' THEN
    -- Paged export, part 1 of N: bounded small sections plus the audit row. The API reads the large sections with
    -- export.page in the SAME transaction (one consistent snapshot) and assembles the document; see DATA_LIFECYCLE.md.
    SELECT coalesce((SELECT sum(octet_length(data::text)) FROM public."WorkflowState" WHERE "orgId"=organization),0)
      + coalesce((SELECT sum(octet_length(data::text)) FROM public."WorkflowSnapshot" WHERE "orgId"=organization),0)
      + coalesce((SELECT sum(octet_length(observation::text)) FROM public."GitHubObservation" WHERE "orgId"=organization),0)
      + coalesce((SELECT sum(octet_length(cd.payload::text)) FROM navyix_ci.delivery cd WHERE cd.org_id=organization),0)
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
      -- CI signing-key nonces and fingerprints are never exported.
      'ciRegistrations',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'projectId',project_id,'source',source,'label',label,'state',state,
          'createdBy',created_by,'createdAt',created_at,'revokedBy',revoked_by,'revokedAt',revoked_at) ORDER BY created_at),'[]'::jsonb)
        FROM navyix_ci.registration WHERE org_id=organization),
      -- AI provider keys: metadata only. Ciphertext, nonce, tag and the masked hint are never exported.
      'aiCredentials',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'provider',provider,'label',label,'settings',settings,'state',state,
          'createdBy',created_by,'createdAt',created_at,'rotatedAt',rotated_at,'updatedBy',updated_by,'updatedAt',updated_at) ORDER BY created_at),'[]'::jsonb)
        FROM navyix_byok.credential WHERE org_id=organization),
      'aiPrices',(SELECT coalesce(jsonb_agg(jsonb_build_object('provider',provider,'model',model,'input',input_per_million,'output',output_per_million,
          'currency',currency,'source',source,'updatedBy',updated_by,'updatedAt',updated_at) ORDER BY provider,model),'[]'::jsonb)
        FROM navyix_byok.price WHERE org_id=organization),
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
       OR section NOT IN ('members','projects','savedAssessments','githubObservations','ciDeliveries','aiUsage') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid export page';
    END IF;
    IF section='members' THEN
      SELECT coalesce(jsonb_agg(row_data ORDER BY k),'[]'::jsonb) INTO items FROM (
        SELECT m."userId"::text AS k, jsonb_build_object('userId',m."userId",'email',navyix_lifecycle.member_email(m."orgId",m."userId",u.email),'role',m.role,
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
    ELSIF section='aiUsage' THEN
      -- Usage rows are response metadata only (no request or response bodies exist to export).
      SELECT coalesce(jsonb_agg(row_data ORDER BY k),'[]'::jsonb) INTO items FROM (
        SELECT id::text AS k, jsonb_build_object('id',id,'occurredAt',occurred_at,'projectId',project_id,'actorId',actor_id,'purpose',purpose,
          'provider',provider,'model',model,'credentialId',credential_id,'runId',run_id,'inputTokens',input_tokens,'outputTokens',output_tokens,
          'contextWindow',context_window,'estimatedCost',estimated_cost,'currency',currency,'latencyMs',latency_ms,'httpStatus',http_status,
          'providerRequestId',provider_request_id,'finishReason',finish_reason,'outcome',outcome,'errorCode',error_code,'errorMessage',error_message,'valuesClamped',values_clamped) row_data
        FROM navyix_byok.usage WHERE org_id=organization AND (after_key IS NULL OR id>after_key::uuid)
        ORDER BY id LIMIT page_size) x;
      after_key:=items->-1->>'id';
    ELSIF section='ciDeliveries' THEN
      SELECT coalesce(jsonb_agg(row_data ORDER BY k),'[]'::jsonb) INTO items FROM (
        SELECT id::text AS k, jsonb_build_object('id',id,'projectId',project_id,'registrationId',registration_id,'deliveryId',delivery_id,
          'source',source,'signatureVerified',signature_verified,'signedAt',signed_at,'receivedAt',received_at,'payloadSha256',payload_sha256,
          'projectRevision',project_revision,'association',association,'associationReasons',association_reasons,'payload',cd.payload) row_data
        FROM navyix_ci.delivery cd WHERE org_id=organization AND (after_key IS NULL OR id>after_key::uuid)
        ORDER BY id LIMIT page_size) x;
      after_key:=items->-1->>'id';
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
GRANT CREATE ON SCHEMA navyix_lifecycle TO navyix_lifecycle_executor;
ALTER FUNCTION navyix_lifecycle.execute(text,uuid,jsonb,uuid) OWNER TO navyix_lifecycle_executor;
REVOKE CREATE ON SCHEMA navyix_lifecycle FROM navyix_lifecycle_executor;
GRANT EXECUTE ON FUNCTION navyix_lifecycle.execute(text,uuid,jsonb,uuid) TO navyix_runtime;
COMMIT;
