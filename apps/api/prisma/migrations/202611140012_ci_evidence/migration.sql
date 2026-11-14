-- Opt-in G5 part 2: durable CI evidence ingestion and artifact association (docs/CI_EVIDENCE.md).
-- A registration binds one signing key (derived on the server; only its fingerprint is stored) to exactly
-- one organization and project. A delivery is an immutable, provenance-carrying record of one signed CI
-- result payload. Nothing here writes workflow records; readiness re-associates deliveries at read time.
-- Additive; apply with the separate migration administrator. Runtime access is only through
-- navyix_ci.execute (SECURITY DEFINER, NOLOGIN owner), exactly like the G5 AI migration.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='navyix_ci_executor') THEN
    CREATE ROLE navyix_ci_executor NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='navyix_ci_executor' AND
    (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication))
    OR pg_has_role('navyix_app','navyix_ci_executor','member') THEN
    RAISE EXCEPTION 'Unsafe CI executor';
  END IF;
END $$;
CREATE SCHEMA navyix_ci;
REVOKE ALL ON SCHEMA navyix_ci FROM PUBLIC;
GRANT USAGE ON SCHEMA navyix_ci TO navyix_runtime,navyix_ci_executor;
GRANT USAGE ON SCHEMA public TO navyix_ci_executor;

