import { kit } from './ui-kit.mjs';
import { APP_VERSION, RELEASES } from './releases.mjs';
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
        <div class="screen-tools"><span class="screen-actions" data-slot="actions"></span>${kit.button({ variant: 'ghost', size: 'sm', icon: this.theme === 'dark' ? 'sun' : 'moon', title: this.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme', action: 'theme' })}<span class="screen-profile-wrap" data-slot="profile"></span></div>
        <nav class="screen-nav" aria-label="Workspace sections">${this.navLinks()}</nav></header>
      <main id="screen-main" class="screen-main" tabindex="-1"></main>
      <footer class="screen-foot" data-slot="footer"></footer></div>`;
    this.root = this.shadowRoot.querySelector('.root');
    this.main = this.shadowRoot.querySelector('main');
    this.renderProfile();
    this.ui = kit.install(this.shadowRoot, { getTheme: () => this.theme, getMotion: () => kit.prefs.get('motion', 'auto', prefBackend) });
    this.kitEvents = event => this.onKitEvent(event);
    this.shadowRoot.addEventListener('click', event => {
      const navToggle = event.target.closest?.('[data-action="toggle-nav"]');
      if (navToggle) { const nav = navToggle.closest('.screen-nav'), open = nav.dataset.open !== 'true'; nav.dataset.open = String(open); navToggle.setAttribute('aria-expanded', String(open)); return; }
      const prof = event.target.closest?.('[data-action="profile"]'); if (prof) { this.openProfile(prof); return; }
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
  /* ---------- Onboarding tour, profile menu, What's new ---------- */
  /** Page-specific tour steps (override in each screen). Targets are selectors inside this screen's shadow root; absent targets are skipped. */
  tourSteps() { return []; }
  /** Signed-in identity when the screen knows it ({ email, role }); never guessed. */
  get identity() { return this.tourRole ? { email: null, role: this.tourRole } : null; }
  /** Role for tour wording only. Unknown role = full tour. Never used for access decisions. */
  get tourRole() {
    const c = this.client, known = r => (r && kit.TOUR_ROLES[String(r).toUpperCase()] ? String(r).toUpperCase() : null);
    return known(c?.actorRole === 'OWNER' || c?.actorRole === 'ADMIN' ? c.actorRole : c?.projectRole) || known(c?.actorRole) || null;
  }
  get tourUser() { return this.identity?.email || 'anon'; }
  allTourSteps() {
    const nav = this.shadowRoot.querySelector('.screen-nav');
    return [
      { id: 'page', target: '.screen-hero', icon: 'flag', title: `${this.screenLabel}: what this page is`, text: this.screenIntro || 'This is the page you are on.' },
      ...this.tourSteps(),
      ...(nav ? [{ id: 'sections', target: '.screen-nav', icon: 'menu', title: 'Move between sections', text: 'Workspace is the engineering view. People, Evidence and AI group the other pages. The current page is highlighted; on a narrow screen this is the Sections button. Only sections your organization turned on are listed.' }] : []),
      { id: 'profile', target: '.screen-profile', icon: 'user', title: 'Your profile menu', text: 'Restart this tour, take the tour of the whole app, read What’s new, check the app version, or sign out. The tour only explains; what you can change is decided by your role on the server.' }
    ];
  }
  startTour({ doneLabel, onEnd, returnFocus } = {}) {
    this.mountFrame();
    return this.ui.tour({ steps: this.allTourSteps(), role: this.tourRole, label: `${this.screenLabel} tour`, pageKey: this.screenKey, userKey: this.tourUser, doneLabel, onEnd, returnFocus });
  }
  /** After the first ready paint: continue a whole-app tour, or offer the page tour once (a small prompt, never a modal). */
  maybeOfferTour() {
    if (this.tourHandled || !this.main) return;
    if (!this.main.querySelector('.screen-hero') || this.main.querySelector('[aria-busy="true"]')) return;
    /* Wait until the page has real content to explain (not just the header, a sign-in card or a forbidden state). */
    if (this.allTourSteps().filter(step => !step.target || this.shadowRoot.querySelector(step.target)).length < 4) return;
    this.tourHandled = true;
    const step = kit.tourChain.at(location.pathname);
    setTimeout(() => {
      if (!this.isConnected) return;
      if (step) {
        const run = this.startTour({ doneLabel: step.next ? 'Next page' : 'Finish tour', onEnd: reason => { if (reason === 'done' && step.next) { kit.tourChain.advance(); location.assign(step.next); } else if (reason !== 'replaced') kit.tourChain.clear(); } });
        if (!run && step.next) { kit.tourChain.advance(); location.assign(step.next); }
        return;
      }
      this.ui.tourOffer({ pageKey: this.screenKey, userKey: this.tourUser, label: `${this.screenLabel} tour`, text: 'A one-minute walk through what this page is and how to use it. You can restart it from your profile menu.', onStart: () => this.startTour() });
    }, 700);
  }
  /** "Tour of the whole app": the enabled pages in order, one after another. */
  startAppTour() {
    const hrefs = SCREEN_SECTIONS.filter(s => this.enabled(s.key)).map(s => s.href);
    kit.tourChain.start(hrefs);
    location.assign(hrefs[0]);
  }
  renderProfile() {
    const slot = this.shadowRoot.querySelector('[data-slot="profile"]'); if (!slot) return;
    const id = this.identity, unread = kit.isNewer(APP_VERSION, kit.seenStore.get());
    const initials = (id?.email ? id.email.split('@')[0].split(/[._-]/).map(p => p[0]).join('') : kit.TOUR_ROLES[id?.role]?.[0] || 'N').slice(0, 2).toUpperCase();
    const label = `Account menu${unread ? ', new release notes' : ''}`, existing = slot.querySelector('.screen-profile');
    if (existing) { /* update in place so focus and the menu anchor survive */
      existing.setAttribute('aria-label', label); existing.querySelector('.screen-avatar').dataset.initials = initials;
      const dot = existing.querySelector('.screen-dot'); if (unread && !dot) existing.insertAdjacentHTML('beforeend', '<span class="screen-dot" aria-hidden="true"></span>'); else if (!unread) dot?.remove();
      return;
    }
    slot.innerHTML = `<button type="button" class="btn k-btn k-ghost k-sm screen-profile" data-action="profile" aria-haspopup="menu" aria-expanded="false" aria-label="Account menu${unread ? ', new release notes' : ''}"><span class="screen-avatar" aria-hidden="true" data-initials="${kit.esc(initials)}"></span>${unread ? '<span class="screen-dot" aria-hidden="true"></span>' : ''}</button>`;
  }
  openProfile(anchor) {
    const id = this.identity, role = kit.TOUR_ROLES[id?.role];
    const items = [{ heading: this.signOutState ? (id?.email ? `Signed in as ${id.email}` : 'Signed in') : 'Navyix workspace' }, ...(role ? [{ heading: `Your role: ${role}` }] : []),
      { separator: true }, { label: 'Restart tour', icon: 'flag', onSelect: () => this.startTour() }, { label: 'Tour of the whole app', icon: 'sparkles', onSelect: () => this.startAppTour() },
      { label: 'What’s new', icon: 'bell', onSelect: () => this.showWhatsNew() }, { separator: true }, { heading: `Navyix version ${APP_VERSION} (pre-1.0)` },
      ...(this.signOutState ? [{ separator: true }, { label: 'Sign out', icon: 'logout', disabled: this.signOutState.disabled, onSelect: () => this.signOut() }] : [])];
    this.ui.menu({ anchor, items, label: 'Account menu' });
  }
  signOut() {
    const proxy = document.createElement('button'); proxy.type = 'button'; proxy.hidden = true; proxy.dataset.action = 'logout';
    this.root.append(proxy); proxy.click(); proxy.remove();
  }
  showWhatsNew() {
    kit.seenStore.set(APP_VERSION); this.renderProfile();
    return this.ui.drawer({ title: 'What’s new', eyebrow: 'Release notes', description: `You are on version ${APP_VERSION}. This is a pre-1.0 release: nothing here is production accepted.`, body: kit.releaseNotes(RELEASES, { current: APP_VERSION }), actions: [{ label: 'Done', variant: 'primary' }] });
  }

  /** Header and footer slots (e.g. Sign out). */
  slot(name, html) {
    const el = this.shadowRoot.querySelector(`[data-slot="${name}"]`); if (!el) return;
    if (name === 'actions') {
      /* Sign out lives in the profile menu; the screen still owns the action, so the menu forwards to a proxy button. */
      const re = /<button\b[^>]*data-action="logout"[^>]*>[\s\S]*?<\/button>/, found = String(html).match(re);
      this.signOutState = found ? { disabled: /\sdisabled(\s|=|>)/.test(found[0].split('>')[0]) } : null;
      html = String(html).replace(re, '');
    }
    el.innerHTML = html;
    if (name === 'actions') this.renderProfile();
  }
  /** Replace page content; keeps the overlay layer and scroll position. */
  paint(html) { this.mountFrame(); this.main.innerHTML = html; this.ui.enhance(this.main); this.maybeOfferTour(); }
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
    return `<section class="screen-hero"><div><div class="eyebrow">${kit.esc(eyebrow)}</div><h1>${title}</h1><p>${text}${accent ? ` ${accent}` : ''}</p></div>${actions ? `<div class="screen-hero-actions">${actions}</div>` : ''}</section>`;
  }
  /** Skeleton placeholder used while a session or directory is loading. */
  loading(text = 'Checking your session…') {
    return `<section class="screen-card" aria-busy="true"><p role="status" class="muted">${kit.esc(text)}</p>${kit.skeleton('text', 3)}</section>`;
  }
  signedOutCard(title, text, button = 'Sign in securely', attrs = '') {
    return `<section class="screen-card screen-empty">${kit.emptyState({ ic: 'shield', title, description: text, action: `<form action="/api/browser/login" method="post" ${attrs}>${kit.button({ label: button, variant: 'primary', type: 'submit', iconEnd: 'chevron-right' })}</form>` })}</section>`;
  }
}
