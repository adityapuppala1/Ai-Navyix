import { kit } from './ui-kit.mjs';
/**
 * Shared frame for the connected sub-screens (team, evidence, history, invitations).
 * One stable shadow tree: stylesheet links + `.root` (tokens, theme) + kit overlay layer. Screens only
 * replace the content of <main>, so styles, toasts and dialogs survive re-renders. No inline styles (CSP).
 */
export const SCREEN_SECTIONS = Object.freeze([
  { key: 'workspace', label: 'Workspace', icon: 'dashboard', href: '/workspace' },
  { group: 'People', key: 'team', label: 'Team access', icon: 'users', href: '/workspace/team' },
  { group: 'Evidence', key: 'evidence', label: 'Build & test evidence', icon: 'build', href: '/workspace/evidence' },
  { group: 'Evidence', key: 'history', label: 'Saved observations', icon: 'history', href: '/workspace/evidence/history' },
  { group: 'People', key: 'invitations', label: 'Invitations', icon: 'user', href: '/workspace/invitations' },
  { group: 'People', key: 'members', label: 'Members & data', icon: 'users', href: '/workspace/members' },
  { group: 'AI', key: 'assistant', label: 'AI drafts', icon: 'sparkles', href: '/workspace/assistant' },
  { group: 'AI', key: 'aiproviders', label: 'AI providers', icon: 'shield', href: '/workspace/assistant/providers' },
  { group: 'AI', key: 'aiusage', label: 'AI usage', icon: 'gauge', href: '/workspace/assistant/usage' }
]);
const sheet = name => `<link rel="stylesheet" href="${new URL('./' + name, import.meta.url).href}">`;
/** Interface preferences live in sessionStorage, as in the connected workbench (never the local-preview store). */
const prefBackend = () => sessionStorage;

