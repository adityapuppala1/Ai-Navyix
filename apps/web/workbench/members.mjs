import { BrowserWorkspace } from './client.mjs';
import { LifecycleClient } from './lifecycle-client.mjs';
import { kit } from './ui-kit.mjs';
import { NavyixScreen } from './screen.mjs';
const esc = kit.esc;
const pick = ({ label, id, name, options, value, disabled = false }) => `<div class="field k-field"><label for="${id}">${label}</label><select class="k-input" id="${id}" name="${name}" ${disabled ? 'disabled' : ''}>${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
const USAGE_LABELS = { projects: 'Projects', activeMembers: 'Active members', inactiveMembers: 'Suspended or removed members', pendingInvitations: 'Pending invitations', invitationRecords: 'Invitation records', savedAssessments: 'Saved assessments', githubObservations: 'Saved GitHub observations', ciDeliveries: 'Signed CI deliveries', aiProviderKeys: 'AI provider keys', aiUsageRecords: 'AI usage records', auditEvents: 'Audit events' };
const STATUS_TONE = { active: 'good', suspended: 'warn', removed: 'bad' };
const ACTION_COPY = {
  suspend: { title: 'Suspend member?', label: 'Suspend member', text: 'They lose access to this organization on their next request. You can reactivate them later.' },
  reactivate: { title: 'Reactivate member?', label: 'Reactivate member', text: 'Their organization membership becomes active again. Project access they still hold applies again.' },
  remove: { title: 'Remove member?', label: 'Remove member', text: 'They lose organization access and all project access in this organization. An owner can restore them later as a viewer; project access is not restored.' },
  restore: { title: 'Restore member?', label: 'Restore member', text: 'They regain organization access as a viewer. Their earlier role and project access are not restored; grant project access again on Team access.' },
  'transfer-ownership': { title: 'Transfer ownership?', label: 'Transfer ownership', text: 'They become an owner. You become an administrator immediately and lose owner-only controls: export, deletion, restore, erasure and ownership transfer. Only an owner can make you owner again.' }
};
const DONE = { suspend: 'is now suspended', reactivate: 'is active again', remove: 'is removed', restore: 'is restored as a viewer', 'transfer-ownership': 'is now an owner; you are an administrator' };
const fmtBytes = n => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`;
/** Organization members, usage, export and deletion request. Every decision is rechecked by the server. */
class NavyixMembers extends NavyixScreen {
  constructor() {
    super(); this.screenKey = 'members'; this.screenLabel = 'Members & data'; this.screenSheet = 'members.css'; this.screenIntro = 'Members and data is the organization console: see every member, suspend, remove or restore them, check usage, and handle your organization\u2019s data export and deletion requests.';
    this.phase = 'loading'; this.error = ''; this.busy = false; this.orgs = []; this.dialogOpen = false; this.initialization = 0;
    this.api = new BrowserWorkspace({ onSessionLost: () => this.signedOut() }); this.client = new LifecycleClient(this.api);
    this.table = kit.createTable({
      id: 'org-members', label: 'Organization members', placeholder: 'Search by email, role or status…', pageSize: 10, pageSizes: [10, 25, 50],
      rows: () => this.client.rows, searchKeys: ['email', 'role', 'status'],
      get empty() { return kit.emptyState({ ic: 'users', title: 'No organization loaded', description: 'Choose an organization you administer to see its members.' }); },
      columns: [
        { key: 'email', label: 'Member', sortable: true, render: m => `<div class="identity">${kit.avatar(m.email)}<div><strong class="wrap">${esc(m.email)}</strong><small>${m.self ? 'You' : m.accountActive ? 'Verified account' : 'Account disabled by an operator'}</small></div></div>` },
        { key: 'role', label: 'Role', sortable: true, render: m => esc(kit.humanize(m.role)) },
        { key: 'status', label: 'Status', sortable: true, render: m => `${kit.badge(m.status, STATUS_TONE[m.status])}${m.erasure ? ' ' + kit.badge(m.erasure.state === 'completed' ? 'data erased here' : 'erasure requested', m.erasure.state === 'completed' ? 'neutral' : 'warn') : ''}<small>Revision ${m.revision}</small>` },
        { key: 'actions', label: 'Action', render: m => this.rowActions(m) }
      ]
    });
    this.shadowRoot.addEventListener('click', e => { void this.click(e); });
    this.shadowRoot.addEventListener('submit', e => { void this.submit(e); });
    this.shadowRoot.addEventListener('change', e => { if (e.target.id === 'org' && e.target.value) void this.task(() => this.client.load(e.target.value)); });
  }
  connectedCallback() {
    if (this.started) return; this.started = true; this.render(); void this.initialize();
    if (typeof BroadcastChannel !== 'undefined') { this.channel = new BroadcastChannel('navyix-browser-session'); this.channel.onmessage = e => { if (e.data === 'signed-out') this.signedOut(); }; }
  }
  disconnectedCallback() { this.started = false; this.signedOut(); this.channel?.close(); }
  signedOut() {
    this.initialization++; this.busy = false; this.api.generation++; this.api.clear(); this.client.reset(); this.orgs = [];
    this.shadowRoot.querySelectorAll('.kit-layer dialog[open]').forEach(d => d.api?.close());
    this.phase = 'signedout'; this.error = ''; clearTimeout(this.timer); this.render();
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
      const page = await this.api.request('api/me/organizations?limit=50'); this.api.assertCurrent(generation);
      if (!Array.isArray(page.organizations)) throw new Error('Organization directory is unavailable.');
      // Only a convenience filter: the server decides authority on every request.
      this.orgs = page.organizations.filter(x => ['OWNER', 'ADMIN'].includes(x.role));
    } catch (e) { if (current() && e.code !== 'STALE_CONTEXT') this.error = e.message; }
    if (current()) this.render();
  }
  async task(work) {
    if (this.busy || this.phase !== 'ready') return;
    this.busy = true; this.error = ''; const generation = this.api.generation; this.render();
    try { const result = await work(); this.api.assertCurrent(generation); return result; }
    catch (e) {
      if (generation === this.api.generation && e.code !== 'STALE_CONTEXT') {
        this.error = e.message;
        if ([403, 404].includes(e.status) && !this.client.pending) { this.client.rows = []; this.client.usage = null; }
      }
    } finally { if (generation === this.api.generation && this.isConnected) { this.busy = false; this.render(); this.main?.querySelector('[role="alert"]')?.focus(); } }
  }
  rowActions(m) {
    const disabled = this.busy || Boolean(this.client.pending), id = `data-user="${esc(m.userId)}"`;
    const named = (label, action, variant) => kit.button({ label, variant, size: 'sm', action, disabled, extra: id });
    if (m.status === 'removed') {
      const parts = [];
      if (m.restorable) parts.push(named('Restore', 'restore', 'secondary'));
      if (m.erasable) parts.push(named('Request erasure', 'erase', 'danger'));
      if (m.erasure?.state === 'requested') parts.push(named('Cancel erasure', 'cancel-erasure', 'secondary'));
      const note = m.erasure?.state === 'completed' ? 'Removed · personal data erased in this organization' : m.erasure?.state === 'requested' ? 'Removed · erasure waits for an operator' : 'Removed';
      return parts.length ? `<div class="screen-row member-actions">${parts.join('')}</div><small>${note}</small>` : `<span class="muted">${note}</span>`;
    }
    if (!m.changeable) return `<span class="muted">${m.self ? 'Your membership · protected' : 'Protected'}</span>`;
    const buttons = m.status === 'active' ? named('Suspend', 'suspend', 'secondary') : named('Reactivate', 'reactivate', 'secondary');
    const transfer = m.transferable ? named('Make owner', 'transfer-ownership', 'secondary') : '';
    return `<div class="screen-row member-actions">${buttons}${transfer}${named('Remove', 'remove', 'danger')}</div>`;
  }
  async afterWrite(result, title, message) {
    try { await this.client.load(this.client.orgId); this.notify(title, message, 'good'); }
    catch (e) { if (e.status === 401 || e.code === 'STALE_CONTEXT') throw e; this.notify(title, `${message} The list could not refresh; do not repeat the change.`, 'warn'); }
    return result;
  }
  async confirmMember(action, userId) {
    const m = this.client.rows.find(r => r.userId === userId), copy = ACTION_COPY[action];
    if (!m || this.dialogOpen) return;
    this.dialogOpen = true;
    const ok = await this.ui.openDialog({ title: copy.title, eyebrow: 'CONFIRM MEMBERSHIP CHANGE', size: 'sm', initialFocus: '[data-k-result="0"]',
      body: `<div class="dialog-facts"><p><strong>${esc(m.email)}</strong> · ${esc(kit.humanize(m.role))}</p><p>${copy.text}</p><p class="fine">The server rechecks your authority, the last-owner rule and revision ${m.revision} before saving.</p></div>`,
      actions: [{ label: 'Cancel', value: false }, { label: copy.label, value: true, variant: ['reactivate', 'restore'].includes(action) ? 'primary' : 'danger' }] });
    this.dialogOpen = false;
    if (ok !== true) return;
    await this.task(async () => this.afterWrite(await this.client.change(action, userId), action === 'transfer-ownership' ? 'Ownership transferred' : 'Membership updated', `${m.email} ${DONE[action]}. Recorded in the audit log.`));
  }
  async confirmErasure(userId) {
    const m = this.client.rows.find(r => r.userId === userId);
    if (!m || this.dialogOpen) return;
    this.dialogOpen = true;
    const pending = this.ui.openDialog({ title: 'Request personal-data erasure?', eyebrow: 'CONFIRM ERASURE REQUEST', size: 'sm', initialFocus: '#erasure-reason',
      body: `<div class="dialog-facts"><p><strong>${esc(m.email)}</strong> · removed</p><p>This records a request for an operator. Nothing is erased now. When processed, this person’s email is replaced by a pseudonym in this organization’s records; audit history is kept and refers only to an internal ID. An erased member cannot be restored.</p>${kit.field({ label: 'Reason', name: 'erasure-reason', textarea: true, rows: 2, maxlength: 500, extra: 'id="erasure-reason" required' })}</div>`,
      actions: [{ label: 'Cancel', value: false }, { label: 'Record erasure request', value: true, variant: 'danger' }] });
    const dialog = this.ui.openDialog.last;
    const ok = await pending;
    this.dialogOpen = false;
    if (ok !== true) return;
    const reason = String(dialog?.querySelector('#erasure-reason')?.value || '').trim();
    if (!reason) { this.error = 'Give a reason for the erasure request. Nothing was sent.'; this.render(); this.main?.querySelector('[role="alert"]')?.focus(); return; }
    await this.task(async () => this.afterWrite(await this.client.requestErasure(userId, reason), 'Erasure requested', `${m.email}: an operator must process the request. Nothing has been erased yet.`));
  }
  async exportData() {
    const doc = await this.task(() => this.client.exportOrganization());
    if (!doc) return;
    const blob = new Blob([JSON.stringify(doc)], { type: 'application/json' });
    const link = document.createElement('a'), url = URL.createObjectURL(blob);
    link.href = url; link.download = `navyix-export-${doc.organization.slug}-${doc.exportedAt.slice(0, 10)}.json`;
    this.shadowRoot.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.notify('Export ready', `Downloaded ${fmtBytes(blob.size)}: ${doc.projects.length} project(s), ${doc.savedAssessments.length} saved assessment(s) and ${doc.members.length} member record(s). The export was recorded in the audit log.`, 'good');
  }
  async submit(event) {
    if (event.target.id !== 'deletion-form') return;
    event.preventDefault();
    const data = new FormData(event.target), reason = String(data.get('reason') || '').trim(), slug = String(data.get('slug') || '').trim();
    if (this.dialogOpen) return;
    this.dialogOpen = true;
    const ok = await this.ui.openDialog({ title: 'Request organization deletion?', eyebrow: 'CONFIRM DELETION REQUEST', size: 'sm', initialFocus: '[data-k-result="0"]',
      body: '<div class="dialog-facts"><p>This records a request for an operator. Nothing is deleted now and access continues until an operator processes it under the documented retention procedure.</p><p>Export your data first if you need a copy. You can cancel the request while it is open.</p></div>',
      actions: [{ label: 'Cancel', value: false }, { label: 'Record deletion request', value: true, variant: 'danger' }] });
    this.dialogOpen = false;
    if (ok !== true) return;
    await this.task(async () => this.afterWrite(await this.client.requestDeletion(reason, slug), 'Deletion requested', 'An operator must review and process it. Nothing has been deleted.'));
  }
  async click(event) {
    const b = event.target.closest('[data-action]'); if (!b || b.disabled || this.busy) return;
    const action = b.dataset.action;
    if (action === 'theme') return;
    if (action === 'logout') { await this.task(async () => { await this.api.logout(); this.channel?.postMessage('signed-out'); this.signedOut(); }); return; }
    if (action === 'retry') { await this.task(async () => this.afterWrite(await this.client.retry(), 'Change confirmed', 'The original request was confirmed by the server.')); return; }
    if (this.client.pending) { this.error = 'Resolve the unconfirmed change first.'; this.render(); return; }
    if (action === 'refresh') { await this.task(() => this.client.load(this.client.orgId)); return; }
    if (action === 'export') { await this.exportData(); return; }
    if (action === 'erase') { await this.confirmErasure(b.dataset.user); return; }
    if (action === 'cancel-erasure') { const m = this.client.rows.find(r => r.userId === b.dataset.user); await this.task(async () => this.afterWrite(await this.client.cancelErasure(b.dataset.user), 'Erasure request cancelled', `${m?.email || 'The member'}: the request is closed. Nothing was erased.`)); return; }
    if (action === 'cancel-deletion') { await this.task(async () => this.afterWrite(await this.client.cancelDeletion(), 'Deletion request cancelled', 'The request is closed. Nothing was deleted.')); return; }
    if (ACTION_COPY[action]) await this.confirmMember(action, b.dataset.user);
  }
  onKitEvent(event) { if (this.table.handle(event)) this.table.refresh(this.main); }
  usageCard() {
    const u = this.client.usage;
    if (!u) return '';
    const items = u.items.map(item => {
      const ratio = item.limit ? Math.min(100, Math.round(item.used / item.limit * 100)) : null;
      return `<div class="usage-item"><dt>${esc(USAGE_LABELS[item.key] || item.key)}</dt><dd><strong>${item.used}</strong>${item.limit === null ? '<small>No enforced limit</small>' : `<small>of ${item.limit} (pilot limit)</small><meter min="0" max="${item.limit}" value="${item.used}" aria-label="${esc(USAGE_LABELS[item.key])} ${ratio}% used"></meter>`}</dd></div>`;
    }).join('');
    return `<section class="screen-card" aria-labelledby="usage-title"><div class="screen-head"><div><h2 id="usage-title">Usage</h2><p>Counted from stored records at ${esc(new Date(u.measuredAt).toLocaleString())}. Not a bill.</p></div></div><dl class="usage">${items}</dl></section>`;
  }
  dataCard() {
    const u = this.client.usage, owner = this.client.actorRole === 'OWNER', disabled = this.busy || Boolean(this.client.pending);
    if (!u) return '';
    if (!owner) return `<section class="screen-card"><h2>Export and deletion</h2><p class="muted">Only organization owners can export data or request deletion.</p></section>`;
    const open = u.deletionRequest;
    const deletion = open
      ? `${kit.alert({ tone: 'warn', role: 'status', title: 'Deletion requested', body: `Recorded ${esc(new Date(open.requestedAt).toLocaleString())}. Reason: ${esc(open.reason)}. An operator processes it; nothing is deleted automatically.` })}${kit.button({ label: 'Cancel deletion request', variant: 'secondary', action: 'cancel-deletion', disabled })}`
      : `<form id="deletion-form"><fieldset ${disabled ? 'disabled' : ''}>${kit.field({ label: 'Reason', name: 'reason', textarea: true, rows: 2, maxlength: 500, extra: 'id="reason" required' })}${kit.field({ label: 'Type the organization slug to confirm', name: 'slug', maxlength: 255, extra: 'id="slug" required autocomplete="off" spellcheck="false"' })}${kit.button({ label: 'Request deletion', variant: 'danger', type: 'submit' })}</fieldset></form>`;
    return `<section class="screen-card"><div class="screen-head"><div><h2>Your data</h2><p>Download a JSON copy of this organization’s records. Each export is audited.</p></div></div>
      <div class="danger-zone"><h3>Delete organization</h3><p class="fine">Deletion is a request for an operator, never an immediate self-service purge. See the data lifecycle policy for retention.</p>${deletion}</div></section>`;
  }
  render() {
    const disabled = this.busy || Boolean(this.client.pending);
    this.slot('actions', this.api.authenticated ? kit.button({ label: 'Sign out', variant: 'ghost', size: 'sm', icon: 'logout', action: 'logout' }) : '');
    this.slot('footer', '<span>Verified identities. Explicit, audited changes.</span><a href="/workspace">Back to engineering workspace →</a>');
    const focusable = html => html.replace('<div class="k-alert', '<div tabindex="-1" class="k-alert');
    const failure = this.error ? focusable(kit.alert({ tone: 'bad', role: 'alert', body: esc(this.error) })) : '';
    const retry = this.client.pending ? kit.alert({ tone: 'warn', role: 'status', title: 'Change not confirmed.', body: 'Retry the original request; do not start a different change.', action: kit.button({ label: 'Retry original request', variant: 'secondary', size: 'sm', action: 'retry' }) }) : '';
    const org = `<section class="screen-card">${pick({ label: 'Organization', id: 'org', name: 'org', options: [['', 'Choose an organization'], ...this.orgs.map(o => [o.id, o.name])], value: this.client.orgId || '', disabled })}${this.orgs.length ? '' : '<p class="fine">No organizations you administer were found.</p>'}</section>`;
    const members = `<section class="screen-card"><div class="screen-head"><div><h2>Members</h2><p>Suspension and removal take effect on the member’s next request. Owners can transfer ownership, restore removed members and request erasure.</p></div>${this.client.orgId ? kit.button({ label: 'Refresh', variant: 'ghost', size: 'sm', icon: 'refresh', action: 'refresh', disabled, loading: this.busy }) : ''}</div><div aria-busy="${this.busy}">${this.table.html()}</div>${this.client.rows.length ? this.nextStep('Project access is separate', 'Grant or revoke project roles from Team access. Invite new people from Invitations.', `${this.link('team', 'Open team access')}${this.link('invitations', 'Invite someone')}`) : ''}</section>`;
    let body = `${org}${members}<div class="screen-grid">${this.usageCard()}${this.dataCard()}</div>`;
    if (this.phase === 'loading') body = this.loading();
    else if (this.phase === 'signedout') body = this.signedOutCard('Sign in to manage members', 'You need owner or administrator membership in an organization.');
    this.paint(`${this.hero('WORKSPACE / ORGANIZATION', 'Members and data.', 'Suspend, remove or restore members, transfer ownership, see usage, export your records, or request erasure or deletion.', 'Under your control.', this.client.usage && this.client.actorRole === 'OWNER' ? kit.button({ label: 'Export organization data', variant: 'primary', icon: 'file', action: 'export', disabled }) : '')}${failure}${retry}${body}`);
  }
  tourSteps() {
    return [
      { id: 'members', target: '[data-k-table="org-members"]', icon: 'users', title: 'Members', text: 'Each row is an organization member with role and status. Suspend, remove or restore someone here. A change takes effect on their next request and asks you to confirm first.' },
      { id: 'usage', target: '[aria-labelledby="usage-title"]', icon: 'gauge', title: 'Usage', text: 'Counts of members, projects and stored records for this organization, so you know what an export will contain.', byRole: { ADMIN: 'Counts of members, projects and stored records for this organization. As an Admin you can read this; export and deletion are Owner actions.' } },
      { id: 'export', target: '#deletion-form', icon: 'download', roles: ['OWNER'], title: 'Export and deletion requests', text: 'As an Owner you can export the organization\u2019s records and file a deletion request with a reason. A request is recorded for an operator to act on; nothing is deleted at once.' }
    ];
  }
  get tourRole() { const r = this.client?.actorRole; return r && kit.TOUR_ROLES[r] ? r : null; }
  get identity() { const me = this.client?.rows?.find(m => m.self); return { email: me?.email || null, role: this.tourRole }; }
}
if (!customElements.get('navyix-members')) customElements.define('navyix-members', NavyixMembers);
