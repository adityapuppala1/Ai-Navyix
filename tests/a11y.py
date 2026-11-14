"""Optional axe-core scan hook for the browser suites (dev-only; nothing is added to the product).

Inactive unless NAVYIX_A11Y_OUT is set (tests/accessibility_audit.py sets it). `scan(page, label)` runs axe-core
(injected from the root devDependency node_modules/axe-core) against the whole document, including open shadow
roots, with WCAG 2.0/2.1/2.2 A and AA rules, at 360px and 1440px wide in dark and light themes, then restores the
original viewport and theme attributes. Results are appended as JSON lines; the suite itself is not failed here.
Automated rules find only a subset of WCAG issues: this is not a screen-reader or manual audit.
"""
from __future__ import annotations
import json, os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AXE = ROOT / 'node_modules' / 'axe-core' / 'axe.min.js'
TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
WIDTHS = tuple(int(w) for w in os.environ.get('NAVYIX_A11Y_WIDTHS', '360,1440').split(','))  # e.g. NAVYIX_A11Y_WIDTHS=1024 for a tablet pass
THEMES = ('dark', 'light')
SETTLE = "() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))))"
SET_THEME = r"""(theme) => {
  const seen = [];
  const walk = root => { for (const el of root.querySelectorAll('[data-theme]')) { seen.push([el, el.getAttribute('data-theme')]); el.setAttribute('data-theme', theme); }
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot); };
  walk(document); window.__a11yThemes = seen; return seen.length; }"""
PREPARE = r"""(theme) => {
  /* The offline harness documents are bare: give them what the real Next layout provides (lang, title, body colour) so only the screens are judged. */
  if (!document.documentElement.lang) { document.documentElement.lang = 'en'; window.__a11yLang = true; }
  if (!document.title) { document.title = 'Navyix accessibility audit page'; window.__a11yTitle = true; }
  if (true) { document.body.style.background = theme === 'light' ? '#f2f5fa' : '#0a1120'; window.__a11yBodyBg = true; }
  const freeze = '*,*::before,*::after{transition:none!important;animation:none!important}';
  const add = root => { if (!root.querySelector(':scope > style[data-a11y-freeze]')) { const s = document.createElement('style'); s.setAttribute('data-a11y-freeze', ''); s.textContent = freeze; (root.head || root).append(s); } };
  add(document); const walk = root => { for (const el of root.querySelectorAll('*')) if (el.shadowRoot) { add(el.shadowRoot); walk(el.shadowRoot); } }; walk(document); }"""
# A real served page keeps its own lang/title/colours; only animation is frozen so contrast is measured at rest.
PREPARE_REAL = PREPARE.replace("if (!document.documentElement.lang) { document.documentElement.lang = 'en'; window.__a11yLang = true; }", "")    .replace("if (!document.title) { document.title = 'Navyix accessibility audit page'; window.__a11yTitle = true; }", "")    .replace("if (true) { document.body.style.background = theme === 'light' ? '#f2f5fa' : '#0a1120'; window.__a11yBodyBg = true; }", "")
RESTORE_THEME = "() => { for (const [el, v] of (window.__a11yThemes || [])) el.setAttribute('data-theme', v); window.__a11yThemes = []; }"
RUN_AXE = r"""async (tags) => { const r = await axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations', 'incomplete'] });
  const pick = list => list.map(v => ({ id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl, tags: v.tags.filter(t => t.startsWith('wcag') && !t.startsWith('wcag2a') || /^wcag[0-9]+$/.test(t)),
    nodes: v.nodes.length, samples: v.nodes.slice(0, 80).map(n => ({ target: n.target.map(String).join(' >> ').slice(0, 220), html: (n.html || '').slice(0, 220), summary: (n.failureSummary || '').split('\n').slice(0, 3).join(' | ').slice(0, 300) })) }));
  return { violations: pick(r.violations), incomplete: pick(r.incomplete), passes: r.passes.length }; }"""


