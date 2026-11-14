"""Deterministic WCAG contrast check of the design-token pairs in apps/web/workbench/ui-kit.css (dark and light).

Complements axe-core, which cannot evaluate text over gradient backgrounds. Text tokens must reach 4.5:1 on every
surface token; ink tokens must reach 4.5:1 on the accent they sit on. Prints failures; exit 1 if any.
"""
from __future__ import annotations
import re, sys
from pathlib import Path

CSS_PATH = Path(__file__).resolve().parents[1] / 'apps/web/workbench/ui-kit.css'
CSS = CSS_PATH.read_text(encoding='utf-8')


def block(selector_start: str) -> dict[str, str]:
    start = CSS.index(selector_start)
    body = CSS[CSS.index('{', start) + 1:CSS.index('}', start)]
    return dict(re.findall(r'(--k-[a-z0-9-]+):(#[0-9a-fA-F]{6,8})\b', body))


def over(fg: str, bg: str) -> str:
    """Composite an 8-digit hex (soft tint) over an opaque 6-digit hex."""
    fg = fg.lstrip('#')
    a = int(fg[6:8], 16) / 255 if len(fg) == 8 else 1.0
    f = [int(fg[i:i + 2], 16) for i in (0, 2, 4)]
    b = [int(bg.lstrip('#')[i:i + 2], 16) for i in (0, 2, 4)]
    return '#' + ''.join(f'{round(f[i] * a + b[i] * (1 - a)):02x}' for i in range(3))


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
    dark = block(':host,.root,.kit-layer')
    themes = {'dark': dark, 'light': {**dark, **block(':host([data-theme=light])')}}
    for name, t in themes.items():
        surfaces = [t[k] for k in ('--k-bg', '--k-bg-soft', '--k-surface', '--k-surface-2', '--k-surface-3') if k in t]
        for token in ('--k-text', '--k-muted', '--k-faint', '--k-mint', '--k-cobalt', '--k-good', '--k-bad', '--k-warn', '--k-info'):
            worst = min(ratio(t[token], s) for s in surfaces)
            if worst < 4.5:
                failures.append(f'{name}: {token} {t[token]} reaches only {worst:.2f}:1 on its worst surface')
        # Semantic text on its own soft tint (badges, alerts, selected states) over each surface it can sit on.
        for token, soft in (('--k-mint', '--k-mint-soft'), ('--k-cobalt', '--k-cobalt-soft'), ('--k-good', '--k-good-soft'),
                            ('--k-bad', '--k-bad-soft'), ('--k-warn', '--k-warn-soft'), ('--k-info', '--k-info-soft')):
            worst = min(ratio(t[token], over(t[soft], s)) for s in surfaces[:4])
            if worst < 4.5:
                failures.append(f'{name}: {token} on {soft} reaches only {worst:.2f}:1')
        # Categorical (avatar) fills carry dark ink; the orb carries its own ink on its mid tone.
        for i in range(1, 7):
            r = ratio(t['--k-avatar-ink'], t[f'--k-cat-{i}'])
            if r < 4.5:
                failures.append(f'{name}: --k-avatar-ink on --k-cat-{i} is {r:.2f}:1')
        if ratio(t['--k-orb-ink'], t['--k-orb-2']) < 4.5:
            failures.append(f'{name}: --k-orb-ink on --k-orb-2 is {ratio(t["--k-orb-ink"], t["--k-orb-2"]):.2f}:1')
        for ink, base in (('--k-mint-ink', '--k-mint'), ('--k-cobalt-ink', '--k-cobalt')):
            r = ratio(t[ink], t[base])
            if r < 4.5:
                failures.append(f'{name}: {ink} on {base} is {r:.2f}:1')
    # Public pages (globals.css) must carry the same dark tokens as the kit, so the homepage cannot drift.
    g = (CSS_PATH.parent.parent / 'app/globals.css').read_text(encoding='utf-8')
    gt = dict(re.findall(r'(--k-[a-z0-9-]+):(#[0-9a-fA-F]{6,8})', g[g.index(':root'):g.index('}', g.index(':root'))]))
    for k, v in gt.items():
        if k in themes['dark'] and themes['dark'][k].lower() != v.lower():
            failures.append(f'globals.css {k} {v} differs from ui-kit.css {themes["dark"][k]}')
    return failures


if __name__ == '__main__':
    problems = check()
    print('\n'.join(problems) if problems else 'token contrast: all text/ink pairs >= 4.5:1 in dark and light')
    sys.exit(1 if problems else 0)
