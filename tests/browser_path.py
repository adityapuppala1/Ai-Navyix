"""Shared browser selection for the Playwright suites (Windows, macOS and Linux).

Engine: env NAVYIX_BROWSER_ENGINE = chromium (default) | firefox | webkit. `tests/run_browser_matrix.py --engine`
sets it for each suite. Install engines with `python -m playwright install chromium firefox webkit`.

Chromium executable resolution: explicit --browser path, then env NAVYIX_CHROMIUM, then /usr/bin/chromium
(Linux CI images). A path is used only if the file exists and only for the chromium engine. Returning None
lets Playwright launch its own bundled browser, which is the right default on a developer machine.
"""
from __future__ import annotations
import os
from pathlib import Path

LINUX_CHROMIUM = '/usr/bin/chromium'
ENGINES = ('chromium', 'firefox', 'webkit')


def engine() -> str:
    value = (os.environ.get('NAVYIX_BROWSER_ENGINE') or 'chromium').strip().lower()
    if value not in ENGINES:
        raise SystemExit(f'NAVYIX_BROWSER_ENGINE must be one of {ENGINES}, got {value!r}')
    return value


def chromium_path(explicit: str | None = None) -> str | None:
    for candidate in (explicit, os.environ.get('NAVYIX_CHROMIUM')):
        if candidate and Path(candidate).exists():
            return str(candidate)
    return LINUX_CHROMIUM if Path(LINUX_CHROMIUM).exists() else None


def launch_options(explicit: str | None = None, **extra) -> dict:
    """Keyword arguments for the selected engine's launch(). Chromium-only flags/paths are never passed to other engines."""
    options = dict(headless=True, **extra)
    if engine() == 'chromium':
        options['args'] = ['--no-sandbox']
        path = chromium_path(explicit)
        if path is not None:
            options['executable_path'] = path
    return options


def launch(pw, explicit: str | None = None, **extra):
    """Launch the selected engine from a sync_playwright() handle."""
    return getattr(pw, engine()).launch(**launch_options(explicit, **extra))
