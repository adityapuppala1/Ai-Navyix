"""Runs every offline/component browser suite on each Playwright engine and prints a suite x engine table.

    python tests/run_browser_matrix.py [--engines chromium firefox webkit] [--suites a b] [--timeout 600]

Engines are selected through NAVYIX_BROWSER_ENGINE (see tests/browser_path.py). A missing engine install is
reported as not-run, never as pass. Results: test-results/browser-matrix.json (git-ignored) plus per-run
artifacts under test-results/matrix/<engine>/<suite>/ and logs in the same folder. Synthetic/offline suites only:
no real identity provider, database or network. Exit code is 1 when any run failed.
"""
from __future__ import annotations
import argparse, json, os, subprocess, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENGINES = ('chromium', 'firefox', 'webkit')
# suite -> (script, extra args, accepts --artifacts)
SUITES = {
    'workflow_browser': ('workflow_browser.py', ['--offline'], True),
    'connected_workflow': ('connected_workflow.py', ['--offline'], True),
    'ui_kit_browser': ('ui_kit_browser.py', [], False),
    'team_browser': ('team_browser.py', ['--offline'], True),
    'journal_browser': ('journal_browser.py', [], True),
    'github_evidence_browser': ('github_evidence_browser.py', ['--offline'], True),
    'ci_evidence_browser': ('ci_evidence_browser.py', ['--offline'], True),
    'invitations_browser': ('invitations_browser.py', [], True),
    'invitation_recovery_browser': ('invitation_recovery_browser.py', [], True),
    'organization_workspace_browser': ('organization_workspace_browser.py', [], True),
    'organization_directory_browser': ('organization_directory_browser.py', ['--offline'], True),
    'members_browser': ('members_browser.py', [], True),
    'assistant_browser': ('assistant_browser.py', [], True),
    'ai_providers_browser': ('ai_providers_browser.py', ['--offline'], True),
    'ai_usage_browser': ('ai_usage_browser.py', ['--offline'], True),
    'tour_browser': ('tour_browser.py', [], True),
}


def installed(engine: str) -> tuple[bool, str]:
    code = ("from playwright.sync_api import sync_playwright\n"
            "with sync_playwright() as p:\n"
            f"    import os; print(os.path.exists(p.{engine}.executable_path))")
    out = subprocess.run([sys.executable, '-c', code], capture_output=True, text=True)
    return out.stdout.strip() == 'True', (out.stderr or out.stdout).strip()[-200:]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engines', nargs='+', default=list(ENGINES), choices=ENGINES)
    parser.add_argument('--suites', nargs='+', default=list(SUITES), choices=list(SUITES))
    parser.add_argument('--timeout', type=int, default=900)
    args = parser.parse_args()
    results: dict[str, dict[str, dict]] = {}
    for engine in args.engines:
        ok, detail = installed(engine)
        for suite in args.suites:
            script, extra, takes_artifacts = SUITES[suite]
            slot = results.setdefault(suite, {})
            if not ok:
                slot[engine] = dict(status='not-run', reason=f'{engine} not installed: {detail}')
                continue
            out = ROOT / 'test-results' / 'matrix' / engine / suite
            out.mkdir(parents=True, exist_ok=True)
            cmd = [sys.executable, str(ROOT / 'tests' / script), *extra] + (['--artifacts', str(out)] if takes_artifacts else [])
            env = dict(os.environ, NAVYIX_BROWSER_ENGINE=engine, PYTHONIOENCODING='utf-8')
            started = time.time()
            try:
                run = subprocess.run(cmd, cwd=ROOT, env=env, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=args.timeout)
                status, code, text = ('pass' if run.returncode == 0 else 'fail'), run.returncode, (run.stdout or '') + '\n' + (run.stderr or '')
            except subprocess.TimeoutExpired as error:
                status, code, text = 'fail', -1, f'timeout after {args.timeout}s\n{error.stdout or ""}'
            (out / 'run.log').write_text(text, encoding='utf-8')
            passes = text.count('PASS ')
            slot[engine] = dict(status=status, exitCode=code, seconds=round(time.time() - started, 1), passLines=passes, log=str(out / 'run.log'),
                                tail=text.strip().splitlines()[-3:] if status == 'fail' else [])
            print(f'{suite:34s} {engine:9s} {status}', flush=True)
    width = max(len(s) for s in results) + 2
    print('\n' + 'suite'.ljust(width) + ''.join(e.ljust(10) for e in args.engines))
    for suite, row in results.items():
        print(suite.ljust(width) + ''.join(row[e]['status'].ljust(10) for e in args.engines))
    out_file = ROOT / 'test-results' / 'browser-matrix.json'
    out_file.parent.mkdir(exist_ok=True)
    out_file.write_text(json.dumps(dict(generatedAt=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), engines=args.engines, results=results), indent=2), encoding='utf-8')
    print(f'\nWrote {out_file}')
    return 1 if any(r['status'] == 'fail' for row in results.values() for r in row.values()) else 0


if __name__ == '__main__':
    sys.exit(main())
