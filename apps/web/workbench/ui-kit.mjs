/**
 * Navyix UI kit: dependency-free, native implementation of common component patterns
 * (behaviour and ARIA follow Radix UI / shadcn/ui / Sonner / Base UI conventions; nothing is imported).
 * Shared by the Next route and the static preview. No inline style attributes are emitted (CSP style-src 'self'),
 * dynamic geometry uses the CSSOM only. Browser-only helpers touch `document` lazily, so pure helpers run in Node.
 * Single top-level export so the offline test harnesses can concatenate this file safely.
 */
export const kit = (() => {
  /** Display label for a raw enum value: CONTRIBUTOR -> Contributor, access_revoked -> Access revoked. Never shown raw. */
  const humanize = value => { const t = String(value ?? '').replace(/[_-]+/g, ' ').trim().toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cx = (...parts) => parts.filter(Boolean).join(' ');
  const attrs = map => Object.entries(map || {}).filter(([, v]) => v !== false && v != null).map(([k, v]) => v === true ? k : `${k}="${esc(v)}"`).join(' ');
  let uid = 0;
  const nextId = prefix => `${prefix}-${++uid}`;
  const reducedMotion = () => { try { return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

  /* ---------- Icons (lucide-style 24px stroke paths, inline, no external assets) ---------- */
  const P = {
    dashboard: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
    requirements: '<path d="m3 17 2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8"/>',
    design: '<path d="m12 19 7-7 3 3-7 7-3-3z"/><path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18z"/><path d="m2 2 7.6 7.6"/><circle cx="11" cy="11" r="2"/>',
    build: '<path d="m15 12-8.5 8.5a2.12 2.12 0 0 1-3-3L12 9"/><path d="M17.64 15 22 10.64"/><path d="m20.9 11.7-1.25-1.25a3 3 0 0 1-.9-2.15v-.86L16 4.6a5.6 5.6 0 0 0-3.94-1.64H9l.92.82A6.2 6.2 0 0 1 12 8.4v1.56l2 2h2.47l2.26 1.91"/>',
    test: '<path d="M10 2v7.5a2 2 0 0 1-.2.9L4.7 20.5a1 1 0 0 0 .9 1.5h12.8a1 1 0 0 0 .9-1.5l-5.1-10.1a2 2 0 0 1-.2-.9V2"/><path d="M8.5 2h7M7 16h10"/>',
    gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
    history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5M12 7v5l4 2"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    plus: '<path d="M5 12h14M12 5v14"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    minus: '<path d="M5 12h14"/>',
    'chevron-right': '<path d="m9 18 6-6-6-6"/>',
    'chevron-left': '<path d="m15 18-6-6 6-6"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    'chevron-up': '<path d="m18 15-6-6-6 6"/>',
    menu: '<path d="M4 12h16M4 6h16M4 18h16"/>',
    panel: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    'circle-check': '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    'circle-x': '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
    external: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    calendar: '<path d="M8 2v4M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    sort: '<path d="m21 16-4 4-4-4M17 20V4M3 8l4-4 4 4M7 4v16"/>',
    sparkles: '<path d="m12 3 1.9 5.8L20 10.5l-5.1 3.7L16.8 20 12 16.6 7.2 20l1.9-5.8L4 10.5l6.1-1.7z"/>',
    shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.5 3.8 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    trash: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    command: '<path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"/>',
    keyboard: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10"/>',
    building: '<rect width="16" height="20" x="4" y="2" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/><path d="M14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8"/>',
    folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    branch: '<path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
    mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
    loader: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
    arrow: '<path d="M5 12h14M12 5l7 7-7 7"/>',
    home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .7-1.53l7-6a2 2 0 0 1 2.6 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7"/>',
    inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    filter: '<path d="M22 3H2l8 9.46V19l4 2v-8.54z"/>',
    github: '<path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.4 5.4 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65S8.93 17.38 9 18v4"/><path d="M9 18c-4.51 2-5-2-7-2"/>'
  };
  const icon = (name, size = 18, cls = '') => `<svg class="ki${cls ? ' ' + cls : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${P[name] || P.info}</svg>`;


  /* ---------- Guided tour: pure helpers (Node-testable) ---------- */
  /** Role labels for tour wording only. The tour explains; it never grants, implies or bypasses a permission. */
  const TOUR_ROLES = Object.freeze({ OWNER: 'Owner', ADMIN: 'Admin', CONTRIBUTOR: 'Contributor', REVIEWER: 'Reviewer', VIEWER: 'Viewer' });
  /** Steps for a role. A step with `roles` is shown only to those roles; `byRole[ROLE]` replaces its text. Unknown role (local preview or role not loaded) = every step. */
  const tourFilter = (steps, role) => {
    const r = role ? String(role).toUpperCase() : null;
    return (steps || []).filter(s => !s.roles || !r || s.roles.includes(r)).map(s => ({ ...s, text: (r && s.byRole?.[r]) || s.text }));
  };
  const memoryTour = new Map();
  /** Remembers, per user and page, that the tour was offered, finished or skipped. Works without storage (memory for this page view). */
  const tourStore = {
    off() { try { if (globalThis.__navyixTourOff === true) return true; return globalThis.localStorage?.getItem('navyix.tour.off') === '1'; } catch { return globalThis.__navyixTourOff === true; } },
    key: (page, user) => `navyix.tour.v1.${String(user || 'anon').toLowerCase()}.${page}`,
    get(page, user) { const k = tourStore.key(page, user); try { const v = globalThis.localStorage?.getItem(k); if (v != null) return v; } catch { /* storage unavailable */ } return memoryTour.get(k) ?? null; },
    set(page, user, value) { const k = tourStore.key(page, user); memoryTour.set(k, value); try { globalThis.localStorage?.setItem(k, value); } catch { /* storage unavailable */ } },
    clear(page, user) { const k = tourStore.key(page, user); memoryTour.delete(k); try { globalThis.localStorage?.removeItem(k); } catch { /* storage unavailable */ } },
    /** True when the first-visit prompt should appear for this page and user. */
    shouldOffer(page, user) { return !tourStore.off() && tourStore.get(page, user) == null; }
  };
  /** Last release the user opened in "What's new" (version string); drives the dot on the profile button. */
  const seenStore = {
    key: 'navyix.whatsnew.seen',
    get() { try { return globalThis.localStorage?.getItem(seenStore.key) || memoryTour.get(seenStore.key) || null; } catch { return memoryTour.get(seenStore.key) || null; } },
    set(version) { memoryTour.set(seenStore.key, version); try { globalThis.localStorage?.setItem(seenStore.key, version); } catch { /* storage unavailable */ } }
  };
  /** Whole-app tour across pages: the ordered page paths live in sessionStorage for this tab only. */
  const CHAIN_KEY = 'navyix.tour.chain';
  const tourChain = {
    read() { try { const v = JSON.parse(globalThis.sessionStorage?.getItem(CHAIN_KEY) || 'null'); return v && Array.isArray(v.list) ? v : null; } catch { return null; } },
    write(v) { try { if (v) globalThis.sessionStorage?.setItem(CHAIN_KEY, JSON.stringify(v)); else globalThis.sessionStorage?.removeItem(CHAIN_KEY); } catch { /* optional */ } },
    start(list) { tourChain.write({ list: [...list], i: 0, t: Date.now() }); },
    /** { next } when the chain is active and the path is the current page of it; otherwise null. */
    at(path) { const c = tourChain.read(); if (!c || c.list[c.i] !== path || Date.now() - (c.t || 0) > 600000) return null; return { next: c.list[c.i + 1] || null }; },
    advance() { const c = tourChain.read(); if (c) tourChain.write({ ...c, i: c.i + 1, t: Date.now() }); },
    clear() { tourChain.write(null); }
  };
  const versionParts = v => String(v || '0').split('.').map(n => parseInt(n, 10) || 0);
  /** True when `current` is newer than the stored last-seen version (a missing value counts as unseen). */
  const isNewer = (current, seen) => { if (!seen) return true; const a = versionParts(current), b = versionParts(seen); for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); } return false; };

  /* ---------- Static (string) components ---------- */
  const TONES = { good: 'circle-check', bad: 'circle-x', warn: 'alert', info: 'info', neutral: 'minus', brand: 'sparkles' };
  /** Status chip: always carries a text label and an icon, never colour alone. */
  const badge = (text, tone = 'neutral', opts = {}) => `<span class="k-badge pill ${tone}${opts.dot ? ' k-dot' : ''}" data-tone="${esc(tone)}">${opts.icon === false ? '' : icon(TONES[tone] || 'minus', 12)}<span>${esc(text)}</span></span>`;
  /** Release notes as accessible HTML: one article per version, "Changes" and "Not proven" lists. Newest first, as given. */
  const releaseNotes = (releases, { current } = {}) => (releases || []).map(r => `<article class="k-release" aria-labelledby="rel-${esc(r.version)}">
    <header class="k-release-head"><h3 id="rel-${esc(r.version)}">Version ${esc(r.version)}</h3>${r.version === current ? badge('Current', 'brand', { icon: false }) : ''}<time datetime="${esc(r.date)}">${esc(r.date)}</time></header>
    <p class="k-release-name">${esc(r.name)}</p><p class="k-release-sum">${esc(r.summary)}</p>
    <h4>What changed</h4><ul>${r.highlights.map(h => `<li>${esc(h)}</li>`).join('')}</ul>
    <h4>What is not proven</h4><ul class="k-release-limits">${r.limits.map(h => `<li>${esc(h)}</li>`).join('')}</ul></article>`).join('');

  const button = ({ label = '', variant = 'secondary', size = 'md', icon: ic, iconEnd, action, id, type = 'button', loading = false, disabled = false, title, extra = '', tip, ariaLabel, cls = '' } = {}) => {
    const iconOnly = !label;
    const a = attrs({ type, id, 'data-action': action, disabled: disabled || loading, 'aria-busy': loading ? 'true' : false, 'aria-label': ariaLabel || (iconOnly ? title : false), title: false, 'data-tip': tip || (iconOnly ? title : false) });
    return `<button class="btn k-btn k-${variant}${variant === 'primary' ? ' primary' : ''} k-${size}${iconOnly ? ' k-icon-only' : ''}${loading ? ' is-loading' : ''} ${cls}" ${a} ${extra}>${loading ? icon('loader', 16, 'k-spin') : ic ? icon(ic, 16) : ''}${label ? `<span>${label}</span>` : ''}${iconEnd ? icon(iconEnd, 16) : ''}</button>`;
  };
  const card = ({ title, description, body = '', footer = '', actions = '', tone = '', cls = '', headingLevel = 2 } = {}) => `<section class="k-card ${tone ? 'k-tone-' + tone : ''} ${cls}">${title ? `<header class="k-card-head"><div><h${headingLevel} class="k-card-title">${title}</h${headingLevel}>${description ? `<p>${description}</p>` : ''}</div>${actions}</header>` : ''}<div class="k-card-body">${body}</div>${footer ? `<footer class="k-card-foot">${footer}</footer>` : ''}</section>`;
  const alertBox = ({ title, body = '', tone = 'info', role, action = '' } = {}) => `<div class="k-alert k-tone-${tone}" role="${role || (tone === 'bad' ? 'alert' : 'status')}">${icon(TONES[tone] || 'info', 18, 'k-alert-ico')}<div class="k-alert-text">${title ? `<strong>${title}</strong>` : ''}${body ? `<p>${body}</p>` : ''}</div>${action}</div>`;
  const emptyState = ({ title, description = '', action = '', ic = 'inbox', secondary = '' } = {}) => `<div class="empty k-empty"><div class="empty-icon k-empty-ico">${icon(ic, 28)}</div><h3>${esc(title)}</h3><p>${esc(description)}</p><div class="k-empty-actions">${action}${secondary}</div></div>`;
  const progress = ({ value = 0, max = 100, label = 'Progress', tone = 'brand', showValue = true } = {}) => {
    const pct = max > 0 ? Math.max(0, Math.min(100, Math.round(value / max * 100))) : 0;
    return `<div class="k-progress k-tone-${tone}" role="progressbar" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="${max}" aria-valuenow="${value}"><svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect class="k-track" width="100" height="6" rx="3"/><rect class="k-fill" width="${pct}" height="6" rx="3"/></svg>${showValue ? `<span class="k-progress-val">${pct}%</span>` : ''}</div>`;
  };
  /** Circular readiness gauge. The text (value / label) always carries the meaning. */
  const gauge = ({ value = 0, max = 100, label = '', sub = '', tone = 'brand', size = 112 } = {}) => {
    const pct = max > 0 ? Math.max(0, Math.min(100, Math.round(value / max * 100))) : 0;
    return `<div class="k-gauge k-tone-${tone}" role="img" aria-label="${esc(label || `${value} of ${max}`)}"><svg width="${size}" height="${size}" viewBox="0 0 120 120" aria-hidden="true"><circle class="k-track" cx="60" cy="60" r="52" pathLength="100"/><circle class="k-fill" cx="60" cy="60" r="52" pathLength="100" stroke-dasharray="${pct} 100" transform="rotate(-90 60 60)"/></svg><div class="k-gauge-text"><strong data-count="${value}">${value}</strong><small>of ${max}${sub ? ' ' + esc(sub) : ''}</small></div></div>`;
  };
  const skeleton = (kind = 'text', count = 1) => Array.from({ length: count }, () => `<span class="k-skel k-skel-${kind}" aria-hidden="true"></span>`).join('');
  const avatar = (name = '?', size = 'md') => {
    const initials = String(name).trim().split(/\s+/).slice(0, 2).map(w => w[0]?.toUpperCase() || '').join('') || '?';
    const hue = [...String(name)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % 6;
    return `<span class="k-avatar k-av-${hue} k-${size}" role="img" aria-label="${esc(name)}">${esc(initials)}</span>`;
  };
  const kbd = (...keys) => keys.map(k => `<kbd class="k-kbd">${esc(k)}</kbd>`).join('');
  const breadcrumb = (items = []) => `<nav class="k-breadcrumb breadcrumbs" aria-label="Breadcrumb"><ol>${items.map((item, i) => { const last = i === items.length - 1; return `<li>${last ? `<b aria-current="page">${esc(item.label)}</b>` : item.href ? `<a href="${esc(item.href)}">${esc(item.label)}</a>` : item.action ? `<button type="button" class="k-linkbtn" data-action="${esc(item.action)}">${esc(item.label)}</button>` : `<span>${esc(item.label)}</span>`}</li>`; }).join('')}</ol></nav>`;
  /* Form controls: label wraps the control so accessible names keep matching existing tests. */
  const field = ({ label, name, value = '', type = 'text', hint = '', required = true, maxlength = 200, placeholder = '', textarea = false, rows = 4, extra = '', error = '' } = {}) => {
    const control = textarea
      ? `<textarea class="k-input" name="${esc(name)}" rows="${rows}" ${required ? 'required' : ''} maxlength="${maxlength}" ${placeholder ? `placeholder="${esc(placeholder)}"` : ''} ${extra}>${esc(value)}</textarea>`
      : `<input class="k-input" name="${esc(name)}" type="${type}" value="${esc(value)}" ${required ? 'required' : ''} maxlength="${maxlength}" ${type === 'text' ? 'autocomplete="off"' : ''} ${placeholder ? `placeholder="${esc(placeholder)}"` : ''} ${extra}>`;
    return `<label class="field k-field">${label}${control}${hint ? `<small class="k-hint">${hint}</small>` : ''}<small class="k-error" data-k-error>${esc(error)}</small></label>`;
  };
  const select = ({ label, name, options = [], value = '', id, hint = '' } = {}) => `<label class="field k-field">${label}<select class="k-input" name="${esc(name)}" ${id ? `id="${esc(id)}"` : ''}>${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>${hint ? `<small class="k-hint">${hint}</small>` : ''}</label>`;
  const checkbox = ({ label, name, value = '', checked = false } = {}) => `<label class="check k-check"><input type="checkbox" name="${esc(name)}" value="${esc(value)}" ${checked ? 'checked' : ''}><span class="k-box" aria-hidden="true">${icon('check', 12)}</span><span>${label}</span></label>`;
  const toggle = ({ label, name, checked = false, hint = '', id } = {}) => `<label class="k-switch-row"><span class="k-switch-text">${esc(label)}${hint ? `<small>${esc(hint)}</small>` : ''}</span><input class="k-switch" type="checkbox" role="switch" name="${esc(name)}" ${id ? `id="${esc(id)}"` : ''} ${checked ? 'checked' : ''}><span class="k-switch-ui" aria-hidden="true"></span></label>`;
  const dateField = ({ label, name, value = '', hint = '', min = '', max = '', id } = {}) => `<div class="field k-field k-datefield"><label>${label}<input class="k-input" ${id ? `id="${esc(id)}"` : ''} name="${esc(name)}" value="${esc(value)}" inputmode="numeric" placeholder="YYYY-MM-DD" pattern="\\d{4}-\\d{2}-\\d{2}" autocomplete="off" ${min ? `data-min="${esc(min)}"` : ''} ${max ? `data-max="${esc(max)}"` : ''}></label><button type="button" class="btn k-btn k-ghost k-sm k-icon-only" data-k-date aria-label="Choose date for ${esc(String(label).replace(/<[^>]+>/g, ''))}" data-tip="Choose date">${icon('calendar', 16)}</button>${hint ? `<small class="k-hint">${hint}</small>` : ''}<small class="k-error" data-k-error></small></div>`;
  const tabs = ({ id, items = [], active, label = 'Sections' } = {}) => `<div class="k-tabs" data-k-tabs="${esc(id)}"><div class="k-tablist" role="tablist" aria-label="${esc(label)}">${items.map(t => `<button type="button" role="tab" class="k-tab" id="${esc(id)}-tab-${esc(t.id)}" aria-controls="${esc(id)}-panel-${esc(t.id)}" aria-selected="${t.id === active}" tabindex="${t.id === active ? 0 : -1}">${t.icon ? icon(t.icon, 15) : ''}${esc(t.label)}${t.count != null ? `<span class="k-count">${esc(t.count)}</span>` : ''}</button>`).join('')}</div>${items.map(t => `<div role="tabpanel" class="k-tabpanel" id="${esc(id)}-panel-${esc(t.id)}" aria-labelledby="${esc(id)}-tab-${esc(t.id)}" tabindex="0" ${t.id === active ? '' : 'hidden'}>${t.content || ''}</div>`).join('')}</div>`;
  const accordion = ({ id, items = [], single = true } = {}) => `<div class="k-accordion" data-k-acc="${esc(id)}" data-single="${single}">${items.map((it, i) => `<div class="k-acc-item"><h3><button type="button" class="k-acc-trigger" id="${esc(id)}-h${i}" aria-expanded="${Boolean(it.open)}" aria-controls="${esc(id)}-p${i}">${it.icon ? icon(it.icon, 16) : ''}<span>${esc(it.title)}</span>${icon('chevron-down', 16, 'k-chev')}</button></h3><div class="k-acc-panel" id="${esc(id)}-p${i}" role="region" aria-labelledby="${esc(id)}-h${i}" ${it.open ? '' : 'hidden'}>${it.content || ''}</div></div>`).join('')}</div>`;

  /* ---------- Pure helpers (unit-testable in Node) ---------- */
  const pad = n => String(n).padStart(2, '0');
  const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseIso = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim()); if (!m) return null; const d = new Date(+m[1], +m[2] - 1, +m[3]); return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null; };
  /** 6 rows x 7 days beginning on Monday (or `weekStart`). */
  const monthMatrix = (year, month, weekStart = 1) => {
    const first = new Date(year, month, 1), offset = (first.getDay() - weekStart + 7) % 7;
    return Array.from({ length: 6 }, (_, r) => Array.from({ length: 7 }, (_, c) => new Date(year, month, 1 - offset + r * 7 + c)));
  };
  /** Table model: filter -> sort -> paginate. Sorting is stable and locale/numeric aware. */
  const tableModel = (rows, { query = '', searchKeys = [], sort = null, page = 1, pageSize = 10, columns = [] } = {}) => {
    const q = String(query).trim().toLowerCase();
    let list = rows.slice();
    if (q) list = list.filter(row => searchKeys.some(k => String(typeof k === 'function' ? k(row) : row[k] ?? '').toLowerCase().includes(q)));
    if (sort?.key) {
      const col = columns.find(c => c.key === sort.key), pick = col?.sortValue || (r => r[sort.key]), dir = sort.dir === 'desc' ? -1 : 1;
      list = list.map((row, i) => [row, i]).sort(([a, i], [b, j]) => (String(pick(a) ?? '').localeCompare(String(pick(b) ?? ''), undefined, { numeric: true, sensitivity: 'base' }) * dir) || i - j).map(([row]) => row);
    }
    const total = list.length, pages = Math.max(1, Math.ceil(total / pageSize)), current = Math.min(Math.max(1, page), pages), start = (current - 1) * pageSize;
    return { rows: list.slice(start, start + pageSize), total, pages, page: current, from: total ? start + 1 : 0, to: Math.min(total, start + pageSize) };
  };
  /** Token scoring for the command palette: all tokens must appear; prefix and word-start matches rank higher. */
  const scoreItem = (query, item) => {
    const tokens = String(query).toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return 1;
    const label = String(item.label).toLowerCase(), hay = `${label} ${String(item.keywords || '').toLowerCase()} ${String(item.group || '').toLowerCase()} ${String(item.hint || '').toLowerCase()}`;
    let score = 0;
    for (const t of tokens) {
      const i = hay.indexOf(t); if (i < 0) return 0;
      score += label.startsWith(t) ? 6 : label.includes(` ${t}`) ? 4 : i < label.length ? 3 : 1;
    }
    return score;
  };
  const rankItems = (query, items, limitPerGroup = 6) => {
    const groups = new Map();
    for (const item of items) { const s = scoreItem(query, item); if (s > 0) { if (!groups.has(item.group)) groups.set(item.group, []); groups.get(item.group).push([s, item]); } }
    return [...groups].map(([group, list]) => ({ group, items: list.sort((a, b) => b[0] - a[0]).slice(0, query ? limitPerGroup : 8).map(x => x[1]) }));
  };

  /* ---------- Data table (string render + state object) ---------- */
  const createTable = cfg => {
    const state = { query: '', sort: cfg.sort || null, page: 1, pageSize: cfg.pageSize || 10 };
    const sizes = cfg.pageSizes || [5, 10, 25];
    const model = () => tableModel(cfg.rows(), { ...state, searchKeys: cfg.searchKeys || [], columns: cfg.columns });
    const pager = m => `<nav class="k-pager" aria-label="${esc(cfg.label || 'Table')} pagination"><span class="k-pager-info" role="status">${m.total ? `${m.from}–${m.to} of ${m.total}` : '0 results'}</span><label class="k-pager-size">Rows <select class="k-input k-sm" data-k-size aria-label="Rows per page">${sizes.map(s => `<option value="${s}" ${s === state.pageSize ? 'selected' : ''}>${s}</option>`).join('')}</select></label><div class="k-pager-btns">${button({ variant: 'ghost', size: 'sm', ic: undefined, icon: 'chevron-left', title: 'Previous page', extra: `data-k-page="${m.page - 1}"`, disabled: m.page <= 1 })}<span>Page ${m.page} of ${m.pages}</span>${button({ variant: 'ghost', size: 'sm', icon: 'chevron-right', title: 'Next page', extra: `data-k-page="${m.page + 1}"`, disabled: m.page >= m.pages })}</div></nav>`;
    const body = m => {
      const cols = cfg.columns, sorted = state.sort;
      const head = cols.map(c => { const on = sorted?.key === c.key; return `<th scope="col" ${c.sortable ? `aria-sort="${on ? (sorted.dir === 'desc' ? 'descending' : 'ascending') : 'none'}"` : ''} class="${c.align === 'end' ? 'k-end' : ''}">${c.sortable ? `<button type="button" class="k-sortbtn" data-k-sort="${esc(c.key)}">${esc(c.label)}${icon(on ? (sorted.dir === 'desc' ? 'chevron-down' : 'chevron-up') : 'sort', 13)}</button>` : esc(c.label)}</th>`; }).join('');
      const rows = m.rows.map(r => `<tr>${cols.map(c => `<td data-label="${esc(c.label)}" class="${c.align === 'end' ? 'k-end' : ''}">${c.render ? c.render(r) : esc(r[c.key])}</td>`).join('')}</tr>`).join('');
      const none = state.query ? `<tr class="k-empty-row"><td colspan="${cols.length}">${emptyState({ title: 'No matches', description: `Nothing matches “${state.query}”. Try a different term or clear the search.`, ic: 'search', action: button({ label: 'Clear search', variant: 'secondary', extra: 'data-k-clear' }) })}</td></tr>` : `<tr class="k-empty-row"><td colspan="${cols.length}">${cfg.empty || ''}</td></tr>`;
      return `<div class="table-wrap k-table-wrap"><table class="k-table"><caption class="sr-only">${esc(cfg.label || 'Table')}${sorted ? `, sorted by ${esc(cols.find(c => c.key === sorted.key)?.label || '')} ${sorted.dir === 'desc' ? 'descending' : 'ascending'}` : ''}</caption><thead><tr>${head}</tr></thead><tbody>${m.rows.length ? rows : none}</tbody></table></div>${m.total > Math.min(...sizes) || state.query ? pager(m) : ''}`;
    };
    return {
      state,
      html() { const m = model(); return `<div class="k-datatable" data-k-table="${esc(cfg.id)}">${cfg.searchKeys?.length ? `<div class="k-toolbar"><label class="k-search">${icon('search', 16)}<span class="sr-only">Search ${esc(cfg.label || 'table')}</span><input type="search" class="k-input" data-k-search placeholder="${esc(cfg.placeholder || 'Search…')}" value="${esc(state.query)}" autocomplete="off"></label><span class="k-toolbar-count" data-k-count>${m.total} item${m.total === 1 ? '' : 's'}</span></div>` : ''}<div data-k-body>${body(m)}</div></div>`; },
      /** Returns true when state changed; call refresh(host) afterwards. */
      handle(event) {
        const t = event.target, host = t.closest?.('[data-k-table]'); if (!host || host.dataset.kTable !== cfg.id) return false;
        if (event.type === 'input' && t.matches('[data-k-search]')) { state.query = t.value; state.page = 1; return true; }
        if (event.type === 'change' && t.matches('[data-k-size]')) { state.pageSize = Number(t.value); state.page = 1; return true; }
        if (event.type === 'click') {
          const sort = t.closest('[data-k-sort]'), pg = t.closest('[data-k-page]');
          if (sort) { const key = sort.dataset.kSort; state.sort = state.sort?.key === key ? (state.sort.dir === 'asc' ? { key, dir: 'desc' } : null) : { key, dir: 'asc' }; return true; }
          if (pg && !pg.disabled) { state.page = Number(pg.dataset.kPage); return true; }
          if (t.closest('[data-k-clear]')) { state.query = ''; state.page = 1; const input = host.querySelector('[data-k-search]'); if (input) input.value = ''; return true; }
        }
        return false;
      },
      refresh(host) {
        const target = host.matches?.('[data-k-table]') ? host : host.querySelector(`[data-k-table="${cfg.id}"]`); if (!target) return;
        const m = model(), active = target.getRootNode().activeElement?.dataset?.kSort;
        target.querySelector('[data-k-body]').innerHTML = body(m);
        const count = target.querySelector('[data-k-count]'); if (count) count.textContent = `${m.total} item${m.total === 1 ? '' : 's'}`;
        if (active) target.querySelector(`[data-k-sort="${active}"]`)?.focus();
      }
    };
  };

  /* ---------- Runtime (browser only) ---------- */
  const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const focusables = el => [...el.querySelectorAll(FOCUSABLE)].filter(n => !n.hidden && n.getClientRects().length);
  const activeOf = node => node.getRootNode().activeElement || document.activeElement;
  /** Optional UI preferences. `backend` returns a Storage; callers choose localStorage (local mode) or sessionStorage (connected mode). */
  const prefs = {
    get(key, fallback, backend = () => localStorage) { try { const v = backend().getItem(`navyix.ui.${key}`); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
    set(key, value, backend = () => localStorage) { try { backend().setItem(`navyix.ui.${key}`, JSON.stringify(value)); } catch { /* storage may be unavailable; preferences are optional */ } }
  };
  const place = (panel, anchor, placement = 'bottom-start', gap = 6) => {
    const a = anchor.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    panel.style.setProperty('max-height', `${Math.max(160, vh - 24)}px`);
    const p = panel.getBoundingClientRect(); let x, y;
    if (placement.startsWith('right')) { x = a.right + gap; y = a.top; if (x + p.width > vw - 8) x = a.left - p.width - gap; }
    else if (placement.startsWith('top')) { x = a.left; y = a.top - p.height - gap; }
    else { x = placement.endsWith('end') ? a.right - p.width : a.left; y = a.bottom + gap; if (y + p.height > vh - 8 && a.top - p.height - gap > 8) y = a.top - p.height - gap; }
    x = Math.min(Math.max(8, x), Math.max(8, vw - p.width - 8)); y = Math.min(Math.max(8, y), Math.max(8, vh - p.height - 8));
    panel.style.setProperty('left', `${Math.round(x)}px`); panel.style.setProperty('top', `${Math.round(y)}px`);
  };
  const leave = (el, done) => { if (reducedMotion() || !el.isConnected) { done(); return; } el.dataset.state = 'closing'; let finished = false; const end = () => { if (!finished) { finished = true; done(); } }; el.addEventListener('animationend', end, { once: true }); setTimeout(end, 220); };

  /** Mounts overlay layers and delegated behaviours into a ShadowRoot (or any root element). */
  const install = (shadow, { getTheme = () => 'dark', getMotion = () => 'auto' } = {}) => {
    let layer = shadow.querySelector('.kit-layer');
    if (!layer) { layer = document.createElement('div'); layer.className = 'kit-layer'; shadow.append(layer); }
    const syncTheme = () => { layer.dataset.theme = getTheme(); layer.dataset.motion = getMotion(); };
    syncTheme();
    const cleanups = [];
    const listen = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); cleanups.push(() => target.removeEventListener(type, fn, opts)); };

    /* Toasts (Sonner-style): stack, auto-dismiss, action, pause on hover/focus, aria-live. */
    const toastHistory = []; let region, list;
    const ensureRegion = () => {
      if (region?.isConnected) return;
      region = document.createElement('section'); region.className = 'k-toasts'; region.setAttribute('aria-label', 'Notifications'); region.tabIndex = -1;
      list = document.createElement('div'); region.append(list); /* not a list: each toast is its own status/alert live region (aria-required-children) */ layer.append(region);
    };
    /* At most three toasts are visible; older open ones collapse behind a count (they stay in the notification history). */
    const collapse = () => { const open = [...list.children].filter(t => t.dataset.state !== 'closing'), limit = typeof matchMedia === 'function' && matchMedia('(max-width:560px)').matches ? 2 : 3, hidden = Math.max(0, open.length - limit); open.forEach((t, i) => { if (i < hidden) t.dataset.collapsed = 'true'; else delete t.dataset.collapsed; }); if (hidden) region.dataset.more = String(hidden); else delete region.dataset.more; };
    const toast = ({ title, description = '', kind = 'info', action, duration = 5000, silent = false } = {}) => {
      ensureRegion();
      const li = document.createElement('div'), id = nextId('toast');
      li.className = 'k-toast'; li.dataset.kind = kind; li.dataset.state = 'open'; li.id = id;
      li.setAttribute('role', kind === 'bad' ? 'alert' : 'status'); li.setAttribute('aria-atomic', 'true');
      li.innerHTML = `${icon(TONES[kind] || 'info', 18, 'k-toast-ico')}<div class="k-toast-text"><strong>${esc(title)}</strong>${description ? `<p>${esc(description)}</p>` : ''}</div>${action ? `<button type="button" class="btn k-btn k-secondary k-sm" data-k-toast-action>${esc(action.label)}</button>` : ''}<button type="button" class="btn k-btn k-ghost k-sm k-icon-only" data-k-toast-close aria-label="Dismiss notification">${icon('x', 14)}</button><svg class="k-toast-timer" viewBox="0 0 100 2" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="2"/></svg>`;
      let remaining = duration, started = 0, timer, closed = false;
      const close = () => { if (closed) return; closed = true; clearTimeout(timer); leave(li, () => { li.remove(); collapse(); }); };
      const start = () => { if (!duration) return; started = Date.now(); li.dataset.paused = 'false'; timer = setTimeout(close, remaining); };
      const pause = () => { if (!duration || closed) return; clearTimeout(timer); remaining -= Date.now() - started; li.dataset.paused = 'true'; };
      const timerRect = li.querySelector('.k-toast-timer rect'); if (timerRect && duration) timerRect.style.setProperty('animation-duration', `${duration}ms`);
      li.addEventListener('pointerenter', pause); li.addEventListener('pointerleave', () => { if (!li.contains(activeOf(li))) start(); });
      li.addEventListener('focusin', pause); li.addEventListener('focusout', () => { if (!li.matches(':hover')) start(); });
      li.querySelector('[data-k-toast-close]').addEventListener('click', close);
      li.querySelector('[data-k-toast-action]')?.addEventListener('click', () => { action.onClick?.(); close(); });
      li.addEventListener('keydown', event => { if (event.key === 'Escape') { close(); } });
      list.append(li);
      while (list.children.length > 8) list.firstElementChild.remove();
      collapse();
      if (!silent) { toastHistory.unshift({ id, title, description, kind, at: Date.now() }); toastHistory.length = Math.min(toastHistory.length, 30); }
      start();
      return { id, dismiss: close };
    };

    /* Dialogs: native <dialog> (focus trap/inert background/Escape), plus restore focus and backdrop dismissal. */
    const openDialog = ({ title, description = '', body = '', actions = [], size = 'md', role = 'dialog', side, dismissible = true, onClose, initialFocus, eyebrow = '', labelledBy } = {}) => new Promise(resolve => {
      const dlg = document.createElement('dialog'), titleId = nextId('dlg-title'), descId = nextId('dlg-desc');
      const returnTo = activeOf(layer);
      dlg.className = `k-dialog k-${size}${side ? ' k-drawer k-side-' + side : ''}`; dlg.setAttribute('role', role); dlg.setAttribute('aria-labelledby', labelledBy || titleId);
      if (description) dlg.setAttribute('aria-describedby', descId);
      dlg.innerHTML = `<div class="k-dialog-inner"><header class="k-dialog-head"><div>${eyebrow ? `<div class="eyebrow">${esc(eyebrow)}</div>` : ''}<h2 id="${titleId}">${esc(title)}</h2>${description ? `<p id="${descId}" class="k-dialog-desc">${esc(description)}</p>` : ''}</div>${dismissible ? button({ variant: 'ghost', size: 'sm', icon: 'x', title: 'Close', extra: 'data-k-close' }) : ''}</header><div class="k-dialog-body">${body}</div>${actions.length ? `<footer class="k-dialog-foot">${actions.map((a, i) => button({ label: esc(a.label), variant: a.variant || 'secondary', extra: `data-k-result="${i}"`, icon: a.icon })).join('')}</footer>` : ''}</div>`;
      layer.append(dlg);
      let result;
      const finish = () => { dlg.close(); };
      dlg.addEventListener('click', event => {
        const res = event.target.closest('[data-k-result]');
        if (res) { result = actions[Number(res.dataset.kResult)]?.value ?? Number(res.dataset.kResult); finish(); return; }
        if (event.target.closest('[data-k-close]')) { finish(); return; }
        if (dismissible && event.target === dlg) finish();
      });
      dlg.addEventListener('cancel', event => { if (!dismissible) event.preventDefault(); });
      dlg.addEventListener('close', () => { dlg.remove(); try { returnTo?.focus?.(); } catch { /* element gone */ } onClose?.(result); resolve(result); });
      dlg.showModal();
      const target = (initialFocus && dlg.querySelector(initialFocus)) || dlg.querySelector('[autofocus]') || focusables(dlg.querySelector('.k-dialog-body'))[0] || dlg.querySelector('[data-k-result]:last-child') || dlg.querySelector('[data-k-close]');
      target?.focus();
      /* A scrollable body with nothing focusable inside must be reachable by keyboard (WCAG 2.1.1). */
      const scroller = dlg.querySelector('.k-dialog-body');
      if (scroller && (scroller.scrollHeight > scroller.clientHeight || scroller.scrollWidth > scroller.clientWidth) && !focusables(scroller).length) { scroller.tabIndex = 0; scroller.setAttribute('role', 'region'); scroller.setAttribute('aria-labelledby', labelledBy || titleId); }
      dlg.api = { close: finish, el: dlg };
      openDialog.last = dlg;
    });
    const confirm = ({ title, description, confirmLabel = 'Confirm', cancelLabel = 'Cancel', destructive = false } = {}) => openDialog({
      title, description, role: 'alertdialog', size: 'sm', dismissible: true, initialFocus: '[data-k-result="0"]',
      actions: [{ label: cancelLabel, value: false }, { label: confirmLabel, value: true, variant: destructive ? 'danger' : 'primary', icon: destructive ? 'trash' : undefined }]
    }).then(Boolean);
    const drawer = opts => openDialog({ side: 'right', size: 'drawer', ...opts });

    /* Popover + dropdown menu (arrow keys, typeahead, submenus). */
    const popover = ({ anchor, content, label = 'Panel', placement = 'bottom-end', onClose, className = '' }) => {
      const panel = document.createElement('div'); panel.className = `k-popover ${className}`; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', label); panel.tabIndex = -1;
      if (typeof content === 'string') panel.innerHTML = content; else panel.append(content);
      panel.id = nextId('pop'); layer.append(panel); anchor?.setAttribute('aria-expanded', 'true'); anchor?.setAttribute('aria-controls', panel.id);
      place(panel, anchor, placement);
      let open = true;
      const off = [];
      const close = (restore = true) => {
        if (!open) return; open = false; off.forEach(fn => fn());
        anchor?.setAttribute('aria-expanded', 'false'); leave(panel, () => panel.remove()); onClose?.();
        if (restore) { try { anchor?.focus(); } catch { /* ignore */ } }
      };
      const onDoc = event => { const path = event.composedPath(); if (!path.includes(panel) && !path.includes(anchor)) close(false); };
      const onKey = event => { if (event.key === 'Escape') { event.stopPropagation(); close(true); } };
      document.addEventListener('pointerdown', onDoc, true); panel.addEventListener('keydown', onKey);
      const onResize = () => place(panel, anchor, placement); window.addEventListener('resize', onResize);
      off.push(() => document.removeEventListener('pointerdown', onDoc, true), () => window.removeEventListener('resize', onResize));
      panel.addEventListener('focusout', event => { if (open && event.relatedTarget && !panel.contains(event.relatedTarget) && event.relatedTarget !== anchor) close(false); });
      (focusables(panel)[0] || panel).focus();
      return { close, panel };
    };
    const menu = ({ anchor, items, label = 'Menu', placement = 'bottom-end', onClose }) => {
      const panels = []; let closed = false, typed = '', typedAt = 0;
      const build = (list, parentItem) => {
        const p = document.createElement('div'); p.className = 'k-menu'; p.setAttribute('role', 'menu'); p.setAttribute('aria-label', parentItem ? parentItem.textContent.trim() : label); p.tabIndex = -1;
        p.innerHTML = list.map((it, i) => it.separator ? '<div class="k-sep" role="separator"></div>' : it.heading ? `<div class="k-menu-heading" role="presentation">${esc(it.heading)}</div>` : `<button type="button" role="menuitem${it.checked != null ? 'checkbox' : ''}" class="k-menuitem${it.danger ? ' is-danger' : ''}" tabindex="-1" data-i="${i}" ${it.disabled ? 'disabled aria-disabled="true"' : ''} ${it.items ? 'aria-haspopup="menu" aria-expanded="false"' : ''} ${it.checked != null ? `aria-checked="${it.checked}"` : ''}>${it.icon ? icon(it.icon, 16) : '<span class="k-ico-gap"></span>'}<span class="k-menu-label">${esc(it.label)}</span>${it.shortcut ? `<span class="k-menu-short">${kbd(...String(it.shortcut).split(' '))}</span>` : ''}${it.items ? icon('chevron-right', 14) : ''}</button>`).join('');
        p.dataset.level = String(panels.length); panels.push(p); layer.append(p); p.list = list; p.parentItem = parentItem; return p;
      };
      const items$ = p => [...p.querySelectorAll('.k-menuitem:not([disabled])')];
      const closeFrom = level => { while (panels.length > level) { const p = panels.pop(); p.parentItem?.setAttribute('aria-expanded', 'false'); p.remove(); } };
      const closeAll = (restore = true) => { if (closed) return; closed = true; document.removeEventListener('pointerdown', onDoc, true); closeFrom(0); anchor?.setAttribute('aria-expanded', 'false'); onClose?.(); if (restore) anchor?.focus(); };
      const openSub = (item, p, focusFirst) => {
        const entry = p.list[Number(item.dataset.i)]; if (!entry?.items) return;
        closeFrom(Number(p.dataset.level) + 1); item.setAttribute('aria-expanded', 'true');
        const sub = build(entry.items, item); place(sub, item, 'right-start', 2);
        if (focusFirst) items$(sub)[0]?.focus();
      };
      const choose = (item, p) => {
        const entry = p.list[Number(item.dataset.i)]; if (!entry || entry.disabled) return;
        if (entry.items) { openSub(item, p, true); return; }
        closeAll(true); entry.onSelect?.();
      };
      const onDoc = event => { const path = event.composedPath(); if (!panels.some(p => path.includes(p)) && !path.includes(anchor)) closeAll(false); };
      layer.addEventListener('keydown', function handler(event) {
        if (closed) { layer.removeEventListener('keydown', handler); return; }
        const p = event.target.closest?.('.k-menu'); if (!p || !panels.includes(p)) return;
        const its = items$(p), cur = its.indexOf(event.target), lvl = Number(p.dataset.level);
        const go = i => { event.preventDefault(); its[(i + its.length) % its.length]?.focus(); };
        switch (event.key) {
          case 'ArrowDown': go(cur + 1); break;
          case 'ArrowUp': go(cur < 0 ? its.length - 1 : cur - 1); break;
          case 'Home': go(0); break;
          case 'End': go(its.length - 1); break;
          case 'ArrowRight': if (event.target.getAttribute('aria-haspopup')) { event.preventDefault(); openSub(event.target, p, true); } break;
          case 'ArrowLeft': if (lvl > 0) { event.preventDefault(); const parent = p.parentItem; closeFrom(lvl); parent?.focus(); } break;
          case 'Enter': case ' ': if (event.target.classList.contains('k-menuitem')) { event.preventDefault(); choose(event.target, p); } break;
          case 'Escape': event.preventDefault(); event.stopPropagation(); if (lvl > 0) { const parent = p.parentItem; closeFrom(lvl); parent?.focus(); } else closeAll(true); break;
          case 'Tab': closeAll(false); break;
          default:
            if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
              const now = Date.now(); typed = now - typedAt > 700 ? event.key.toLowerCase() : typed + event.key.toLowerCase(); typedAt = now;
              const hit = its.find((n, i) => i > cur && n.textContent.trim().toLowerCase().startsWith(typed)) || its.find(n => n.textContent.trim().toLowerCase().startsWith(typed));
              hit?.focus();
            }
        }
      });
      layer.addEventListener('click', function handler(event) {
        if (closed) { layer.removeEventListener('click', handler); return; }
        const item = event.target.closest?.('.k-menuitem'), p = item?.closest('.k-menu'); if (item && panels.includes(p)) choose(item, p);
      });
      layer.addEventListener('pointerover', function handler(event) {
        if (closed) { layer.removeEventListener('pointerover', handler); return; }
        const item = event.target.closest?.('.k-menuitem'), p = item?.closest('.k-menu'); if (!item || !panels.includes(p)) return;
        if (item.getAttribute('aria-haspopup') && item.getAttribute('aria-expanded') !== 'true') setTimeout(() => { if (item.matches(':hover') && !closed) openSub(item, p, false); }, 120);
        else if (!item.getAttribute('aria-haspopup')) closeFrom(Number(p.dataset.level) + 1);
      });
      const root = build(items); anchor.setAttribute('aria-expanded', 'true'); anchor.setAttribute('aria-haspopup', 'menu');
      place(root, anchor, placement); document.addEventListener('pointerdown', onDoc, true);
      (items$(root)[0] || root).focus();
      return { close: closeAll };
    };

    /* Tooltip (delegated on [data-tip]). */
    let tip, tipTimer, tipTarget;
    const hideTip = () => { clearTimeout(tipTimer); if (tip) { tipTarget?.removeAttribute('aria-describedby'); tip.remove(); tip = null; tipTarget = null; } };
    const showTip = el => {
      if (el.hasAttribute('data-tip-collapsed') && !el.closest('[data-collapsed="true"]')) return;
      hideTip(); const text = el.dataset.tip; if (!text) return;
      tip = document.createElement('div'); tip.className = 'k-tooltip'; tip.setAttribute('role', 'tooltip'); tip.id = nextId('tip'); tip.textContent = text; layer.append(tip);
      el.setAttribute('aria-describedby', tip.id); tipTarget = el; place(tip, el, el.dataset.tipPlacement || 'top-start', 8);
      const a = el.getBoundingClientRect(), t = tip.getBoundingClientRect(); tip.style.setProperty('left', `${Math.max(8, Math.round(a.left + a.width / 2 - t.width / 2))}px`);
      if (el.dataset.tipPlacement?.startsWith('right')) { tip.style.setProperty('left', `${Math.round(a.right + 8)}px`); tip.style.setProperty('top', `${Math.round(a.top + a.height / 2 - t.height / 2)}px`); }
      if (parseFloat(tip.style.top) < 4) tip.style.setProperty('top', `${Math.round(a.bottom + 8)}px`);
    };
    listen(shadow, 'pointerover', e => { const el = e.target.closest?.('[data-tip]'); if (el && el !== tipTarget && e.pointerType !== 'touch') { clearTimeout(tipTimer); tipTimer = setTimeout(() => showTip(el), 380); } });
    listen(shadow, 'pointerout', e => { if (e.target.closest?.('[data-tip]')) hideTip(); });
    listen(shadow, 'focusin', e => { const el = e.target.closest?.('[data-tip]'); if (el && e.target.matches(':focus-visible')) showTip(el); });
    listen(shadow, 'focusout', hideTip); listen(shadow, 'pointerdown', hideTip);
    listen(document, 'keydown', e => { if (e.key === 'Escape' && tip) hideTip(); }, true);

    /* In-page links (skip links, citations) cannot resolve a fragment inside a shadow root: the browser looks in the document and
       does nothing, so keyboard users never reach the main content. Resolve it in this shadow root and move focus there (WCAG 2.4.1). */
    listen(shadow, 'click', e => {
      const link = e.target.closest?.('a[href^="#"]');
      if (!link || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
      let id = link.getAttribute('href').slice(1); try { id = decodeURIComponent(id); } catch { return; }
      const dest = id && shadow.getElementById?.(id);
      if (!dest) return;
      e.preventDefault();
      if (!dest.hasAttribute('tabindex') && !dest.matches(FOCUSABLE)) dest.tabIndex = -1;
      dest.focus({ preventScroll: true }); dest.scrollIntoView?.({ block: 'start' });
    });

    /* Tabs, accordion, inline validation. */
    listen(shadow, 'click', e => {
      const tab = e.target.closest?.('[role=tab]');
      if (tab) activateTab(tab);
      const acc = e.target.closest?.('.k-acc-trigger');
      if (acc) {
        const host = acc.closest('[data-k-acc]'), open = acc.getAttribute('aria-expanded') !== 'true';
        if (open && host.dataset.single === 'true') host.querySelectorAll('.k-acc-trigger[aria-expanded=true]').forEach(o => { o.setAttribute('aria-expanded', 'false'); host.querySelector(`#${o.getAttribute('aria-controls')}`).hidden = true; });
        acc.setAttribute('aria-expanded', String(open)); host.querySelector(`#${acc.getAttribute('aria-controls')}`).hidden = !open;
      }
    });
    const activateTab = tab => {
      const list = tab.closest('[role=tablist]'), host = tab.closest('[data-k-tabs]');
      list.querySelectorAll('[role=tab]').forEach(t => { const on = t === tab; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; const panel = host.querySelector(`#${t.getAttribute('aria-controls')}`); if (panel) panel.hidden = !on; });
      tab.dispatchEvent(new CustomEvent('k-tab-change', { bubbles: true, composed: true, detail: { id: tab.id } }));
    };
    listen(shadow, 'keydown', e => {
      const tab = e.target.closest?.('[role=tab]'); if (!tab) return;
      const tabsList = [...tab.closest('[role=tablist]').querySelectorAll('[role=tab]')], i = tabsList.indexOf(tab);
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabsList.length - 1 }[e.key];
      if (next == null) return; e.preventDefault(); const target = tabsList[(next + tabsList.length) % tabsList.length]; target.focus(); activateTab(target);
    });
    listen(shadow, 'invalid', e => {
      const input = e.target, f = input.closest?.('.k-field'); if (!f) return;
      e.preventDefault(); const err = f.querySelector('[data-k-error]');
      if (err) { err.textContent = input.validationMessage; if (!err.id) err.id = nextId('err'); input.setAttribute('aria-describedby', err.id); }
      input.setAttribute('aria-invalid', 'true');
      const form = input.form; if (form && !form.dataset.kFocused) { form.dataset.kFocused = '1'; input.focus(); setTimeout(() => delete form.dataset.kFocused, 0); }
    }, true);
    listen(shadow, 'input', e => { const input = e.target; if (input.getAttribute?.('aria-invalid') === 'true' && input.validity?.valid) { input.removeAttribute('aria-invalid'); const err = input.closest('.k-field')?.querySelector('[data-k-error]'); if (err) err.textContent = ''; } });

    /* Date picker: calendar popover as an ARIA grid. */
    const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const datePicker = (input, trigger) => {
      const picked = parseIso(input.value) || new Date(), min = parseIso(input.dataset.min), max = parseIso(input.dataset.max);
      let view = new Date(picked.getFullYear(), picked.getMonth(), 1), focus = new Date(picked), pop;
      const render = () => {
        const rows = monthMatrix(view.getFullYear(), view.getMonth()), sel = parseIso(input.value), today = isoDate(new Date());
        pop.panel.innerHTML = `<div class="k-cal-head">${button({ variant: 'ghost', size: 'sm', icon: 'chevron-left', title: 'Previous month', extra: 'data-cal="-1"' })}<strong id="cal-title" aria-live="polite">${MONTHS[view.getMonth()]} ${view.getFullYear()}</strong>${button({ variant: 'ghost', size: 'sm', icon: 'chevron-right', title: 'Next month', extra: 'data-cal="1"' })}</div><table class="k-cal" role="grid" aria-labelledby="cal-title"><thead><tr>${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<th scope="col" abbr="${d}">${d.slice(0, 2)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(d => { const iso = isoDate(d), off = (min && d < min) || (max && d > max), out = d.getMonth() !== view.getMonth(); return `<td role="gridcell" aria-selected="${sel ? iso === isoDate(sel) : false}"><button type="button" class="k-day${out ? ' is-out' : ''}${iso === today ? ' is-today' : ''}" data-iso="${iso}" tabindex="${iso === isoDate(focus) ? 0 : -1}" ${off ? 'disabled' : ''} aria-label="${d.toLocaleDateString(undefined, { dateStyle: 'full' })}${iso === today ? ', today' : ''}">${d.getDate()}</button></td>`; }).join('')}</tr>`).join('')}</tbody></table><div class="k-cal-foot">${button({ variant: 'ghost', size: 'sm', label: 'Today', extra: 'data-cal-today' })}${button({ variant: 'ghost', size: 'sm', label: 'Clear', extra: 'data-cal-clear' })}</div>`;
      };
      const pick = d => { input.value = isoDate(d); input.dispatchEvent(new Event('input', { bubbles: true, composed: true })); input.dispatchEvent(new Event('change', { bubbles: true, composed: true })); pop.close(true); };
      pop = popover({ anchor: trigger, content: '', label: 'Choose date', placement: 'bottom-start', className: 'k-cal-pop' });
      render();
      const refocus = () => { render(); pop.panel.querySelector(`[data-iso="${isoDate(focus)}"]`)?.focus(); };
      pop.panel.querySelector(`[data-iso="${isoDate(focus)}"]`)?.focus();
      pop.panel.addEventListener('click', e => {
        const day = e.target.closest('[data-iso]'), nav = e.target.closest('[data-cal]');
        if (day) pick(parseIso(day.dataset.iso));
        else if (nav) { view = new Date(view.getFullYear(), view.getMonth() + Number(nav.dataset.cal), 1); focus = new Date(view); render(); pop.panel.querySelector(`[data-cal="${nav.dataset.cal}"]`)?.focus(); }
        else if (e.target.closest('[data-cal-today]')) pick(new Date());
        else if (e.target.closest('[data-cal-clear]')) { input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true, composed: true })); input.dispatchEvent(new Event('change', { bubbles: true, composed: true })); pop.close(true); }
      });
      pop.panel.addEventListener('keydown', e => {
        const day = e.target.closest('[data-iso]'); if (!day) return;
        const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
        if (delta) { e.preventDefault(); focus = new Date(focus.getFullYear(), focus.getMonth(), focus.getDate() + delta); view = new Date(focus.getFullYear(), focus.getMonth(), 1); refocus(); }
        else if (e.key === 'PageUp' || e.key === 'PageDown') { e.preventDefault(); const m = e.key === 'PageUp' ? -1 : 1; focus = new Date(focus.getFullYear(), focus.getMonth() + m, Math.min(focus.getDate(), 28)); view = new Date(focus.getFullYear(), focus.getMonth(), 1); refocus(); }
        else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); const off = (focus.getDay() + 6) % 7; focus = new Date(focus.getFullYear(), focus.getMonth(), focus.getDate() + (e.key === 'Home' ? -off : 6 - off)); view = new Date(focus.getFullYear(), focus.getMonth(), 1); refocus(); }
      });
    };
    listen(shadow, 'click', e => { const trigger = e.target.closest?.('[data-k-date]'); if (!trigger) return; const input = trigger.closest('.k-datefield').querySelector('input'); datePicker(input, trigger); });

    /* Command palette / universal search. */
    const RECENT = 'navyix.palette.recent';
    const recents = () => { try { return JSON.parse(sessionStorage.getItem(RECENT) || '[]'); } catch { return []; } };
    const remember = id => { try { sessionStorage.setItem(RECENT, JSON.stringify([id, ...recents().filter(x => x !== id)].slice(0, 5))); } catch { /* optional */ } };
    let paletteOpen = false;
    const palette = ({ getItems, placeholder = 'Search projects, requirements, tests, actions…' }) => {
      if (paletteOpen) return; paletteOpen = true;
      const items = getItems(), byId = new Map(items.map(i => [i.id, i]));
      const dlg = document.createElement('dialog'), listId = nextId('pal-list'), returnTo = activeOf(layer);
      dlg.className = 'k-dialog k-palette'; dlg.setAttribute('aria-label', 'Universal search');
      dlg.innerHTML = `<div class="k-pal-box">${icon('search', 18)}<input class="k-pal-input" type="text" role="combobox" aria-expanded="true" aria-controls="${listId}" aria-autocomplete="list" aria-label="Search" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false"><kbd class="k-kbd">Esc</kbd></div><div class="k-pal-list" id="${listId}" role="listbox" aria-label="Results"></div><div class="k-pal-foot"><span>${kbd('↑', '↓')} navigate</span><span>${kbd('Enter')} open</span><span>${kbd('Esc')} close</span></div><div class="sr-only" role="status" aria-live="polite" data-pal-count></div>`;
      layer.append(dlg);
      const input = dlg.querySelector('input'), listEl = dlg.querySelector('.k-pal-list'), count = dlg.querySelector('[data-pal-count]');
      let flat = [], active = 0;
      const draw = () => {
        const q = input.value.trim();
        let groups;
        if (!q) { const r = recents().map(id => byId.get(id)).filter(Boolean); groups = [...(r.length ? [{ group: 'Recent', items: r }] : []), ...rankItems('', items.filter(i => !i.hideIdle))]; }
        else groups = rankItems(q, items);
        flat = groups.flatMap(g => g.items); active = Math.min(active, Math.max(0, flat.length - 1));
        let n = 0;
        listEl.innerHTML = flat.length ? groups.map(g => `<div role="group" aria-label="${esc(g.group)}" class="k-pal-group"><div class="k-pal-heading" role="presentation">${esc(g.group)}</div>${g.items.map(it => { const i = n++; return `<div role="option" class="k-pal-item" id="${listId}-${i}" data-i="${i}" aria-selected="${i === active}">${icon(it.icon || 'arrow', 16)}<span class="k-pal-label">${esc(it.label)}</span>${it.hint ? `<span class="k-pal-hint">${esc(it.hint)}</span>` : ''}${it.shortcut ? `<span class="k-menu-short">${kbd(...String(it.shortcut).split(' '))}</span>` : ''}</div>`; }).join('')}</div>`).join('') : `<div class="k-pal-empty">${icon('search', 22)}<strong>No results for “${esc(q)}”</strong><span>Try a project name, requirement ID, test title or action such as “export”.</span></div>`;
        input.setAttribute('aria-activedescendant', flat.length ? `${listId}-${active}` : '');
        count.textContent = flat.length ? `${flat.length} result${flat.length === 1 ? '' : 's'}` : 'No results';
        listEl.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest' });
      };
      const setActive = i => { active = (i + flat.length) % flat.length; listEl.querySelectorAll('[role=option]').forEach(o => o.setAttribute('aria-selected', String(Number(o.dataset.i) === active))); input.setAttribute('aria-activedescendant', `${listId}-${active}`); listEl.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest' }); };
      const run = item => { if (!item) return; remember(item.id); dlg.close(); setTimeout(() => item.run(), 0); };
      input.addEventListener('input', () => { active = 0; draw(); });
      input.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown') { e.preventDefault(); if (flat.length) setActive(active + 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); if (flat.length) setActive(active - 1); }
        else if (e.key === 'Home' && !input.value) { e.preventDefault(); setActive(0); }
        else if (e.key === 'Enter') { e.preventDefault(); run(flat[active]); }
      });
      listEl.addEventListener('click', e => { const o = e.target.closest('[role=option]'); if (o) run(flat[Number(o.dataset.i)]); });
      listEl.addEventListener('pointermove', e => { const o = e.target.closest('[role=option]'); if (o && Number(o.dataset.i) !== active) setActive(Number(o.dataset.i)); });
      dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
      dlg.addEventListener('close', () => { dlg.remove(); paletteOpen = false; try { returnTo?.focus?.(); } catch { /* ignore */ } });
      draw(); dlg.showModal(); input.focus();
    };

    /* Guided tour: spotlight on a target plus a popover (bottom sheet at narrow widths). Explains only; the shield blocks clicks on the page. */
    let tourCtl = null;
    const tour = ({ steps: source = [], role = null, label = 'Page tour', pageKey, userKey, onEnd, onStep, startAt = 0, doneLabel = 'Done', returnFocus } = {}) => {
      tourCtl?.close('replaced');
      const find = s => (s.target ? shadow.querySelector(s.target) : null);
      const visible = el => Boolean(el) && !el.closest('[hidden]') && el.getClientRects().length > 0;
      const steps = tourFilter(source, role).filter(s => !s.target || visible(find(s)));
      if (!steps.length) return null;
      const returnTo = returnFocus || activeOf(layer), id = nextId('tour');
      const host = document.createElement('div'); host.className = 'k-tour'; host.dataset.state = 'open';
      host.innerHTML = `<div class="k-tour-shield" aria-hidden="true"></div><div class="k-tour-spot" aria-hidden="true" hidden></div>
        <div class="k-tour-pop" role="dialog" aria-label="${esc(label)}" aria-describedby="${id}-d" tabindex="-1">
          <div class="k-tour-head"><span class="k-tour-ico" aria-hidden="true"></span><span class="k-tour-count"></span></div>
          <div class="k-tour-bar" aria-hidden="true"><i></i></div>
          <h2 id="${id}-t" class="k-tour-title"></h2><p id="${id}-d" class="k-tour-text"></p>
          <footer class="k-tour-foot"><button type="button" class="btn k-btn k-ghost k-sm" data-tour="skip">Skip tour</button><span class="k-tour-gap"></span>
            <button type="button" class="btn k-btn k-secondary k-md" data-tour="back">Back</button><button type="button" class="btn k-btn k-primary k-md" data-tour="next">Next</button></footer>
        </div><div class="k-tour-live" role="status" aria-live="polite" aria-atomic="true"></div>`;
      layer.append(host);
      const $ = sel => host.querySelector(sel), pop = $('.k-tour-pop'), spot = $('.k-tour-spot'), shield = $('.k-tour-shield'), live = $('.k-tour-live');
      const backBtn = $('[data-tour=back]'), nextBtn = $('[data-tour=next]'), skipBtn = $('[data-tour=skip]');
      let i = Math.min(Math.max(0, startAt), steps.length - 1), closed = false;
      const sheet = () => typeof matchMedia === 'function' && matchMedia('(max-width:600px)').matches;
      const PAD = 6, GAP = 12, M = 8;
      const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
      const layout = () => {
        if (closed) return;
        const step = steps[i], el = step.target ? find(step) : null, vw = document.documentElement.clientWidth, vh = window.innerHeight, small = sheet();
        pop.dataset.sheet = String(small);
        const on = visible(el), r = on ? el.getBoundingClientRect() : null;
        spot.hidden = !on; shield.dataset.dim = String(!on);
        if (on) { spot.style.setProperty('left', `${Math.round(r.left - PAD)}px`); spot.style.setProperty('top', `${Math.round(r.top - PAD)}px`); spot.style.setProperty('width', `${Math.round(r.width + PAD * 2)}px`); spot.style.setProperty('height', `${Math.round(r.height + PAD * 2)}px`); }
        if (small) { pop.style.removeProperty('left'); pop.style.removeProperty('top'); return; }
        const pw = pop.offsetWidth, ph = pop.offsetHeight; let x, y;
        if (!on) { x = (vw - pw) / 2; y = (vh - ph) / 2; }
        else if (r.bottom + GAP + ph <= vh - M) { x = clamp(r.left, M, vw - pw - M); y = r.bottom + GAP; }
        else if (r.top - GAP - ph >= M) { x = clamp(r.left, M, vw - pw - M); y = r.top - GAP - ph; }
        else if (r.right + GAP + pw <= vw - M) { x = r.right + GAP; y = clamp(r.top, M, vh - ph - M); }
        else if (r.left - GAP - pw >= M) { x = r.left - GAP - pw; y = clamp(r.top, M, vh - ph - M); }
        else { x = vw - pw - M; y = vh - ph - M; }
        pop.style.setProperty('left', `${Math.round(x)}px`); pop.style.setProperty('top', `${Math.round(y)}px`);
      };
      const reveal = step => {
        const el = step.target ? find(step) : null; if (!visible(el)) return;
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        if (!sheet()) return;
        const vh = window.innerHeight, room = vh - pop.offsetHeight - GAP * 2, r = el.getBoundingClientRect();
        if (r.height <= room) { const want = Math.max(M, (room - r.height) / 2); window.scrollBy(0, r.top - want); } else window.scrollBy(0, r.top - M);
      };
      let raf = 0; const relayout = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(layout); };
      const show = dir => {
        let step = steps[i];
        onStep?.(step);
        /* A target that disappeared since the tour started is skipped, never shown as an empty spotlight. */
        if (step.target && !visible(find(step))) { if (dir >= 0 && i < steps.length - 1) { i++; show(dir); return; } if (dir < 0 && i > 0) { i--; show(dir); return; } }
        step = steps[i];
        const last = i === steps.length - 1, n = steps.length;
        $('.k-tour-count').textContent = `${i + 1} of ${n}`; $('.k-tour-title').textContent = step.title; $('.k-tour-text').textContent = step.text;
        $('.k-tour-ico').innerHTML = icon(step.icon || 'info', 16);
        $('.k-tour-bar i').style.setProperty('width', `${Math.round(((i + 1) / n) * 100)}%`);
        nextBtn.textContent = last ? doneLabel : 'Next'; backBtn.hidden = i === 0; skipBtn.hidden = last && n > 1;
        if (backBtn.hidden && backBtn.contains(activeOf(host))) nextBtn.focus();
        live.textContent = `Step ${i + 1} of ${n}: ${step.title}. ${step.text}`;
        pop.dataset.step = step.id || String(i);
        reveal(step); layout(); relayout();
      };
      const finish = reason => {
        if (closed) return; closed = true; tourCtl = null; cancelAnimationFrame(raf);
        document.removeEventListener('keydown', onKey, true); document.removeEventListener('focusin', onFocus, true); window.removeEventListener('resize', relayout); window.removeEventListener('scroll', relayout, true);
        if (pageKey && (reason === 'done' || reason === 'skip')) tourStore.set(pageKey, userKey, reason === 'done' ? 'done' : 'skipped');
        host.dataset.state = 'closing'; leave(host, () => host.remove());
        if (reason !== 'replaced') { try { if (returnTo?.isConnected) returnTo.focus(); } catch { /* element gone */ } }
        onEnd?.(reason);
      };
      const go = dir => { if (dir > 0 && i === steps.length - 1) { finish('done'); return; } const j = i + dir; if (j < 0 || j >= steps.length) return; i = j; show(dir); };
      function onKey(event) {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish('skip'); return; }
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') { event.preventDefault(); go(1); return; }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') { event.preventDefault(); go(-1); return; }
        if (event.key === 'Enter' && event.composedPath()[0] === pop) { event.preventDefault(); go(1); return; }
        if (event.key === 'Tab') {
          const items = focusables(pop); if (!items.length) { event.preventDefault(); return; }
          const cur = items.indexOf(activeOf(host)), first = items[0], lastEl = items[items.length - 1];
          if (event.shiftKey && cur <= 0) { event.preventDefault(); lastEl.focus(); } else if (!event.shiftKey && (cur === items.length - 1 || cur < 0)) { event.preventDefault(); first.focus(); }
        }
      }
      function onFocus(event) { const path = event.composedPath(); if (!path.includes(pop)) { event.stopPropagation(); (focusables(pop)[0] || pop).focus(); } }
      host.addEventListener('click', event => { const b = event.target.closest('[data-tour]'); if (!b) return; const a = b.dataset.tour; if (a === 'skip') finish('skip'); else go(a === 'back' ? -1 : 1); });
      document.addEventListener('keydown', onKey, true); document.addEventListener('focusin', onFocus, true); window.addEventListener('resize', relayout); window.addEventListener('scroll', relayout, true);
      show(1); pop.focus();
      tourCtl = { close: finish, el: host, pop, get index() { return i; }, get total() { return steps.length; } };
      return tourCtl;
    };
    /** First-visit prompt: small, non-blocking, never takes focus. Shown at most once per page and user (recorded when shown). */
    const tourOffer = ({ pageKey, userKey, label = 'Page tour', title = 'New here? Take a quick tour.', text = 'It explains this page in about a minute.', onStart, onDismiss } = {}) => {
      if (pageKey && !tourStore.shouldOffer(pageKey, userKey)) return null;
      if (pageKey) tourStore.set(pageKey, userKey, 'offered');
      const el = document.createElement('section'); el.className = 'k-tour-offer'; el.setAttribute('role', 'status'); el.setAttribute('aria-label', label);
      el.innerHTML = `${icon('flag', 18, 'k-tour-offer-ico')}<div class="k-tour-offer-text"><strong>${esc(title)}</strong><p>${esc(text)}</p></div>
        <div class="k-tour-offer-actions"><button type="button" class="btn k-btn k-ghost k-sm" data-offer="no">Not now</button><button type="button" class="btn k-btn k-secondary k-sm" data-offer="yes">Show me around</button></div>`;
      layer.append(el);
      const close = () => leave(el, () => el.remove());
      el.addEventListener('click', event => { const b = event.target.closest('[data-offer]'); if (!b) return; close(); if (b.dataset.offer === 'yes') onStart?.(); else { if (pageKey) tourStore.set(pageKey, userKey, 'skipped'); onDismiss?.(); } });
      el.addEventListener('keydown', event => { if (event.key === 'Escape') { close(); if (pageKey) tourStore.set(pageKey, userKey, 'skipped'); onDismiss?.(); } });
      return { close, el };
    };

    /* Count-up and reveal helpers, run after every render. */
    const enhance = root => {
      if (!reducedMotion() && layer.dataset.motion !== 'reduced') root.querySelectorAll('[data-count]').forEach(el => {
        const end = Number(el.dataset.count); if (!Number.isFinite(end) || end < 1 || end > 9999) return;
        const t0 = performance.now(), dur = 520; el.textContent = '0';
        const step = now => { const k = Math.min(1, (now - t0) / dur); el.textContent = String(Math.round(end * (1 - Math.pow(1 - k, 3)))); if (k < 1 && el.isConnected) requestAnimationFrame(step); else el.textContent = String(end); };
        requestAnimationFrame(step);
      });
    };

    return {
      layer, syncTheme, toast, toastHistory, openDialog, confirm, drawer, popover, menu, palette, tour, tourOffer, enhance, hideTip,
      destroy() { cleanups.forEach(fn => fn()); layer.remove(); }
    };
  };

  return Object.freeze({ tourChain, releaseNotes, TOUR_ROLES, tourFilter, tourStore, seenStore, isNewer, esc, humanize, cx, attrs, icon, icons: Object.keys(P), badge, button, card, alert: alertBox, emptyState, progress, gauge, skeleton, avatar, kbd, breadcrumb, field, select, checkbox, toggle, dateField, tabs, accordion, createTable, tableModel, scoreItem, rankItems, monthMatrix, isoDate, parseIso, install, prefs, reducedMotion });
})();