-- The signing key is HMAC(server master key, registration + nonce). Neither the key nor the master key is
-- ever stored here; key_fingerprint is SHA-256 of the derived key, used only to detect configuration drift.
CREATE TABLE navyix_ci.registration (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES public."Organization"(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('fake-lab')),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  key_nonce text NOT NULL CHECK (key_nonce ~ '^[a-f0-9]{64}$'),
  key_fingerprint text NOT NULL CHECK (key_fingerprint ~ '^[a-f0-9]{64}$'),
  state text NOT NULL CHECK (state IN ('active','revoked')),
  created_by uuid NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  revoked_by uuid REFERENCES public."User"(id) ON DELETE RESTRICT,
  revoked_at timestamptz,
  UNIQUE (org_id,id),
  FOREIGN KEY (org_id,project_id) REFERENCES public."Project"("orgId",id) ON DELETE RESTRICT,
  CHECK ((state='active' AND revoked_by IS NULL AND revoked_at IS NULL)
    OR (state='revoked' AND revoked_by IS NOT NULL AND revoked_at IS NOT NULL))
);
CREATE INDEX registration_project ON navyix_ci.registration(org_id,project_id,state);
-- One row per accepted signed delivery. Provenance columns are written once; UPDATE is refused by trigger
-- for every role, and no role used by the application holds UPDATE, DELETE or TRUNCATE.
CREATE TABLE navyix_ci.delivery (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES public."Organization"(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL,
  registration_id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('fake-lab')),
  signature_verified boolean NOT NULL CHECK (signature_verified),
  signed_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^sha256:[a-f0-9]{64}$'),
  payload_bytes integer NOT NULL CHECK (payload_bytes BETWEEN 2 AND 262144),
  run_id text NOT NULL CHECK (length(run_id) BETWEEN 1 AND 120),
  build_id text NOT NULL CHECK (build_id ~ '^BLD-\d{3}$'),
  artifact_digest text NOT NULL CHECK (artifact_digest ~ '^sha256:[a-f0-9]{64}$'),
  environment text NOT NULL CHECK (length(environment) BETWEEN 1 AND 80),
  project_revision integer NOT NULL CHECK (project_revision > 0),
  association text NOT NULL CHECK (association IN ('matched','unmatched')),
  association_reasons jsonb NOT NULL CHECK (jsonb_typeof(association_reasons)='array'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object' AND octet_length(payload::text) <= 600000),
  UNIQUE (registration_id,delivery_id),
  FOREIGN KEY (org_id,registration_id) REFERENCES navyix_ci.registration(org_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id,project_id) REFERENCES public."Project"("orgId",id) ON DELETE RESTRICT
);
CREATE INDEX delivery_project ON navyix_ci.delivery(org_id,project_id,received_at DESC,id DESC);
CREATE FUNCTION navyix_ci.refuse_update() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE='NXC09',MESSAGE='CI deliveries are immutable';
END $$;
REVOKE ALL ON FUNCTION navyix_ci.refuse_update() FROM PUBLIC;
CREATE TRIGGER delivery_immutable BEFORE UPDATE ON navyix_ci.delivery FOR EACH ROW EXECUTE FUNCTION navyix_ci.refuse_update();
CREATE TABLE navyix_ci.request (
  issuer text NOT NULL, subject text NOT NULL, request_id uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  org_id uuid NOT NULL REFERENCES public."Organization"(id) ON DELETE RESTRICT,
  command text NOT NULL,
  result jsonb NOT NULL CHECK (jsonb_typeof(result)='object'),
  PRIMARY KEY (issuer,subject,request_id)
);
ALTER TABLE navyix_ci.registration ENABLE ROW LEVEL SECURITY;
ALTER TABLE navyix_ci.registration FORCE ROW LEVEL SECURITY;
ALTER TABLE navyix_ci.delivery ENABLE ROW LEVEL SECURITY;
ALTER TABLE navyix_ci.delivery FORCE ROW LEVEL SECURITY;
ALTER TABLE navyix_ci.request ENABLE ROW LEVEL SECURITY;
ALTER TABLE navyix_ci.request FORCE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA navyix_ci FROM PUBLIC,navyix_runtime;
GRANT SELECT,INSERT ON navyix_ci.registration,navyix_ci.delivery,navyix_ci.request TO navyix_ci_executor;
GRANT UPDATE(state,revoked_by,revoked_at) ON navyix_ci.registration TO navyix_ci_executor;
CREATE POLICY ci_registration_rw ON navyix_ci.registration FOR ALL TO navyix_ci_executor
  USING (org_id::text=current_setting('navyix.org_id',true)) WITH CHECK (org_id::text=current_setting('navyix.org_id',true));
CREATE POLICY ci_delivery_read ON navyix_ci.delivery FOR SELECT TO navyix_ci_executor
  USING (org_id::text=current_setting('navyix.org_id',true));
CREATE POLICY ci_delivery_insert ON navyix_ci.delivery FOR INSERT TO navyix_ci_executor
  WITH CHECK (org_id::text=current_setting('navyix.org_id',true));
CREATE POLICY ci_receipt_read ON navyix_ci.request FOR SELECT TO navyix_ci_executor USING (
  issuer=current_setting('navyix.issuer',true) AND subject=current_setting('navyix.subject',true));
CREATE POLICY ci_receipt_insert ON navyix_ci.request FOR INSERT TO navyix_ci_executor WITH CHECK (
  issuer=current_setting('navyix.issuer',true) AND subject=current_setting('navyix.subject',true)
  AND org_id::text=current_setting('navyix.org_id',true));

-- Read-only access to identity, membership and the project's workflow state, scoped to the transaction-local
-- organization. The executor writes nothing outside navyix_ci except audit rows.
GRANT SELECT ON public."User",public."Organization",public."Membership",public."Project",public."ProjectMembership",
  public."WorkflowState" TO navyix_ci_executor;
GRANT INSERT ON public."AuditEvent" TO navyix_ci_executor;
CREATE POLICY ci_user_read ON public."User" FOR SELECT TO navyix_ci_executor USING (
  ("oidcIssuer"=current_setting('navyix.issuer',true) AND "oidcSubject"=current_setting('navyix.subject',true))
  OR EXISTS (SELECT 1 FROM public."Membership" m WHERE m."userId"="User".id AND m."orgId"::text=current_setting('navyix.org_id',true)));
CREATE POLICY ci_org_read ON public."Organization" FOR SELECT TO navyix_ci_executor USING (id::text=current_setting('navyix.org_id',true));
CREATE POLICY ci_membership_read ON public."Membership" FOR SELECT TO navyix_ci_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY ci_project_read ON public."Project" FOR SELECT TO navyix_ci_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY ci_access_read ON public."ProjectMembership" FOR SELECT TO navyix_ci_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
CREATE POLICY ci_state_read ON public."WorkflowState" FOR SELECT TO navyix_ci_executor USING ("orgId"::text=current_setting('navyix.org_id',true));
-- Signed deliveries have no human actor (actorId NULL); registration changes must name the signed-in actor.
CREATE POLICY ci_audit_insert ON public."AuditEvent" FOR INSERT TO navyix_ci_executor WITH CHECK (
  "orgId"::text=current_setting('navyix.org_id',true) AND (
    (action='ci.delivery.ingest' AND "actorId" IS NULL)
    OR (action IN ('ci.registration.create','ci.registration.revoke')
      AND EXISTS (SELECT 1 FROM public."User" u WHERE u.id::text="actorId" AND u."oidcIssuer"=current_setting('navyix.issuer',true)
        AND u."oidcSubject"=current_setting('navyix.subject',true) AND u.active))));
-- Erasure display (202611140011): show the organization-scoped pseudonym for erased members.
GRANT USAGE ON SCHEMA navyix_lifecycle TO navyix_ci_executor;
GRANT EXECUTE ON FUNCTION navyix_lifecycle.member_email(uuid,uuid,text) TO navyix_ci_executor;

CREATE FUNCTION navyix_ci.execute(command text, organization uuid, payload jsonb, p_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET row_security=on AS $$
#variable_conflict use_variable
DECLARE
  v_issuer text:=current_setting('navyix.issuer',true); v_subject text:=current_setting('navyix.subject',true);
  actor public."User"%ROWTYPE; member public."Membership"%ROWTYPE; access public."ProjectMembership"%ROWTYPE;
  org public."Organization"%ROWTYPE; reg navyix_ci.registration%ROWTYPE; item navyix_ci.delivery%ROWTYPE;
  receipt navyix_ci.request%ROWTYPE; now_at timestamptz:=clock_timestamp(); v_project uuid; result jsonb; state_row public."WorkflowState"%ROWTYPE;
  v_raw text; v_body jsonb; v_signed timestamptz; v_digest text;
BEGIN
  IF organization IS NULL OR command IS NULL OR command NOT IN ('ingest.lookup','ingest','registrations','registration.create',
       'registration.revoke','deliveries','delivery.get','evidence') OR payload IS NULL OR jsonb_typeof(payload)<>'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid CI request';
  END IF;
  PERFORM set_config('navyix.org_id',organization::text,true);
  SELECT * INTO org FROM public."Organization" WHERE id=organization AND active;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NXC01',MESSAGE='Registration unavailable'; END IF;

  IF command IN ('ingest.lookup','ingest') THEN
    -- Machine path. The organization comes from the request URL and must own the registration (RLS + predicate);
    -- the project always comes from the registration, never from the payload. The API verifies the HMAC
    -- signature between these two calls; 'ingest' re-checks that the registration is still active.
    SELECT * INTO reg FROM navyix_ci.registration WHERE id=(payload->>'registrationId')::uuid AND org_id=organization AND state='active';
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NXC01',MESSAGE='Registration unavailable'; END IF;
    IF command='ingest.lookup' THEN
      SELECT * INTO state_row FROM public."WorkflowState" WHERE "orgId"=organization AND "projectId"=reg.project_id;
      RETURN jsonb_build_object('registrationId',reg.id,'orgId',organization,'projectId',reg.project_id,'source',reg.source,
        'keyNonce',reg.key_nonce,'keyFingerprint',reg.key_fingerprint,'projectRevision',state_row.revision,
        -- Only the fields exact association needs; never the whole workflow document.
        'project',CASE WHEN state_row.data IS NULL THEN NULL ELSE jsonb_build_object(
          'builds',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',b->>'id','artifactDigest',b->>'artifactDigest','environment',b->>'environment',
            'commitSha',b->>'commitSha','builtAt',b->>'builtAt') ORDER BY ord),'[]'::jsonb) FROM jsonb_array_elements(state_row.data->'builds') WITH ORDINALITY AS x(b,ord)),
          'testCases',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',t->>'id','revision',(t->>'revision')::integer) ORDER BY ord),'[]'::jsonb)
            FROM jsonb_array_elements(state_row.data->'testCases') WITH ORDINALITY AS x(t,ord))) END);
    END IF;
    -- The function derives size, digest and stored columns from the exact body text itself instead of trusting the caller.
    v_raw:=payload->>'raw';
    IF (payload->>'deliveryId') IS NULL OR v_raw IS NULL OR octet_length(v_raw) NOT BETWEEN 2 AND 262144
       OR jsonb_typeof(payload->'reasons') IS DISTINCT FROM 'array'
       OR coalesce(payload->>'association','') NOT IN ('matched','unmatched') OR (payload->>'signatureVerified') IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid delivery';
    END IF;
    v_body:=v_raw::jsonb; v_signed:=(payload->>'signedAt')::timestamptz;
    v_digest:='sha256:'||encode(sha256(convert_to(v_raw,'UTF8')),'hex');
    IF jsonb_typeof(v_body) IS DISTINCT FROM 'object' OR v_signed IS NULL OR abs(extract(epoch FROM (now_at-v_signed)))>300
       OR (payload->>'payloadSha256') IS DISTINCT FROM v_digest THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid delivery';
    END IF;
    -- One delivery ID per registration, serialized per registration: the same ID with the same digest is an
    -- idempotent duplicate; with a different digest it is a replay/forgery attempt and is refused.
    PERFORM pg_advisory_xact_lock(hashtextextended('navyix_ci:'||reg.id::text,0));
    SELECT * INTO item FROM navyix_ci.delivery WHERE registration_id=reg.id AND delivery_id=(payload->>'deliveryId')::uuid;
    IF FOUND THEN
      IF item.payload_sha256<>v_digest THEN RAISE EXCEPTION USING ERRCODE='NXC02',MESSAGE='Delivery ID reused'; END IF;
      RETURN jsonb_build_object('duplicate',true,'recordId',item.id,'deliveryId',item.delivery_id,'projectId',item.project_id,
        'association',item.association,'receivedAt',item.received_at,'payloadSha256',item.payload_sha256);
    END IF;
    IF (SELECT count(*) FROM navyix_ci.delivery WHERE org_id=organization AND project_id=reg.project_id)>=1000 THEN
      RAISE EXCEPTION USING ERRCODE='NXC03',MESSAGE='Delivery capacity reached';
    END IF;
    INSERT INTO navyix_ci.delivery(id,org_id,project_id,registration_id,delivery_id,source,signature_verified,signed_at,received_at,
        payload_sha256,payload_bytes,run_id,build_id,artifact_digest,environment,project_revision,association,association_reasons,payload)
      VALUES(gen_random_uuid(),organization,reg.project_id,reg.id,(payload->>'deliveryId')::uuid,reg.source,true,v_signed,now_at,
        v_digest,octet_length(v_raw),v_body->>'runId',v_body->>'buildId',v_body->>'artifactDigest',v_body->>'environment',
        (payload->>'projectRevision')::integer,payload->>'association',payload->'reasons',v_body) RETURNING * INTO item;
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,NULL,'ci.delivery.ingest','CiDelivery',item.id::text,
        jsonb_build_object('registrationId',reg.id,'projectId',item.project_id,'deliveryId',item.delivery_id,'source',item.source,
          'payloadSha256',item.payload_sha256,'association',item.association,'buildId',item.build_id),now_at);
    RETURN jsonb_build_object('duplicate',false,'recordId',item.id,'deliveryId',item.delivery_id,'projectId',item.project_id,
      'association',item.association,'receivedAt',item.received_at,'payloadSha256',item.payload_sha256);
  END IF;

  -- Human path. Authority only from stored identity + membership rows, never token or browser role claims.
  IF v_issuer IS NULL OR v_issuer='' OR v_subject IS NULL OR v_subject='' OR length(v_subject)>255 THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Organization access unavailable';
  END IF;
  SELECT * INTO actor FROM public."User" WHERE "oidcIssuer"=v_issuer AND "oidcSubject"=v_subject AND active;
  IF FOUND THEN
    SELECT * INTO member FROM public."Membership" WHERE "orgId"=organization AND "userId"=actor.id AND active;
  END IF;
  IF actor.id IS NULL OR member.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Organization access unavailable'; END IF;
  IF (payload->>'projectId') IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Project required'; END IF;
  v_project:=(payload->>'projectId')::uuid;
  SELECT * INTO access FROM public."ProjectMembership" WHERE "orgId"=organization AND "projectId"=v_project AND "userId"=actor.id AND active;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Project access unavailable'; END IF;

  IF command='registrations' THEN
    SELECT coalesce(jsonb_agg(row_data ORDER BY created_at DESC),'[]'::jsonb) INTO result FROM (
      SELECT r.created_at, jsonb_build_object('id',r.id,'projectId',r.project_id,'source',r.source,'label',r.label,'state',r.state,
        'createdAt',r.created_at,'createdBy',navyix_lifecycle.member_email(r.org_id,r.created_by,cu.email),'revokedAt',r.revoked_at,
        'deliveries',(SELECT count(*) FROM navyix_ci.delivery d WHERE d.org_id=r.org_id AND d.registration_id=r.id)) row_data
      FROM navyix_ci.registration r JOIN public."User" cu ON cu.id=r.created_by
      WHERE r.org_id=organization AND r.project_id=v_project ORDER BY r.created_at DESC LIMIT 50) page;
    RETURN jsonb_build_object('orgId',organization,'projectId',v_project,'actorRole',member.role,'projectRole',access.role,
      'canManage',member.role IN ('OWNER','ADMIN') AND access.role IN ('OWNER','ADMIN'),'registrations',result);
  END IF;

  IF command='deliveries' THEN
    SELECT coalesce(jsonb_agg(row_data ORDER BY received_at DESC,id DESC),'[]'::jsonb) INTO result FROM (
      SELECT d.received_at,d.id, jsonb_build_object('id',d.id,'deliveryId',d.delivery_id,'registrationId',d.registration_id,
        'registrationLabel',r.label,'source',d.source,'signatureVerified',d.signature_verified,'signedAt',d.signed_at,'receivedAt',d.received_at,
        'payloadSha256',d.payload_sha256,'runId',d.run_id,'buildId',d.build_id,'artifactDigest',d.artifact_digest,'environment',d.environment,
        'projectRevision',d.project_revision,'association',d.association,'associationReasons',d.association_reasons,
        'registrationState',r.state,'resultCount',jsonb_array_length(d.payload->'results')) row_data
      FROM navyix_ci.delivery d JOIN navyix_ci.registration r ON r.org_id=d.org_id AND r.id=d.registration_id
      WHERE d.org_id=organization AND d.project_id=v_project ORDER BY d.received_at DESC,d.id DESC LIMIT 100) page;
    RETURN jsonb_build_object('orgId',organization,'projectId',v_project,'deliveries',result);
  END IF;

  IF command IN ('delivery.get','evidence') THEN
    SELECT coalesce(jsonb_agg(row_data ORDER BY received_at DESC,id DESC),'[]'::jsonb) INTO result FROM (
      SELECT d.received_at,d.id, jsonb_build_object('id',d.id,'deliveryId',d.delivery_id,'registrationId',d.registration_id,
        'source',d.source,'signatureVerified',d.signature_verified,'signedAt',d.signed_at,'receivedAt',d.received_at,
        'payloadSha256',d.payload_sha256,'payloadBytes',d.payload_bytes,'projectRevision',d.project_revision,
        'association',d.association,'associationReasons',d.association_reasons,'registrationState',r.state,'payload',d.payload) row_data
      FROM navyix_ci.delivery d JOIN navyix_ci.registration r ON r.org_id=d.org_id AND r.id=d.registration_id
      WHERE d.org_id=organization AND d.project_id=v_project
        AND (command='evidence' OR d.id=(payload->>'recordId')::uuid)
      ORDER BY d.received_at DESC,d.id DESC LIMIT 500) page;
    IF command='delivery.get' THEN
      IF jsonb_array_length(result)<>1 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Delivery unavailable'; END IF;
      RETURN jsonb_build_object('orgId',organization,'projectId',v_project,'delivery',result->0);
    END IF;
    RETURN jsonb_build_object('orgId',organization,'projectId',v_project,'deliveries',result);
  END IF;

  IF p_request_id IS NULL OR payload->>'requestHash' IS NULL OR (payload->>'requestHash') !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Request identifier required';
  END IF;
  -- Management needs an OWNER/ADMIN organization role AND an OWNER/ADMIN project role, checked before any replay.
  IF member.role NOT IN ('OWNER','ADMIN') OR access.role NOT IN ('OWNER','ADMIN') THEN
    RAISE EXCEPTION USING ERRCODE='NXC04',MESSAGE='Role cannot manage CI sources';
  END IF;
  SELECT * INTO receipt FROM navyix_ci.request r WHERE r.issuer=v_issuer AND r.subject=v_subject AND r.request_id=p_request_id;
  IF FOUND THEN
    IF receipt.request_hash<>payload->>'requestHash' OR receipt.org_id<>organization OR receipt.command<>command THEN
      RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Request conflict';
    END IF;
    IF command='registration.create' THEN
      SELECT * INTO reg FROM navyix_ci.registration WHERE id=(receipt.result->>'registrationId')::uuid AND org_id=organization;
      IF reg.id IS NULL OR reg.state<>'active' OR reg.created_at<now_at-interval '15 minutes' THEN
        RETURN (receipt.result-'keyNonce')||jsonb_build_object('state',coalesce(reg.state,'revoked'));
      END IF;
    END IF;
    RETURN receipt.result;
  END IF;

  IF command='registration.create' THEN
    IF coalesce(payload->>'source','') NOT IN ('fake-lab') OR coalesce(payload->>'keyNonce','') !~ '^[a-f0-9]{64}$'
       OR coalesce(payload->>'keyFingerprint','') !~ '^[a-f0-9]{64}$' OR length(coalesce(payload->>'label','')) NOT BETWEEN 1 AND 80 THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid registration';
    END IF;
    IF (SELECT count(*) FROM navyix_ci.registration WHERE org_id=organization AND project_id=v_project AND state='active')>=5 THEN
      RAISE EXCEPTION USING ERRCODE='NXC05',MESSAGE='Too many active registrations';
    END IF;
    INSERT INTO navyix_ci.registration(id,org_id,project_id,source,label,key_nonce,key_fingerprint,state,created_by,created_at)
      VALUES((payload->>'registrationId')::uuid,organization,v_project,payload->>'source',payload->>'label',payload->>'keyNonce',
        payload->>'keyFingerprint','active',actor.id,now_at) RETURNING * INTO reg;
    -- The nonce is not a secret on its own (the master key never leaves the API); it lets an exact replay re-show the key.
    result:=jsonb_build_object('orgId',organization,'projectId',v_project,'registrationId',reg.id,'source',reg.source,'label',reg.label,
      'state',reg.state,'keyNonce',reg.key_nonce,'createdAt',reg.created_at,'requestId',p_request_id);
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,'ci.registration.create','CiRegistration',reg.id::text,
        jsonb_build_object('requestId',p_request_id,'requestHash',payload->>'requestHash','projectId',v_project,'source',reg.source,
          'keyFingerprint',reg.key_fingerprint),now_at);
  ELSE -- registration.revoke
    SELECT * INTO reg FROM navyix_ci.registration WHERE id=(payload->>'registrationId')::uuid AND org_id=organization AND project_id=v_project FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Registration unavailable'; END IF;
    IF reg.state<>'active' THEN RAISE EXCEPTION USING ERRCODE='NXC06',MESSAGE='Already revoked'; END IF;
    UPDATE navyix_ci.registration SET state='revoked',revoked_by=actor.id,revoked_at=now_at WHERE id=reg.id;
    result:=jsonb_build_object('orgId',organization,'projectId',v_project,'registrationId',reg.id,'state','revoked','requestId',p_request_id);
    INSERT INTO public."AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata,"createdAt")
      VALUES(gen_random_uuid(),organization,actor.id::text,'ci.registration.revoke','CiRegistration',reg.id::text,
        jsonb_build_object('requestId',p_request_id,'requestHash',payload->>'requestHash','projectId',v_project),now_at);
  END IF;
  INSERT INTO navyix_ci.request(issuer,subject,request_id,request_hash,org_id,command,result)
    VALUES(v_issuer,v_subject,p_request_id,payload->>'requestHash',organization,command,result);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION navyix_ci.execute(text,uuid,jsonb,uuid) FROM PUBLIC;