# Sheets each custom element loads in production (it fetches them by URL; the offline harnesses neutralise that).
SHEETS = {
    'navyix-workbench': ('ui-kit.css', 'workbench.css'),
    'navyix-connected-workbench': ('ui-kit.css', 'workbench.css', 'connected.css'),
    'navyix-project-team': ('ui-kit.css', 'screen.css', 'team.css'),
    'navyix-evidence-workbench': ('ui-kit.css', 'screen.css', 'evidence.css'),
    'navyix-evidence-history': ('ui-kit.css', 'screen.css', 'journal.css'),
    'navyix-invitations': ('ui-kit.css', 'screen.css', 'invitations.css'),
    'navyix-members': ('ui-kit.css', 'screen.css', 'members.css'),
    'navyix-assistant': ('ui-kit.css', 'screen.css', 'assistant.css'),
    'navyix-ai-providers': ('ui-kit.css', 'screen.css', 'ai-providers.css'),
    'navyix-ai-usage': ('ui-kit.css', 'screen.css', 'ai-usage.css'),
    'navyix-organization-picker': ('ui-kit.css', 'organization-picker.css'),
}
ENSURE_CSS = r"""(sheets) => { const done = [];
  const walk = root => { for (const el of root.querySelectorAll('*')) { const names = sheets[el.localName];
    if (names && el.shadowRoot && !el.shadowRoot.querySelector('style[data-a11y-sheets]')) {
      const s = document.createElement('style'); s.setAttribute('data-a11y-sheets', ''); s.textContent = names.map(n => window.__a11ySheetText[n] || '').join(String.fromCharCode(10)); el.shadowRoot.append(s); done.push(el.localName); }
    if (el.shadowRoot) walk(el.shadowRoot); } };
  walk(document); return done; }"""


def ensure_styles(page) -> None:
    """Inject the real stylesheets into screens whose offline harness loaded none, so colours/sizes are audited, not browser defaults."""
    names = sorted({n for group in SHEETS.values() for n in group})
    page.evaluate('(text) => { window.__a11ySheetText = text; }', {n: (ROOT / 'apps/web/workbench' / n).read_text(encoding='utf-8') for n in names})
    page.evaluate(ENSURE_CSS, {k: list(v) for k, v in SHEETS.items()})


def enabled() -> bool:
    return bool(os.environ.get('NAVYIX_A11Y_OUT'))



START_TOUR = """() => { const el = [...document.querySelectorAll('*')].find(e => typeof e.startTour === 'function' && e.shadowRoot); if (!el) return 0; const run = el.startTour(); return run ? 1 : 0; }"""
HAS_TOUR = "() => [...document.querySelectorAll('*')].some(e => typeof e.startTour === 'function' && e.shadowRoot)"
TOUR_NEXT = "() => { const el = [...document.querySelectorAll('*')].find(e => typeof e.startTour === 'function' && e.shadowRoot); el?.shadowRoot.querySelector('[data-tour=\"next\"]')?.click(); }"
TOUR_CLOSE = "() => { const el = [...document.querySelectorAll('*')].find(e => typeof e.startTour === 'function' && e.shadowRoot); el?.shadowRoot.querySelector('[data-tour=\"skip\"]')?.click(); }"


def tour_shots(page, label: str, suite: str) -> None:
    """Dev helper (NAVYIX_TOUR_SHOTS=<dir>): start the page tour on the screen as it is right now and save 1440 light screenshots of a few steps."""
    out = os.environ.get('NAVYIX_TOUR_SHOTS')
    if not out:
        return
    if suite == 'tour_browser' or not page.evaluate(HAS_TOUR):
        return  # nothing to start here (e.g. a real served page); leave the page and its theme untouched
    Path(out).mkdir(parents=True, exist_ok=True)
    original = page.viewport_size
    page.set_viewport_size({'width': 1440, 'height': 1000})
    page.evaluate(SET_THEME, 'light'); page.evaluate(PREPARE, 'light'); page.evaluate(SETTLE)
    if page.evaluate(START_TOUR):
        safe = ''.join(ch if ch.isalnum() else '-' for ch in f'{suite}-{label}')[:80]
        for n in range(3):
            page.wait_for_timeout(450)
            page.screenshot(path=str(Path(out) / f'tour-{safe}-step{n + 1}.png'))
            page.evaluate(TOUR_NEXT)
        page.evaluate(TOUR_CLOSE); page.wait_for_timeout(300)
    page.evaluate(RESTORE_THEME)
    if original:
        page.set_viewport_size(original)


