"""Builds a single classic-script bundle from canonical ES modules for the offline component suites.

Each module becomes one IIFE: its single-line `import { A, B } from '...';` statements turn into
destructuring from a shared namespace and its `export`ed names are published to it. Stylesheet URLs are
neutralised so nothing touches the network; the harness injects the real CSS afterwards.
Not a general bundler: it supports only the import/export styles used in the workbench.
"""
from __future__ import annotations
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHEET_URL = re.compile(r"new URL\('\./' \+ name, import\.meta\.url\)\.href")
IMPORT = re.compile(r"import \{([^}]*)\} from '[^']+';")
EXPORT = re.compile(r'^export (?:class|const|function|async function) (\w+)', flags=re.M)


def module_text(relative: str) -> str:
    text = (ROOT / relative).read_text(encoding='utf-8')
    wanted: list[str] = []
    kept = []
    for line in text.splitlines():
        match = IMPORT.match(line)
        if match:
            wanted += [name.strip() for name in match.group(1).split(',') if name.strip()]
        elif not line.startswith('import '):
            kept.append(line)
    text = '\n'.join(kept)
    exported = EXPORT.findall(text)
    text = re.sub(r'^export (?=class |const |function |async function )', '', text, flags=re.M)
    text = SHEET_URL.sub("'data:text/css,'", text).replace('import.meta.url', "'https://offline.test/workbench/module.mjs'")
    head = ('const {' + ', '.join(wanted) + '} = __ns;') if wanted else ''
    return '(function(){' + head + '\n' + text + '\nObject.assign(__ns, {' + ', '.join(exported) + '});})();'


def bundle(paths: list[str]) -> str:
    return 'window.__ns = window.__ns || {};\nconst __ns = window.__ns;\n' + '\n'.join(module_text(path) for path in paths)


def css(*names: str) -> str:
    return '\n'.join((ROOT / 'apps/web/workbench' / name).read_text(encoding='utf-8') for name in names)


def inject_css(page, tag: str, *names: str) -> None:
    """Append the real stylesheets to the element's shadow root (the frame mounts once, so they persist)."""
    page.evaluate("([tag, css]) => { const el = document.querySelector(tag); const s = document.createElement('style'); s.textContent = css; el.shadowRoot.append(s); }", [tag, css(*names)])
