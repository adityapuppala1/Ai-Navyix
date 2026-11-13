"""Deterministic WCAG contrast check of the design-token pairs in apps/web/workbench/ui-kit.css (dark and light).

Complements axe-core, which cannot evaluate text over gradient backgrounds. Text tokens must reach 4.5:1 on every
surface token; ink tokens must reach 4.5:1 on the accent they sit on. Prints failures; exit 1 if any.
"""
from __future__ import annotations
import re, sys
from pathlib import Path

CSS = (Path(__file__).resolve().parents[1] / 'apps/web/workbench/ui-kit.css').read_text(encoding='utf-8')


def block(selector_start: str) -> dict[str, str]:
    start = CSS.index(selector_start)
    body = CSS[CSS.index('{', start) + 1:CSS.index('}', start)]
    return dict(re.findall(r'(--k-[a-z0-9-]+):(#[0-9a-fA-F]{6})\b', body))


def lum(h: str) -> float:
    h = h.lstrip('#')
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    c = [x / 12.92 if x <= .03928 else ((x + .055) / 1.055) ** 2.4 for x in c]
    return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]


def ratio(a: str, b: str) -> float:
    hi, lo = sorted([lum(a), lum(b)], reverse=True)
    return (hi + .05) / (lo + .05)


def check() -> list[str]:
    failures = []
    themes = {'dark': block(':host,.root,.kit-layer'), 'light': block(':host([data-theme=light])')}
    for name, t in themes.items():
        surfaces = [t[k] for k in ('--k-bg', '--k-bg-soft', '--k-surface', '--k-surface-2', '--k-surface-3') if k in t]
        for token in ('--k-text', '--k-muted', '--k-faint', '--k-mint', '--k-cobalt', '--k-good', '--k-bad', '--k-warn', '--k-info'):
            worst = min(ratio(t[token], s) for s in surfaces)
            if worst < 4.5:
                failures.append(f'{name}: {token} {t[token]} reaches only {worst:.2f}:1 on its worst surface')
        for ink, base in (('--k-mint-ink', '--k-mint'), ('--k-cobalt-ink', '--k-cobalt')):
            r = ratio(t[ink], t[base])
            if r < 4.5:
                failures.append(f'{name}: {ink} on {base} is {r:.2f}:1')
    return failures


if __name__ == '__main__':
    problems = check()
    print('\n'.join(problems) if problems else 'token contrast: all text/ink pairs >= 4.5:1 in dark and light')
    sys.exit(1 if problems else 0)