def scan(page, label: str, suite: str = '', widths=WIDTHS, themes=THEMES, real: bool = False) -> None:
    """real=True: a real served page. Do not patch lang/title/body colour, and scan only the default look when the page has no data-theme switch."""
    if not enabled():
        return
    tour_shots(page, label, suite)
    if not page.evaluate('typeof window.axe !== "undefined"'):
        page.add_script_tag(path=str(AXE))
    ensure_styles(page)
    original = page.viewport_size
    records = []
    for width in widths:
        page.set_viewport_size({'width': width, 'height': 900})
        for theme in themes:
            themed = page.evaluate(SET_THEME, theme)
            if real and not themed and theme != themes[0]:
                continue  # the page has no light/dark switch: one pass is the whole page
            page.evaluate(PREPARE_REAL if real else PREPARE, theme)
            page.evaluate(SETTLE)
            result = page.evaluate(RUN_AXE, TAGS)
            result['overflowX'] = page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
            shots = os.environ.get('NAVYIX_A11Y_SHOTS')
            if shots:
                Path(shots).mkdir(parents=True, exist_ok=True)
                safe = ''.join(ch if ch.isalnum() else '-' for ch in f'{suite}-{label}')[:90]
                page.screenshot(path=str(Path(shots) / f'{safe}-{width}-{theme}.png'))
            records.append({'suite': suite or Path(os.environ.get('NAVYIX_A11Y_SUITE', '')).name, 'label': label, 'width': width, 'theme': theme,
                            'engine': os.environ.get('NAVYIX_BROWSER_ENGINE', 'chromium'), **result})
            page.evaluate(RESTORE_THEME)
    if original:
        page.set_viewport_size(original)
        page.evaluate(SETTLE)
    with open(os.environ['NAVYIX_A11Y_OUT'], 'a', encoding='utf-8') as handle:
        for record in records:
            handle.write(json.dumps(record) + '\n')

_seen: set[str] = set()


def scan_once(page, label: str, suite: str = '', **kwargs) -> None:
    """Scan only the first time a label is reached (labels name a screen/state, not a step)."""
    if enabled() and label not in _seen:
        _seen.add(label)
        scan(page, label, suite, **kwargs)

# Screen states worth scanning, by suite: a check name containing the text marks the moment the state is on screen.
POINTS = {
    'team_browser': ['project role choices cannot exceed organization role', 'clearing the search restores all rows', 'uncertain result keeps change controls dis'],
    'journal_browser': ['capture requires named confirmation', 'lost acknowledgement exp', 'raw record opens in a drawer', 'clearing search restores'],
    'github_evidence_browser': ['limits remain visible', 'job detail opens in a drawer dialog', 'skipped status stays distinct', 'access denied clears observation'],
    'ci_evidence_browser': ['fake source is labelled', 'delivery opens in a drawer with provenance', 'revoke confirmation is an alert dialog', 'viewer sees an empty state'],
    'invitations_browser': ['creation is announced by a status toast', 'revoke confirmation focuses Cancel'],
    'invitation_recovery_browser': ['confirmed save with failed refresh is explicitly labeled saved'],
    'organization_workspace_browser': ['actual workspace client opens the selected organization', 'unhandled selection reports a recoverable error'],
    'organization_directory_browser': ['states selection is not a permission grant', 'empty membership state does not invent access'],
    'members_browser': ['usage is labelled as not a bill', 'removed member is shown as removed', 'cancelling the deletion request restores'],
    'ai_providers_browser': ['provider grid shows logos and monograms', 'Azure form asks for endpoint', 'connection test shows HTTP status', 'a viewer sees no keys and no setup form'],
    'ai_usage_browser': ['summary cards show calls', 'the calls table paginates', 'details drawer shows status code', 'price editor saves a per-model price', 'a viewer sees no usage'],
    'tour_browser': ['tour popover is open', "What's new dialog renders", 'offer prompt appears'],
    'assistant_browser': ['run button is disabled without an approval', 'citations link to the records that were sent', 'viewer sees no approval form'],
}


def after_check(page, suite: str, name: str) -> None:
    if enabled():
        for fragment in POINTS.get(suite, []):
            if fragment in name:
                scan_once(page, f'{suite.removesuffix("_browser")}: {fragment}', suite)
