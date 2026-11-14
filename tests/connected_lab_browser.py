"""G3 + G4 rendered journey for scripts/connected-lab.mjs. Not a standalone test.

Reads the lab configuration (including per-run random passwords) from stdin, drives Chromium against
the real Next origin, signs in through the disposable Keycloak login form, and prints one JSON result
line. Every declared check ends as passed, failed or not-run; nothing unexecuted is reported as passed.
Database traces are read with psql inside the disposable container and contain no secrets.
"""
from __future__ import annotations
import datetime as dt
import hashlib
import hmac
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import sync_playwright, expect  # noqa: E402
from browser_path import launch_options, _tour_off  # noqa: E402

CHECKS: list[tuple[str, str]] = [
    ('signin-owner', 'Owner signs in through the real Keycloak login form (Authorization Code + PKCE); session is an HttpOnly cookie invisible to scripts'),
    ('directory-scoped', 'Organization directory lists only the signed-in user\'s active memberships'),
    ('create-project', 'Owner creates a project; the server issues its identity'),
    ('workflow-records', 'Requirement and design are created and reviewed; build and test case are recorded through the API'),
    ('template-download', 'Report template is an actual browser download bound to the exact build target'),
    ('failing-import', 'Imported failing result blocks server-calculated readiness'),
    ('passing-import', 'Imported passing retest makes readiness Ready'),
    ('save-assessment', 'Assessment snapshot is saved and appears in history'),
    ('reload-persistence', 'After a full page reload the project, records and saved assessment come back from PostgreSQL'),
    ('snapshot-download', 'Exported assessment snapshot is an actual download that preserves the exact target digest'),
    ('exact-target', 'A result report for a different artifact digest is rejected and changes nothing'),
    ('db-trace', 'Database trace: workflow state, command receipts, snapshot and audit rows exist for the project (no secrets)'),
    ('team-grant', 'Owner grants contributor, reviewer and viewer project access through the Team screen'),
    ('evidence-history', 'Evidence history screen loads for the project through the same session'),
    ('contributor-limits', 'Contributor can add a requirement but cannot save an assessment (server denies)'),
    ('reviewer-limits', 'Reviewer can read and save an assessment but cannot add a requirement (server denies)'),
    ('viewer-limits', 'Viewer can read but every mutation is denied; revision unchanged in PostgreSQL'),
    ('foreign-directory', 'Org B user directory shows only org B'),
    ('foreign-api-denied', 'Org B user requests for org A project IDs (read, write, readiness, team) are denied at the API'),
    ('foreign-db-denied', 'Independently at PostgreSQL: RLS as the runtime role with the org B identity returns no org A rows; org A revision unchanged'),
    ('invite-create', 'G4: Owner creates an invitation through the Invitations screen; only a one-time code is shown (no email is sent)'),
    ('invite-accept', 'G4: A verified recipient with no membership signs in, accepts the code and then sees the organization (no organization UUID distributed)'),
    ('invite-replay', 'G4: Replaying a used invitation code (same recipient, new request) and using it as a different verified account are denied'),
    ('invite-revoked', 'G4: A revoked invitation cannot be previewed or accepted by its recipient'),
    ('invite-expired', 'G4: An expired invitation cannot be previewed or accepted (expiry simulated by shifting stored timestamps)'),
    ('member-suspend', "G4: Owner suspends the new member on the Members screen; the member's next request is denied and reactivation restores access"),
    ('member-remove', 'G4: Owner removes the member; organization and project access end, and the change is audited in PostgreSQL'),
    ('last-owner', 'G4: The only owner cannot suspend or remove themselves (server refuses; UI offers no control)'),
    ('lifecycle-foreign-denied', 'G4: Org B owner is denied every org A lifecycle endpoint (members, usage, export, member change, deletion request)'),
    ('usage-screen', 'G4: Usage card shows counts that match PostgreSQL rows'),
    ('export-download', 'G4: Owner export is an actual browser download of org A records only, without invitation token hashes, and is audited'),
    ('member-restore', 'G4: Owner restores the removed member on the Members screen; the member signs in again and has organization access as VIEWER with no project access; audited'),
    ('ownership-transfer', 'G4: Owner transfers ownership to the restored member in the UI, the new owner (real sign-in) transfers it back in the UI; exactly one owner throughout; former owner loses owner-only export; audited'),
    ('member-erasure', 'G4: Owner records an erasure request for the removed member in the UI; the operator script dry-runs then (confirmed) pseudonymises identity and invitation email; existing audit rows unchanged; the old sign-in maps to no account'),
    ('export-large', 'G4: Owner export above 3.5 MB (paged export) is an actual browser download of org A records only and is audited'),
    ('ai-approval-owner', 'G5: Owner approves project sources on the AI drafts screen (fake provider, region and retention recorded and audited)'),
    ('ai-viewer-denied', 'G5: Viewer cannot create an approval or start a run (server refuses; nothing stored)'),
    ('ai-contributor-run', 'G5: Contributor runs a gap review with the fake adapter through the UI; the draft is labelled, cites only sent records and is audited'),
    ('ai-revoke-blocks', 'G5: Owner revokes the approval in the UI; the contributor next run is refused and no run row is added'),
    ('ai-foreign-denied', 'G5: Org B owner is denied every org A AI endpoint'),
    ('byok-owner-saves-key-and-tests', 'BYOK: Owner saves an LM Studio key (MOCK provider on loopback, allowed by NAVYIX_AI_LOCAL_ENDPOINTS), tests the connection and picks a model; only ciphertext is stored and the key is never returned'),
    ('byok-owner-approval-binds-credential', 'BYOK: Owner creates an approval naming the credential and exact model on the AI drafts screen'),
    ('byok-contributor-run', 'BYOK: Contributor run decrypts the key at call time and calls the MOCK provider exactly once'),
    ('byok-owner-sees-usage', 'BYOK: Owner sees the usage row (tokens, cost, HTTP status, latency, request id) on the AI usage screen'),
    ('byok-viewer-denied', 'BYOK: Viewer cannot read keys, usage or prices or create a key (403)'),
    ('byok-foreign-denied', 'BYOK: Org B owner gets 404 for org A keys, usage and connection test; its own usage is empty'),
    ('ci-register-owner', 'G5.2: Owner registers a CI source on the evidence screen; the signing key is shown once and only its fingerprint is stored; audited'),
    ('ci-ingest-fake-source', 'G5.2: The labelled FAKE LAB SOURCE sends a signed delivery to the real API; it is stored once with provenance; replay, reused ID, stale timestamp, bad signature and payload project IDs are refused'),
    ('ci-ui-associated', 'G5.2: The delivery appears on the evidence screen associated with the exact build and test revision, labelled not independent'),
    ('ci-readiness-cites', 'G5.2: Server readiness cites the delivery with its provenance (source, delivery ID, digest, received time) and never as independent evidence'),
    ('ci-foreign-denied', 'G5.2: Org B cannot read, register or inject CI evidence for org A; deliveries are immutable in PostgreSQL'),
    ('csrf-denied', 'Mutations without the CSRF token, or with a foreign Origin, are rejected and not forwarded'),
    ('bearer-refused', 'A request carrying its own Authorization header is refused by the browser boundary'),
    ('cross-tab-logout', 'Sign out in one tab clears another tab; the cookie is removed and reload stays signed out'),
    ('session-expiry', 'A server-side session past its expiry is rejected and the workspace returns to sign-in'),
    ('no-page-errors', 'No uncaught JavaScript errors during the journey'),
]
results: dict[str, dict] = {}
secrets: list[str] = []
COOKIE = 'navyix-dev-session'
BACKOFF_MS = 1300  # > InvitationIdentity per-subject verification backoff


def scrub(text: str) -> str:
    for s in sorted(secrets, key=len, reverse=True):
        text = text.replace(s, '[REDACTED]')
    return text


def main() -> None:
    cfg = json.loads(sys.stdin.read())
    secrets.extend(u['password'] for u in cfg['users'].values())
    if cfg.get('operatorDatabaseUrl'):
        secrets.append(cfg['operatorDatabaseUrl'])
    out: dict = {'checks': [], 'screenshots': [], 'downloads': [], 'traces': {}}
    try:
        Journey(cfg, out).run()
    except Exception as error:  # the failing check is recorded; still emit a report
        out['error'] = scrub(f'{type(error).__name__}: {error}')[:1500]
    finally:
        for cid, desc in CHECKS:
            r = results.get(cid, {'status': 'not-run'})
            out['checks'].append({'id': cid, 'description': desc, 'required': True, **r})
        print(json.dumps(out))


