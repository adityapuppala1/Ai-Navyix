import { ProjectTeamClient } from './team-client.mjs';
import { kit } from './ui-kit.mjs';
import { NavyixScreen } from './screen.mjs';
const e = kit.esc;
const UUID_PATTERN = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const ROLE_HELP = { OWNER: 'Full control of the project.', ADMIN: 'Manages project access and records.', CONTRIBUTOR: 'Adds and edits requirements, designs, builds and tests.', REVIEWER: 'Records reviews and reads evidence.', VIEWER: 'Read-only access.' };
/** Project access panel. All decisions are rechecked by the backend/database. */
export class ProjectTeamPanel extends NavyixScreen {
  constructor() {
    super(); this.screenKey = 'team'; this.screenLabel = 'Team access'; this.screenSheet = 'team.css'; this.screenIntro = 'Team access is where you decide who works on the selected project and with which role. Pick a project, read every member\'s current access, and change it with a confirmation.';
    this.busy = false; this.message = ''; this.dialogOpen = false;
    this.client = new ProjectTeamClient({ onSessionLost: () => { this.message = 'Session expired. Sign in again.'; this.closeDialogs(); this.render(); } });
    const config = {
      id: 'members', label: 'Project members', placeholder: 'Search members…', pageSize: 10, pageSizes: [5, 10, 25],
      rows: () => this.client.members, searchKeys: ['email', 'organizationRole', 'role'],
      empty: '',
      emptyHtml: () => this.busy ? `<div class="k-reveal" aria-hidden="true">${kit.skeleton('text', 3)}</div><p role="status" class="muted">Loading authorized members…</p>` : kit.emptyState({ ic: 'users', title: 'No member directory loaded', description: 'Connect an organization and open a project. No customer records are stored in this browser.' }),
      columns: [
        { key: 'email', label: 'Member', sortable: true, render: m => `<div class="identity">${kit.avatar(m.email)}<div><strong>${e(m.email)}</strong><small>Organization: ${e(kit.humanize(m.organizationRole))}${!m.organizationActive ? ' · inactive' : ''}</small></div></div>` },
        { key: 'role', label: 'Project access', sortable: true, sortValue: m => m.role || '', render: m => `${kit.badge(m.role ? (m.active ? kit.humanize(m.role) : 'Access revoked') : 'Not added', m.active ? 'good' : m.role ? 'bad' : 'neutral')}<small>Revision ${m.accessRevision}</small>` },
        { key: 'actions', label: 'Change access', render: m => this.rowActions(m) }
      ]
    };
    Object.defineProperty(config, 'empty', { get: () => config.emptyHtml() });
    this.table = kit.createTable(config);
  }
  connectedCallback() {
    this.mountFrame();
    if (!this.bound) {
      this.shadowRoot.addEventListener('click', event => this.click(event));
      this.shadowRoot.addEventListener('submit', event => this.submit(event)); this.bound = true;
    }
    try { this.channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('navyix-browser-session') : null; }
    catch { this.channel = null; } // Some privacy modes disallow cross-tab messaging.
    this.channel?.addEventListener('message', event => { if (event.data !== 'signed-out') return; clearTimeout(this.expiryTimer); this.client.expire(); this.closeDialogs(); this.message = 'Session changed in another tab. Sign in again.'; this.render(); });
    this.visibility = () => { if (document.visibilityState === 'visible' && this.client.authenticated && Date.parse(this.client.transport.expiresAt) <= Date.now()) { this.client.expire(); this.closeDialogs(); this.message = 'Session expired.'; this.render(); } };
    document.addEventListener('visibilitychange', this.visibility);
    this.work(async () => { if (await this.client.init()) { this.expiryTimer = setTimeout(() => { this.client.expire(); this.closeDialogs(); this.message = 'Session expired. Sign in again.'; this.render(); }, Math.max(0, Date.parse(this.client.transport.expiresAt) - Date.now())); } });
  }
  disconnectedCallback() { clearTimeout(this.expiryTimer); this.channel?.close(); document.removeEventListener('visibilitychange', this.visibility); this.client.expire(); }
  blocked() { return this.busy || Boolean(this.client.pending); }
  closeDialogs() { this.shadowRoot.querySelectorAll('.kit-layer dialog[open]').forEach(d => d.api?.close()); }
  onKitEvent(event) { if (this.table.handle(event)) this.table.refresh(this.main); }
  async work(task) {
    if (this.busy) return;
    this.busy = true; this.message = ''; this.render();
    try { await task(); }
    catch (error) { if (error.code !== 'STALE_CONTEXT') this.message = error.message || 'The operation could not be completed.'; }
    finally {
      this.busy = false; if (this.isConnected) this.render();
      // Announce after the final paint so the result never races a re-render of the table.
      if (this.queuedToast && this.isConnected) this.notify(...this.queuedToast);
      this.queuedToast = null;
    }
  }
  rowActions(m) {
    const c = this.client, disabled = this.blocked();
    if (!m.editable) return `<p class="protected">${m.userId === c.actorId ? 'Your access · protected' : 'Owner · protected'}</p>`;
    return `<div class="cell-form"><form data-form="member" data-user="${e(m.userId)}" class="cell-form"><label class="sr-only" for="role-${e(m.userId)}">Project role for ${e(m.email)}</label><select class="k-input k-sm" id="role-${e(m.userId)}" name="role" ${disabled || !m.organizationActive ? 'disabled' : ''}>${m.allowedRoles.map(role => `<option value="${e(role)}" ${role === m.role ? 'selected' : ''}>${e(kit.humanize(role))}</option>`).join('')}</select>${kit.button({ label: m.active ? 'Change role' : 'Grant access', variant: 'secondary', size: 'sm', type: 'submit', disabled: disabled || !m.organizationActive })}${m.active ? kit.button({ label: 'Revoke', variant: 'danger', size: 'sm', action: 'revoke', extra: `data-user="${e(m.userId)}"`, disabled }) : ''}</form>${kit.button({ variant: 'ghost', size: 'sm', icon: 'info', title: `Details for ${m.email}`, action: 'details', extra: `data-user="${e(m.userId)}"` })}</div>`;
  }
  render() {
    const c = this.client, disabled = this.blocked();
    this.slot('actions', c.authenticated ? kit.button({ label: 'Sign out', variant: 'ghost', size: 'sm', icon: 'logout', action: 'logout', disabled: this.busy }) : '');
    this.slot('footer', '<span>Least privilege. Explicit changes. Traceable decisions.</span><a href="/workspace">Back to engineering workspace →</a>');
    const pending = c.pending ? kit.alert({ tone: 'warn', role: 'status', title: 'Access change not confirmed', body: 'Keep the original request. Do not submit a different change.', action: kit.button({ label: 'Retry same request', variant: 'secondary', size: 'sm', action: 'retry', disabled: this.busy }) }) : '';
    const body = !c.authenticated ? (this.busy && !this.message ? this.loading() : this.signedOutCard('Sign in to manage project access', 'Your organization and project must both grant you owner or administrator access.')) : `
      <section class="screen-card" aria-label="Organization and project"><div class="screen-grid">
        <form data-form="organization">${kit.field({ label: 'Organization ID', name: 'org', value: c.orgId, placeholder: 'Organization UUID', maxlength: 64, extra: `pattern="${UUID_PATTERN}" title="Enter the organization UUID_PATTERN, for example 123e4567-e89b-42d3-a456-426614174000" ${disabled ? 'disabled' : ''}` })}${kit.button({ label: 'Connect', variant: 'secondary', type: 'submit', icon: 'building', disabled })}</form>
        <form data-form="project" id="team-project-form">${kit.select({ label: 'Project', name: 'project', options: c.projects.length ? c.projects.map(p => [p.id, p.name]) : [['', 'Connect an organization first']], value: c.projectId || '' }).replace('<select ', `<select ${disabled || !c.projects.length ? 'disabled ' : ''}`)}</form></div></section>
      <section class="screen-card"><div class="screen-head"><div><h2>Project team</h2><p>${c.members.length ? `${c.members.length} organization members on this page` : 'Choose a project to view its organization member directory.'}</p></div>${kit.button({ label: 'Refresh', variant: 'ghost', size: 'sm', icon: 'refresh', action: 'reload', disabled: disabled || !c.projectId, loading: this.busy && Boolean(c.projectId) })}</div>
        <div aria-busy="${this.busy}">${this.table.html()}</div>
        <div class="screen-row pager-row">${kit.button({ label: 'First page', variant: 'ghost', size: 'sm', action: 'first', disabled: disabled || !c.after })}${kit.button({ label: 'Next page →', variant: 'ghost', size: 'sm', action: 'next', disabled: disabled || !c.next })}</div></section>
      ${c.members.length ? this.nextStep('Need someone who is not listed?', 'Invite them to the organization first, then grant project access here. Membership and project access stay separate.', `${this.link('invitations', 'Create an invitation')}<a class="btn k-btn k-ghost k-md" href="/workspace">Back to readiness</a>`) : this.nextStep('Start with an organization', 'Enter the organization ID, pick a project and open its team. Access changes always ask for confirmation.')}`;
    this.paint(`${this.hero('TEAM & ACCESS · DESIGN · BUILD · TEST · READINESS', 'Project team access.', 'Bring contributors and reviewers into your project, with explicit permissions and an audit trail.', '', c.authenticated ? kit.button({ label: 'Open team', variant: 'primary', type: 'submit', icon: 'users', disabled: disabled || !c.projects.length, extra: 'form="team-project-form"' }) : '')}
      ${kit.alert({ tone: 'info', role: 'note', body: 'Project access only. Organization onboarding, invitations, and owner transfers are not available here.' })}
      ${this.message ? kit.alert({ tone: 'bad', role: 'alert', body: e(this.message) }) : ''}${pending}${body}`);
  }
  async confirm(userId, role, active) {
    const m = this.client.members.find(member => member.userId === userId);
    if (!m?.editable || this.blocked() || this.dialogOpen) return;
    const c = this.client, project = c.projects.find(p => p.id === c.projectId);
    this.dialogOpen = true;
    const ok = await this.ui.openDialog({
      title: active ? 'Update project access?' : 'Revoke project access?', eyebrow: 'CONFIRM ACCESS CHANGE', size: 'sm', initialFocus: '[data-k-result="0"]',
      body: `<div class="dialog-facts"><p><strong>${e(m.email)}</strong></p><p>Project: ${e(project?.name)}</p><p class="fine">Organization: ${e(c.orgId)}</p><p>${active ? `Grant ${e(role.toLowerCase())} access to the selected project.` : 'Remove this member’s access to the selected project. Organization membership is unchanged.'}</p><p class="fine">The server checks your current authority and membership revision before saving.</p></div>`,
      actions: [{ label: 'Cancel', value: false }, { label: 'Confirm change', value: true, variant: active ? 'primary' : 'danger' }]
    });
    this.dialogOpen = false;
    if (ok !== true || !this.client.authenticated) return;
    await this.work(async () => { await this.client.change(userId, role, active); await this.refreshAfterSave(); });
  }
  details(userId) {
    const m = this.client.members.find(member => member.userId === userId); if (!m) return;
    const status = m.role ? (m.active ? kit.humanize(m.role) : 'Access revoked') : 'Not added';
    this.ui.drawer({
      title: m.email, eyebrow: 'MEMBER DETAIL', description: 'Read-only summary. Changes are made from the table and always confirmed.',
      body: `<div class="identity detail-id">${kit.avatar(m.email, 'lg')}<div><strong>${e(m.email)}</strong><small>${m.organizationActive ? 'Active organization member' : 'Organization membership inactive'}</small></div></div>
        <dl class="facts detail-facts"><div><dt>Organization role</dt><dd>${e(kit.humanize(m.organizationRole))}</dd></div><div><dt>Project access</dt><dd>${kit.badge(status, m.active ? 'good' : m.role ? 'bad' : 'neutral')}</dd></div><div><dt>Access revision</dt><dd>${m.accessRevision}</dd></div></dl>
        <h3 class="detail-h">Roles you can grant</h3>${m.editable ? `<ul class="role-help">${m.allowedRoles.map(r => `<li><strong>${e(r)}</strong><span>${e(ROLE_HELP[r] || '')}</span></li>`).join('')}</ul><p class="fine">A project role can never exceed the member’s organization role.</p>` : '<p class="muted">This access is protected and cannot be changed here.</p>'}`,
      actions: [{ label: 'Close', value: true, variant: 'primary' }]
    });
  }
  submit(event) {
    const form = event.target, type = form.dataset.form;
    if (!type) return; event.preventDefault(); if (this.blocked()) return;
    const data = new FormData(form);
    if (type === 'organization') return this.work(() => this.client.connect(String(data.get('org') || '').trim()));
    if (type === 'project') return this.work(() => this.client.load(String(data.get('project') || '')));
    if (type === 'member') return this.confirm(form.dataset.user, String(data.get('role')), true);
  }
  async refreshAfterSave() {
    try { await this.client.load(this.client.projectId, this.client.after); this.queuedToast = ['Project access updated and recorded.', 'The server confirmed the change and the directory was refreshed.']; }
    catch (error) { if (error.status === 401 || error.code === 'STALE_CONTEXT') throw error; this.message = 'Access change saved, but refresh failed. Refresh the directory; do not submit again.'; }
  }
  click(event) {
    const button = event.target.closest('[data-action]'); if (!button || button.disabled || this.busy) return;
    const action = button.dataset.action, c = this.client;
    if (action === 'theme') return;
    if (action === 'details') { this.details(button.dataset.user); return; }
    if (action === 'revoke') { const m = c.members.find(x => x.userId === button.dataset.user); if (m) void this.confirm(m.userId, m.role, false); return; }
    if (action === 'retry') return this.work(async () => { await c.retry(); await this.refreshAfterSave(); });
    if (action === 'reload' || action === 'first' || action === 'next') return this.work(() => c.load(c.projectId, action === 'next' ? c.next : action === 'first' ? null : c.after));
    if (action === 'logout') return this.work(async () => { await c.logout(); clearTimeout(this.expiryTimer); this.channel?.postMessage('signed-out'); });
  }
  tourSteps() {
    return [
      { id: 'scope', target: '[aria-label="Organization and project"]', icon: 'building', title: 'Choose the organization and project', text: 'Pick the organization and project you want to look at, then open the team. Everything below applies to that one project only.' },
      { id: 'members', target: '[data-k-table]', icon: 'users', title: 'Members and their access', text: 'Each row is a person in the organization with their organization role and their access to this project. A person can belong to the organization without any access to the project. Search, sort, or open a row for details.' },
      { id: 'change', target: '[data-form="member"]', icon: 'shield', title: 'Change someone\u2019s access', text: 'Choose a project role and save. Every change asks you to confirm first, and the server checks it again. A row without this form is one you cannot change.' }
    ];
  }
}
if (!customElements.get('navyix-project-team')) customElements.define('navyix-project-team', ProjectTeamPanel);
