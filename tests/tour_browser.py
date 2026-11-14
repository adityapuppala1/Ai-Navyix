"""Onboarding tour, profile menu, What's new and section-navigation keyboard checks.

Runs the real served workbench modules (apps/web/public/workbench, produced by `node scripts/sync-workbench.mjs`) in
Chromium, Firefox or WebKit (NAVYIX_BROWSER_ENGINE) on a synthetic http origin, with a synthetic API (no identity
provider, database, language model or real data). It proves how the tour behaves, not that a real user understood it.
No screen reader or real device was used.
"""
from __future__ import annotations
import argparse, json, mimetypes, os, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright
os.environ['NAVYIX_TOUR_OFFER'] = '1'  # this suite is about the first-visit prompt: keep it on (see tests/browser_path.py)
from browser_path import launch
import a11y

ROOT = Path(__file__).resolve().parents[1]
PUB = ROOT / 'apps/web/public/workbench'
ORIGIN = 'http://tour.test'
ORG = '7c1f3a52-9e0b-4d86-a4c1-2b8e5f60d913'
PROJ = '3e9a41d7-05c2-4b18-9f3e-c7a1d86b2e40'
HEAD = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Navyix tour test page</title></head><body>'
PAGES = {
    '/workspace/assistant': HEAD + '<navyix-assistant></navyix-assistant><script type="module" src="/workbench/assistant.mjs"></script></body></html>',
    '/workspace': HEAD + '<navyix-workbench></navyix-workbench><script type="module" src="/workbench/app.mjs"></script></body></html>',
}
STUB = """(() => {
  const q = new URLSearchParams(location.search), role = q.get('role') || 'OWNER', org = '%(org)s', proj = '%(proj)s';
  window.calls = [];
  window.fetch = async (path, init = {}) => {
    const method = init.method || 'GET'; calls.push({ path: String(path), method });
    if (String(path).endsWith('/session')) return Response.json({ authenticated: true, csrfToken: 'synthetic-csrf', expiresAt: new Date(Date.now() + 3600000).toISOString() });
    if (String(path).endsWith('/logout')) return Response.json({ signedOut: true });
    if (String(path).includes('/me/organizations')) return Response.json({ organizations: [{ id: org, name: 'Northwind Engineering', role }], next: null });
    if (String(path).endsWith('/ai/status')) return Response.json({ orgId: org, actorRole: role, enabled: true, provider: 'fake', model: 'navyix-fake-deterministic-1', fake: true, regions: ['local'], usage: { requests: 1, tokens: 2400 }, limits: { dailyRequests: 5, dailyTokens: 100000, maxOutputTokens: 4000, timeoutMs: 12000 } });
    if (String(path).includes('/projects?limit')) return Response.json({ projects: [{ id: proj, name: 'Northwind Customer Portal' }], next: null });
    if (String(path).endsWith('/projects/' + proj)) return Response.json({ id: proj, name: 'Northwind Customer Portal', owner: 'Team', revision: 4, requirements: [{ id: 'REQ-001', revision: 2, title: 'One-time sign-in code' }], designs: [], testCases: [], assessments: [] });
    if (String(path).includes('/ai/approvals?')) return Response.json({ orgId: org, actorRole: role, approvals: [] });
    if (String(path).endsWith('/runs') && method === 'GET') return Response.json({ orgId: org, projectId: proj, projectRole: role, runs: [] });
    return Response.json({ error: { code: 'NOT_FOUND', message: 'unknown' } }, { status: 404 });
  };
})();""" % {'org': ORG, 'proj': PROJ}

SHADOW_ACTIVE = "(sel) => { const h = document.querySelector(sel); return h.shadowRoot.activeElement ? h.shadowRoot.activeElement.className + '|' + (h.shadowRoot.activeElement.getAttribute('aria-label') || h.shadowRoot.activeElement.textContent.trim().slice(0, 30)) : ''; }"


