"""Dev helper: a clean demo screenshot set in .navyix/demo-shots (not a test, nothing is asserted).

Uses the same real served modules and synthetic API as tests/tour_browser.py. 1440 light for the desktop set, 360 dark for
the phone set: profile menu, What's new, the local workbench views, and the tour in action for an Owner and a Viewer.
Every other screen is added by `NAVYIX_TOUR_SHOTS=.navyix/demo-shots python tests/accessibility_audit.py --skip-next`.
"""
from __future__ import annotations
import os, sys
from pathlib import Path
from playwright.sync_api import sync_playwright
os.environ['NAVYIX_TOUR_OFFER'] = '1'
import tour_browser as t
from browser_path import launch

OUT = Path(__file__).resolve().parents[1] / '.navyix' / 'demo-shots'
LIGHT = "try { localStorage.setItem('navyix.ui.theme', '\"light\"'); sessionStorage.setItem('navyix.ui.theme', '\"light\"'); localStorage.setItem('navyix.tour.off', '1'); } catch (e) {} window.__navyixTourOff = true;"
DARK = "try { localStorage.setItem('navyix.tour.off', '1'); } catch (e) {} window.__navyixTourOff = true;"


def context(browser, width, height, theme):
    ctx = browser.new_context(viewport={'width': width, 'height': height})
    ctx.add_init_script(t.STUB); ctx.add_init_script(LIGHT if theme == 'light' else DARK); ctx.route(t.ORIGIN + '/**', t.handler)
    return ctx


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob('*.png'):
        old.unlink()
    n = 0
    with sync_playwright() as pw:
        browser = launch(pw)

        def shot(page, name):
            nonlocal n
            page.wait_for_timeout(500)
            page.screenshot(path=str(OUT / f'{name}.png')); n += 1

        def assistant(page, role):
            page.goto(f'{t.ORIGIN}/workspace/assistant?role={role}')
            page.get_by_label('Organization', exact=True).select_option(t.ORG)
            page.get_by_label('Project', exact=True).select_option(t.PROJ)
            page.locator('navyix-assistant [aria-labelledby="runs-title"]').wait_for()
            page.evaluate("document.querySelector('navyix-assistant').shadowRoot.querySelectorAll('.k-toast').forEach(x => x.remove())")

        def menu(page, host, item):
            page.locator(f'{host} .screen-profile').click(); page.get_by_role('menu').wait_for()
            if item:
                page.get_by_role('menuitem', name=item).click()

        def walk(page, prefix, indexes, host='navyix-assistant'):
            page.locator(f'{host} .k-tour-pop').wait_for()
            total = int(page.locator('.k-tour-count').inner_text().split(' of ')[1])
            want = sorted({i if i >= 0 else total + i for i in indexes})
            for i in range(total):
                if i in want:
                    shot(page, f'{prefix}-step{i + 1:02d}of{total:02d}')
                if i < total - 1:
                    page.locator('[data-tour="next"]').click(); page.wait_for_timeout(350)
            page.keyboard.press('Escape'); page.locator('.k-tour').wait_for(state='detached')

        # ---- desktop, light: owner and viewer on the AI drafts screen ----
        for role in ('OWNER', 'VIEWER'):
            ctx = context(browser, 1440, 1000, 'light'); page = ctx.new_page(); page.set_default_timeout(10000)
            assistant(page, role)
            shot(page, f'01-ai-drafts-{role.lower()}-1440-light')
            menu(page, 'navyix-assistant', None); shot(page, f'02-profile-menu-{role.lower()}-1440-light'); page.keyboard.press('Escape')
            menu(page, 'navyix-assistant', 'Restart tour'); walk(page, f'03-tour-ai-drafts-{role.lower()}-1440-light', [0, 2, 3, -1])
            if role == 'OWNER':
                menu(page, 'navyix-assistant', 'What’s new'); shot(page, '04-whats-new-1440-light'); page.keyboard.press('Escape')
            ctx.close()

        # ---- first-visit prompt (the only shot with the prompt visible) ----
        ctx = browser.new_context(viewport={'width': 1440, 'height': 1000}); ctx.add_init_script(t.STUB); ctx.route(t.ORIGIN + '/**', t.handler)
        ctx.add_init_script("try { sessionStorage.setItem('navyix.ui.theme', '\"light\"'); } catch (e) {}")
        page = ctx.new_page(); page.set_default_timeout(10000)
        assistant(page, 'OWNER'); page.locator('navyix-assistant .k-tour-offer').wait_for(timeout=8000); shot(page, '05-first-visit-prompt-1440-light'); ctx.close()

        # ---- desktop, light: the local workbench, each view, tour, account menu ----
        ctx = context(browser, 1440, 1000, 'light'); page = ctx.new_page(); page.set_default_timeout(10000)
        page.goto(f'{t.ORIGIN}/workspace'); page.locator('navyix-workbench .shell').wait_for()
        shot(page, '10-local-welcome-1440-light')
        page.get_by_role('button', name='Explore sample workflow').first.click()
        page.locator('navyix-workbench .metrics').wait_for()
        page.evaluate("document.querySelector('navyix-workbench').shadowRoot.querySelectorAll('.k-toast').forEach(x => x.remove())")
        for i, (key, label) in enumerate([('overview', 'overview'), ('requirements', 'requirements'), ('design', 'design-records'), ('builds', 'builds'), ('tests', 'tests-and-results'), ('readiness', 'readiness'), ('history', 'assessment-history')]):
            page.locator(f'navyix-workbench .nav-item[data-view="{key}"]').click(); page.wait_for_timeout(300)
            page.evaluate("document.querySelector('navyix-workbench').shadowRoot.querySelectorAll('.k-toast').forEach(x => x.remove())")
            shot(page, f'11-local-{i + 1:02d}-{label}-1440-light')
        page.locator('navyix-workbench .nav-item[data-view="overview"]').click(); page.wait_for_timeout(300)
        page.locator('navyix-workbench [data-action="user-menu"]').click(); page.get_by_role('menu').wait_for(); shot(page, '12-local-account-menu-1440-light')
        page.get_by_role('menuitem', name='Restart tour').click(); walk(page, '13-tour-local-workbench-1440-light', [0, 1, 3, 4, 8, -3, -1], 'navyix-workbench')
        page.locator('navyix-workbench [data-action="user-menu"]').click(); page.get_by_role('menuitem', name='What’s new').click(); shot(page, '14-local-whats-new-1440-light'); page.keyboard.press('Escape')
        ctx.close()

        # ---- 1024 light ----
        ctx = context(browser, 1024, 900, 'light'); page = ctx.new_page(); page.set_default_timeout(10000)
        assistant(page, 'OWNER'); shot(page, '20-ai-drafts-owner-1024-light')
        page.locator('navyix-assistant .screen-nav-toggle').click(); shot(page, '21-sections-open-1024-light'); ctx.close()

        # ---- phone, dark ----
        ctx = context(browser, 360, 740, 'dark'); page = ctx.new_page(); page.set_default_timeout(10000)
        assistant(page, 'OWNER'); shot(page, '30-ai-drafts-owner-360-dark')
        menu(page, 'navyix-assistant', 'Restart tour'); walk(page, '31-tour-ai-drafts-owner-360-dark', [1, 3])
        menu(page, 'navyix-assistant', 'What’s new'); shot(page, '32-whats-new-360-dark'); ctx.close()
        ctx = context(browser, 360, 740, 'dark'); page = ctx.new_page(); page.set_default_timeout(10000)
        assistant(page, 'VIEWER'); menu(page, 'navyix-assistant', 'Restart tour'); walk(page, '33-tour-ai-drafts-viewer-360-dark', [2, 3]); ctx.close()
        ctx = context(browser, 360, 740, 'dark'); page = ctx.new_page(); page.set_default_timeout(10000)
        page.goto(f'{t.ORIGIN}/workspace'); page.locator('navyix-workbench .shell').wait_for()
        page.get_by_role('button', name='Explore sample workflow').first.click(); page.locator('navyix-workbench .metrics').wait_for()
        page.evaluate("document.querySelector('navyix-workbench').shadowRoot.querySelectorAll('.k-toast').forEach(x => x.remove())")
        shot(page, '34-local-overview-360-dark')
        page.locator('navyix-workbench [data-action="user-menu"]').click(); page.get_by_role('menuitem', name='Restart tour').click()
        walk(page, '35-tour-local-360-dark', [0, 3, 5], 'navyix-workbench'); ctx.close()
        browser.close()
    print(f'{n} screenshots in {OUT}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