class Journey:
    def __init__(self, cfg: dict, out: dict):
        self.cfg, self.out = cfg, out
        self.origin = cfg['origin']
        self.artifacts = Path(cfg['artifacts'])
        self.errors: list[str] = []
        self.project_id = None
        self.name = 'G3 Connected Portal ' + uuid.uuid4().hex[:6]

    # ---------- infrastructure ----------
    def check(self, cid, fn, page=None):
        try:
            detail = fn()
            results[cid] = {'status': 'passed', **({'evidence': scrub(json.dumps(detail))[:800]} if detail else {})}
        except Exception as error:
            results[cid] = {'status': 'failed', 'detail': scrub(f'{type(error).__name__}: {error}')[:800]}
            if page:
                try: self.shot(page, f'FAILED-{cid}')
                except Exception: pass
            raise

    def shot(self, page, name):
        path = self.artifacts / f'{len(self.out["screenshots"]) + 1:02d}-{name}.png'
        page.screenshot(path=str(path), full_page=True)
        self.out['screenshots'].append(path.name)

    def sql(self, query: str) -> str:
        """Read-only trace through psql inside the disposable container (local socket, no password)."""
        r = subprocess.run(['docker', 'exec', '-i', self.cfg['dbContainer'], 'psql', '-X', '-At', '-v', 'ON_ERROR_STOP=1',
                            '-U', 'postgres', '-d', self.cfg['database']], input=query, capture_output=True, text=True, timeout=60)
        if r.returncode:
            raise RuntimeError('psql failed: ' + r.stderr[-500:])
        return r.stdout.strip()

    def context(self):
        ctx = self.browser.new_context(accept_downloads=True, viewport={'width': 1440, 'height': 1000})
        idp = self.cfg['issuer'].split('/realms/')[0] + '/'

        def guard(route):  # only the lab origin and the lab IdP; nothing else is contacted
            url = route.request.url
            route.continue_() if url.startswith(self.origin + '/') or url.startswith(idp) else route.abort()
        ctx.route('**/*', guard)
        return ctx

    def page(self, ctx):
        page = ctx.new_page()
        page.on('pageerror', lambda e: self.errors.append(str(e)))
        return page

    def sign_in(self, ctx, user_key, page=None):
        user = self.cfg['users'][user_key]
        page = page or self.page(ctx)
        page.goto(self.origin + '/workspace')
        # Wait for a NEW navigation (the current URL is already /workspace).
        with page.expect_navigation(url=lambda url: url.startswith(self.cfg['issuer'] + '/') or url == self.origin + '/workspace', timeout=30000):
            page.get_by_role('button', name='Sign in with your organization').click()
        if page.url.startswith(self.cfg['issuer'] + '/'):
            page.locator('#username').fill(user['username'])
            page.locator('#password').fill(user['password'])
            page.locator('#kc-login').click()
            page.wait_for_url(self.origin + '/workspace')
        else:  # IdP single sign-on session still active: app logout does not end the provider session (documented)
            self.out.setdefault('notes', []).append('Re-sign-in reused the active Keycloak SSO session (no password prompt).')
        return page

    def choose_org(self, page, name):
        page.locator('navyix-organization-picker button.choose', has_text=name).click()

    def nav(self, page, view):
        page.locator(f'[data-action="nav"][data-view="{view}"]').first.click()

    def submit(self, page, fields, save='Save record', expect_close=True):
        dialog = page.locator('dialog[open]')
        for name, value in fields.items():
            dialog.locator(f'[name="{name}"]').fill(value)
        dialog.get_by_role('button', name=save, exact=True).click()
        if expect_close:
            expect(dialog).not_to_be_visible()
        return dialog

    def api(self, page, method, path, body=None, csrf=True, headers=None, key=True):
        """Same-origin call from the signed-in page through the browser boundary (BFF)."""
        return page.evaluate("""async ({method, path, body, csrf, headers, key}) => {
            const s = await (await fetch('/api/browser/session', {cache: 'no-store'})).json();
            const h = {...headers};
            if (method === 'POST') { h['content-type'] = 'application/json'; if (csrf) h['x-navyix-csrf'] = s.csrfToken; if (key) h['idempotency-key'] = crypto.randomUUID(); }
            const r = await fetch('/api/browser/' + path, {method, headers: h, body: body === null ? undefined : JSON.stringify(body), cache: 'no-store'});
            let data = null; try { data = await r.json(); } catch {}
            return {status: r.status, code: data && data.error ? data.error.code : null, data};
        }""", {'method': method, 'path': path, 'body': body, 'csrf': csrf, 'headers': headers or {}, 'key': key})

    def denied_ui_write(self, page, title):
        """Through the rendered UI: either the add control is absent, or the server's denial is shown."""
        self.nav(page, 'requirements')
        page.wait_for_load_state('networkidle')
        add = page.get_by_role('button', name='+ Add requirement', exact=True)
        if not add.count() or not add.first.is_enabled():
            return 'add control not offered for this role'
        add.first.click()
        dialog = self.submit(page, {'title': title, 'acceptance': 'Denied by the server'}, expect_close=False)
        expect(dialog.locator('.form-error')).to_be_visible()
        message = dialog.locator('.form-error').inner_text()[:160]
        dialog.get_by_role('button', name='Cancel', exact=True).click()
        return 'server denial shown: ' + message

    def assessment_body(self, page, revision):
        project = self.api(page, 'GET', self.project_path())['data']
        return {'type': 'assessment.create', 'input': {'stage': 'release', 'buildId': 'BLD-001', 'environment': project['environment']}, 'expectedRevision': revision}

    def revision(self):
        return int(self.sql(f'SELECT revision FROM "WorkflowState" WHERE "projectId"=\'{self.project_id}\';'))

    def project_path(self, org=None):
        return f"api/orgs/{org or self.cfg['orgA']}/projects/{self.project_id}"

    # ---------- journey ----------
    def run(self):
        with sync_playwright() as p:
            options = launch_options(None)
            # Trust exactly this run's IdP leaf key; no global certificate-error bypass.
            options['args'] = [*options['args'], f"--ignore-certificate-errors-spki-list={self.cfg['spkiPin']}"]
            self.browser = _tour_off(p.chromium.launch(**options))
            self.out['browser'] = f'Chromium {self.browser.version}'
            try:
                self.owner_journey()
                self.role_journeys()
                self.foreign_tenant()
                self.lifecycle_journey()
                self.ai_journey()
                self.byok_journey()
                self.ci_journey()
                self.boundary_checks()
                self.session_lifecycle()
                self.check('no-page-errors', lambda: (_ for _ in ()).throw(AssertionError(self.errors)) if self.errors else None)
            finally:
                self.out['pageErrors'] = [scrub(e) for e in self.errors]
                self.browser.close()

    def owner_journey(self):
        ctx = self.owner_ctx = self.context()
        page = self.owner = self.page(ctx)

        def signin():
            self.sign_in(ctx, 'ownerA', page)
            expect(page.locator('navyix-organization-picker button.choose').first).to_be_visible()
            self.shot(page, 'owner-signed-in-directory')
            assert any(c['name'] == COOKIE and c['httpOnly'] and c['sameSite'] == 'Lax' for c in ctx.cookies())
            assert COOKIE not in page.evaluate('document.cookie')
            return {'cookie': COOKIE, 'httpOnly': True, 'sameSite': 'Lax'}
        self.check('signin-owner', signin, page)

        def directory():
            names = page.locator('navyix-organization-picker button.choose .name').all_inner_texts()
            assert names == ['Lab Org A'], names
            return {'organizations': names}
        self.check('directory-scoped', directory, page)

        def create():
            self.choose_org(page, 'Lab Org A')
            page.get_by_role('button', name='Create your first project').click()
            self.submit(page, {'name': self.name, 'goal': 'Prove the connected design-build-test journey', 'owner': 'Lab team'}, 'Save project')
            expect(page.locator('.breadcrumbs b')).to_have_text(self.name)
            self.project_id = self.sql(f"SELECT id FROM \"Project\" WHERE name='{self.name}';")
            assert len(self.project_id) == 36
            return {'projectId': self.project_id}
        self.check('create-project', create, page)

        def records():
            page.get_by_role('button', name='+ Add requirement', exact=True).first.click()
            self.submit(page, {'title': 'One-time code', 'acceptance': 'A code succeeds once; reuse is rejected'})
            page.get_by_role('button', name='Mark reviewed', exact=True).click()
            expect(page.locator('.record .pill')).to_have_text('Reviewed')
            self.nav(page, 'design')
            page.get_by_role('button', name='+ Add design', exact=True).first.click()
            page.locator('dialog [name="requirementIds"]').check()
            self.submit(page, {'title': 'Atomic code consumption', 'decision': 'Consume a hashed OTP atomically'})
            page.get_by_role('button', name='Mark reviewed', exact=True).click()
            expect(page.locator('.record .pill')).to_have_text('Reviewed')
            self.nav(page, 'builds')
            page.get_by_role('button', name='+ Record build', exact=True).first.click()
            self.submit(page, {'label': 'Lab build 1', 'commitSha': 'a' * 40, 'artifactDigest': 'sha256:' + 'b' * 64})
            self.nav(page, 'tests')
            page.get_by_role('button', name='+ Add test case', exact=True).first.click()
            self.submit(page, {'title': 'Reject code reuse', 'steps': 'Submit the same code twice', 'expected': 'Second request is rejected'})
            self.shot(page, 'owner-records')
            return {'revision': self.revision()}
        self.check('workflow-records', records, page)

        def template():
            with page.expect_download() as info:
                page.get_by_role('button', name='Download report template', exact=True).click()
            path = self.artifacts / 'report-template.json'
            info.value.save_as(str(path))
            self.template = json.loads(path.read_text(encoding='utf-8'))
            assert self.template['results'][0]['status'] == 'skipped'
            assert self.template['artifactDigest'] == 'sha256:' + 'b' * 64
            self.out['downloads'].append(path.name)
            return {'file': path.name, 'buildId': self.template.get('buildId'), 'artifactDigest': self.template['artifactDigest']}
        self.check('template-download', template, page)

        def import_result(status, run_id, overrides=None, expect_close=True):
            report = {**self.template, 'runId': run_id, 'executedAt': dt.datetime.now(dt.timezone.utc).isoformat(),
                      'results': [{**self.template['results'][0], 'status': status, 'note': 'G3 lab browser fixture result, not a product test execution'}],
                      **(overrides or {})}
            page.get_by_role('button', name='Import test results', exact=True).click()
            return self.submit(page, {'report': json.dumps(report)}, 'Validate & import', expect_close)

        def failing():
            import_result('failed', 'lab-failure')
            self.nav(page, 'readiness')
            expect(page.locator('.decision-banner h2')).to_have_text('Blocked')
            self.shot(page, 'readiness-blocked')
        self.check('failing-import', failing, page)

        def passing():
            self.nav(page, 'tests'); import_result('passed', 'lab-retest')
            self.nav(page, 'readiness')
            expect(page.locator('.decision-banner h2')).to_have_text('Ready')
            self.shot(page, 'readiness-ready')
        self.check('passing-import', passing, page)

        def save():
            page.get_by_role('button', name='Save assessment', exact=True).click()
            expect(page.locator('#alerts')).to_contain_text('Saved')
            self.nav(page, 'history')
            expect(page.locator('.record .pill')).to_have_text('Ready')
        self.check('save-assessment', save, page)

        def reload():
            page.reload()
            self.choose_org(page, 'Lab Org A')
            expect(page.locator('.breadcrumbs b')).to_have_text(self.name)
            self.nav(page, 'history')
            expect(page.locator('.record .pill')).to_have_text('Ready')
            self.nav(page, 'requirements')
            expect(page.get_by_text('One-time code')).to_be_visible()
            self.shot(page, 'after-reload')
        self.check('reload-persistence', reload, page)

        def snapshot():
            self.nav(page, 'history')
            with page.expect_download() as info:
                page.get_by_role('button', name='Export snapshot').click()
            path = self.artifacts / 'assessment-snapshot.json'
            info.value.save_as(str(path))
            data = json.loads(path.read_text(encoding='utf-8'))
            assert data['status'] == 'Ready' and data['artifactDigest'] == self.template['artifactDigest'], data
            self.out['downloads'].append(path.name)
            return {'file': path.name, 'status': data['status'], 'artifactDigest': data['artifactDigest']}
        self.check('snapshot-download', snapshot, page)

        def exact_target():
            before = self.revision()
            self.nav(page, 'tests')
            dialog = import_result('failed', 'lab-wrong-target', {'artifactDigest': 'sha256:' + 'e' * 64}, expect_close=False)
            expect(dialog.locator('.form-error')).to_be_visible()
            message = dialog.locator('.form-error').inner_text()
            dialog.get_by_role('button', name='Cancel', exact=True).click()
            assert self.revision() == before
            return {'rejection': message[:200], 'revisionUnchanged': before}
        self.check('exact-target', exact_target, page)

        def trace():
            pid = self.project_id
            row = self.sql(f"""SELECT json_build_object(
              'revision', (SELECT revision FROM "WorkflowState" WHERE "projectId"='{pid}'),
              'commandReceipts', (SELECT count(*) FROM "WorkflowCommand" WHERE "orgId"='{self.cfg['orgA']}' AND result->>'projectId'='{pid}'),
              'snapshots', (SELECT count(*) FROM "WorkflowSnapshot" WHERE "projectId"='{pid}'),
              'auditEvents', (SELECT count(*) FROM "AuditEvent" WHERE "orgId"='{self.cfg['orgA']}' AND "entityId"='{pid}'),
              'auditActions', (SELECT json_agg(DISTINCT action) FROM "AuditEvent" WHERE "orgId"='{self.cfg['orgA']}'),
              'browserSessions', (SELECT count(*) FROM browser_auth.sessions));""")
            data = json.loads(row)
            assert data['commandReceipts'] >= 8 and data['snapshots'] >= 1 and data['auditEvents'] >= 1, data
            self.out['traces']['ownerJourney'] = data
            return data
        self.check('db-trace', trace)

        def team():
            page.goto(self.origin + '/workspace/team')
            self.team_page_setup(page)
            for key, role in (('contributorA', 'CONTRIBUTOR'), ('reviewerA', 'REVIEWER'), ('viewerA', 'VIEWER')):
                user = self.cfg['users'][key]
                user_id = self.sql(f"SELECT id FROM \"User\" WHERE email='{user['email']}';")
                form = page.locator(f'form[data-user="{user_id}"]')
                form.locator('select').select_option(role)
                form.get_by_role('button', name='Grant access').click()
                page.get_by_role('button', name='Confirm change', exact=True).click()
                # A dismissed toast stays in the DOM during its exit animation; assert on the newest one.
                expect(page.get_by_text('Project access updated and recorded.', exact=True).last).to_be_visible()
            self.shot(page, 'team-granted')
            rows = self.sql(f"""SELECT json_agg(json_build_object('role', pm.role, 'active', pm.active) ORDER BY pm.role)
              FROM "ProjectMembership" pm WHERE pm."projectId"='{self.project_id}';""")
            roles = json.loads(rows)
            assert {r['role'] for r in roles if r['active']} >= {'OWNER', 'CONTRIBUTOR', 'REVIEWER', 'VIEWER'}, roles
            return {'projectMemberships': roles}
        self.check('team-grant', team, page)

        def history():
            page.goto(self.origin + '/workspace/evidence/history')
            self.connect_subscreen(page)
            expect(page.get_by_text('No saved observations', exact=True)).to_be_visible()
            self.shot(page, 'evidence-history')
        self.check('evidence-history', history, page)

    def team_page_setup(self, page):
        self.connect_subscreen(page)
        open_team = page.get_by_role('button', name='Open team', exact=True)
        if open_team.count():
            open_team.click()
        expect(page.get_by_text(self.cfg['users']['viewerA']['email'], exact=True)).to_be_visible()

    def connect_subscreen(self, page):
        """Sub-screens connect with an organization (picker or UUID) and a project selector."""
        page.wait_for_load_state('networkidle')
        picker = page.locator('navyix-organization-picker button.choose', has_text='Lab Org A')
        if picker.count():
            picker.first.click()
        else:
            field = page.get_by_label('Organization ID', exact=True)
            if field.count():
                field.fill(self.cfg['orgA'])
                page.get_by_role('button', name='Connect', exact=False).first.click()
        page.wait_for_load_state('networkidle')
        select = page.locator('select', has=page.locator(f'option[value="{self.project_id}"]'))
        if select.count():
            select.first.select_option(self.project_id)
            page.wait_for_load_state('networkidle')

    def role_journeys(self):
        def contributor():
            ctx = self.context(); page = self.sign_in(ctx, 'contributorA')
            self.choose_org(page, 'Lab Org A')
            expect(page.locator('.breadcrumbs b')).to_have_text(self.name)
            self.nav(page, 'requirements')
            page.get_by_role('button', name='+ Add requirement', exact=True).first.click()
            self.submit(page, {'title': 'Contributor requirement', 'acceptance': 'Created by the contributor account'})
            expect(page.get_by_text('Contributor requirement')).to_be_visible()
            before = self.revision()
            denied = self.api(page, 'POST', self.project_path() + '/commands', self.assessment_body(page, before))
            assert denied['status'] == 403, denied
            self.shot(page, 'contributor')
            assert self.revision() == before
            ctx.close()
            return {'assessmentAttempt': denied['status'], 'code': denied['code']}
        self.check('contributor-limits', contributor)

        def reviewer():
            ctx = self.context(); page = self.sign_in(ctx, 'reviewerA')
            self.choose_org(page, 'Lab Org A')
            expect(page.locator('.breadcrumbs b')).to_have_text(self.name)
            before = self.revision()
            message = self.denied_ui_write(page, 'Reviewer must not add')
            r = self.api(page, 'POST', self.project_path() + '/commands', {'type': 'requirement.add', 'input': {'title': 'Reviewer API write', 'acceptance': 'Denied', 'owner': 'Reviewer'}, 'expectedRevision': before})
            assert r['status'] == 403, r
            assert self.revision() == before
            self.nav(page, 'readiness')
            page.get_by_role('button', name='Save assessment', exact=True).click()
            expect(page.locator('#alerts')).to_contain_text('Saved')
            self.shot(page, 'reviewer')
            ctx.close()
            return {'uiRequirement': message, 'apiRequirement': [r['status'], r['code']], 'assessmentSaved': True}
        self.check('reviewer-limits', reviewer)

        def viewer():
            ctx = self.context(); page = self.sign_in(ctx, 'viewerA')
            self.choose_org(page, 'Lab Org A')
            expect(page.locator('.breadcrumbs b')).to_have_text(self.name)
            self.nav(page, 'requirements')
            expect(page.get_by_text('One-time code')).to_be_visible()
            before = self.revision()
            statuses = {}
            rev = before
            for name, body in (('requirement.add', {'type': 'requirement.add', 'input': {'title': 'Viewer write', 'acceptance': 'Denied', 'owner': 'Viewer'}, 'expectedRevision': rev}),
                               ('assessment.create', self.assessment_body(page, rev))):
                r = self.api(page, 'POST', self.project_path() + '/commands', body)
                statuses[name] = [r['status'], r['code']]
                assert r['status'] == 403, r
            r = self.api(page, 'POST', f"api/orgs/{self.cfg['orgA']}/projects", {'name': 'Viewer project', 'goal': 'Denied', 'owner': 'x', 'environment': 'staging'})
            statuses['createProject'] = [r['status'], r['code']]
            assert r['status'] == 403, r
            statuses['ui'] = self.denied_ui_write(page, 'Viewer UI write')
            self.shot(page, 'viewer')
            after = self.revision()
            assert after == before, (before, after)
            assert self.sql('SELECT count(*) FROM "Project" WHERE name=\'Viewer project\';') == '0'
            ctx.close()
            return {'denied': statuses, 'revision': after}
        self.check('viewer-limits', viewer)

    def foreign_tenant(self):
        ctx = self.context(); page = self.sign_in(ctx, 'ownerB')

        def directory():
            expect(page.locator('navyix-organization-picker button.choose').first).to_be_visible()
            names = page.locator('navyix-organization-picker button.choose .name').all_inner_texts()
            assert names == ['Lab Org B'], names
            self.shot(page, 'foreign-directory')
            return {'organizations': names}
        self.check('foreign-directory', directory, page)
        before = self.revision()

        def api_denied():
            a, pid = self.cfg['orgA'], self.project_id
            attempts = {
                'list': self.api(page, 'GET', f'api/orgs/{a}/projects?limit=50'),
                'read': self.api(page, 'GET', f'api/orgs/{a}/projects/{pid}'),
                'readiness': self.api(page, 'GET', f'api/orgs/{a}/projects/{pid}/readiness?stage=release'),
                'team': self.api(page, 'GET', f'api/orgs/{a}/projects/{pid}/team'),
                'write': self.api(page, 'POST', f'api/orgs/{a}/projects/{pid}/commands', {'type': 'requirement.add', 'input': {'title': 'Foreign', 'acceptance': 'x', 'owner': 'x'}, 'expectedRevision': before}),
                'create': self.api(page, 'POST', f'api/orgs/{a}/projects', {'name': 'Foreign project', 'goal': 'x', 'owner': 'x', 'environment': 'staging'}),
                'cross-org-path': self.api(page, 'GET', f"api/orgs/{self.cfg['orgB']}/projects/{pid}"),
            }
            summary = {k: [v['status'], v['code']] for k, v in attempts.items()}
            for k, v in attempts.items():
                assert v['status'] in (403, 404), (k, v)
                assert not (v['data'] or {}).get('projects') and self.name not in json.dumps(v['data']), (k, 'leak')
            return summary
        self.check('foreign-api-denied', api_denied, page)

        def db_denied():
            b = self.cfg['users']['ownerB']
            q = lambda org: f"""BEGIN; SET LOCAL ROLE navyix_app;
              SELECT set_config('navyix.issuer','{self.cfg['issuer']}',true), set_config('navyix.subject','{b['subject']}',true), set_config('navyix.org_id','{org}',true) \\g /dev/null
              SELECT json_build_object('projects',(SELECT count(*) FROM "Project"),'states',(SELECT count(*) FROM "WorkflowState"),
                'target',(SELECT count(*) FROM "Project" WHERE id='{self.project_id}'),'memberships',(SELECT count(*) FROM "Membership"));
              ROLLBACK;"""
            first_json = lambda text: json.loads(next(line for line in text.splitlines() if line.startswith('{')))
            as_a = first_json(self.sql(q(self.cfg['orgA'])))
            as_b = first_json(self.sql(q(self.cfg['orgB'])))
            assert as_a == {'projects': 0, 'states': 0, 'target': 0, 'memberships': 0}, as_a
            assert as_b['target'] == 0 and as_b['states'] == 0, as_b
            after = self.revision()
            assert after == before
            assert self.sql('SELECT count(*) FROM "Project" WHERE name=\'Foreign project\';') == '0'
            return {'rlsWithOrgAContext': as_a, 'rlsWithOrgBContext': as_b, 'orgARevisionUnchanged': after}
        self.check('foreign-db-denied', db_denied)
        ctx.close()

    # ---------- G4 customer lifecycle ----------
    def user_id(self, key):
        return self.sql(f"SELECT id FROM \"User\" WHERE \"oidcSubject\"='{self.cfg['users'][key]['subject']}';")

    def create_invite(self, page, key):
        page.goto(self.origin + '/workspace/invitations')
        page.wait_for_load_state('networkidle')
        page.locator('navyix-invitations #org').select_option(self.cfg['orgA'])
        page.wait_for_load_state('networkidle')
        page.locator('navyix-invitations #email').fill(self.cfg['users'][key]['email'])
        page.get_by_role('button', name='Create invitation →', exact=True).click()
        code = page.locator('navyix-invitations #issued-code')
        expect(code).to_be_visible()
        value = code.input_value()
        assert value.startswith('nvi1.') and len(value) == 48, 'unexpected code shape'
        secrets.append(value)
        return value

    def preview(self, page, code):
        return self.api(page, 'POST', 'api/me/invitations/preview', {'code': code})

    def lifecycle_journey(self):
        owner = self.owner
        a = self.cfg['orgA']
        codes = {}

        def invite_create():
            codes['invitee'] = self.create_invite(owner, 'inviteeA')
            self.shot(owner, 'invitation-created')
            row = json.loads(self.sql(f"""SELECT json_build_object('state',state,'role',role,'hashed',token_hash ~ '^[a-f0-9]{{64}}$')
              FROM navyix_invitations.invitation WHERE email='{self.cfg['users']['inviteeA']['email']}';"""))
            assert row == {'state': 'pending', 'role': 'VIEWER', 'hashed': True}, row
            assert self.sql(f"SELECT count(*) FROM navyix_invitations.invitation WHERE token_hash='{codes['invitee']}';") == '0'
            return {'stored': row}
        self.check('invite-create', invite_create, owner)

        ctx = self.invitee_ctx = self.context()
        page = self.invitee = self.sign_in(ctx, 'inviteeA')

        def invite_accept():
            before = self.api(page, 'GET', 'api/me/organizations?limit=50')
            assert before['status'] in (200, 404) and not (before['data'] or {}).get('organizations'), before
            assert self.sql(f"SELECT count(*) FROM \"User\" WHERE \"oidcSubject\"='{self.cfg['users']['inviteeA']['subject']}';") == '0'
            page.goto(self.origin + '/workspace/invitations')
            page.wait_for_load_state('networkidle')
            page.locator('navyix-invitations #code').fill(codes['invitee'])
            page.get_by_role('button', name='Verify and review →', exact=True).click()
            expect(page.get_by_role('heading', name='Lab Org A')).to_be_visible()
            page.wait_for_timeout(BACKOFF_MS)  # per-subject recipient-verification backoff (1 s, InvitationIdentity)
            page.get_by_role('button', name='Accept invitation', exact=True).click()
            expect(page.get_by_text('Invitation accepted', exact=True).first).to_be_visible()
            self.shot(page, 'invitation-accepted')
            page.goto(self.origin + '/workspace')
            expect(page.locator('navyix-organization-picker button.choose', has_text='Lab Org A')).to_be_visible()
            after = self.api(page, 'GET', 'api/me/organizations?limit=50')['data']['organizations']
            assert [o['name'] for o in after] == ['Lab Org A'] and after[0]['role'] == 'VIEWER', after
            projects = self.api(page, 'GET', f'api/orgs/{a}/projects?limit=50')
            assert projects['status'] == 200 and projects['data']['projects'] == [], projects
            return {'organizationsAfter': [o['name'] for o in after], 'projectsVisible': 0}
        self.check('invite-accept', invite_accept, page)

        def invite_replay():
            page.wait_for_timeout(BACKOFF_MS)
            again = self.api(page, 'POST', 'api/me/invitations/accept', {'code': codes['invitee']})
            assert again['status'] == 404, again
            other_ctx = self.context()
            other = self.sign_in(other_ctx, 'revokedA')
            stolen = self.api(other, 'POST', 'api/me/invitations/accept', {'code': codes['invitee']})
            other_ctx.close()
            assert stolen['status'] == 404, stolen
            assert self.sql(f"SELECT count(*) FROM \"Membership\" WHERE \"orgId\"='{a}';") == '5'
            return {'sameRecipientReplay': [again['status'], again['code']], 'otherAccount': [stolen['status'], stolen['code']]}
        self.check('invite-replay', invite_replay, page)

        def invite_revoked():
            codes['revoked'] = self.create_invite(owner, 'revokedA')
            email = self.cfg['users']['revokedA']['email']
            owner.locator('navyix-invitations tr', has_text=email).get_by_role('button', name='Revoke').click()
            owner.get_by_role('button', name='Revoke invitation', exact=True).click()
            expect(owner.get_by_text('Invitation revoked.', exact=True).first).to_be_visible()
            other_ctx = self.context()
            other = self.sign_in(other_ctx, 'revokedA')
            seen = self.preview(other, codes['revoked'])
            other.wait_for_timeout(BACKOFF_MS)
            taken = self.api(other, 'POST', 'api/me/invitations/accept', {'code': codes['revoked']})
            other_ctx.close()
            assert seen['status'] == 404 and taken['status'] == 404, (seen, taken)
            return {'preview': seen['status'], 'accept': taken['status']}
        self.check('invite-revoked', invite_revoked, owner)

        def invite_expired():
            codes['expired'] = self.create_invite(owner, 'expiredA')
            email = self.cfg['users']['expiredA']['email']
            # Simulated passage of time: shift both stored timestamps (keeps the 72-hour CHECK valid).
            self.sql(f"UPDATE navyix_invitations.invitation SET created_at=created_at-interval '4 days', expires_at=expires_at-interval '4 days' WHERE email='{email}';")
            other_ctx = self.context()
            other = self.sign_in(other_ctx, 'expiredA')
            seen = self.preview(other, codes['expired'])
            other.wait_for_timeout(BACKOFF_MS)
            taken = self.api(other, 'POST', 'api/me/invitations/accept', {'code': codes['expired']})
            other_ctx.close()
            assert seen['status'] == 404 and taken['status'] == 404, (seen, taken)
            return {'preview': seen['status'], 'accept': taken['status']}
        self.check('invite-expired', invite_expired, owner)

        invitee_id = self.user_id('inviteeA')

        def open_members():
            owner.goto(self.origin + '/workspace/members')
            owner.wait_for_load_state('networkidle')
            owner.locator('navyix-members #org').select_option(a)
            expect(owner.locator('navyix-members').get_by_text(self.cfg['users']['inviteeA']['email'], exact=True)).to_be_visible()

        def member_action(action, label):
            owner.locator(f'navyix-members [data-action="{action}"][data-user="{invitee_id}"]').click()
            owner.get_by_role('button', name=label, exact=True).click()
            # Wait for the refreshed row, not a toast (an earlier toast can still be visible).
            after = {'suspend': 'reactivate', 'reactivate': 'suspend'}.get(action)
            if after:
                expect(owner.locator(f'navyix-members [data-action="{after}"][data-user="{invitee_id}"]')).to_be_visible()
            else:  # a removed member offers restore (and erasure) instead of suspend/remove
                expect(owner.locator(f'navyix-members [data-action="restore"][data-user="{invitee_id}"]')).to_be_visible()
            want = {'suspend': 'suspended', 'reactivate': 'active', 'remove': 'removed'}[action]
            assert self.sql(f"SELECT status FROM navyix_lifecycle.member_status WHERE org_id='{a}' AND user_id='{invitee_id}';") == want

        def suspend():
            open_members()
            member_action('suspend', 'Suspend member')
            self.shot(owner, 'member-suspended')
            denied = self.api(page, 'GET', f'api/orgs/{a}/projects?limit=50')
            directory = self.api(page, 'GET', 'api/me/organizations?limit=50')['data']['organizations']
            assert denied['status'] == 404 and directory == [], (denied, directory)
            member_action('reactivate', 'Reactivate member')
            restored = self.api(page, 'GET', f'api/orgs/{a}/projects?limit=50')
            assert restored['status'] == 200, restored
            return {'whileSuspended': [denied['status'], denied['code']], 'afterReactivation': restored['status']}
        self.check('member-suspend', suspend, owner)

        def remove():
            member_action('remove', 'Remove member')
            self.shot(owner, 'member-removed')
            denied = self.api(page, 'GET', f'api/orgs/{a}/projects?limit=50')
            assert denied['status'] == 404, denied
            trace = json.loads(self.sql(f"""SELECT json_build_object(
              'status',(SELECT status FROM navyix_lifecycle.member_status WHERE org_id='{a}' AND user_id='{invitee_id}'),
              'membershipActive',(SELECT active FROM "Membership" WHERE "orgId"='{a}' AND "userId"='{invitee_id}'),
              'activeProjectAccess',(SELECT count(*) FROM "ProjectMembership" WHERE "orgId"='{a}' AND "userId"='{invitee_id}' AND active),
              'audit',(SELECT json_agg(action ORDER BY "createdAt") FROM "AuditEvent" WHERE "orgId"='{a}' AND "entityId"='{invitee_id}'));"""))
            assert trace['status'] == 'removed' and trace['membershipActive'] is False and trace['activeProjectAccess'] == 0, trace
            assert trace['audit'] == ['organization.member.suspend', 'organization.member.reactivate', 'organization.member.remove'], trace
            self.out['traces']['memberLifecycle'] = trace
            return trace
        self.check('member-remove', remove, owner)
        ctx.close()

        def last_owner():
            me = self.user_id('ownerA')
            listing = self.api(owner, 'GET', f'api/orgs/{a}/lifecycle/members?limit=50')['data']['members']
            row = next(m for m in listing if m['userId'] == me)
            assert row['changeable'] is False and row['self'] is True, row
            assert owner.locator(f'navyix-members [data-user="{me}"]').count() == 0
            attempts = {act: self.api(owner, 'POST', f'api/orgs/{a}/lifecycle/members/{me}/{act}', {'expectedRevision': row['revision']}) for act in ('suspend', 'remove')}
            for r in attempts.values():
                assert r['status'] == 409 and r['code'] == 'LAST_OWNER', r
            assert self.sql(f"SELECT active FROM \"Membership\" WHERE \"orgId\"='{a}' AND \"userId\"='{me}';") == 't'
            return {k: [v['status'], v['code']] for k, v in attempts.items()}
        self.check('last-owner', last_owner, owner)

        def foreign():
            fctx = self.context()
            fpage = self.sign_in(fctx, 'ownerB')
            viewer = self.user_id('viewerA')
            tries = {
                'members': self.api(fpage, 'GET', f'api/orgs/{a}/lifecycle/members?limit=50'),
                'usage': self.api(fpage, 'GET', f'api/orgs/{a}/lifecycle/usage'),
                'export': self.api(fpage, 'POST', f'api/orgs/{a}/lifecycle/export', {}),
                'suspend': self.api(fpage, 'POST', f'api/orgs/{a}/lifecycle/members/{viewer}/suspend', {'expectedRevision': 0}),
                'deletion': self.api(fpage, 'POST', f'api/orgs/{a}/lifecycle/deletion-requests', {'reason': 'foreign', 'confirmSlug': 'x'}),
            }
            fctx.close()
            for k, v in tries.items():
                assert v['status'] in (400, 404), (k, v)
                assert 'Lab Org A' not in json.dumps(v['data']), (k, 'leak')
            assert all(tries[k]['status'] == 404 for k in ('members', 'usage', 'export', 'suspend')), tries
            assert self.sql(f"SELECT count(*) FROM navyix_lifecycle.deletion_request WHERE org_id='{a}';") == '0'
            assert self.sql(f"SELECT active FROM \"Membership\" WHERE \"orgId\"='{a}' AND \"userId\"='{viewer}';") == 't'
            return {k: [v['status'], v['code']] for k, v in tries.items()}
        self.check('lifecycle-foreign-denied', foreign)

        def usage():
            owner.reload()
            owner.wait_for_load_state('networkidle')
            owner.locator('navyix-members #org').select_option(a)
            card = owner.locator('navyix-members .usage')
            expect(card).to_be_visible()
            projects = self.sql(f"SELECT count(*) FROM \"Project\" WHERE \"orgId\"='{a}';")
            active = self.sql(f"SELECT count(*) FROM \"Membership\" m JOIN \"User\" u ON u.id=m.\"userId\" WHERE m.\"orgId\"='{a}' AND m.active AND u.active;")
            shown_projects = card.locator('.usage-item', has_text='Projects').locator('strong').inner_text()
            shown_active = card.locator('.usage-item', has_text='Active members').locator('strong').inner_text()
            assert (shown_projects, shown_active) == (projects, active), (shown_projects, projects, shown_active, active)
            self.shot(owner, 'usage')
            return {'projects': projects, 'activeMembers': active}
        self.check('usage-screen', usage, owner)

        def export():
            with owner.expect_download() as info:
                owner.get_by_role('button', name='Export organization data', exact=True).click()
            target = self.artifacts / 'organization-export.json'
            info.value.save_as(str(target))
            doc = json.loads(target.read_text(encoding='utf-8'))
            text = json.dumps(doc)
            assert doc['format'] == 'navyix-organization-export/2' and doc['organization']['id'] == a, doc.get('organization')
            assert any(p['name'] == self.name for p in doc['projects'])
            assert self.cfg['orgB'] not in text and 'Lab Org B' not in text and 'tokenHash' not in text and 'token_hash' not in text
            for code in codes.values():
                assert code not in text
            audited = self.sql(f"SELECT count(*) FROM \"AuditEvent\" WHERE \"orgId\"='{a}' AND action='organization.export';")
            assert audited == '1', audited
            self.out['downloads'].append(target.name)
            return {'bytes': target.stat().st_size, 'projects': len(doc['projects']), 'members': len(doc['members']), 'auditEvents': audited}
        self.check('export-download', export, owner)
        self.lifecycle_remainders(invitee_id, codes)

    def operator(self, *args, extra_env=None):
        # The documented operator path: the script itself, an RLS-exempt admin login, explicit confirmations.
        env = {**os.environ, 'MIGRATION_DATABASE_URL': self.cfg['operatorDatabaseUrl'], **(extra_env or {})}
        r = subprocess.run(['node', 'scripts/process-member-erasure.mjs', *args], cwd=str(Path(__file__).resolve().parents[1] / 'apps' / 'api'),
                           env=env, capture_output=True, text=True, timeout=120)
        if r.returncode:
            raise RuntimeError('operator script failed: ' + scrub(r.stderr)[-500:])
        return json.loads(r.stdout.strip().splitlines()[-1])

    def owners(self):
        return self.sql(f"SELECT count(*) FROM \"Membership\" WHERE \"orgId\"='{self.cfg['orgA']}' AND role='OWNER' AND active;")

    def role(self, user_id):
        return self.sql(f"SELECT role FROM \"Membership\" WHERE \"orgId\"='{self.cfg['orgA']}' AND \"userId\"='{user_id}';")

    def lifecycle_remainders(self, invitee_id, codes):
        owner, a = self.owner, self.cfg['orgA']
        owner_id = self.user_id('ownerA')
        email = self.cfg['users']['inviteeA']['email']
        state = {}

        def confirm(page, action, user, label, wait_for=None):
            page.locator(f'navyix-members [data-action="{action}"][data-user="{user}"]').click()
            page.get_by_role('button', name=label, exact=True).click()
            if wait_for:
                expect(page.locator(wait_for)).to_be_visible()

        def open_members(page):
            page.goto(self.origin + '/workspace/members')
            page.wait_for_load_state('networkidle')
            page.locator('navyix-members #org').select_option(a)
            expect(page.locator('navyix-members table')).to_be_visible()

        def restore():
            open_members(owner)
            confirm(owner, 'restore', invitee_id, 'Restore member', f'navyix-members [data-action="suspend"][data-user="{invitee_id}"]')
            self.shot(owner, 'member-restored')
            ctx = self.context()
            page = self.sign_in(ctx, 'inviteeA')
            projects = self.api(page, 'GET', f'api/orgs/{a}/projects?limit=50')
            directory = self.api(page, 'GET', 'api/me/organizations?limit=50')['data']['organizations']
            ctx.close()
            assert projects['status'] == 200 and projects['data']['projects'] == [], projects
            assert [(o['name'], o['role']) for o in directory] == [('Lab Org A', 'VIEWER')], directory
            trace = json.loads(self.sql(f"""SELECT json_build_object('role',m.role,'active',m.active,
              'status',(SELECT status FROM navyix_lifecycle.member_status WHERE org_id='{a}' AND user_id='{invitee_id}'),
              'activeProjectAccess',(SELECT count(*) FROM "ProjectMembership" WHERE "orgId"='{a}' AND "userId"='{invitee_id}' AND active),
              'restoreAudit',(SELECT count(*) FROM "AuditEvent" WHERE "orgId"='{a}' AND action='organization.member.restore' AND "entityId"='{invitee_id}'))
              FROM "Membership" m WHERE m."orgId"='{a}' AND m."userId"='{invitee_id}';"""))
            assert trace == {'role': 'VIEWER', 'active': True, 'status': 'active', 'activeProjectAccess': 0, 'restoreAudit': 1}, trace
            return trace
        self.check('member-restore', restore, owner)

        def transfer():
            confirm(owner, 'transfer-ownership', invitee_id, 'Transfer ownership')
            expect(owner.get_by_text('Only organization owners can export data or request deletion.', exact=True)).to_be_visible()
            self.shot(owner, 'ownership-transferred')
            after_first = {'invitee': self.role(invitee_id), 'formerOwner': self.role(owner_id), 'owners': self.owners()}
            assert after_first == {'invitee': 'OWNER', 'formerOwner': 'ADMIN', 'owners': '1'}, after_first
            denied = self.api(owner, 'POST', f'api/orgs/{a}/lifecycle/export', {})
            assert denied['status'] == 404, denied
            ctx = self.context()
            page = self.sign_in(ctx, 'inviteeA')
            open_members(page)
            confirm(page, 'transfer-ownership', owner_id, 'Transfer ownership')
            expect(page.get_by_text('Only organization owners can export data or request deletion.', exact=True)).to_be_visible()
            self.shot(page, 'ownership-transferred-back')
            ctx.close()
            after_back = {'invitee': self.role(invitee_id), 'owner': self.role(owner_id), 'owners': self.owners()}
            assert after_back == {'invitee': 'ADMIN', 'owner': 'OWNER', 'owners': '1'}, after_back
            audit = json.loads(self.sql(f"""SELECT json_agg(json_build_object('actor',"actorId",'target',"entityId") ORDER BY "createdAt")
              FROM "AuditEvent" WHERE "orgId"='{a}' AND action='organization.ownership.transfer';"""))
            assert audit == [{'actor': owner_id, 'target': invitee_id}, {'actor': invitee_id, 'target': owner_id}], audit
            open_members(owner)
            expect(owner.get_by_role('button', name='Export organization data', exact=True)).to_be_visible()
            return {'afterTransfer': after_first, 'formerOwnerExport': denied['status'], 'afterTransferBack': after_back, 'auditRows': len(audit)}
        self.check('ownership-transfer', transfer, owner)

        def erasure():
            confirm(owner, 'remove', invitee_id, 'Remove member', f'navyix-members [data-action="erase"][data-user="{invitee_id}"]')
            owner.locator(f'navyix-members [data-action="erase"][data-user="{invitee_id}"]').click()
            owner.locator('#erasure-reason').fill('Lab: member left the organization')
            owner.get_by_role('button', name='Record erasure request', exact=True).click()
            expect(owner.locator(f'navyix-members [data-action="cancel-erasure"][data-user="{invitee_id}"]')).to_be_visible()
            self.shot(owner, 'erasure-requested')
            request_id = self.sql(f"SELECT id FROM navyix_lifecycle.erasure_request WHERE org_id='{a}' AND user_id='{invitee_id}' AND state='requested';")
            audit_before = self.sql(f"""SELECT md5(string_agg(id::text||coalesce("actorId",'')||action||"entityId"||metadata::text||"createdAt"::text, ',' ORDER BY id))
              FROM "AuditEvent" WHERE "orgId"='{a}';""")
            dry = self.operator('--request', request_id)
            assert dry['mode'] == 'dry-run' and dry['plan'] == {'identity': 'pseudonymise', 'otherMemberships': 0, 'invitations': 1, 'ciRegistrations': 0, 'aiCredentials': 0, 'aiUsageRows': 0}, dry
            assert self.sql(f"SELECT email FROM \"User\" WHERE id='{invitee_id}';") == email, 'dry run must change nothing'
            done = self.operator('--request', request_id, '--execute', '--confirm-user', invitee_id, '--allow-early', extra_env={'CONFIRM_MEMBER_ERASURE': a})
            assert done['mode'] == 'executed' and done['erased'] == {'invitations': 1, 'identity': 1, 'request': 1}, done
            trace = json.loads(self.sql(f"""SELECT json_build_object(
              'pseudonymEmail',(SELECT email ~ '^erased-[a-f0-9]{{32}}@erased\\.invalid$' FROM "User" WHERE id='{invitee_id}'),
              'subjectUnlinked',(SELECT "oidcIssuer"='urn:navyix:erased' AND "oidcSubject"=id::text AND NOT active FROM "User" WHERE id='{invitee_id}'),
              'originalEmailRows',(SELECT count(*) FROM "User" WHERE email='{email}') + (SELECT count(*) FROM navyix_invitations.invitation WHERE email='{email}'),
              'request',(SELECT state FROM navyix_lifecycle.erasure_request WHERE id='{request_id}'),
              'auditBefore',(SELECT md5(string_agg(id::text||coalesce("actorId",'')||action||"entityId"||metadata::text||"createdAt"::text, ',' ORDER BY id))
                FROM "AuditEvent" WHERE "orgId"='{a}' AND action<>'organization.member.erasure.complete'),
              'completionRows',(SELECT count(*) FROM "AuditEvent" WHERE "orgId"='{a}' AND action='organization.member.erasure.complete' AND "actorId" IS NULL AND "entityId"='{request_id}'));"""))
            assert trace.pop('auditBefore') == audit_before, 'existing audit rows changed'
            assert trace == {'pseudonymEmail': True, 'subjectUnlinked': True, 'originalEmailRows': 0, 'request': 'completed', 'completionRows': 1}, trace
            ctx = self.context()
            page = self.sign_in(ctx, 'inviteeA')
            directory = self.api(page, 'GET', 'api/me/organizations?limit=50')
            projects = self.api(page, 'GET', f'api/orgs/{a}/projects?limit=50')
            ctx.close()
            assert not (directory['data'] or {}).get('organizations') and projects['status'] in (401, 403, 404), (directory, projects)
            open_members(owner)
            expect(owner.locator('navyix-members .k-badge', has_text='data erased here')).to_be_visible()
            self.shot(owner, 'member-erased')
            self.out['traces']['memberErasure'] = {**trace, 'auditRowsUnchanged': True, 'signInAfter': [directory['status'], projects['status']]}
            return {**trace, 'dryRun': dry['plan'], 'signInAfter': [directory['status'], projects['status']]}
        self.check('member-erasure', erasure, owner)

        def export_large():
            seeded = [f'ASM-9{n:02d}' for n in range(5)]
            values = ','.join(f"""('{a}','{self.project_id}','{sid}','{owner_id}',jsonb_build_object('id','{sid}','projectId','{self.project_id}','advisory',true,'pad',repeat('x',900000)))""" for sid in seeded)
            self.sql(f'INSERT INTO "WorkflowSnapshot"("orgId","projectId",id,"actorId",data) VALUES {values};')
            try:
                with owner.expect_download(timeout=120000) as info:
                    owner.get_by_role('button', name='Export organization data', exact=True).click()
                target = self.artifacts / 'organization-export-large.json'
                info.value.save_as(str(target))
                size = target.stat().st_size
                doc = json.loads(target.read_text(encoding='utf-8'))
                text = json.dumps(doc)
                assert size > 3_500_000, size
                assert doc['format'] == 'navyix-organization-export/2' and doc['organization']['id'] == a
                assert {s['id'] for s in doc['savedAssessments']} >= set(seeded)
                assert self.cfg['orgB'] not in text and 'Lab Org B' not in text and 'token_hash' not in text and email not in text
                for code in codes.values():
                    assert code not in text
                audited = self.sql(f"SELECT count(*) FROM \"AuditEvent\" WHERE \"orgId\"='{a}' AND action='organization.export';")
                assert audited == '2', audited
                self.out['downloads'].append(target.name)
                return {'bytes': size, 'savedAssessments': len(doc['savedAssessments']), 'exportAuditRows': audited}
            finally:
                ids = ','.join(f"'{sid}'" for sid in seeded)
                self.sql(f'DELETE FROM "WorkflowSnapshot" WHERE "orgId"=\'{a}\' AND id IN ({ids});')
        self.check('export-large', export_large, owner)

    # ---------- G5 approved-source AI (fake adapter only) ----------
    def open_assistant(self, page):
        page.goto(self.origin + '/workspace/assistant')
        page.wait_for_load_state('networkidle')
        page.locator('navyix-assistant #org').select_option(self.cfg['orgA'])
        page.locator('navyix-assistant #project').wait_for()
        page.locator('navyix-assistant #project').select_option(self.project_id)
        expect(page.locator('navyix-assistant #run-title')).to_be_visible()

    def ai_count(self, table):
        return int(self.sql(f"SELECT count(*) FROM navyix_ai.{table} WHERE org_id='{self.cfg['orgA']}';"))

    def ai_journey(self):
        owner, a, pid = self.owner, self.cfg['orgA'], self.project_id
        state = {}

        def approve():
            self.open_assistant(owner)
            expect(owner.get_by_text('Fake provider active', exact=True)).to_be_visible()
            owner.locator('navyix-assistant #retention').fill('Synthetic lab data; fake adapter, nothing leaves the host')
            owner.get_by_role('button', name='Approve sources', exact=True).click()
            expect(owner.locator('navyix-assistant tr[data-approval]')).to_have_count(1)
            self.shot(owner, 'ai-approval')
            row = json.loads(self.sql(f"""SELECT json_build_object('id',id,'provider',provider,'model',model,'region',region,'state',state,'sources',sources,'purposes',purposes)
              FROM navyix_ai.approval WHERE org_id='{a}';"""))
            assert row['provider'] == 'fake' and row['region'] == 'local' and row['state'] == 'active', row
            assert self.sql(f"SELECT count(*) FROM \"AuditEvent\" WHERE \"orgId\"='{a}' AND action='ai.approval.create';") == '1'
            state['approval'] = row['id']
            return row
        self.check('ai-approval-owner', approve, owner)

        def viewer():
            ctx = self.context(); page = self.sign_in(ctx, 'viewerA')
            body = {'projectId': pid, 'sources': ['requirements'], 'purposes': ['gap_review'], 'provider': 'fake', 'model': 'navyix-fake-deterministic-1', 'region': 'local', 'retention': 'x'}
            create = self.api(page, 'POST', f'api/orgs/{a}/ai/approvals', body)
            run = self.api(page, 'POST', f'api/orgs/{a}/ai/projects/{pid}/runs', {'purpose': 'gap_review', 'approvalId': state['approval']})
            self.open_assistant(page)
            expect(page.get_by_text('Viewers can read drafts but cannot start runs.', exact=True)).to_be_visible()
            ui = page.locator('navyix-assistant #approval-form').count()
            ctx.close()
            assert create['status'] == 403 and create['code'] == 'ROLE_FORBIDDEN', create
            assert run['status'] == 403 and run['code'] == 'ROLE_FORBIDDEN', run
            assert ui == 0 and self.ai_count('approval') == 1 and self.ai_count('run') == 0
            return {'createApproval': [create['status'], create['code']], 'run': [run['status'], run['code']], 'approvalFormShown': False}
        self.check('ai-viewer-denied', viewer)

        ctx = self.context(); page = self.sign_in(ctx, 'contributorA')

        def run():
            self.open_assistant(page)
            page.get_by_role('button', name='Run review').click()
            expect(page.locator('navyix-assistant .draft').first).to_be_visible()
            expect(page.get_by_text('FAKE PROVIDER OUTPUT · AI draft', exact=True)).to_be_visible()
            links = page.locator('navyix-assistant a.cite').count()
            assert links >= 1
            self.shot(page, 'ai-gap-review')
            trace = json.loads(self.sql(f"""SELECT json_build_object('status',status,'provider',provider,'refs',source_refs,
              'cited',(SELECT json_agg(DISTINCT c->>'recordId') FROM jsonb_array_elements(output->'suggestions') s, jsonb_array_elements(s->'citations') c),
              'audit',(SELECT count(*) FROM "AuditEvent" WHERE "orgId"='{a}' AND action='ai.run.complete'))
              FROM navyix_ai.run WHERE org_id='{a}';"""))
            sent = {r['recordId'] for r in trace['refs']}
            assert trace['status'] == 'completed' and trace['provider'] == 'fake' and trace['audit'] == 1, trace
            assert set(trace['cited']) <= sent, trace
            self.out['traces']['aiRun'] = {'status': trace['status'], 'sent': sorted(sent), 'cited': trace['cited']}
            return {'citationLinks': links, **self.out['traces']['aiRun']}
        self.check('ai-contributor-run', run, page)

        def revoke():
            self.open_assistant(owner)
            owner.locator('navyix-assistant tr[data-approval]').get_by_role('button', name='Revoke').click()
            owner.get_by_role('button', name='Revoke approval', exact=True).click()
            expect(owner.get_by_text('Approval revoked', exact=True).last).to_be_visible()
            before = self.ai_count('run')
            r = self.api(page, 'POST', f'api/orgs/{a}/ai/projects/{pid}/runs', {'purpose': 'gap_review', 'approvalId': state['approval']})
            assert r['status'] == 403 and r['code'] == 'APPROVAL_UNAVAILABLE', r
            assert self.ai_count('run') == before
            assert self.sql(f"SELECT state FROM navyix_ai.approval WHERE id='{state['approval']}';") == 'revoked'
            return {'nextRun': [r['status'], r['code']], 'runsUnchanged': before}
        self.check('ai-revoke-blocks', revoke, owner)
        ctx.close()

        def foreign():
            fctx = self.context(); fpage = self.sign_in(fctx, 'ownerB')
            tries = {
                'status': self.api(fpage, 'GET', f'api/orgs/{a}/ai/status'),
                'approvals': self.api(fpage, 'GET', f'api/orgs/{a}/ai/approvals?projectId={pid}'),
                'runs': self.api(fpage, 'GET', f'api/orgs/{a}/ai/projects/{pid}/runs'),
                'run': self.api(fpage, 'POST', f'api/orgs/{a}/ai/projects/{pid}/runs', {'purpose': 'gap_review', 'approvalId': state['approval']}),
                'approve': self.api(fpage, 'POST', f'api/orgs/{a}/ai/approvals', {'projectId': pid, 'sources': ['requirements'], 'purposes': ['gap_review'], 'provider': 'fake', 'model': 'navyix-fake-deterministic-1', 'region': 'local', 'retention': 'x'}),
            }
            fctx.close()
            for k, v in tries.items():
                assert v['status'] == 404, (k, v)
                assert self.name not in json.dumps(v['data']), (k, 'leak')
            assert self.ai_count('approval') == 1
            return {k: [v['status'], v['code']] for k, v in tries.items()}
        self.check('ai-foreign-denied', foreign)

    # ---------- AI bring-your-own-key + usage (MOCK LM Studio on loopback, reached only through the allowlist) ----------
    def start_mock_provider(self, token):
        """MOCK provider: reproduces LM Studio's documented native REST shapes (GET /api/v1/models, POST /api/v1/chat).
        It is not LM Studio and proves only the Navyix path. It rejects any request without the saved bearer token."""
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        seen = self.mock_seen = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, status, body):
                data = json.dumps(body).encode()
                self.send_response(status); self.send_header('content-type', 'application/json'); self.send_header('content-length', str(len(data))); self.end_headers(); self.wfile.write(data)

            def authorized(self):
                ok = self.headers.get('authorization') == f'Bearer {token}'
                seen.append({'path': self.path, 'auth': ok})
                if not ok:
                    self.reply(401, {'error': {'message': 'MOCK: missing or wrong API token'}})
                return ok

            def do_GET(self):
                if self.authorized():
                    self.reply(200, {'models': [{'key': 'google/gemma-4-26b-a4b', 'type': 'llm', 'display_name': 'Gemma (MOCK)', 'max_context_length': 131072}]})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get('content-length') or 0)) or b'{}')
                if self.authorized():
                    seen[-1]['model'] = body.get('model'); seen[-1]['hasSystemPrompt'] = bool(body.get('system_prompt'))
                    self.reply(200, {'model_instance_id': body.get('model'), 'output': [{'type': 'message', 'content': '{"suggestions":[],"limitations":"MOCK provider output"}'}],
                                     'stats': {'input_tokens': 812, 'total_output_tokens': 41}, 'response_id': 'resp_mock_lab'})
        self.mock_server = ThreadingHTTPServer(('127.0.0.1', int(self.cfg['aiMockPort'])), Handler)
        threading.Thread(target=self.mock_server.serve_forever, daemon=True).start()

    def byok_journey(self):
        owner, a = self.owner, self.cfg['orgA']
        token = self.cfg['aiMockToken']
        secrets.append(token)
        self.start_mock_provider(token)
        state = {}
        try:
            def setup():
                owner.goto(self.origin + '/workspace/assistant/providers'); owner.wait_for_load_state('networkidle')
                owner.locator('navyix-ai-providers #org').select_option(a)
                owner.locator('navyix-ai-providers [data-provider="lmstudio"]').click()
                owner.locator('navyix-ai-providers #baseUrl').select_option(f"http://127.0.0.1:{self.cfg['aiMockPort']}")
                owner.locator('navyix-ai-providers input[name="apiKey"]').fill(token)
                owner.get_by_role('button', name='Save and test connection').click()
                expect(owner.locator('navyix-ai-providers #model')).to_be_visible(timeout=20000)
                self.shot(owner, 'byok-test-connection')
                owner.get_by_role('button', name='Save provider').click()
                expect(owner.get_by_text('Provider ready', exact=True).last).to_be_visible()
                row = json.loads(self.sql(f"""SELECT json_build_object('id',id,'provider',provider,'state',state,'hintTail',right(key_hint,4),'masked',left(key_hint,4)=repeat(chr(8226),4),'model',settings->>'defaultModel',
                  'plain',position('{token}' in coalesce(key_ciphertext,''))>0,'hasCipher',key_ciphertext IS NOT NULL) FROM navyix_byok.credential WHERE org_id='{a}';"""))
                assert row['provider'] == 'lmstudio' and row['state'] == 'active' and row['masked'] and row['hintTail'] == token[-4:] and row['model'] == 'google/gemma-4-26b-a4b', row
                assert row['hasCipher'] and not row['plain'], 'key stored as ciphertext only'
                listed = self.api(owner, 'GET', f'api/orgs/{a}/ai/credentials')
                assert listed['status'] == 200 and token not in json.dumps(listed['data']), 'key never returned'
                test_row = self.sql(f"SELECT http_status||'/'||outcome FROM navyix_byok.usage WHERE org_id='{a}' AND purpose='connection_test';")
                assert test_row == '200/succeeded', test_row
                assert self.mock_seen and all(x['auth'] for x in self.mock_seen)
                state['credential'] = row['id']
                return {'provider': 'lmstudio (MOCK on loopback)', 'hint': 'masked, last 4 shown', 'connectionTest': test_row, 'keyInDatabase': 'ciphertext only'}
            self.check('byok-owner-saves-key-and-tests', setup, owner)

            def approve():
                self.open_assistant(owner)
                owner.locator('navyix-assistant #binding').select_option(state['credential'])
                expect(owner.locator('navyix-assistant #model')).to_have_value('google/gemma-4-26b-a4b')
                owner.locator('navyix-assistant #retention').fill('MOCK local runtime on loopback; nothing leaves the host')
                owner.get_by_role('button', name='Approve sources', exact=True).click()
                expect(owner.locator('navyix-assistant tr[data-approval]', has_text='lmstudio')).to_have_count(1)
                row = json.loads(self.sql(f"SELECT json_build_object('id',id,'provider',provider,'model',model,'cred',credential_id) FROM navyix_ai.approval WHERE org_id='{a}' AND state='active';"))
                assert row['provider'] == 'lmstudio' and row['model'] == 'google/gemma-4-26b-a4b' and row['cred'] == state['credential'], row
                state['approval'] = row['id']
                return row
            self.check('byok-owner-approval-binds-credential', approve, owner)

            ctx = self.context(); page = self.sign_in(ctx, 'contributorA')

            def run():
                before = len([x for x in self.mock_seen if x['path'] == '/api/v1/chat'])
                self.open_assistant(page)
                page.get_by_role('button', name='Run review').click()
                expect(page.locator('navyix-assistant #run-detail-title')).to_be_visible(timeout=20000)
                chats = [x for x in self.mock_seen if x['path'] == '/api/v1/chat']
                assert len(chats) == before + 1 and chats[-1]['auth'] and chats[-1]['model'] == 'google/gemma-4-26b-a4b', chats
                trace = json.loads(self.sql(f"SELECT json_build_object('id',id,'status',status,'provider',provider) FROM navyix_ai.run WHERE org_id='{a}' AND provider='lmstudio';"))
                assert trace['status'] == 'completed', trace
                state['run'] = trace['id']
                return {'oneProviderCall': True, **trace}
            self.check('byok-contributor-run', run, page)
            ctx.close()

            def usage():
                owner.goto(self.origin + '/workspace/assistant/usage'); owner.wait_for_load_state('networkidle')
                owner.locator('navyix-ai-usage #org').select_option(a)
                expect(owner.locator('navyix-ai-usage table.k-table', has_text='lmstudio').first).to_be_visible(timeout=20000)
                self.shot(owner, 'byok-usage')
                row = json.loads(self.sql(f"""SELECT json_build_object('in',input_tokens,'out',output_tokens,'status',http_status,'cost',estimated_cost,'currency',currency,
                  'latency',latency_ms,'outcome',outcome,'reqId',provider_request_id,'cred',credential_id) FROM navyix_byok.usage WHERE org_id='{a}' AND run_id='{state['run']}';"""))
                assert row['in'] == 812 and row['out'] == 41 and row['status'] == 200 and row['outcome'] == 'succeeded' and row['latency'] is not None, row
                assert float(row['cost']) == 0 and row['currency'] == 'USD' and row['reqId'] == 'resp_mock_lab' and row['cred'] == state['credential'], row
                api = self.api(owner, 'GET', f'api/orgs/{a}/ai/usage')
                assert api['status'] == 200 and any(r.get('runId') == state['run'] for r in api['data']['rows'])
                return {'tokens': [row['in'], row['out']], 'httpStatus': row['status'], 'estimatedCost': row['cost'], 'latencyMs': row['latency']}
            self.check('byok-owner-sees-usage', usage, owner)

            def viewer():
                vctx = self.context(); vpage = self.sign_in(vctx, 'viewerA')
                tries = {'credentials': self.api(vpage, 'GET', f'api/orgs/{a}/ai/credentials'), 'usage': self.api(vpage, 'GET', f'api/orgs/{a}/ai/usage'),
                         'prices': self.api(vpage, 'GET', f'api/orgs/{a}/ai/prices'),
                         'create': self.api(vpage, 'POST', f'api/orgs/{a}/ai/credentials', {'provider': 'anthropic', 'apiKey': 'viewer-attempt-key-000'})}
                vpage.goto(self.origin + '/workspace/assistant/usage'); vpage.wait_for_load_state('networkidle')
                vpage.locator('navyix-ai-usage #org').select_option(a)
                expect(vpage.get_by_text('Owners and admins only', exact=True)).to_be_visible()
                vctx.close()
                for k, v in tries.items():
                    assert v['status'] == 403 and v['code'] == 'ROLE_FORBIDDEN', (k, v)
                assert self.sql(f"SELECT count(*) FROM navyix_byok.credential WHERE org_id='{a}';") == '1'
                return {k: [v['status'], v['code']] for k, v in tries.items()}
            self.check('byok-viewer-denied', viewer)

            def foreign():
                fctx = self.context(); fpage = self.sign_in(fctx, 'ownerB')
                tries = {'credentials': self.api(fpage, 'GET', f'api/orgs/{a}/ai/credentials'), 'usage': self.api(fpage, 'GET', f'api/orgs/{a}/ai/usage'),
                         'test': self.api(fpage, 'POST', f"api/orgs/{a}/ai/credentials/{state['credential']}/test", {})}
                own = self.api(fpage, 'GET', f"api/orgs/{self.cfg['orgB']}/ai/usage")
                fctx.close()
                for k, v in tries.items():
                    assert v['status'] == 404, (k, v)
                    assert token not in json.dumps(v['data'])
                assert own['status'] == 200 and own['data']['rows'] == [], own
                return {**{k: [v['status'], v['code']] for k, v in tries.items()}, 'ownOrgRows': 0}
            self.check('byok-foreign-denied', foreign)
        finally:
            self.mock_server.shutdown()

    def ci_deliver(self, org, reg, secret, body, delivery=None, ts=None, signature=None):
        """FAKE LAB SOURCE: signs exactly like a CI sender and posts straight to the lab API on loopback."""
        delivery = delivery or str(uuid.uuid4()); ts = ts or int(time.time())
        raw = json.dumps(body).encode()
        mac = signature or 'v1=' + hmac.new(secret.encode(), f'{ts}.{delivery}.'.encode() + raw, hashlib.sha256).hexdigest()
        req = urllib.request.Request(f"{self.cfg['apiOrigin']}/v1/ci/orgs/{org}/registrations/{reg}/deliveries", data=raw, method='POST',
                                     headers={'content-type': 'application/json', 'x-navyix-delivery': delivery, 'x-navyix-timestamp': str(ts), 'x-navyix-signature': mac})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return r.status, json.loads(r.read() or b'null'), delivery
        except urllib.error.HTTPError as e:
            data = e.read()
            return e.code, (json.loads(data) if data else None), delivery

    def open_evidence(self, page):
        page.goto(self.origin + '/workspace/evidence')
        expect(page.get_by_role('button', name='Connect organization')).to_be_visible()
        page.get_by_label('Organization ID', exact=True).fill(self.cfg['orgA'])
        page.get_by_role('button', name='Connect organization').click()
        page.wait_for_load_state('networkidle')
        select = page.locator('navyix-evidence-workbench select[name="project"]')
        if select.count() and select.input_value() != self.project_id:
            select.select_option(self.project_id); page.wait_for_load_state('networkidle')
        expect(page.get_by_role('heading', name='Results received from CI')).to_be_visible()

    def ci_journey(self):
        owner, a, b, pid = self.owner, self.cfg['orgA'], self.cfg['orgB'], self.project_id
        state = {}

        def register():
            self.open_evidence(owner)
            owner.get_by_role('button', name='Register CI source').click()
            owner.get_by_role('dialog').get_by_label('Label').fill('Lab fake runner')
            owner.get_by_role('dialog').get_by_role('button', name='Register source').click()
            key = owner.get_by_role('textbox', name='Signing key')
            expect(key).to_be_visible()
            state['secret'] = key.input_value(); secrets.append(state['secret'])
            key.evaluate("e => { e.value = ''; e.setAttribute('value', '') }")  # never capture the key in a screenshot
            self.shot(owner, 'ci-signing-key-drawer-blanked')
            owner.get_by_role('button', name='I stored the key').click()
            row = json.loads(self.sql(f"""SELECT json_build_object('id',id,'source',source,'state',state,'fingerprint',key_fingerprint)
              FROM navyix_ci.registration WHERE org_id='{a}' AND project_id='{pid}';"""))
            assert row['source'] == 'fake-lab' and row['state'] == 'active', row
            dump = self.sql(f"SELECT row_to_json(r)::text FROM navyix_ci.registration r WHERE id='{row['id']}';")
            assert state['secret'] not in dump and hashlib.sha256(state['secret'].encode()).hexdigest() == row['fingerprint']
            assert self.sql(f"SELECT count(*) FROM \"AuditEvent\" WHERE \"orgId\"='{a}' AND action='ci.registration.create';") == '1'
            state['reg'] = row['id']
            return {'registrationId': row['id'], 'source': row['source'], 'secretStored': False}
        self.check('ci-register-owner', register, owner)

        def ingest():
            project = self.api(owner, 'GET', self.project_path())['data']
            build = next(x for x in project['builds'] if x['id'] == 'BLD-001'); test = project['testCases'][0]
            state['run'] = 'fake-lab-' + uuid.uuid4().hex[:8]
            body = {'schemaVersion': 1, 'kind': 'navyix-ci-test-results', 'runId': state['run'], 'buildId': build['id'], 'artifactDigest': build['artifactDigest'],
                    'environment': build['environment'], 'commitSha': build['commitSha'], 'executedAt': dt.datetime.now(dt.timezone.utc).isoformat(),
                    'results': [{'testCaseId': test['id'], 'testCaseRevision': test['revision'], 'status': 'passed'}]}
            status, data, delivery = self.ci_deliver(a, state['reg'], state['secret'], body)
            assert status == 202 and data['association'] == 'matched' and data['independent'] is False, (status, data)
            state['delivery'], state['test'] = delivery, test['id']
            dup = self.ci_deliver(a, state['reg'], state['secret'], body, delivery=delivery)
            reused = self.ci_deliver(a, state['reg'], state['secret'], {**body, 'runId': state['run'] + '-x'}, delivery=delivery)
            badsig = self.ci_deliver(a, state['reg'], state['secret'], body, signature='v1=' + '0' * 64)
            stale = self.ci_deliver(a, state['reg'], state['secret'], body, ts=int(time.time()) - 900)
            withproject = self.ci_deliver(a, state['reg'], state['secret'], {**body, 'projectId': pid})
            assert dup[0] == 200 and dup[1]['duplicate'] is True, dup[:2]
            assert reused[0] == 409 and reused[1]['error']['code'] == 'DELIVERY_REPLAY', reused[:2]
            assert badsig[0] == 401 and stale[0] == 401 and withproject[0] == 400, (badsig[:2], stale[:2], withproject[:2])
            row = json.loads(self.sql(f"""SELECT json_build_object('n',count(*),'source',min(source),'digest',min(payload_sha256),'association',min(association))
              FROM navyix_ci.delivery WHERE org_id='{a}' AND delivery_id='{delivery}';"""))
            assert row['n'] == 1 and row['source'] == 'fake-lab' and row['digest'].startswith('sha256:') and row['association'] == 'matched', row
            assert self.sql(f"SELECT count(*) FROM \"AuditEvent\" WHERE \"orgId\"='{a}' AND action='ci.delivery.ingest' AND \"actorId\" IS NULL;") == '1'
            self.out['traces']['ciDelivery'] = {'deliveryId': delivery, 'payloadSha256': row['digest'], 'association': row['association']}
            return {'accepted': status, 'duplicate': dup[0], 'reusedId': reused[0], 'badSignature': badsig[0], 'stale': stale[0], 'payloadNamesProject': withproject[0]}
        self.check('ci-ingest-fake-source', ingest)

        def ui():
            self.open_evidence(owner)
            row = owner.get_by_role('button', name=f"{state['run']} Delivery")
            expect(row).to_be_visible()
            row.click()
            drawer = owner.get_by_role('dialog')
            expect(drawer).to_be_visible()
            text = drawer.text_content()
            assert 'BLD-001' in text and state['delivery'] in text and 'Not independent evidence' in text and 'FAKE LAB SOURCE' in text, text[:400]
            self.shot(owner, 'ci-delivery-drawer')
            owner.keyboard.press('Escape'); expect(owner.get_by_role('dialog')).to_have_count(0)
            return {'run': state['run'], 'build': 'BLD-001'}
        self.check('ci-ui-associated', ui, owner)

        def readiness():
            r = self.api(owner, 'GET', self.project_path() + '/readiness?stage=release&buildId=BLD-001')
            assert r['status'] == 200, r
            c = next(x for x in r['data']['criteria'] if x['key'] == f"test:{state['test']}")
            d = c['evidence'][0]['provenanceDetail']
            assert d['source'] == 'fake-lab' and d['independent'] is False and d['deliveryId'] == state['delivery'] and d['payloadSha256'].startswith('sha256:') and d['receivedAt'], d
            assert 'FAKE LAB SOURCE' in c['reason'] and 'not independent' in c['reason'], c['reason']
            assert r['data']['ciEvidence']['independent'] is False and c['independentlyVerified'] is False and r['data']['independentlyVerified'] is False
            assert r['data']['verificationNotice'].startswith('Not independently verified'), r['data']['verificationNotice']
            owner.goto(self.origin + '/workspace'); self.choose_org(owner, 'Lab Org A')
            owner.wait_for_load_state('networkidle'); self.nav(owner, 'readiness')
            expect(owner.get_by_text('FAKE LAB SOURCE', exact=False).first).to_be_visible()
            expect(owner.get_by_text('Not independently verified.', exact=False).first).to_be_visible()
            self.shot(owner, 'ci-readiness-cites')
            return {'criterion': c['key'], 'status': c['status'], 'source': d['source'], 'independent': d['independent'], 'evidenceTrust': r['data']['evidenceTrust']}
        self.check('ci-readiness-cites', readiness, owner)

        def foreign():
            fctx = self.context(); fpage = self.sign_in(fctx, 'ownerB')
            base = f'api/orgs/{a}/projects/{pid}/ci'
            tries = {'deliveries': self.api(fpage, 'GET', base + '/deliveries'), 'registrations': self.api(fpage, 'GET', base + '/registrations'),
                     'register': self.api(fpage, 'POST', base + '/registrations', {'label': 'intruder'}),
                     'revoke': self.api(fpage, 'POST', f"{base}/registrations/{state['reg']}/revoke", {})}
            fctx.close()
            for k, v in tries.items():
                assert v['status'] == 404, (k, v)
                assert self.name not in json.dumps(v['data']), (k, 'leak')
            before = self.sql(f"SELECT count(*) FROM navyix_ci.delivery WHERE org_id IN ('{a}','{b}');")
            inject = self.ci_deliver(b, state['reg'], state['secret'], {'schemaVersion': 1})
            assert inject[0] == 401, inject[:2]
            assert self.sql(f"SELECT count(*) FROM navyix_ci.delivery WHERE org_id IN ('{a}','{b}');") == before
            immutable = subprocess.run(['docker', 'exec', '-i', self.cfg['dbContainer'], 'psql', '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', self.cfg['database']],
                                       input=f"UPDATE navyix_ci.delivery SET association='unmatched' WHERE org_id='{a}';", capture_output=True, text=True, timeout=60)
            assert immutable.returncode != 0 and 'immutable' in immutable.stderr, immutable.stderr[-200:]
            return {**{k: [v['status'], v['code']] for k, v in tries.items()}, 'injectUnderOrgB': inject[0], 'superuserUpdateRefused': True}
        self.check('ci-foreign-denied', foreign)

    def boundary_checks(self):
        page = self.owner
        page.goto(self.origin + '/workspace')
        self.choose_org(page, 'Lab Org A')
        expect(page.locator('.breadcrumbs b')).to_have_text(self.name)

        def csrf():
            before = self.revision()
            body = {'type': 'requirement.add', 'input': {'title': 'CSRF', 'acceptance': 'x', 'owner': 'x'}, 'expectedRevision': before}
            missing = self.api(page, 'POST', self.project_path() + '/commands', body, csrf=False)
            # A cross-site form/fetch carries the browser cookie but a foreign Origin header.
            req = self.owner_ctx.request.post(self.origin + '/api/browser/' + self.project_path() + '/commands',
                headers={'origin': 'https://attacker.invalid', 'content-type': 'application/json', 'idempotency-key': str(uuid.uuid4()), 'x-navyix-csrf': 'guess'},
                data=json.dumps(body))
            logout = self.owner_ctx.request.post(self.origin + '/api/browser/logout', headers={'origin': 'https://attacker.invalid'}, data='{}')
            assert missing['status'] == 403 and missing['code'] == 'CSRF_DENIED', missing
            assert req.status == 403, req.status
            assert logout.status == 403, logout.status
            assert self.revision() == before
            return {'missingToken': [missing['status'], missing['code']], 'foreignOriginCommand': req.status, 'foreignOriginLogout': logout.status}
        self.check('csrf-denied', csrf, page)

        def bearer():
            r = self.api(page, 'GET', self.project_path(), headers={'authorization': 'Bearer a.b.c'})
            assert r['status'] == 400 and r['code'] == 'COOKIE_SESSION_REQUIRED', r
            return [r['status'], r['code']]
        self.check('bearer-refused', bearer, page)

    def session_lifecycle(self):
        ctx, page = self.owner_ctx, self.owner

        def cross_tab():
            other = self.page(ctx)
            other.goto(self.origin + '/workspace')
            self.choose_org(other, 'Lab Org A')
            expect(other.locator('.breadcrumbs b')).to_have_text(self.name)
            page.get_by_role('button', name='Sign out', exact=True).first.click()
            expect(page.get_by_role('button', name='Sign in with your organization')).to_be_visible()
            expect(other.get_by_role('button', name='Sign in with your organization')).to_be_visible()
            assert self.name not in other.locator('body').inner_text()
            assert not any(c['name'] == COOKIE for c in ctx.cookies())
            page.reload()
            expect(page.get_by_role('button', name='Sign in with your organization')).to_be_visible()
            self.shot(other, 'cross-tab-signed-out')
            other.close()
            return {'sessionsRemaining': self.sql('SELECT count(*) FROM browser_auth.sessions;')}
        self.check('cross-tab-logout', cross_tab, page)

        def expiry():
            self.sign_in(ctx, 'ownerA', page)
            self.choose_org(page, 'Lab Org A')
            expect(page.locator('.breadcrumbs b')).to_have_text(self.name)
            # Simulate passage of time server-side only; the browser and cookie are untouched.
            changed = self.sql("UPDATE browser_auth.sessions SET idle_until=now()-interval '1 second', expires_at=now()-interval '1 second' RETURNING 1;")
            assert changed.count('1') >= 1
            page.get_by_role('button', name='Refresh', exact=True).first.click()
            expect(page.get_by_role('button', name='Sign in with your organization')).to_be_visible()
            assert self.name not in page.locator('body').inner_text()
            r = self.owner_ctx.request.get(self.origin + '/api/browser/session')
            assert r.status == 401, r.status
            self.shot(page, 'session-expired')
            return {'sessionEndpointAfterExpiry': r.status}
        self.check('session-expiry', expiry, page)


if __name__ == '__main__':
    main()
