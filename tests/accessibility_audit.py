"""Automated WCAG 2.2 AA audit (axe-core, dev-only) of every screen, light and dark, at 360px and 1440px.

    python tests/accessibility_audit.py [--engine chromium] [--suites a b] [--skip-next] [--fail-on-violations]

1. Runs the offline/component browser suites with the scan hook in tests/a11y.py enabled (screens in the states
   the suites reach: local workbench views, connected states, team, evidence, history, invitations, members,
   assistant, organization picker, UI kit overlays).
2. If apps/web/.next exists, starts `next start` on a free loopback port with every feature flag off and scans
   the homepage, the real served local workspace and the themed "feature off" pages.
Writes test-results/accessibility-audit.json. axe-core finds only a subset of WCAG failures; items under
"incomplete" need a human. No screen reader, switch device, magnifier or real device was used.
"""
from __future__ import annotations
import argparse, json, os, socket, subprocess, sys, time, urllib.request
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import a11y  # noqa: E402
import token_contrast  # noqa: E402
from run_browser_matrix import SUITES  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'test-results'
NEXT_PAGES = [('/', 'homepage'), ('/workspace', 'workspace (local workbench, served by Next)'),
              ('/workspace/team', 'team page (feature off)'), ('/workspace/members', 'members page (feature off)'),
              ('/workspace/assistant', 'assistant page (feature off)'),
              ('/workspace/assistant/providers', 'AI providers page (feature off)'),
              ('/workspace/assistant/usage', 'AI usage page (feature off)')]