export class NavyixScreen extends HTMLElement {
  /** Subclasses define: screenKey, screenLabel, screenSheet (css file). */
  constructor() {
    super(); this.attachShadow({ mode: 'open' });
    this.theme = kit.prefs.get('theme', 'dark', prefBackend) === 'light' ? 'light' : 'dark';
    this.lastToast = null;
  }
  /** Mount the frame once. Returns the <main> element. */
  mountFrame() {
    if (this.main) return this.main;
    const crumbs = [{ label: 'Workspace', href: '/workspace' }, ...(this.screenKey === 'workspace' ? [] : [{ label: this.screenLabel }])];
    this.shadowRoot.innerHTML = `${sheet('ui-kit.css')}${sheet('screen.css')}${this.screenSheet ? sheet(this.screenSheet) : ''}<div class="root screen" data-theme="${this.theme}">
      <a class="screen-skip" href="#screen-main">Skip to content</a>
      <header class="screen-top"><a class="screen-brand" href="/workspace" aria-label="Back to Navyix workspace"><span class="brand-mark" aria-hidden="true"></span><span class="brand-word">NAVYIX</span></a>
        ${kit.breadcrumb(crumbs)}
        <div class="screen-tools"><span class="screen-actions" data-slot="actions"></span>${kit.button({ variant: 'ghost', size: 'sm', icon: this.theme === 'dark' ? 'sun' : 'moon', title: this.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme', action: 'theme' })}</div>
        <nav class="screen-nav" aria-label="Workspace sections">${this.navLinks()}</nav></header>
      <main id="screen-main" class="screen-main" tabindex="-1"></main>
      <footer class="screen-foot" data-slot="footer"></footer></div>`;
    this.root = this.shadowRoot.querySelector('.root');
    this.main = this.shadowRoot.querySelector('main');
    this.ui = kit.install(this.shadowRoot, { getTheme: () => this.theme, getMotion: () => kit.prefs.get('motion', 'auto', prefBackend) });
    this.kitEvents = event => this.onKitEvent(event);
    this.shadowRoot.addEventListener('click', event => {
      const navToggle = event.target.closest?.('[data-action="toggle-nav"]');
      if (navToggle) { const nav = navToggle.closest('.screen-nav'), open = nav.dataset.open !== 'true'; nav.dataset.open = String(open); navToggle.setAttribute('aria-expanded', String(open)); return; }
      const theme = event.target.closest?.('[data-action="theme"]'); if (!theme) return;
      this.theme = this.theme === 'dark' ? 'light' : 'dark'; kit.prefs.set('theme', this.theme, prefBackend);
      this.root.dataset.theme = this.theme; this.ui.syncTheme();
      const next = this.theme === 'dark' ? 'light' : 'dark';
      theme.setAttribute('aria-label', `Switch to ${next} theme`); theme.dataset.tip = `Switch to ${next} theme`;
      theme.innerHTML = kit.icon(this.theme === 'dark' ? 'sun' : 'moon', 16);
    });
    this.shadowRoot.addEventListener('keydown', event => {
      const nav = this.shadowRoot.querySelector('.screen-nav');
      if (event.key === 'Escape' && nav?.dataset.open === 'true' && nav.contains(event.target)) { nav.dataset.open = 'false'; const t = nav.querySelector('.screen-nav-toggle'); t.setAttribute('aria-expanded', 'false'); t.focus(); }
    });
    for (const type of ['click', 'input', 'change']) this.shadowRoot.addEventListener(type, this.kitEvents);
    return this.main;
  }
  /** Sections enabled by the server page (attribute `sections`); all when absent. */
  enabled(key) {
    if (key === 'workspace') return true;
    const list = this.getAttribute('sections');
    return list == null ? true : list.split(',').map(s => s.trim()).includes(key);
  }
  /** Grouped section navigation. Real links (navigation, not actions); a disclosure button collapses it at narrow widths. */
  navLinks() {
    const list = SCREEN_SECTIONS.filter(s => this.enabled(s.key)), link = s => `<a href="${s.href}" ${s.key === this.screenKey ? 'aria-current="page"' : ''}>${kit.icon(s.icon, 15)}<span>${s.label}</span></a>`;
    const current = list.find(s => s.key === this.screenKey), groups = [];
    for (const s of list) { if (!s.group) continue; let g = groups.find(x => x.name === s.group); if (!g) groups.push(g = { name: s.group, items: [] }); g.items.push(s); }
    const top = list.filter(s => !s.group).map(link).join('');
    const grouped = groups.map((g, i) => `<div class="screen-nav-group" role="group" aria-labelledby="nav-g${i}" ${g.items.some(s => s.key === this.screenKey) ? 'data-current="true"' : ''}><span class="screen-nav-label" id="nav-g${i}">${g.name}</span>${g.items.map(link).join('')}</div>`).join('');
    return `<button type="button" class="btn k-btn k-outline k-md screen-nav-toggle" data-action="toggle-nav" aria-expanded="false" aria-controls="screen-nav-panel">${kit.icon('menu', 16)}<span>Sections${current ? ` · ${current.label}` : ''}</span>${kit.icon('chevron-down', 16)}</button><div class="screen-nav-panel" id="screen-nav-panel">${top}${grouped}</div>`;
  }
  /** Header and footer slots (e.g. Sign out). */
  slot(name, html) { const el = this.shadowRoot.querySelector(`[data-slot="${name}"]`); if (el) el.innerHTML = html; }
  /** Replace page content; keeps the overlay layer and scroll position. */
  paint(html) { this.mountFrame(); this.main.innerHTML = html; this.ui.enhance(this.main); }
  /** Result toast. Replaces the previous toast so equal messages never stack. Errors stay inline (role=alert). */
  notify(title, description = '', kind = 'good') {
    this.lastToast?.dismiss?.(); this.lastToast = this.ui.toast({ title, description, kind, duration: 6000 });
  }
  /** Table events are delegated by each screen that owns tables. */
  onKitEvent() {}
  link(key, label, icon = 'chevron-right') {
    const s = SCREEN_SECTIONS.find(x => x.key === key);
    return s && this.enabled(key) ? `<a class="btn k-btn k-secondary k-md" href="${s.href}">${label}${kit.icon(icon, 16)}</a>` : '';
  }
  /** "Next step" guidance card. `links` are already-built anchors/buttons. */
  nextStep(title, text, links = '') {
    return `<aside class="next-step" aria-label="Next step"><span class="next-ico">${kit.icon('sparkles', 18)}</span><div><strong>${title}</strong><p>${text}</p></div><div class="next-links">${links}</div></aside>`;
  }
  /** Common heading block. */
  hero(eyebrow, title, text, accent = '', actions = '') {
    return `<section class="screen-hero"><div><div class="eyebrow">${kit.esc(eyebrow)}</div><h1>${title}${accent ? `<br><em>${accent}</em>` : ''}</h1><p>${text}</p></div>${actions ? `<div class="screen-hero-actions">${actions}</div>` : ''}</section>`;
  }
  /** Skeleton placeholder used while a session or directory is loading. */
  loading(text = 'Checking your session…') {
    return `<section class="screen-card" aria-busy="true"><p role="status" class="muted">${kit.esc(text)}</p>${kit.skeleton('text', 3)}</section>`;
  }
  signedOutCard(title, text, button = 'Sign in securely', attrs = '') {
    return `<section class="screen-card screen-empty">${kit.emptyState({ ic: 'shield', title, description: text, action: `<form action="/api/browser/login" method="post" ${attrs}>${kit.button({ label: button, variant: 'primary', type: 'submit', iconEnd: 'chevron-right' })}</form>` })}</section>`;
  }
}
