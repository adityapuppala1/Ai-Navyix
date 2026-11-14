import { OrganizationDirectory } from './organization-client.mjs';
import { kit } from './ui-kit.mjs';
const escape = kit.esc;
const sheet = name => `<link rel="stylesheet" href="${new URL('./' + name, import.meta.url).href}">`;
class NavyixOrganizationPicker extends HTMLElement {
  constructor() {
    super(); this.attachShadow({ mode: 'open' }); this.busy = false; this.error = ''; this.directory = null; this.query = '';
    this.shadowRoot.addEventListener('click', event => { void this.action(event); });
    this.shadowRoot.addEventListener('input', event => { if (event.target.matches?.('[data-filter]')) { this.query = event.target.value; this.updateList(); } });
  }
  connectedCallback() { this.render(); }
  /** Keeps the search field (and its focus) while the list below it changes. */
  updateList() { const list = this.shadowRoot.querySelector('.list'); if (list) list.innerHTML = this.items(); }
  items() {
    const q = this.query.trim().toLowerCase(), rows = (this.directory?.rows || []).filter(row => !q || `${row.name} ${row.role}`.toLowerCase().includes(q));
    if (!rows.length && q) return `<p class="muted" role="status">No organization matches “${escape(this.query)}”.</p>`;
    return rows.map(row => `<button class="choose" type="button" data-id="${row.id}" ${this.busy ? 'disabled' : ''}><span aria-hidden="true">${kit.avatar(row.name, 'sm')}</span><span class="name">${escape(row.name)}</span> <span class="role">${escape(kit.humanize(row.role))}</span></button>`).join('');
  }
  disconnectedCallback() { this.directory?.dispose(); }
  configure(workspace) {
    this.directory?.dispose(); this.busy = false; this.workspace = workspace; this.directory = new OrganizationDirectory(workspace);
    void this.load();
  }
  async load(after = null) {
    if (!this.directory || this.busy) return;
    const directory = this.directory;
    this.busy = true; this.error = ''; this.render();
    try { await directory.load(after); }
    catch (e) {
      if (directory !== this.directory || !this.isConnected || e.code === 'STALE_CONTEXT') return;
      this.error = e.status === 404 ? 'Organization selection is not enabled. Contact your administrator.' : e.message;
    } finally {
      if (directory === this.directory && this.isConnected) { this.busy = false; this.render(); this.shadowRoot.querySelector('h2')?.focus({ preventScroll: true }); }
    }
  }
  async action(event) {
    const button = event.target.closest('button');
    if (!button || this.busy || !this.directory || !button.matches('[data-id], [data-action]')) return;
    if (button.dataset.action === 'reload') return this.load();
    if (button.dataset.action === 'next') return this.load(this.directory.next);
    if (button.dataset.id) {
      try {
        const orgId = this.directory.select(button.dataset.id);
        this.busy = true; this.render();
        const accepted = !this.dispatchEvent(new CustomEvent('navyix-organization-selected', {
          detail: { orgId }, bubbles: true, composed: true, cancelable: true
        }));
        // A disconnected or busy parent must not leave the picker permanently disabled.
        if (!accepted) { this.busy = false; this.error = 'The workspace could not accept this selection. Please retry.'; this.render(); }
      } catch (e) { this.busy = false; this.error = e.message; this.render(); }
    }
  }
  render() {
    const rows = this.directory?.rows || [];
    if (!this.shell) {
      this.shadowRoot.innerHTML = `${sheet('ui-kit.css')}${sheet('organization-picker.css')}<div class="root picker" data-theme="${this.dataset.theme === 'light' ? 'light' : 'dark'}"></div>`;
      this.shell = this.shadowRoot.querySelector('.picker');
    }
    this.shell.dataset.theme = this.dataset.theme === 'light' ? 'light' : 'dark';
    let state = '';
    if (this.busy && !rows.length) state = `<p role="status" class="muted">Loading your organizations…</p><div class="skeletons" aria-hidden="true">${kit.skeleton('text', 3)}</div>`;
    else if (!rows.length && !this.error) state = kit.emptyState({ ic: 'building', title: 'No active organization membership', description: 'Ask your organization administrator to add this account. Knowing an organization ID does not grant access.' });
    this.shell.innerHTML = `<section aria-label="Your organizations" aria-busy="${this.busy}">
      <h2 tabindex="-1">Choose your organization</h2><p class="lead">Only active memberships for your signed-in account appear here.</p>
      ${this.error ? kit.alert({ tone: 'bad', role: 'alert', body: escape(this.error) }) : ''}${state}
      ${this.busy && rows.length ? '<p role="status" class="muted">Opening your organization…</p>' : ''}
      ${rows.length > 6 ? `<label class="field k-field filter">Filter organizations<input class="k-input" type="search" data-filter value="${escape(this.query)}" placeholder="Type a name or role" autocomplete="off"></label>` : ''}
      <div class="list">${this.items()}</div>
      <div class="foot">${kit.button({ label: 'Refresh organizations', variant: 'secondary', size: 'sm', icon: 'refresh', action: 'reload', disabled: this.busy })}${this.directory?.next ? kit.button({ label: 'Next page →', variant: 'secondary', size: 'sm', action: 'next', disabled: this.busy }) : ''}</div>
      <p class="small">Selecting an organization does not change membership or project permissions.</p></section>`;
    if (!this.ui) this.ui = kit.install(this.shadowRoot, { getTheme: () => (this.dataset.theme === 'light' ? 'light' : 'dark') });
    if (!this.busy && rows.length && !this.tourHandled) {
      this.tourHandled = true;
      setTimeout(() => { if (this.isConnected) this.ui.tourOffer({ pageKey: 'organization-picker', userKey: 'anon', label: 'Organization picker tour', text: 'It explains how to choose an organization. You can restart the workspace tour later from the account menu.', onStart: () => this.startTour() }); }, 700);
    }
  }
  /** Explains only; choosing an organization is still the user's own click. */
  startTour() {
    return this.ui.tour({ label: 'Organization picker tour', pageKey: 'organization-picker', userKey: 'anon', steps: [
      { id: 'list', target: '.list', icon: 'building', title: 'Your organizations', text: 'Each button is an organization where your account has an active membership, with your role in it. Choosing one opens its workspace; it never changes your membership or project permissions.' },
      { id: 'filter', target: '.filter', icon: 'search', title: 'Filter a long list', text: 'With more than six organizations a filter appears. Type part of a name or a role to narrow the list.' },
      { id: 'foot', target: '.foot', icon: 'refresh', title: 'Refresh or page on', text: 'Refresh reloads the list from the server. Next page appears when you belong to more organizations than fit on one page.' }
    ] });
  }
}
if (!customElements.get('navyix-organization-picker')) customElements.define('navyix-organization-picker', NavyixOrganizationPicker);
