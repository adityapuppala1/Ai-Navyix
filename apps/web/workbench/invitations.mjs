import { BrowserWorkspace } from './client.mjs';
import { InvitationClient } from './invitation-client.mjs';
import { kit } from './ui-kit.mjs';
import { NavyixScreen } from './screen.mjs';
const esc = kit.esc;
/** Label and select kept as siblings so the accessible name never includes the option texts. */
const pick = ({ label, id, name, options, value, disabled = false }) => `<div class="field k-field"><label for="${id}">${label}</label><select class="k-input" id="${id}" name="${name}" ${disabled ? 'disabled' : ''}>${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
const fmt = value => new Date(value).toLocaleString();
class NavyixInvitations extends NavyixScreen {
  constructor() {
    super(); this.screenKey = 'invitations'; this.screenLabel = 'Invitations'; this.screenSheet = 'invitations.css'; this.screenIntro = 'Invitations bring people into an organization. An administrator creates an invitation for one email address and a role; the invited person accepts it with the code they are given.'; this.dialogOpen = false; this.orgs = []; this.phase = 'loading'; this.error = ''; this.notice = ''; this.busy = false; this.draft = { email: '', role: 'VIEWER', hours: 24 };
    this.initialization = 0; this.navigationGuard = false;
    this.beforeLeave = event => { if (this.client.pending) { event.preventDefault(); event.returnValue = ''; } };
    this.api = new BrowserWorkspace({ onSessionLost: () => this.signedOut() }); this.client = new InvitationClient(this.api);
    this.table = kit.createTable({
      id: 'invitations', label: 'Invitation history', placeholder: 'Search by email, role or status…', pageSize: 5, pageSizes: [5, 10, 25],
      rows: () => this.client.rows, searchKeys: ['email', 'role', 'status'],
      get empty() { return kit.emptyState({ ic: 'user', title: 'No invitation records yet', description: 'Select an organization to view its history, or create the first invitation.' }); },
      columns: [
        { key: 'email', label: 'Recipient', sortable: true, render: row => `<strong class="wrap">${esc(row.email)}</strong>` },
        { key: 'role', label: 'Role', sortable: true, render: row => esc(kit.humanize(row.role)) },
        { key: 'expiresAt', label: 'Expires', sortable: true, render: row => esc(fmt(row.expiresAt)) },
        { key: 'status', label: 'Status', sortable: true, render: row => kit.badge(kit.humanize(row.status), { pending: 'warn', accepted: 'good', revoked: 'bad' }[row.status] || 'neutral') },
        { key: 'actions', label: 'Action', render: row => row.status === 'pending' ? kit.button({ label: 'Revoke', variant: 'danger', size: 'sm', action: 'revoke', extra: `data-id="${esc(row.id)}"`, disabled: this.busy || Boolean(this.client.pending) }) : '<span class="muted">—</span>' }
      ]
    });
    this.shadowRoot.addEventListener('click', e => { void this.click(e); });
    this.shadowRoot.addEventListener('submit', e => { void this.submit(e); });
    this.shadowRoot.addEventListener('change', e => { if (e.target.id === 'org') { this.created = null; this.notice = ''; this.draft = { email: '', role: 'VIEWER', hours: 24 }; void this.task(() => this.client.list(e.target.value)); } });
  }
  connectedCallback() {
    if (this.started) return; this.started = true; this.render(); void this.initialize();
    if (typeof BroadcastChannel !== 'undefined') { this.channel = new BroadcastChannel('navyix-browser-session'); this.channel.onmessage = e => { if (e.data === 'signed-out') this.signedOut(); }; }
    this.pagehide = () => this.signedOut(); window.addEventListener('pagehide', this.pagehide);
    this.pageshow = event => {
      if (!event.persisted || !this.isConnected) return;
      this.signedOut(); this.phase = 'loading'; this.render(); void this.initialize();
    };
    window.addEventListener('pageshow', this.pageshow);
  }
  disconnectedCallback() {
    this.started = false; this.signedOut(); this.phase = 'loading'; this.channel?.close();
    window.removeEventListener('pagehide', this.pagehide); window.removeEventListener('pageshow', this.pageshow);
  }
  syncNavigationGuard() {
    const needed = this.isConnected && Boolean(this.client.pending);
    if (needed === this.navigationGuard) return;
    this.navigationGuard = needed;
    if (needed) window.addEventListener('beforeunload', this.beforeLeave);
    else window.removeEventListener('beforeunload', this.beforeLeave);
  }
  signedOut() {
    this.initialization++; this.busy = false; this.api.generation++; this.api.clear(); this.client.reset();
    this.created = null; this.orgs = []; this.moreOrganizations = false; this.draft = { email: '', role: 'VIEWER', hours: 24 };
    this.shadowRoot.querySelectorAll('.kit-layer dialog[open]').forEach(d => d.api?.close());
    this.phase = 'signedout'; this.error = ''; this.notice = ''; clearTimeout(this.timer); this.render();
  }
  async initialize() {
    const attempt = ++this.initialization, generation = this.api.generation;
    const current = () => attempt === this.initialization && generation === this.api.generation && this.isConnected;
    try {
      const signedIn = await this.api.init();
      if (!current()) return;
      if (!signedIn) { this.phase = 'signedout'; this.render(); return; }
      this.phase = 'ready'; clearTimeout(this.timer);
      this.timer = setTimeout(() => this.signedOut(), Math.max(0, Date.parse(this.api.expiresAt) - Date.now()));
      await this.organizations();
    } catch (e) { if (current() && e.code !== 'STALE_CONTEXT') this.error = e.message; }
    if (current()) this.render();
  }
  async organizations() {
    const generation = this.api.generation;
    const page = await this.api.request('api/me/organizations?limit=50'); this.api.assertCurrent(generation);
    if (!Array.isArray(page.organizations)) throw new Error('Organization directory is unavailable.');
    this.orgs = page.organizations.filter(x => ['OWNER','ADMIN'].includes(x.role));
    // Pilot lists the first directory page only; do not silently claim a complete organization listing.
    this.moreOrganizations = Boolean(page.next);
  }
  async task(work) {
    if (this.busy || this.phase !== 'ready') return;
    this.busy = true; this.error = ''; const generation = this.api.generation; this.render();
    try {
      const running = work(); this.syncNavigationGuard();
      const result = await running; this.api.assertCurrent(generation); if (result?.kind) await this.saved(result);
    }
    catch (e) { if (generation === this.api.generation && e.code !== 'STALE_CONTEXT') { this.error = e.message; if ([403,404].includes(e.status)) { this.created = null; this.client.rows = []; this.client.preview = null; } } }
    finally { if (generation === this.api.generation && this.isConnected) { this.busy = false; this.render(); this.main?.querySelector('[role="alert"], [role="status"]')?.focus(); } }
  }
  async saved(result) {
    const generation = this.api.generation;
    this.notice = result.kind === 'accept' ? `Membership confirmed in ${result.organizationName}. Project access is assigned separately.` : result.kind === 'revoke' ? 'Invitation revoked.' : 'Invitation created. Share the code privately with the named recipient. No email was sent.';
    this.created = result.kind === 'create' ? result : null;
    if (result.kind === 'create') this.draft = { email: '', role: 'VIEWER', hours: 24 };
    if (result.kind === 'accept') { this.notify('Invitation accepted', this.notice, 'good'); await this.organizations(); return; }
    try { await this.client.list(result.orgId); }
    catch (e) {
      this.api.assertCurrent(generation);
      if ([403, 404].includes(e.status)) {
        this.created = null; this.client.rows = []; this.client.preview = null; this.client.adminGeneration = null;
      }
      this.notice += ' The save was confirmed, but the list could not refresh. Do not submit the creation again.';
    }
    const title = { accept: 'Invitation accepted', revoke: 'Invitation revoked' }[result.kind] || 'Invitation created';
    this.notify(title, this.notice, this.notice.includes('could not refresh') ? 'warn' : 'good');
  }
  async submit(event) {
    const form = event.target;
    if (!['invite-form','code-form'].includes(form.id)) return; // Keep ordinary sign-in POST navigation.
    event.preventDefault(); const data = new FormData(form);
    if (form.id === 'invite-form') {
      const input = { email: String(data.get('email')).trim(), role: String(data.get('role')), hours: Number(data.get('hours')) };
      this.draft = input; await this.task(() => this.client.create(input));
    } else { const code = String(data.get('code')).trim(); await this.task(() => this.client.inspect(code)); }
  }
  async click(event) {
    if (event.target.closest('a[href]') && this.client.pending) {
      event.preventDefault();
      this.error = 'Resolve the unconfirmed request before leaving. Sign-out clears the local retry, not the server operation.';
      this.render(); return;
    }
    const b = event.target.closest('[data-action]'); if (!b || this.busy) return;
    const action = b.dataset.action;
    if (action === 'theme') return;
    if (action === 'logout') { await this.task(async () => { await this.api.logout(); this.channel?.postMessage('signed-out'); this.signedOut(); }); return; }
    if (action === 'copy') {
      const issued = this.created, generation = this.api.generation;
      if (!issued) return;
      let message;
      try { await navigator.clipboard.writeText(issued.code); message = 'Code copied. Share it only with the invited recipient.'; }
      catch { message = 'Select the code field and copy it manually.'; }
      if (generation === this.api.generation && this.created === issued && this.isConnected) { this.notice = message; this.notify('Invitation code', message, message.startsWith('Code copied') ? 'good' : 'info'); }
      return;
    }
    if (action === 'hide-code') { this.created = null; this.render(); return; }
    if (action === 'retry') { await this.task(() => this.client.retry()); return; }
    if (this.client.pending) { this.error = 'Resolve the unconfirmed invitation operation first.'; this.render(); return; }
    if (action === 'refresh') { await this.task(() => this.client.list(this.client.orgId)); return; }
    if (action === 'next') { await this.task(() => this.client.list(this.client.orgId, this.client.next)); return; }
    if (action === 'cancel-preview') { this.client.preview = null; this.render(); return; }
    if (action === 'accept') { await this.task(() => this.client.accept()); return; }
    if (action === 'revoke') {
      const row = this.client.rows.find(x => x.id === b.dataset.id); if (!row || this.dialogOpen) return;
      this.dialogOpen = true;
      const ok = await this.ui.openDialog({ title: 'Revoke invitation?', eyebrow: 'CONFIRM REVOCATION', size: 'sm', initialFocus: '[data-k-result="0"]', body: `<div class="dialog-facts"><p>Revoke the invitation for <strong>${esc(row.email)}</strong>? This does not remove an already accepted membership.</p></div>`, actions: [{ label: 'Cancel', value: false }, { label: 'Revoke invitation', value: true, variant: 'danger' }] });
      this.dialogOpen = false;
      if (ok === true) await this.task(() => this.client.revoke(row.id));
    }
  }
  onKitEvent(event) { if (this.table.handle(event)) this.table.refresh(this.main); }
  render() {
    this.syncNavigationGuard();
    const disabled = this.busy || Boolean(this.client.pending), p = this.client.preview;
    this.slot('actions', this.api.authenticated ? kit.button({ label: 'Sign out', variant: 'ghost', size: 'sm', icon: 'logout', action: 'logout' }) : '');
    this.slot('footer', '<span>Design · Build · Test · Readiness</span><span>Explicit access. No automatic delivery.</span>');
    const focusable = html => html.replace('<div class="k-alert', '<div tabindex="-1" class="k-alert');
    const failure = this.error ? focusable(kit.alert({ tone: 'bad', role: 'alert', body: esc(this.error) })) : '';
    const retry = this.client.pending ? focusable(kit.alert({ tone: 'warn', role: 'status', title: 'Response unconfirmed.', body: 'Do not create a second request or leave this page before resolving it.', action: kit.button({ label: 'Retry original request', variant: 'secondary', size: 'sm', action: 'retry' }) })) : '';
    const canInvite = Boolean(this.client.orgId) && this.client.adminGeneration === this.api.generation;
    const roleOptions = [['VIEWER', 'Viewer'], ['CONTRIBUTOR', 'Contributor'], ['REVIEWER', 'Reviewer']], hourOptions = [[24, '24 hours'], [48, '48 hours'], [72, '72 hours']];
    const issued = this.created ? `<div class="delivery k-reveal"><h3>Code for ${esc(this.created.email)}</h3><label class="field k-field" for="issued-code">Share this code privately<textarea class="k-input" id="issued-code" readonly spellcheck="false">${esc(this.created.code)}</textarea></label><div class="screen-row">${kit.button({ label: 'Copy code', variant: 'secondary', icon: 'file', action: 'copy' })}${kit.button({ label: 'Hide code', variant: 'ghost', icon: 'x', action: 'hide-code' })}</div>${this.nextStep('Now give them project access', 'Membership is not project access. Once they accept, grant a project role.', this.link('team', 'Open team access'))}</div>` : '';
    const orgSelect = pick({ label: 'Organization', name: 'org', id: 'org', options: [['', 'Choose an organization'], ...this.orgs.map(o => [o.id, o.name])], value: this.client.orgId || '', disabled });
    const invite = `<section class="screen-card"><div class="table-head"><span class="step">01</span><div><h2>Grow your team, deliberately.</h2><p class="lead">Only organization owners and administrators can create or revoke invitations.</p></div></div>
      ${orgSelect}
      ${this.moreOrganizations ? '<p class="fine">Only the first organization-directory page is available in this pilot screen.</p>' : ''}${this.orgs.length ? '' : '<p class="fine">No administrable organizations on this page. You can still accept an invitation below.</p>'}
      <form id="invite-form"><fieldset ${disabled || !canInvite ? 'disabled' : ''}>${kit.field({ label: 'Recipient email', name: 'email', type: 'email', value: this.draft.email, maxlength: 254, placeholder: 'colleague@company.com', extra: 'id="email"' })}
      <div class="pair">${pick({ label: 'Organization role', name: 'role', id: 'role', options: roleOptions, value: this.draft.role })}${pick({ label: 'Expires after', name: 'hours', id: 'hours', options: hourOptions, value: this.draft.hours })}</div>
      </fieldset></form><p class="fine">No automatic email. Codes are single-use and must be shared privately.</p>${issued}</section>`;
    const preview = p ? `<div class="preview k-reveal"><h3>${esc(p.organizationName)}</h3>${kit.badge(kit.humanize(p.role), 'info')}<p>Expires ${esc(fmt(p.expiresAt))}</p><p>${p.alreadyMember ? 'You already have membership. Your existing role will not be changed.' : 'This adds organization membership only. Ask an administrator for project access.'}</p><div class="screen-row">${kit.button({ label: 'Cancel', variant: 'ghost', action: 'cancel-preview', disabled })}${kit.button({ label: 'Accept invitation', variant: 'primary', icon: 'check', action: 'accept', disabled })}</div></div>` : `<form id="code-form"><fieldset ${disabled ? 'disabled' : ''}>${kit.field({ label: 'Invitation code', name: 'code', textarea: true, rows: 3, maxlength: 48, placeholder: 'nvi1.…', extra: 'id="code" spellcheck="false" autocomplete="off"' })}${kit.button({ label: 'Verify and review →', variant: 'secondary', type: 'submit' })}</fieldset></form>`;
    const accept = `<section class="screen-card"><div class="table-head"><span class="step">02</span><div><h2>A clear invitation. Your choice.</h2><p class="lead">Your identity provider must verify the exact invited email. Possessing the code alone does not grant access.</p></div></div>
      ${preview}<div class="trust"><strong>Membership is not project access.</strong><p>Invitations cannot assign owner/admin roles, restore suspended access, or approve a release.</p></div></section>`;
    const refresh = this.client.orgId ? kit.button({ label: 'Refresh', variant: 'ghost', size: 'sm', icon: 'refresh', action: 'refresh', disabled, loading: this.busy }) : '';
    const history = `<section class="screen-card"><div class="screen-head"><div><h2>Invitation history</h2><p>Visibility without exposed codes.</p></div>${refresh}</div>
      <div class="records" aria-busy="${this.busy}">${this.table.html()}</div>${this.client.next ? `<div class="screen-row more-row">${kit.button({ label: 'Next page →', variant: 'secondary', action: 'next', disabled })}</div>` : ''}</section>`;
    let body = `<div class="screen-grid">${invite}${accept}</div>${history}`;
    if (this.phase === 'loading') body = this.loading();
    else if (this.phase === 'signedout') body = this.signedOutCard('Sign in to continue', 'Use the account matching your invitation. After sign-in, return to Invitations from the workspace.', 'Sign in securely →');
    this.paint(`${this.hero('WORKSPACE / PEOPLE', 'Invite people to your organization.', 'Invite collaborators with a defined role. Confirm identity before membership. Keep project access separate.', '', p ? '' : kit.button({ label: 'Create invitation →', variant: 'primary', type: 'submit', disabled: disabled || !canInvite, extra: 'form="invite-form"' }))}${failure}${retry}${body}`);
  }
  tourSteps() {
    return [
      { id: 'create', target: '#invite-form', icon: 'mail', title: 'Create an invitation', text: 'Choose the organization, enter the person\u2019s email, pick a role and how long the invitation stays valid. The code is shown once; share it through a channel you trust. Only Owners and Admins of an organization can create invitations.' },
      { id: 'accept', target: '#code-form', icon: 'check', title: 'Accept an invitation', text: 'If someone invited you, paste your code here to see what it grants before you accept. Your sign-in email must match the invited address.' },
      { id: 'history', target: '[data-k-table]', icon: 'history', title: 'Invitation history', text: 'Every invitation with its status, such as pending, accepted or expired. Use it to check that a code was used or has run out.' }
    ];
  }
  get tourRole() { const r = this.orgs?.find(o => o.id === this.client?.orgId)?.role; return r && kit.TOUR_ROLES[r] ? r : null; }
}
if (!customElements.get('navyix-invitations')) customElements.define('navyix-invitations', NavyixInvitations);
