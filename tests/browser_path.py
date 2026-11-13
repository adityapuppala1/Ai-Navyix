"""Shared Chromium discovery for the Playwright suites (Windows, macOS and Linux).

Resolution order: explicit --browser path, then env NAVYIX_CHROMIUM, then /usr/bin/chromium (Linux
CI images). Each candidate is used only if the file exists. Returning None lets Playwright launch its
own bundled Chromium, which is the right default on a developer machine.
"""
from __future__ import annotations
import os
from pathlib import Path

LINUX_CHROMIUM = '/usr/bin/chromium'


def chromium_path(explicit: str | None = None) -> str | None:
    for candidate in (explicit, os.environ.get('NAVYIX_CHROMIUM')):
        if candidate and Path(candidate).exists():
            return str(candidate)
    return LINUX_CHROMIUM if Path(LINUX_CHROMIUM).exists() else None


def launch_options(explicit: str | None = None, **extra) -> dict:
    """Keyword arguments for chromium.launch(); executable_path is included only when a path was found."""
    options = dict(headless=True, args=['--no-sandbox'], **extra)
    path = chromium_path(explicit)
    if path is not None:
        options['executable_path'] = path
    return options
