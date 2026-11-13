# Navyix UX and visual direction
Premium, calm industrial intelligence: navy graphite surfaces, bright mint and restrained cobalt accents, soft elevated layers, Space Grotesk headings and readable DM Sans/system body. Consistent status words and visible provenance matter more than ornamental charts.
## Screens
Organization onboarding/invites, Projects, My work, Requirements, Design, Builds/Tests, Readiness, Issues, Review Inbox, AI source approval, Integrations, Members, Usage, Settings, Audit.
## Key workflow
Project and artifact selector stays visible -> readiness outcome -> mandatory blockers with owner -> filterable criterion list -> evidence drawer with exact test/build/environment -> propose action -> fresh evidence -> reassess and immutable history. Distinguish AI drafts from executed checks.
## Component system
Responsive shell, sidebar/drawer, breadcrumb, search/command, tabs, sortable accessible tables, evidence timeline, revision diffs, status chips with labels, confirmation and error dialogs, progress/cancel states, empty/skeleton/partial/offline conditions, notifications and AI suggestion diff accept/edit/reject.
## Motion/3D
Three.js/React Three Fiber for optional hero and meaningful dependency visuals; progressive WebGL enhancement with CSS/SVG fallback. Honor reduced motion, slower devices, keyboard and touch. Do not use WebGL for tables or forms. Motion reflects interaction hierarchy; never communicates readiness through animation alone.
## Quality
Mobile 320px+, touch tablet, laptop, ultrawide. Target WCAG 2.2 AA, color contrast, focus, 200% zoom, text equivalents, screen-reader and keyboard tests. Validate Chrome, Edge, Firefox, Safari, iOS Safari and Android Chrome. Set realistic performance budgets and profile on devices.

## Component system (implemented kit)
Canonical sources: `apps/web/workbench/ui-kit.mjs` (single `kit` export, no dependencies) and `ui-kit.css` (tokens and component styles). Behaviour and ARIA follow Radix UI / shadcn/ui / Sonner / Base UI patterns; nothing is installed. Output never uses inline `style` attributes (CSP `style-src 'self'`); geometry is set through the CSSOM. Icons are inline lucide-style SVG paths.

**Tokens** (CSS variables on `.root`, `.kit-layer`, `:host`; light theme via `[data-theme=light]`): `--k-bg`, `--k-surface(-2/-3)`, `--k-line`, `--k-text`, `--k-muted`, `--k-mint` (primary accent), `--k-cobalt` (secondary), `--k-good/bad/warn/info`, `--k-radius*`, `--k-shadow-1..3`, `--k-font` (DM Sans/system), `--k-display` (Space Grotesk/system), `--k-ease`.

**Components**: Button (variants, sizes, loading, icon-only), Input/Textarea/Select/Checkbox/Switch/Field (label, hint, inline error), Date field + calendar popover, Card, Badge/status chip (icon + text), Alert, Toast (stack, auto-dismiss, action, pause on hover/focus, `role=status|alert`), Dialog, AlertDialog (`confirm`), Drawer, Popover, Tooltip, Dropdown menu with submenus, Tabs, Accordion, Data table (search, sortable headers with `aria-sort`, pagination with page size, empty/no-match states, sticky header), Breadcrumb, Skeleton, Empty state, Progress, Gauge, Avatar, Command palette.

**Shell**: collapsible sidebar with grouped nav and tooltips when collapsed (mobile: off-canvas drawer with scrim), top bar with breadcrumb, search trigger, notifications popover, theme toggle and account menu, plus a Universal Search / Command Palette.

**Keyboard shortcuts**: `Ctrl/Cmd+K` or `/` search; `?` shortcut help; `g o/r/d/b/t/e/h` go to Overview/Requirements/Design/Builds/Tests/Readiness/History; `g l` toggle theme; `[` collapse sidebar; `Esc` closes any overlay. Menus: arrow keys, Home/End, type-ahead, Right/Left for submenus. Tabs: arrows/Home/End. Calendar: arrows, PageUp/PageDown, Home/End, Enter.

**Motion rules**: motion is limited to enter/exit of overlays, view transitions, staggered list reveal, skeleton shimmer, gauge/progress draw and count-up. It is never the only carrier of meaning (status always has a text word). `prefers-reduced-motion` and the in-app "Reduce motion" preference disable all non-essential animation; toasts then dismiss without exit animation.

**Verification status**: see the test files `scripts/test/ui-kit.test.mjs` (pure logic, Node) and `tests/ui_kit_browser.py` (Chromium DOM behaviour). Cross-browser, assistive-technology and formal WCAG audits have not been performed. 

**Connected sub-screens (migrated).** `screen.mjs` (`NavyixScreen` base class, one stable shadow frame: top bar with breadcrumb, section nav, theme toggle, sign-out slot; toasts, dialogs and drawers survive re-renders) and `screen.css` are shared by `team.mjs`, `evidence.mjs`, `journal.mjs` and `invitations.mjs`; `organization-picker.mjs` uses the kit directly with `organization-picker.css` and a host `data-theme` attribute. Patterns: forms use `kit.field` with native-validity inline errors; results are announced by one replaceable toast, errors stay inline (`role=alert`); access changes, capture and revocation use confirm dialogs (cancel focused first); member detail, evidence job detail and the raw saved record open in the Drawer; member and invitation lists and saved observations use the sortable, searchable, paginated table (server paging buttons remain). Cross-screen flow: the shell sidebar ("Connected tools") and command palette link to the enabled screens, the readiness criterion inspector links unmet build/test criteria to GitHub evidence, evidence links to history and back to readiness blockers, invitations link to team access. The server pages pass the enabled screens as a `sections` attribute (from the existing feature flags; no flag changes). Disabled-feature pages share one themed `FeatureOff` component. Verified in Chromium only; no screen-reader or cross-browser audit.
