import { EvidenceJournalClient } from './journal-client.mjs';
import { kit } from './ui-kit.mjs';
import { NavyixScreen } from './screen.mjs';
const esc = kit.esc;
const when = v => Number.isFinite(Date.parse(v)) ? new Date(v).toLocaleString() : 'Unknown time';
const ORG_PATTERN = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
class NavyixEvidenceHistory extends NavyixScreen {
  constructor() {
    super(); this.screenKey = 'history'; this.screenLabel = 'Saved observations'; this.screenSheet = 'journal.css'; this.screenIntro = 'Saved observations keeps a record of what GitHub reported for a build, so you can come back later and see it unchanged.';
    this.api = new EvidenceJournalClient(); this.busy = false; this.task = 0; this.message = ''; this.error = ''; this.phase = 'loading'; this.form = { runId: '', attempt: '1', buildId: '' }; this.dialogOpen = false;
    const config = {
      id: 'observations', label: 'Saved observations', placeholder: 'Search by repository, run or build…', pageSize: 5, pageSizes: [5, 10, 25],
      rows: () => this.api.rows, searchKeys: [r => r.source.repository, r => r.source.id, r => r.target.buildId, r => r.summary],
      sort: { key: 'recordedAt', dir: 'desc' },
      emptyHtml: () => kit.emptyState({ ic: 'history', title: 'No saved observations', description: this.api.workspace.project?.builds.length ? 'Capture an existing run to start a reviewable history.' : 'Record a build in the workspace, then capture a GitHub run for it.', action: this.link('evidence', 'Inspect a run first') }),
      columns: [
        { key: 'repository', label: 'Run', sortable: true, sortValue: r => r.source.repository, render: r => `<button type="button" class="record" data-action="open" data-id="${esc(r.id)}" ${this.blocked() ? 'disabled' : ''}><b>${esc(r.source.repository)}</b><small>Run ${esc(r.source.id)} / attempt ${esc(r.source.attempt)}</small></button>` },
        { key: 'build', label: 'Build', sortable: true, sortValue: r => r.target.buildId, render: r => esc(r.target.buildId) },
        { key: 'recordedAt', label: 'Recorded', sortable: true, sortValue: r => r.recordedAt, render: r => `${esc(when(r.recordedAt))}<small>revision ${esc(r.projectRevision)}</small>` },
        { key: 'summary', label: 'Result', sortable: true, render: r => kit.badge(r.summary, r.summary === 'Reported success' ? 'good' : 'warn') }
      ]
    };
    Object.defineProperty(config, 'empty', { get: () => config.emptyHtml() });
    this.table = kit.createTable(config);
  }
  blocked() { return this.busy || Boolean(this.api.pending); }
  connectedCallback() {
    if (this.attached) return; this.attached = true; this.mountFrame();
    this.click = e => { const b = e.target.closest('[data-action]'); if (b && b.dataset.action !== 'theme') { e.preventDefault(); void this.action(b.dataset.action, b.dataset.id); } };
    this.submit = e => { if (!e.target.dataset.form) return; e.preventDefault(); if (e.target.dataset.form === 'connect') void this.action('connect'); if (e.target.dataset.form === 'capture') void this.action('confirm'); };
    this.input = e => { if (['runId', 'attempt', 'buildId'].includes(e.target.name)) this.form[e.target.name] = e.target.value; };
    this.shadowRoot.addEventListener('click', this.click); this.shadowRoot.addEventListener('submit', this.submit); this.shadowRoot.addEventListener('input', this.input);
    this.api.workspace.onSessionLost = () => this.signedOut();
    if (typeof BroadcastChannel !== 'undefined') { this.channel = new BroadcastChannel('navyix-browser-session'); this.channel.onmessage = e => { if (e.data === 'signed-out') this.signedOut(); }; }
    void this.run(async () => { this.phase = await this.api.workspace.init() ? 'ready' : 'signedout'; if (this.phase === 'ready') this.expiry = setTimeout(() => this.signedOut(), Math.max(0, Date.parse(this.api.workspace.expiresAt) - Date.now())); });
  }
  onKitEvent(event) { if (this.table.handle(event)) this.table.refresh(this.main); }
  disconnectedCallback() { this.task++; this.busy = false; this.phase = 'loading'; this.attached = false; this.api.clear(); this.api.workspace.generation++; this.api.workspace.clear(); clearTimeout(this.expiry); this.channel?.close(); this.shadowRoot.removeEventListener('click', this.click); this.shadowRoot.removeEventListener('submit', this.submit); this.shadowRoot.removeEventListener('input', this.input); }
  signedOut() { this.task++; this.api.clear(); this.api.workspace.generation++; this.api.workspace.clear(); clearTimeout(this.expiry); this.phase = 'signedout'; this.busy = false; this.error = ''; this.message = ''; this.form = { runId: '', attempt: '1', buildId: '' }; this.shadowRoot.querySelectorAll('.kit-layer dialog[open]').forEach(d => d.api?.close()); this.render(); }
  async run(fn) { if (this.busy) return; const task = ++this.task; this.busy = true; this.error = ''; this.render(); try { await fn(); } catch (e) { if (task === this.task && e.code !== 'STALE_CONTEXT') this.error = e.message || 'The request could not be completed.'; } finally { if (task === this.task) { this.busy = false; if (this.attached) this.render(); } } }
  async confirmCapture() {
    const f = this.shadowRoot.querySelector('[data-form=capture]'); if (!f?.reportValidity() || this.dialogOpen) return;
    const p = this.api.workspace.project; this.dialogOpen = true;
    const ok = await this.ui.openDialog({
      title: 'Capture this existing run?', eyebrow: 'CONFIRM CAPTURE', size: 'sm', initialFocus: '[data-k-result="0"]',
      body: `<div class="dialog-facts"><p>${esc(p?.name)} · revision ${esc(p?.revision || '')}</p><p>Build <b>${esc(this.form.buildId)}</b> · run <b>${esc(this.form.runId)}</b> · attempt <b>${esc(this.form.attempt)}</b></p><p class="fine">No workflow is started. The saved record will not change readiness.</p></div>`,
      actions: [{ label: 'Cancel', value: false }, { label: 'Collect and save', value: true, variant: 'primary' }]
    });
    this.dialogOpen = false;
    if (ok === true) await this.action('capture');
  }
  rawRecord() {
    const s = this.api.selected; if (!s) return;
    this.ui.drawer({ title: 'Saved record', eyebrow: 'RAW OBSERVATION', description: 'Exactly what the server stored. The checksum detects mismatches; it is not a signature.', body: `<pre>${esc(JSON.stringify(s.observation, null, 2))}</pre>`, actions: [{ label: 'Close', value: true, variant: 'primary' }] });
  }
  async action(action, id) {
    if (action === 'confirm') { if (!this.busy) await this.confirmCapture(); return; }
    if (action === 'raw') { this.rawRecord(); return; }
    if (this.busy) return;
    const org = this.shadowRoot.querySelector('[name=org]')?.value, project = this.shadowRoot.querySelector('[name=project]')?.value;
    let toast = null;
    await this.run(async () => {
      if (action === 'connect') { await this.api.connect(org); this.form.buildId = this.api.workspace.project?.builds.at(-1)?.id || ''; }
      if (action === 'project') { await this.api.project(project); this.form.buildId = this.api.workspace.project?.builds.at(-1)?.id || ''; }
      if (action === 'history') await this.api.history();
      if (action === 'more') await this.api.history(true);
      if (action === 'open') await this.api.open(id);
      if (action === 'capture') { await this.api.capture({ ...this.form }); toast = ['Observation saved', 'Readiness is unchanged. This record is evidence, not approval.']; }
      if (action === 'retry') { await this.api.retry(); toast = ['Original capture confirmed', 'Readiness is unchanged. This record is evidence, not approval.']; }
      if (action === 'logout') { await this.api.workspace.logout(); this.channel?.postMessage('signed-out'); this.signedOut(); }
      if (action === 'export' && this.api.selected) { const blob = new Blob([JSON.stringify({ exportNotice: 'Unsigned editable copy. Not a release approval.', ...this.api.selected }, null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `navyix-observation-${this.api.selected.id}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); toast = ['Export ready', 'The file is an unsigned, editable copy and not a release approval.']; }
    });
    if (toast && !this.error) this.notify(toast[0], toast[1], 'good');
    if (action === 'open') this.shadowRoot.querySelector('#detail-heading')?.focus();
  }
  render() {
    const w = this.api.workspace, p = w.project, s = this.api.selected, blocked = this.blocked(), off = blocked ? 'disabled' : '';
    this.slot('actions', this.phase === 'ready' ? kit.button({ label: 'Sign out', variant: 'ghost', size: 'sm', icon: 'logout', action: 'logout', disabled: this.busy }) : '');
    this.slot('footer', '<span>Readiness remains evidence-based. Capture is a record, not a pass.</span><a href="/workspace">Back to workspace ↗</a>');
    const pending = this.api.pending ? kit.alert({ tone: 'warn', role: 'status', title: 'Capture not yet confirmed.', body: 'Retry reuses the original request. Do not create another capture.', action: kit.button({ label: 'Retry original capture', variant: 'secondary', size: 'sm', action: 'retry', disabled: this.busy }) }) : '';
    let body;
    if (this.phase === 'loading') body = this.loading();
    else if (this.phase === 'signedout') body = this.signedOutCard('Sign in to view your project history', 'Evidence stays behind your organization and project permissions.');
    else body = `<form class="screen-card connect" data-form="connect"><div class="screen-row">${kit.field({ label: 'Organization ID', name: 'org', value: w.orgId || '', placeholder: 'Organization UUID', maxlength: 64, extra: `pattern="${ORG_PATTERN}" title="Enter the organization UUID" ${off}` })}${kit.button({ label: 'Connect organization', variant: 'secondary', type: 'submit', icon: 'building', disabled: blocked })}</div></form>
      ${w.projects.length ? `<div class="screen-card"><div class="screen-row">${kit.select({ label: 'Project', name: 'project', options: w.projects.map(x => [x.id, x.name]), value: p?.id }).replace('<select ', `<select ${off} `)}${kit.button({ label: 'Open project', variant: 'secondary', action: 'project', disabled: blocked })}<span class="muted">${p ? 'Current revision ' + esc(p.revision) : ''}</span></div></div>` : ''}
      ${p ? this.workArea(p, s, blocked, off) : w.orgId ? `<section class="screen-card screen-empty">${kit.emptyState({ ic: 'folder', title: 'No accessible projects', description: 'Create a project in the main workspace, then return here.', action: '<a class="btn k-btn k-primary primary k-md" href="/workspace">Open workspace</a>' })}</section>` : this.nextStep('Start with an organization', 'Connect your organization, open a project and capture an existing GitHub run for a recorded build.')}`;
    this.paint(`${this.hero('DESIGN / BUILD / TEST / READINESS', 'Saved observations.', 'A recorded history of what GitHub reported, for the exact build you selected.', '', p ? kit.button({ label: 'Review capture →', variant: 'primary', type: 'submit', action: 'confirm', disabled: blocked || !p.builds.length, extra: 'form="capture-form"' }) : '')}
      ${kit.alert({ tone: 'info', role: 'note', body: '<b>Observation ≠ approval.</b> Saved job metadata does not verify the artifact or test coverage. No readiness decision is changed.' })}
      ${this.error ? kit.alert({ tone: 'bad', role: 'alert', body: esc(this.error) }) : ''}${pending}${body}`);
  }
  workArea(p, s, blocked, off) {
    const builds = [['', 'Select a build'], ...p.builds.map(b => [b.id, `${b.label || b.id} · ${b.environment}`])];
    const capture = `<section class="screen-card"><div class="screen-head"><div class="table-head"><span class="step">01</span><div><h2>Capture an observation</h2><p>Explicit collection. No automatic polling or workflow runs.</p></div></div></div>
      <form data-form="capture" id="capture-form" class="capture-grid">${kit.select({ label: 'Recorded build', name: 'buildId', options: builds, value: this.form.buildId }).replace('<select ', `<select required ${off} `)}
      <div class="fields">${kit.field({ label: 'GitHub run ID', name: 'runId', value: this.form.runId, placeholder: 'Existing run ID', maxlength: 16, extra: `inputmode="numeric" pattern="[1-9][0-9]{0,15}" title="Enter the numeric GitHub run ID" ${off}` })}${kit.field({ label: 'Attempt', name: 'attempt', value: this.form.attempt, maxlength: 4, extra: `inputmode="numeric" pattern="[1-9][0-9]{0,3}" title="Enter the attempt number, starting at 1" ${off}` })}</div>
      <p class="fine">The server collects fresh metadata from the approved connection. Browser-uploaded observations are not accepted.</p></form></section>`;
    const list = `<section class="screen-card"><div class="screen-head"><div class="table-head"><span class="step">02</span><div><h2>Saved observations</h2><p>Newest first · ${this.api.rows.length} loaded</p></div></div>${kit.button({ label: 'Refresh', variant: 'ghost', size: 'sm', icon: 'refresh', action: 'history', disabled: blocked })}</div>
      <div aria-busy="${this.busy}">${this.table.html()}</div>${this.api.next ? `<div class="screen-row more-row">${kit.button({ label: 'Load older observations', variant: 'secondary', action: 'more', disabled: blocked })}</div>` : ''}</section>`;
    const detail = s ? `<section class="screen-card detail k-reveal"><div class="screen-head"><div class="table-head"><span class="step">03</span><div><h2 id="detail-heading" tabindex="-1">Saved evidence detail</h2><p>${s.matchesCurrentRevision ? 'Matches current project revision' : 'Historical observation — project has changed since collection'}</p></div></div><div class="screen-row">${kit.button({ label: 'View raw record', variant: 'ghost', size: 'sm', icon: 'file', action: 'raw' })}${kit.button({ label: 'Export JSON', variant: 'secondary', size: 'sm', icon: 'download', action: 'export', disabled: blocked })}</div></div>
      <dl class="facts"><div><dt>Build</dt><dd>${esc(s.observation.target.buildId)}</dd></div><div><dt>Recorded revision</dt><dd>${esc(s.projectRevision)}</dd></div><div><dt>Readiness effect</dt><dd>None</dd></div><div><dt>Captured at</dt><dd>${esc(when(s.recordedAt))}</dd></div></dl>
      <p class="fine">The canonical checksum detects content mismatches. It is not a signature, attestation, or release approval.</p></section>` : '';
    const next = this.nextStep(this.api.rows.length ? 'Close the loop on your blockers' : 'Nothing saved yet', this.api.rows.length ? 'Saved observations are context for reviewers. Return to the readiness view to see which criteria still need evidence.' : 'Inspect a run first to see exactly what GitHub reports, then capture it here for the build you selected.', `${this.link('evidence', 'Inspect another run')}<a class="btn k-btn k-ghost k-md" href="/workspace">Review readiness blockers</a>`);
    return `<div class="screen-stack">${capture}${list}</div>${detail}${next}`;
  }
  tourSteps() {
    return [
      { id: 'capture', target: '#capture-form', icon: 'download', title: 'Capture an observation', text: 'Choose the run and the build it belongs to, review the details, then capture. Capturing saves what GitHub said at that moment. It does not make the build ready.' },
      { id: 'saved', target: '[data-k-table]', icon: 'history', title: 'Saved observations', text: 'Every captured observation, newest first. Open one to read the full saved record, including the limits that applied when it was captured.' }
    ];
  }
}
if (!customElements.get('navyix-evidence-history')) customElements.define('navyix-evidence-history', NavyixEvidenceHistory);