-- ALTER OWNER requires CREATE temporarily; it is revoked in this same transaction.
GRANT CREATE ON SCHEMA navyix_ci TO navyix_ci_executor;
ALTER FUNCTION navyix_ci.execute(text,uuid,jsonb,uuid) OWNER TO navyix_ci_executor;
REVOKE CREATE ON SCHEMA navyix_ci FROM navyix_ci_executor;
GRANT EXECUTE ON FUNCTION navyix_ci.execute(text,uuid,jsonb,uuid) TO navyix_runtime;

-- Lifecycle: organization usage and export account for CI evidence. The lifecycle executor reads the CI
-- tables of the transaction-local organization only; signing-key nonces and fingerprints are never exported.
GRANT USAGE ON SCHEMA navyix_ci TO navyix_lifecycle_executor;
GRANT SELECT ON navyix_ci.registration,navyix_ci.delivery TO navyix_lifecycle_executor;
CREATE POLICY lifecycle_ci_registration_read ON navyix_ci.registration FOR SELECT TO navyix_lifecycle_executor
  USING (org_id::text=current_setting('navyix.org_id',true));
CREATE POLICY lifecycle_ci_delivery_read ON navyix_ci.delivery FOR SELECT TO navyix_lifecycle_executor
  USING (org_id::text=current_setting('navyix.org_id',true));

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
       OR section NOT IN ('members','projects','savedAssessments','githubObservations','ciDeliveries') THEN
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
