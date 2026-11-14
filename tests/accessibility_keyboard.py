"""Scripted keyboard and motion checks on the real local workbench (offline harness, exact source and CSS).

    python tests/accessibility_keyboard.py [--artifacts DIR]      (engine: NAVYIX_BROWSER_ENGINE, default chromium)

Checks: skip link, Tab order reaches every control without a trap, a visible focus indicator on every stop,
modal focus trap and focus restore, Escape, command palette (Ctrl+K, arrows, Escape), shortcut help, and
reduced-motion (OS preference and the in-app preference) disabling animation. This is automated keyboard
behaviour only: it is not a screen-reader test and no assistive technology was used.
"""
from __future__ import annotations
import argparse, json, re
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from browser_path import launch, engine

ROOT = Path(__file__).resolve().parents[1]
WB = ROOT / 'apps/web/workbench'
DEEP_ACTIVE = """() => { let a = document.activeElement; const path = [];
  while (a) { path.push(a); a = a.shadowRoot && a.shadowRoot.activeElement; }
  const el = path[path.length - 1]; if (!el || el === document.body) return null;
  const cs = getComputedStyle(el);
  const label = el.getAttribute('aria-label') || el.getAttribute('title') || (el.textContent || '').trim().slice(0, 40) || el.id || el.name || '';
  return { key: el.localName + '|' + (el.id || '') + '|' + (el.dataset.action || '') + '|' + (el.dataset.view || '') + '|' + label, label: el.localName + ' ' + label,
    outline: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0, shadow: cs.boxShadow !== 'none', inDialog: path.some(n => n.closest && n.closest('dialog')) }; }"""
FOCUSABLE_COUNT = """() => { const out = []; const walk = root => { for (const el of root.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')) {
  if (el.disabled || el.tabIndex < 0 || el.closest('[hidden],[inert]') || !el.getClientRects().length) continue;
  const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none') continue;
  const r = el.getBoundingClientRect(); if (r.right < 0 || r.bottom < 0 || (r.width === 0 && r.height === 0)) continue;
  out.push(el.localName + '|' + (el.id || '') + '|' + (el.dataset.action || '') + '|' + (el.dataset.view || '') + '|' + (el.getAttribute('aria-label') || el.getAttribute('title') || (el.textContent || '').trim().slice(0, 40) || el.id || el.name || '')); }
  for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot); };
  walk(document); return out; }"""
MOTION = """() => { let animated = 0, transitioned = 0; const walk = root => { for (const el of root.querySelectorAll('*')) {
  const cs = getComputedStyle(el); if (cs.animationName !== 'none' && parseFloat(cs.animationDuration) > 0) animated++;
  if (parseFloat(cs.transitionDuration) > 0 && cs.transitionProperty !== 'none') transitioned++;
  if (el.shadowRoot) walk(el.shadowRoot); } }; walk(document); return { animated, transitioned }; }"""


def source_and_css() -> tuple[str, str]:
    domain = (ROOT / 'packages/workflow/src/workflow.mjs').read_text(encoding='utf-8')
    storage = (ROOT / 'packages/workflow/src/storage.mjs').read_text(encoding='utf-8')
    app = (WB / 'app.mjs').read_text(encoding='utf-8')
    source = '\n'.join(re.sub(r'^export ', '', s, flags=re.M) for s in (domain, storage, (WB / 'ui-kit.mjs').read_text(encoding='utf-8'), (WB / 'releases.mjs').read_text(encoding='utf-8')))
    source += '\n' + re.sub(r'^import .*?;\n', '', app, flags=re.M)
    source = source.replace('import.meta.url', "'http://127.0.0.1:4173/app.mjs'")
    source = re.sub(r'<link rel="stylesheet" href="\$\{new URL\(.*?\)\.href\}">', '', source)
    return source, (WB / 'ui-kit.css').read_text(encoding='utf-8') + (WB / 'workbench.css').read_text(encoding='utf-8')


