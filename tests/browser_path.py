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


# The first-visit tour prompt is a real product feature, so suites that are not about it switch it off the same way a
# user can: the storage flag `navyix.tour.off`. tests/tour_browser.py sets NAVYIX_TOUR_OFFER=1 to keep it on.
TOUR_OFF = "try { localStorage.setItem('navyix.tour.off', '1'); } catch (e) {} window.__navyixTourOff = true;"


def _tour_off(browser):
    if os.environ.get('NAVYIX_TOUR_OFFER') == '1':
        return browser
    new_context, new_page = browser.new_context, browser.new_page

    def context(*args, **kwargs):
        ctx = new_context(*args, **kwargs)
        ctx.add_init_script(TOUR_OFF)
        return ctx

    def page(*args, **kwargs):
        ctx = context(**{k: v for k, v in kwargs.items()})
        return ctx.new_page()
    browser.new_context, browser.new_page = context, page
    return browser


def launch(pw, explicit: str | None = None, **extra):
    """Launch the selected engine from a sync_playwright() handle (tour prompt off unless NAVYIX_TOUR_OFFER=1)."""
    return _tour_off(getattr(pw, engine()).launch(**launch_options(explicit, **extra)))
