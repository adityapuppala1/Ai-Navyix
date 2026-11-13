"""G3 rendered journey for scripts/connected-lab.mjs. Not a standalone test.

Reads the lab configuration (including per-run random passwords) from stdin, drives Chromium against
the real Next origin, signs in through the disposable Keycloak login form, and prints one JSON result
line. Every declared check ends as passed, failed or not-run; nothing unexecuted is reported as passed.
Database traces are read with psql inside the disposable container and contain no secrets.
"""
from __future__ import annotations
import datetime as dt
import json
import subprocess
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import sync_playwright, expect  # noqa: E402
from browser_path import launch_options  # noqa: E402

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
    ('csrf-denied', 'Mutations without the CSRF token, or with a foreign Origin, are rejected and not forwarded'),
    ('bearer-refused', 'A request carrying its own Authorization header is refused by the browser boundary'),
    ('cross-tab-logout', 'Sign out in one tab clears another tab; the cookie is removed and reload stays signed out'),
    ('session-expiry', 'A server-side session past its expiry is rejected and the workspace returns to sign-in'),
    ('no-page-errors', 'No uncaught JavaScript errors during the journey'),
]
results: dict[str, dict] = {}
secrets: list[str] = []
COOKIE = 'navyix-dev-session'


def scrub(text: str) -> str:
    for s in sorted(secrets, key=len, reverse=True):
        text = text.replace(s, '[REDACTED]')
    return text


def main() -> None:
    cfg = json.loads(sys.stdin.read())
    secrets.extend(u['password'] for u in cfg['users'].values())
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
            self.browser = p.chromium.launch(**options)
            self.out['browser'] = f'Chromium {self.browser.version}'
            try:
                self.owner_journey()
                self.role_journeys()
                self.foreign_tenant()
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
                expect(page.get_by_text('Project access updated and recorded.', exact=True)).to_be_visible()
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