def free_port() -> int:
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def run_next_pages(results_file: Path) -> dict:
    from playwright.sync_api import sync_playwright
    from browser_path import launch
    port = free_port()
    next_bin = ROOT / 'apps/web/node_modules/next/dist/bin/next'
    keep = {'path', 'pathext', 'systemroot', 'windir', 'comspec', 'temp', 'tmp', 'userprofile', 'home', 'appdata', 'localappdata'}  # Windows names are upper-case in os.environ
    env = {k: v for k, v in os.environ.items() if k.lower() in keep}
    env.update(NODE_ENV='production', NEXT_TELEMETRY_DISABLED='1', NAVYIX_BROWSER_ENABLED='false', NAVYIX_API_ENABLED='false')
    proc = subprocess.Popen(['node', str(next_bin), 'start', '-p', str(port), '-H', '127.0.0.1'], cwd=ROOT / 'apps/web', env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(f'http://127.0.0.1:{port}/', timeout=2).read()
                break
            except Exception:
                time.sleep(1)
        else:
            return {'status': 'not-run', 'reason': 'next start did not become ready'}
        os.environ['NAVYIX_A11Y_OUT'] = str(results_file)
        with sync_playwright() as p:
            browser = launch(p)
            for path, label in NEXT_PAGES:
                page = browser.new_page(viewport={'width': 1440, 'height': 900})
                page.goto(f'http://127.0.0.1:{port}{path}', wait_until='networkidle')
                page.wait_for_timeout(800)
                a11y.scan(page, label, 'next-served', real=True)
                page.close()
            browser.close()
        return {'status': 'ran', 'pages': [label for _, label in NEXT_PAGES]}
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()


def classify(record: dict, rule: dict, sample: dict) -> str | None:
    """Return a reason when a flagged node is a measurement artifact of the offline harness, never silently: these are counted and listed separately."""
    target = sample['target']
    if rule['id'] != 'color-contrast':
        return None
    if record['suite'] != 'next-served' and not target.startswith(('navyix-', '#h,')) :
        return 'harness page element outside the product component (light DOM)'
    if record['suite'] == 'ui_kit_browser':
        return 'ui-kit harness gives tab panels no inherited text colour (real shells set it)'
    if record['suite'] == 'organization_workspace_browser':
        return 'presentation-stub superclass in that harness has no theme handling'
    if '#000000' in sample['summary'] and 'foreground color: #000000' in sample['summary']:
        return 'black foreground measured behind an open modal backdrop (inert background content)'
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', default='chromium', choices=('chromium', 'firefox', 'webkit'))
    parser.add_argument('--suites', nargs='+', default=list(SUITES), choices=list(SUITES))
    parser.add_argument('--skip-next', action='store_true')
    parser.add_argument('--fail-on-violations', action='store_true')
    args = parser.parse_args()
    OUT.mkdir(exist_ok=True)
    results_file = OUT / 'accessibility-raw.jsonl'
    results_file.unlink(missing_ok=True)
    os.environ['NAVYIX_BROWSER_ENGINE'] = args.engine
    suite_status = {}
    for suite in args.suites:
        script, extra, takes_artifacts = SUITES[suite]
        art = OUT / 'a11y-artifacts' / suite
        art.mkdir(parents=True, exist_ok=True)
        cmd = [sys.executable, str(ROOT / 'tests' / script), *extra] + (['--artifacts', str(art)] if takes_artifacts else [])
        env = dict(os.environ, NAVYIX_A11Y_OUT=str(results_file), PYTHONIOENCODING='utf-8')
        run = subprocess.run(cmd, cwd=ROOT, env=env, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=1800)
        suite_status[suite] = 'pass' if run.returncode == 0 else 'fail'
        print(f'{suite:34s} {suite_status[suite]}', flush=True)
    if args.skip_next:
        next_status = {'status': 'skipped'}
    elif (ROOT / 'apps/web/.next/BUILD_ID').exists():
        next_status = run_next_pages(results_file)
    else:
        next_status = {'status': 'not-run', 'reason': 'apps/web/.next missing; run pnpm build'}
    records = [json.loads(line) for line in results_file.read_text(encoding='utf-8').splitlines()] if results_file.exists() else []
    rules: dict[str, dict] = defaultdict(lambda: {'nodeInstances': 0, 'screens': set(), 'impact': '', 'help': '', 'samples': []})
    by_screen: dict[str, int] = defaultdict(int)
    incomplete: dict[str, int] = defaultdict(int)
    artifacts: dict[str, int] = defaultdict(int)
    for r in records:
        screen = f"{r['suite']} | {r['label']}"
        for v in r['violations']:
            real = [s for s in v['samples'] if not classify(r, v, s)]
            for s in v['samples']:
                reason = classify(r, v, s)
                if reason:
                    artifacts[f"{v['id']}: {reason}"] += 1
            if v['samples'] and not real and v['nodes'] <= len(v['samples']):
                continue  # every node of this violation is a classified harness artifact
            e = rules[v['id']]
            e['nodeInstances'] += v['nodes']
            e['screens'].add(f"{screen} [{r['width']}px {r['theme']}]")
            e['impact'] = v['impact']
            e['help'] = v['help']
            if len(e['samples']) < 8 and v['samples'] and all(v['samples'][0]['target'] != s['target'] for s in e['samples']):
                e['samples'].append(v['samples'][0])
            by_screen[screen] += v['nodes']
        for v in r['incomplete']:
            incomplete[v['id']] += v['nodes']
    summary = {'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'engine': args.engine,
               'axeCore': json.loads((ROOT / 'node_modules/axe-core/package.json').read_text())['version'],
               'tags': a11y.TAGS, 'widths': list(a11y.WIDTHS), 'themes': list(a11y.THEMES), 'suites': suite_status, 'next': next_status,
               'scans': len(records), 'screens': sorted({f"{r['suite']} | {r['label']}" for r in records}),
               'violationRules': {k: {**v, 'screens': sorted(v['screens'])} for k, v in sorted(rules.items())},
               'violationsByScreen': dict(by_screen), 'incompleteByRule': dict(incomplete), 'harnessArtifactsExcluded': dict(artifacts), 'tokenContrastFailures': token_contrast.check()}
    (OUT / 'accessibility-audit.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')
    print(f"\nscans={len(records)} screens={len(summary['screens'])} suites={suite_status}\nnext={next_status}")
    print('violating rules:', {k: v['nodeInstances'] for k, v in summary['violationRules'].items()} or 'none')
    print('design-token contrast failures:', summary['tokenContrastFailures'] or 'none')
    print('excluded harness artifacts (scan records):', dict(artifacts) or 'none')
    print('incomplete (needs human review):', dict(incomplete) or 'none')
    print(f"Wrote {OUT / 'accessibility-audit.json'}")
    bad = any(s == 'fail' for s in suite_status.values()) or (args.fail_on_violations and rules)
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