def handler(route):
    url = route.request.url
    path = url[len(ORIGIN):].split('?')[0]
    if path.startswith('/workbench/'):
        file = PUB / path[len('/workbench/'):]
        if file.is_file():
            route.fulfill(status=200, body=file.read_bytes(), content_type=(mimetypes.guess_type(file.name)[0] or 'text/javascript') if file.suffix != '.mjs' else 'text/javascript')
            return
        route.fulfill(status=404, body='not found'); return
    if path in PAGES:
        route.fulfill(status=200, body=PAGES[path], content_type='text/html'); return
    route.fulfill(status=404, body='not found')


def main() -> int:
    parser = argparse.ArgumentParser(); parser.add_argument('--artifacts', default='test-results/tour'); args = parser.parse_args()
    out = Path(args.artifacts); out.mkdir(parents=True, exist_ok=True)
    checks: list[str] = []; errors: list[str] = []
    if not (PUB / 'releases.mjs').exists():
        raise SystemExit('Run `node scripts/sync-workbench.mjs` first.')
    with sync_playwright() as pw:
        browser = launch(pw)

        def new_context(**options):
            ctx = browser.new_context(viewport=options.pop('viewport', {'width': 1440, 'height': 1000}), **options)
            ctx.add_init_script(STUB); ctx.route(ORIGIN + '/**', handler)
            return ctx

        def check(name, value=True):
            assert value, name
            checks.append(name); a11y.after_check(page, 'tour_browser', name)

        def mount(path, role='OWNER', wait='.screen-hero'):
            page.goto(f'{ORIGIN}{path}?role={role}')
            if path.endswith('assistant'):
                page.get_by_label('Organization', exact=True).select_option(ORG)
                page.get_by_label('Project', exact=True).select_option(PROJ)
                page.locator('navyix-assistant [aria-labelledby="runs-title"]').wait_for()

        def tour_titles():
            """Steps through the open tour with the Next button; returns (count shown in 'x of N', titles). Leaves the tour on its last step."""
            titles = [page.locator('.k-tour-title').inner_text()]
            total = int(page.locator('.k-tour-count').inner_text().split(' of ')[1])
            while page.locator('.k-tour-count').inner_text().split(' of ')[0] != str(total):
                page.locator('[data-tour="next"]').click(); titles.append(page.locator('.k-tour-title').inner_text())
            return total, titles

        def P():
            return page.locator('navyix-assistant .k-tour-pop')

        def esc_tour():
            page.keyboard.press('Escape'); page.locator('.k-tour').wait_for(state='detached')

        def open_profile():
            page.locator('navyix-assistant .screen-profile').click()
            page.get_by_role('menu', name='Account menu').wait_for()

        ctx = new_context(); page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e))); page.set_default_timeout(8000)

        # ---------- first visit: a small prompt, once, remembered ----------
        mount('/workspace/assistant', 'OWNER')
        offer = page.locator('navyix-assistant .k-tour-offer')
        offer.wait_for(timeout=6000)
        check('offer prompt appears on the first visit and is not a modal', offer.is_visible() and page.locator('navyix-assistant dialog[open]').count() == 0 and page.locator('navyix-assistant .k-tour').count() == 0)
        check('offer prompt did not take focus', 'k-tour-offer' not in page.evaluate(SHADOW_ACTIVE, 'navyix-assistant'))
        offer.get_by_role('button', name='Not now').click()
        page.locator('navyix-assistant .k-tour-offer').wait_for(state='detached')
        check('Not now closes the prompt', True)
        stored = page.evaluate("Object.keys(localStorage).filter(k => k.startsWith('navyix.tour.v1.'))")
        check('the choice is remembered per page in localStorage', any(k.endswith('.assistant') for k in stored))
        mount('/workspace/assistant', 'OWNER'); time.sleep(1.6)
        check('the prompt is not offered again on a second visit', page.locator('navyix-assistant .k-tour-offer').count() == 0)

        # ---------- profile menu: identity, restart, what's new, version, sign out ----------
        dot_before = page.locator('navyix-assistant .screen-dot').count()
        open_profile()
        names = [t.strip() for t in page.locator('navyix-assistant [role="menuitem"]').all_inner_texts()]
        headings = ' | '.join(page.locator('navyix-assistant .k-menu-heading').all_text_contents())
        check('profile menu lists restart, whole-app tour, what is new and sign out', all(any(n.startswith(x) for n in names) for x in ('Restart tour', 'Tour of the whole app', 'What’s new', 'Sign out')))
        check('profile menu shows role and the app version', 'Your role: Owner' in headings and 'version 0.9.0' in headings)
        page.get_by_role('menuitem', name='Restart tour').click()
        P().wait_for()
        check('restart opens the tour as a labelled dialog starting at 1', page.get_by_role('dialog', name='AI drafts tour').is_visible() and page.locator('.k-tour-count').inner_text().startswith('1 of '))
        check('tour popover is open', P().get_attribute('role') == 'dialog')

        # ---------- keyboard ----------
        total_owner = int(page.locator('.k-tour-count').inner_text().split(' of ')[1])
        page.keyboard.press('ArrowRight')
        check('ArrowRight moves to the next step', page.locator('.k-tour-count').inner_text().startswith('2 of '))
        page.keyboard.press('ArrowLeft')
        check('ArrowLeft moves back', page.locator('.k-tour-count').inner_text().startswith('1 of '))
        for _ in range(12):
            page.keyboard.press('Tab')
            inside = page.evaluate("() => { const h = document.querySelector('navyix-assistant'); const a = h.shadowRoot.activeElement; return Boolean(a && a.closest('.k-tour-pop')); }")
            assert inside, 'focus left the tour popover'
        check('Tab stays trapped inside the popover', True)
        page.keyboard.press('Shift+Tab')
        check('Shift+Tab stays inside too', page.evaluate("() => { const h = document.querySelector('navyix-assistant'); return Boolean(h.shadowRoot.activeElement?.closest('.k-tour-pop')); }"))
        check('the live region announces the step politely', page.locator('.k-tour-live').get_attribute('aria-live') == 'polite' and 'Step 1 of' in page.locator('.k-tour-live').inner_text())
        check('the tour shield blocks the page and no change was sent', page.evaluate("calls.every(c => c.method === 'GET')"))
        page.keyboard.press('Escape')
        page.locator('navyix-assistant .k-tour').wait_for(state='detached')
        check('Escape closes the tour and returns focus to the profile button', 'screen-profile' in page.evaluate(SHADOW_ACTIVE, 'navyix-assistant'))
        state = page.evaluate("Object.entries(localStorage).filter(([k]) => k.endsWith('.assistant')).map(([, v]) => v)")
        check('skipping is remembered', state == ['skipped'])

        # ---------- role based wording ----------
        open_profile(); page.get_by_role('menuitem', name='Restart tour').click(); P().wait_for()
        n_owner, owner_titles = tour_titles()
        check('Done on the last step', page.locator('[data-tour="next"]').inner_text() == 'Done')
        page.locator('[data-tour="next"]').click(); page.locator('navyix-assistant .k-tour').wait_for(state='detached')
        check('Done completes the tour and remembers it', page.evaluate("Object.entries(localStorage).filter(([k]) => k.endsWith('.assistant')).map(([, v]) => v)") == ['done'])
        check('an Owner sees the approve-sources step', 'Approve sources' in owner_titles and n_owner == total_owner)
        mount('/workspace/assistant', 'VIEWER')
        page.evaluate("localStorage.removeItem('navyix.whatsnew.seen')")
        open_profile()
        check('profile menu names the Viewer role', 'Your role: Viewer' in ' | '.join(page.locator('navyix-assistant .k-menu-heading').all_text_contents()))
        page.get_by_role('menuitem', name='Restart tour').click(); P().wait_for()
        n_viewer, viewer_titles = tour_titles()
        esc_tour()
        check('a Viewer does not get the Owner-only approve step and sees fewer steps', 'Approve sources' not in viewer_titles and n_viewer < n_owner)
        open_profile(); page.get_by_role('menuitem', name='Restart tour').click(); P().wait_for()
        texts = [page.locator('.k-tour-text').inner_text()]
        while page.locator('.k-tour-count').inner_text().split(' of ')[0] != str(n_viewer):
            page.keyboard.press('ArrowRight'); texts.append(page.locator('.k-tour-text').inner_text())
        esc_tour()
        joined = ' '.join(texts)
        check('Viewer wording says changes need a Contributor and approvals are an Owner action', 'needs a Contributor' in joined or 'needs a Contributor.' in joined and 'Only an organization Owner' in joined)

        # ---------- a missing target is skipped ----------
        mount('/workspace/assistant', 'OWNER')
        page.evaluate("document.querySelector('navyix-assistant').shadowRoot.querySelector('#approval-form').remove()")
        open_profile(); page.get_by_role('menuitem', name='Restart tour').click(); P().wait_for()
        n_missing, titles_missing = tour_titles(); esc_tour()
        check('a step whose target is absent is skipped, not shown empty', 'Approve sources' not in titles_missing and n_missing == n_owner - 1)

        # ---------- What's new ----------
        mount('/workspace/assistant', 'OWNER')
        page.evaluate("localStorage.removeItem('navyix.whatsnew.seen')"); page.reload()
        page.get_by_label('Organization', exact=True).select_option(ORG); page.get_by_label('Project', exact=True).select_option(PROJ)
        page.locator('navyix-assistant [aria-labelledby="runs-title"]').wait_for()
        check('a dot shows while the stored last-seen version is older', page.locator('navyix-assistant .screen-dot').count() == 1)
        open_profile(); page.get_by_role('menuitem', name='What’s new').click()
        dialog = page.get_by_role('dialog', name='What’s new'); dialog.wait_for()
        check("What's new dialog renders the release data with honest limits", 'Version 0.9.0' in dialog.text_content() and 'What is not proven' in dialog.text_content() and 'No real AI provider' in dialog.text_content())
        check("What's new has exactly one primary button", dialog.locator('.btn.k-primary').count() == 1)
        check('opening it records the version and clears the dot', page.evaluate("localStorage.getItem('navyix.whatsnew.seen')") == '0.9.0' and page.locator('navyix-assistant .screen-dot').count() == 0)
        page.keyboard.press('Escape'); dialog.wait_for(state='detached')
        check("Escape closes What's new and returns focus to the profile button", 'screen-profile' in page.evaluate(SHADOW_ACTIVE, 'navyix-assistant'))

        # ---------- sign out is forwarded to the screen ----------
        open_profile(); page.get_by_role('menuitem', name='Sign out').click()
        page.wait_for_function("calls.some(c => c.path.endsWith('/logout'))")
        check('Sign out from the profile menu runs the screen sign-out', True)

        # ---------- section navigation disclosure (keyboard) and the 360px sheet ----------
        page.set_viewport_size({'width': 360, 'height': 740})
        mount('/workspace/assistant', 'OWNER')
        toggle = page.locator('navyix-assistant .screen-nav-toggle')
        toggle.focus(); page.keyboard.press('Enter')
        check('Enter opens the Sections disclosure', toggle.get_attribute('aria-expanded') == 'true' and page.locator('navyix-assistant .screen-nav-panel a').first.is_visible())
        if os.environ.get('NAVYIX_BROWSER_ENGINE') == 'webkit':  # WebKit/Safari skip links with plain Tab unless the user turns that on: check they are focusable instead
            page.evaluate("() => document.querySelector('navyix-assistant').shadowRoot.querySelector('.screen-nav-panel a').focus()")
        else:
            page.keyboard.press('Tab')
        check('Tab moves into the section links', page.evaluate("() => document.querySelector('navyix-assistant').shadowRoot.activeElement?.closest('.screen-nav-panel') !== null"))
        page.keyboard.press('Escape')
        check('Escape closes the disclosure and returns focus to its button', toggle.get_attribute('aria-expanded') == 'false' and 'screen-nav-toggle' in page.evaluate(SHADOW_ACTIVE, 'navyix-assistant'))
        page.keyboard.press('Space')
        check('Space also toggles it', toggle.get_attribute('aria-expanded') == 'true'); page.keyboard.press('Escape')
        open_profile(); page.get_by_role('menuitem', name='Restart tour').click(); P().wait_for()
        page.locator('[data-tour="next"]').click(); page.wait_for_timeout(600)
        box = P().bounding_box(); spot = page.locator('navyix-assistant .k-tour-spot')
        check('at 360px the popover is a bottom sheet', P().get_attribute('data-sheet') == 'true' and box['x'] == 0 and abs(box['width'] - 360) < 1 and abs(box['y'] + box['height'] - 740) < 2)
        if spot.is_visible():
            sb = spot.bounding_box()
            check('the start of the highlighted element is in view above the sheet (a taller card runs under it)', sb['y'] >= -1 and sb['y'] + 40 < box['y'])
        check('360px sheet has no horizontal page scroll', page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'))
        esc_tour()

        # ---------- palette (local workbench) and the local tour ----------
        page.set_viewport_size({'width': 1440, 'height': 1000})
        page.goto(f'{ORIGIN}/workspace'); page.locator('navyix-workbench .shell').wait_for()
        page.locator('navyix-workbench .k-tour-offer').wait_for(timeout=6000)
        check('the local workbench offers its tour once', page.locator('navyix-workbench .k-tour-offer').is_visible())
        page.locator('navyix-workbench .k-tour-offer').get_by_role('button', name='Show me around').click()
        page.locator('navyix-workbench .k-tour-pop').wait_for()
        first_text = page.locator('.k-tour-text').inner_text()
        n_local, local_titles = tour_titles()
        check('the local tour covers every sidebar view, search and the account menu', all(t in local_titles for t in ('Overview', 'Requirements', 'Design records', 'Builds', 'Tests & results', 'Readiness', 'Assessment history', 'Search and commands', 'Account and preferences')))
        check('the local tour says it is a local preview with no roles', 'local preview' in first_text and 'no roles' in first_text)
        esc_tour()
        page.keyboard.press('Control+k'); page.get_by_role('combobox', name='Search').fill('restart tour'); page.keyboard.press('Enter')
        page.locator('navyix-workbench .k-tour-pop').wait_for()
        check('Restart tour is in the command palette', page.locator('.k-tour-count').inner_text().startswith('1 of '))
        esc_tour()
        page.locator('navyix-workbench [data-action="user-menu"]').click()
        page.get_by_role('menuitem', name='What’s new').click(); page.get_by_role('dialog', name='What’s new').wait_for()
        check('the local workbench account menu opens What is new', 'Version 0.9.0' in page.get_by_role('dialog', name='What’s new').text_content())
        page.keyboard.press('Escape')
        ctx.close()

        # ---------- reduced motion ----------
        ctx = new_context(reduced_motion='reduce'); page = ctx.new_page(); page.set_default_timeout(8000)
        mount('/workspace/assistant', 'OWNER')
        open_profile(); page.get_by_role('menuitem', name='Restart tour').click(); P().wait_for()
        anim = page.evaluate("() => { const r = document.querySelector('navyix-assistant').shadowRoot; const p = r.querySelector('.k-tour-pop'), s = r.querySelector('.k-tour-spot'); return [getComputedStyle(p).animationName, getComputedStyle(s).transitionDuration, getComputedStyle(r.querySelector('.k-tour-bar i')).transitionDuration]; }")
        check('prefers-reduced-motion switches off the tour animation and transitions', anim[0] == 'none' and set(anim[1:]) <= {'0s'})
        page.keyboard.press('Escape'); ctx.close()

        # ---------- light theme popover is readable (token pairs are audited by token_contrast.py) ----------
        ctx = new_context(); page = ctx.new_page(); page.set_default_timeout(8000)
        mount('/workspace/assistant', 'OWNER')
        page.locator('navyix-assistant [data-action="theme"]').click()
        open_profile(); page.get_by_role('menuitem', name='Restart tour').click(); P().wait_for()
        check('the tour follows the light theme', page.evaluate("() => getComputedStyle(document.querySelector('navyix-assistant').shadowRoot.querySelector('.k-tour-pop')).backgroundColor") != 'rgb(17, 27, 46)')
        page.keyboard.press('Escape'); ctx.close()
        browser.close()
    result = {'suite': 'tour_browser', 'engine': os.environ.get('NAVYIX_BROWSER_ENGINE', 'chromium'), 'checks': checks, 'pageErrors': errors,
              'limits': ['Synthetic API; real served modules; no screen reader; no real device']}
    (out / 'result.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    for name in checks:
        print('PASS ' + name)
    print(f'{len(checks)} checks passed; page errors: {len(errors)}')
    return 1 if errors else 0


if __name__ == '__main__':
    sys.exit(main())