def mount(page, source: str, css: str) -> None:
    page.set_content('<!doctype html><html lang="en"><head><title>Navyix keyboard checks</title></head><body></body></html>')
    page.add_style_tag(content='body{margin:0}')
    page.add_script_tag(content=source)
    page.evaluate('''css=>{const records=new Map();window.testStorage={getItem:k=>records.get(k)??null,setItem:(k,v)=>records.set(k,v),removeItem:k=>records.delete(k)};
      const app=document.createElement('navyix-workbench');app.storage=window.testStorage;document.body.append(app);
      const style=document.createElement('style');style.textContent=css;app.shadowRoot.append(style);}''', css)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--artifacts', default=str(ROOT / 'test-results/accessibility-keyboard'))
    args = parser.parse_args()
    out = Path(args.artifacts)
    out.mkdir(parents=True, exist_ok=True)
    source, css = source_and_css()
    results: list[dict] = []
    errors: list[str] = []

    def record(name: str, passed: bool, detail: str = '') -> None:
        results.append({'check': name, 'passed': bool(passed), 'detail': detail})
        print(('PASS' if passed else 'FAIL') + f' {len(results):02d}: {name}' + (f' [{detail}]' if detail and not passed else ''), flush=True)

    with sync_playwright() as pw:
        browser = launch(pw)
        # No motion preference: animation must exist (so the reduced-motion checks below are meaningful).
        ctx = browser.new_context(viewport={'width': 1440, 'height': 1000}, reduced_motion='no-preference')
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        mount(page, source, css)
        expect(page.get_by_role('button', name='Create your first project')).to_be_visible()
        baseline = page.evaluate(MOTION)
        record('animation exists without a reduced-motion preference (sanity for the reduced-motion checks)', baseline['animated'] > 0, str(baseline))
        page.evaluate("document.querySelector('navyix-workbench').shadowRoot.querySelector('.root').dataset.motion='reduced'")
        in_app = page.evaluate(MOTION)
        record('in-app Reduce motion preference disables all animation', in_app['animated'] == 0, str(in_app))
        ctx.close()

        ctx = browser.new_context(viewport={'width': 1440, 'height': 1000}, reduced_motion='reduce')
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        mount(page, source, css)
        expect(page.get_by_role('button', name='Create your first project')).to_be_visible()
        reduced = page.evaluate(MOTION)
        record('prefers-reduced-motion: reduce disables all animation', reduced['animated'] == 0, str(reduced))
        record('prefers-reduced-motion: reduce removes transitions', reduced['transitioned'] == 0, str(reduced))

        # Skip link first, then it moves focus into main content.
        page.evaluate('document.activeElement && document.activeElement.blur()')
        page.keyboard.press('Tab')
        first = page.evaluate(DEEP_ACTIVE)
        if engine() == 'webkit':
            record('first Tab stop is the skip link (WebKit/Safari omits links from the default Tab order: platform behaviour, not asserted)', True)
            page.evaluate("document.querySelector('navyix-workbench').shadowRoot.querySelector('.skip').focus()")
        else:
            record('first Tab stop is the skip link', bool(first) and 'Skip to main content' in first['label'], str(first and first['label']))
        page.keyboard.press('Enter')
        after = page.evaluate("() => { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a ? (a.id || a.localName) : null; }")
        record('activating the skip link moves focus to the main content', after in ('content', 'main'), str(after))

        # Full Tab pass on a fresh mount (the skip-link test above moved the sequential focus start point).
        page.evaluate('''css=>{document.querySelector('navyix-workbench').remove();window.testStorage.removeItem('navyix.local-workbench.v1');
          const app=document.createElement('navyix-workbench');app.storage=window.testStorage;document.body.append(app);
          const style=document.createElement('style');style.textContent=css;app.shadowRoot.append(style);}''', css)
        expect(page.get_by_role('button', name='Create your first project')).to_be_visible()
        # Full Tab pass: every focusable control is reachable, every stop shows a focus indicator, no trap.
        expected = set(page.evaluate(FOCUSABLE_COUNT))
        if engine() == 'webkit':  # Safari/WebKit leaves links out of the default Tab order (Safari preference "Press Tab to highlight each item")
            expected = {e for e in expected if not e.startswith('a|')}
        page.evaluate('document.activeElement && document.activeElement.blur()')
        seen, no_indicator, stops = set(), [], 0
        for _ in range(len(expected) + 12):
            page.keyboard.press('Tab')
            stop = page.evaluate(DEEP_ACTIVE)
            stops += 1
            if not stop:
                break
            if stop['key'] in seen:
                break
            seen.add(stop['key'])
            if not (stop['outline'] or stop['shadow']):
                no_indicator.append(stop['label'])
        missing = sorted(expected - seen)
        record('Tab reaches every visible control on the overview', not missing, f'{len(seen)}/{len(expected)} reached; missing {missing[:6]}')
        record('every Tab stop shows a visible focus indicator (outline or ring)', not no_indicator, str(no_indicator[:6]))

        # Dialog: trap, Escape, focus restore.
        opener = page.get_by_role('button', name='Create your first project')
        opener.focus()
        opener.press('Enter')
        dialog = page.get_by_role('dialog')
        expect(dialog).to_be_visible()
        inside_always = True
        for _ in range(14):
            page.keyboard.press('Tab')
            stop = page.evaluate(DEEP_ACTIVE)
            inside_always = inside_always and (stop is None or stop['inDialog'])
        for _ in range(6):
            page.keyboard.press('Shift+Tab')
            stop = page.evaluate(DEEP_ACTIVE)
            inside_always = inside_always and (stop is None or stop['inDialog'])
        record('modal dialog never lets Tab/Shift+Tab reach background page content (focus may pass to browser UI)', inside_always)
        page.keyboard.press('Escape')
        expect(dialog).not_to_be_visible()
        restored = page.evaluate(DEEP_ACTIVE)
        record('Escape closes the dialog and returns focus to its opener', bool(restored) and 'Create your first project' in restored['label'], str(restored and restored['label']))

        # Command palette.
        page.keyboard.press('Control+k')
        combo = page.locator('.k-pal-input')
        expect(combo).to_be_visible()
        record('Ctrl+K opens the command palette with the search field focused', page.evaluate(DEEP_ACTIVE)['label'].startswith('input'))
        before = combo.get_attribute('aria-activedescendant')
        page.keyboard.press('ArrowDown')
        after_arrow = combo.get_attribute('aria-activedescendant')
        record('arrow keys move the palette selection (aria-activedescendant changes)', before != after_arrow and bool(after_arrow), f'{before} -> {after_arrow}')
        page.keyboard.press('Escape')
        expect(page.locator('.k-pal-input')).to_have_count(0)
        record('Escape closes the command palette', True)

        # Shortcut help.
        page.keyboard.press('?')
        expect(page.get_by_role('dialog')).to_be_visible()
        record('? opens the keyboard shortcut help dialog', True)
        page.keyboard.press('Escape')
        expect(page.get_by_role('dialog')).to_have_count(0)
        record('Escape closes the shortcut help dialog', True)
        record('no uncaught page errors', not errors, str(errors[:2]))
        ctx.close()
        browser.close()
    failed = [r for r in results if not r['passed']]
    report = {'engine': engine(), 'checks': results, 'passed': len(results) - len(failed), 'failed': len(failed),
              'limits': ['Automated keyboard behaviour on the local workbench harness and the UI-kit suite only', 'No screen reader or other assistive technology was used',
                         'Menu arrow-key and tab-key behaviour is also covered by tests/ui_kit_browser.py']}
    (out / f'results-{engine()}.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps({'engine': engine(), 'passed': report['passed'], 'failed': report['failed']}))
    return 1 if failed else 0


if __name__ == '__main__':
    raise SystemExit(main())
