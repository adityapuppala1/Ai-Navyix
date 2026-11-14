import { BrowserWorkspace } from './client.mjs';
import { GitHubEvidenceClient } from './evidence-client.mjs';
import { CiEvidenceClient } from './ci-client.mjs';
import { kit } from './ui-kit.mjs';
import { NavyixScreen } from './screen.mjs';
const esc = kit.esc;
const NUMBER = '[1-9][0-9]*';
const when = v => Number.isFinite(Date.parse(v)) ? new Date(v).toLocaleString() : 'Unknown time';
const short = v => String(v || '').slice(0, 8);
const outcomeTone = s => s === 'passed' ? 'good' : s === 'skipped' ? 'info' : 'bad';
class EvidenceWorkbench extends NavyixScreen {
  constructor() {
    super(); this.screenKey = 'evidence'; this.screenLabel = 'Build & test evidence'; this.screenSheet = 'evidence.css'; this.screenIntro = 'Build and test evidence inspects what GitHub, or a signed CI sender, reported for an exact build. It is an observation with its limits spelled out, never an approval.';
    this.phase = 'loading'; this.message = ''; this.busy = false;
    this.api = new BrowserWorkspace({ onSessionLost: () => this.signedOut() }); this.evidence = new GitHubEvidenceClient(this.api); this.ci = new CiEvidenceClient(this.api);
    this.runId = ''; this.attempt = '1'; this.buildId = ''; this.org = ''; this.bound = false; this.ciError = '';
    const deliveries = {
      id: 'ci-deliveries', label: 'Signed CI deliveries', placeholder: 'Search by run, build, delivery or association…', pageSize: 5, pageSizes: [5, 10, 25],
      rows: () => this.ci.deliveries, searchKeys: [r => r.runId, r => r.buildId, r => r.deliveryId, r => r.association, r => r.registrationLabel],
      sort: { key: 'receivedAt', dir: 'desc' },
      columns: [
        { key: 'runId', label: 'Run', sortable: true, render: r => `<button type="button" class="record" data-ci-open="${esc(r.id)}"><b>${esc(r.runId)}</b><small>Delivery ${esc(short(r.deliveryId))}…</small></button>` },
        { key: 'buildId', label: 'Build', sortable: true, render: r => `${esc(r.buildId)}<small>${esc(r.environment)}</small>` },
        { key: 'association', label: 'Association', sortable: true, render: r => r.registrationState === 'revoked' ? kit.badge('Source revoked', 'neutral') : kit.badge(r.association === 'matched' ? 'Matched · not independently verified' : 'Not matched', r.association === 'matched' ? 'warn' : 'neutral') },
        { key: 'source', label: 'Source', render: r => kit.badge(CiEvidenceClient.source(r.source).label, 'warn', { icon: false }) },
        { key: 'receivedAt', label: 'Received', sortable: true, sortValue: r => r.receivedAt, render: r => esc(when(r.receivedAt)) }
      ]
    };
    Object.defineProperty(deliveries, 'empty', { get: () => kit.emptyState({ ic: 'inbox', title: 'No signed deliveries yet', description: this.ci.canManage ? 'Register a CI source, then send a signed result for a recorded build.' : 'An organization owner or admin registers a CI source for this project.' }) });
    this.deliveryTable = kit.createTable(deliveries);
    const registrations = {
      id: 'ci-registrations', label: 'CI sources', pageSize: 5, pageSizes: [5, 10, 25], rows: () => this.ci.registrations, sort: { key: 'createdAt', dir: 'desc' },
      columns: [
        { key: 'label', label: 'Source', sortable: true, render: r => `<b>${esc(r.label)}</b><small>${esc(CiEvidenceClient.source(r.source).label)}</small>` },
        { key: 'state', label: 'State', sortable: true, render: r => kit.badge(r.state === 'active' ? 'Active' : 'Revoked', r.state === 'active' ? 'good' : 'neutral') },
        { key: 'deliveries', label: 'Deliveries', sortable: true, align: 'end', render: r => esc(r.deliveries ?? 0) },
        { key: 'createdAt', label: 'Registered', sortable: true, sortValue: r => r.createdAt, render: r => `${esc(when(r.createdAt))}<small>${esc(r.createdBy || '')}</small>` },
        { key: 'actions', label: 'Actions', align: 'end', render: r => r.state === 'active' && this.ci.canManage ? kit.button({ label: 'Revoke', variant: 'ghost', size: 'sm', icon: 'x', extra: `data-ci-revoke="${esc(r.id)}"`, ariaLabel: `Revoke ${r.label}`, disabled: this.busy }) : '<span class="muted">—</span>' }
      ]
    };
    Object.defineProperty(registrations, 'empty', { get: () => kit.emptyState({ ic: 'shield', title: 'No CI source registered', description: 'A registration binds one signing key to this project only.' }) });
    this.registrationTable = kit.createTable(registrations);
  }
  get githubOn() { return this.getAttribute('github') !== 'false'; }
  get ciOn() { return this.getAttribute('ci') === 'true'; }
  connectedCallback() {
    if (this.bound) return; this.bound = true; this.phase = 'loading'; this.mountFrame();
    if (!this.listenersBound) {
      this.listenersBound = true;
      this.shadowRoot.addEventListener('submit', e => { if (['organization', 'inspect'].includes(e.target.id)) { e.preventDefault(); void this.submit(e.target); } });
      this.shadowRoot.addEventListener('change', e => { if (!e.target.closest('[data-k-table]')) void this.change(e.target); });
      this.shadowRoot.addEventListener('input', e => { if (['runId', 'attempt'].includes(e.target.name)) { this[e.target.name] = e.target.value; this.evidence.clear(); this.updateResults(); } });
      this.shadowRoot.addEventListener('click', e => {
        if (e.target.closest('[data-export]')) this.export();
        const detail = e.target.closest('[data-job]'); if (detail) this.jobDetail(Number(detail.dataset.job));
        const open = e.target.closest('[data-ci-open]'); if (open) void this.openDelivery(open.dataset.ciOpen);
        const revoke = e.target.closest('[data-ci-revoke]'); if (revoke) void this.revoke(revoke.dataset.ciRevoke);
        if (e.target.closest('[data-ci-register]')) void this.register();
        const copy = e.target.closest('[data-ci-copy]'); if (copy) void this.copy(copy.dataset.ciCopy);
        if (e.target.closest('[data-ci-refresh]')) void this.ciTask(() => this.ci.load());
      });
    }
    if (typeof BroadcastChannel !== 'undefined') { this.channel = new BroadcastChannel('navyix-browser-session'); this.channel.onmessage = e => { if (e.data === 'signed-out') this.signedOut(); }; }
    this.render(); void this.start();
  }
  onKitEvent(event) {
    for (const table of [this.deliveryTable, this.registrationTable]) if (table.handle(event)) table.refresh(this.main);
  }
  disconnectedCallback() { this.channel?.close(); clearTimeout(this.expiry); this.evidence.clear(); this.ci.clear(); this.api.generation++; this.api.clear(); this.bound = false; }
  signedOut() { this.evidence.clear(); this.ci.clear(); this.api.generation++; this.api.clear(); clearTimeout(this.expiry); this.busy = false; this.phase = 'signedout'; this.message = ''; this.shadowRoot.querySelectorAll('.kit-layer dialog[open]').forEach(d => d.api?.close()); this.render(); }
  async start() { try { const yes = await this.api.init(); if (!this.isConnected) return; if (!yes) return this.signedOut(); this.phase = 'connected'; this.expiry = setTimeout(() => this.signedOut(), Math.max(0, Date.parse(this.api.expiresAt) - Date.now())); } catch (e) { this.phase = 'error'; this.message = e.message; } this.render(); }
  async loadCi() { this.ci.clear(); this.ciError = ''; if (!this.ciOn || !this.api.project) return; try { await this.ci.load(); } catch (e) { if (e.code !== 'STALE_CONTEXT' && this.phase !== 'signedout') this.ciError = e.message; } }
  async ciTask(fn) {
    if (this.busy) return; this.busy = true; this.ciError = ''; this.render(); let ok = false;
    try { await fn(); ok = true; } catch (e) { if (e.code !== 'STALE_CONTEXT' && this.phase !== 'signedout') this.ciError = e.message; }
    finally { this.busy = false; this.render(); }
    return ok;
  }
  async submit(form) {
    if (this.busy) return; const data = Object.fromEntries(new FormData(form)); this.evidence.clear(); this.message = ''; this.busy = true; this.render();
    let ok = false;
    try {
      if (form.id === 'organization') { this.org = data.org; await this.api.connect(data.org); this.buildId = this.api.project?.builds.at(-1)?.id || ''; await this.loadCi(); }
      else { this.runId = data.runId; this.attempt = data.attempt; this.buildId = data.buildId; await this.evidence.inspect(data); ok = true; }
    } catch (e) { if (e.code !== 'STALE_CONTEXT' && this.phase !== 'signedout') this.message = e.message; }
    finally { this.busy = false; this.render(); this.shadowRoot.querySelector(form.id === 'inspect' ? '#inspect button[type=submit]' : '#organization button')?.focus({ preventScroll: true }); }
    const r = this.evidence.value;
    if (ok && r) this.notify('Evidence collected', `Run ${r.source.id}, attempt ${r.source.attempt}: ${r.summary}. Readiness is unchanged.`, r.summary === 'Reported success' ? 'good' : 'warn');
  }
  async change(element) {
    if (element.name === 'project' && !this.busy) { this.evidence.clear(); this.message = ''; this.busy = true; this.render(); try { await this.api.load(element.value); this.buildId = this.api.project?.builds.at(-1)?.id || ''; await this.loadCi(); } catch (e) { if (this.phase !== 'signedout') this.message = e.message; } this.busy = false; this.render(); }
    else if (element.name === 'buildId') { this.evidence.clear(); this.message = ''; this.buildId = element.value; this.updateResults(); }
  }
  async openDelivery(id) {
    let d;
    if (!await this.ciTask(async () => { d = await this.ci.open(id); })) return;
    const source = CiEvidenceClient.source(d.source), payload = d.payload || {};
    const reasons = d.associationReasons.length ? `<ul class="plain-list">${d.associationReasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : '<p class="fine">Build, artifact digest, environment and test revisions matched when it was received. Readiness re-checks this against the current project.</p>';
    const results = Array.isArray(payload.results) ? payload.results.map(r => `<li><span>${esc(r.testCaseId)} · v${esc(r.testCaseRevision)}</span>${kit.badge(r.status, outcomeTone(r.status))}</li>`).join('') : '';
    this.ui.drawer({
      title: `Run ${payload.runId || ''}`, eyebrow: 'SIGNED CI DELIVERY', description: 'Exactly what was received and how it is associated. Stored records cannot be changed.',
      body: `<p>${kit.badge(source.label, 'warn', { icon: false })} ${kit.badge(source.independent ? 'Independent source' : 'Not independent evidence', source.independent ? 'good' : 'warn')}</p>
        <p>${kit.button({ label: 'Copy delivery ID', variant: 'ghost', size: 'sm', icon: 'file', extra: `data-ci-copy="${esc(d.deliveryId)}"` })}</p>
        <dl class="facts ci-facts"><div><dt>Delivery ID</dt><dd><code>${esc(d.deliveryId)}</code></dd></div><div><dt>Sender signature</dt><dd>${d.signatureVerified ? 'Checked (HMAC-SHA256, per-registration key). This authenticates the sender only; the results are not independently verified.' : 'Not checked'}</dd></div>
        <div><dt>Payload digest</dt><dd><code>${esc(d.payloadSha256)}</code></dd></div><div><dt>Signed at</dt><dd>${esc(when(d.signedAt))}</dd></div><div><dt>Received at</dt><dd>${esc(when(d.receivedAt))}</dd></div>
        <div><dt>Build / environment</dt><dd>${esc(payload.buildId)} / ${esc(payload.environment)}</dd></div><div><dt>Artifact</dt><dd><code>${esc(payload.artifactDigest)}</code></dd></div><div><dt>Project revision at receipt</dt><dd>${esc(d.projectRevision)}</dd></div></dl>
        ${d.registrationState === 'revoked' ? kit.alert({ tone: 'warn', role: 'note', body: '<b>Source revoked.</b> This delivery is kept unchanged but no longer counts for readiness.' }) : ''}
        <h3 class="detail-h">Association · ${d.association === 'matched' ? 'matched' : 'not matched'}</h3>${reasons}
        <h3 class="detail-h">Results</h3><ul class="ci-results">${results}</ul>
        <p class="fine">${esc(source.label)} is a local test source. Its deliveries can be cited by readiness but are never independent evidence.</p>`,
      actions: [{ label: 'Close', value: true, variant: 'primary' }]
    });
  }
  async copy(value) {
    try { await navigator.clipboard.writeText(value); this.notify('Delivery ID copied', value, 'info'); }
    catch { this.notify('Copy unavailable', 'Select the delivery ID and copy it manually.', 'warn'); }
  }
  async register() {
    if (this.busy || this.dialogOpen) return; this.dialogOpen = true;
    const result = await this.ui.openDialog({
      title: 'Register a CI source', eyebrow: 'FAKE LAB SOURCE', size: 'sm', initialFocus: '[name=ci-label]',
      body: `${kit.field({ label: 'Label', name: 'ci-label', placeholder: 'e.g. Lab runner', maxlength: 80, required: true })}<p class="fine">The signing key is shown once. It only signs deliveries for this project. Only a local fake source is available in this build.</p>`,
      actions: [{ label: 'Cancel', value: false }, { label: 'Register source', value: 'register', variant: 'primary' }]
    });
    const label = (this.ui.openDialog.last?.querySelector('[name=ci-label]')?.value || '').trim();
    this.dialogOpen = false;
    if (result !== 'register') return;
    if (!label) { this.ciError = 'Enter a label for the CI source.'; this.render(); return; }
    let created;
    if (!await this.ciTask(async () => { created = await this.ci.register(label); await this.ci.load(); })) return;
    this.notify('CI source registered', 'Copy the signing key now; it is not shown again.', 'good');
    this.ui.drawer({ title: 'Signing key', eyebrow: 'SHOWN ONCE', description: 'Store it as a secret in the sending CI system. Navyix keeps only a fingerprint.',
      body: `<dl class="facts ci-facts"><div><dt>Registration</dt><dd><code>${esc(created.registrationId)}</code></dd></div><div><dt>Delivery endpoint</dt><dd><code>${esc(created.ingestPath)}</code></dd></div></dl>
        <label class="field"><span>Signing key</span><input class="k-input" readonly value="${esc(created.signingSecret)}" aria-label="Signing key" data-ci-secret></label>
        <p class="fine">Sign <code>timestamp.deliveryId.body</code> with HMAC-SHA256 and send it as <code>x-navyix-signature: v1=&lt;hex&gt;</code> with <code>x-navyix-delivery</code> and <code>x-navyix-timestamp</code>.</p>`,
      actions: [{ label: 'I stored the key', value: true, variant: 'primary' }] });
    created = null;
  }
  async revoke(id) {
    if (this.busy) return;
    const reg = this.ci.registrations.find(r => r.id === id); if (!reg) return;
    const ok = await this.ui.confirm({ title: `Revoke ${reg.label}?`, description: 'New deliveries signed with this key are refused immediately. Stored deliveries stay unchanged.', confirmLabel: 'Revoke source', destructive: true });
    if (ok !== true) return;
    if (await this.ciTask(async () => { await this.ci.revoke(id); await this.ci.load(); })) this.notify('CI source revoked', 'Stored deliveries are kept unchanged.', 'good');
  }
  export() {
    if (!this.evidence.value) return;
    const blob = new Blob([JSON.stringify(this.evidence.value, null, 2) + '\n'], { type: 'application/json' }), url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `navyix-run-${this.evidence.value.source.id}-attempt-${this.evidence.value.source.attempt}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.notify('Observation exported', 'The JSON is unsigned and editable. It cannot satisfy release criteria by itself.', 'info');
  }
  jobDetail(index) {
    const c = this.evidence.value?.criteria[index]; if (!c) return;
    const tone = c.state === 'Reported success' ? 'good' : 'warn';
    this.ui.drawer({
      title: c.name, eyebrow: 'REQUIRED JOB', description: 'What GitHub reported for this job, and what that does and does not mean.',
      body: `<p>${kit.badge(c.state, tone)}</p><p>${esc(c.reason)}</p><h3 class="detail-h">Still unverified</h3><ul class="plain-list"><li>Artifact identity: ${this.evidence.value.artifactVerified ? 'verified' : 'not verified'}</li><li>Test-case coverage: ${this.evidence.value.testCoverageVerified ? 'verified' : 'not verified'}</li><li>Readiness effect: none</li></ul><p class="fine">Import execution results in the main workspace to link this job to test cases.</p>`,
      actions: [{ label: 'Close', value: true, variant: 'primary' }]
    });
  }
  results() {
    const r = this.evidence.value;
    if (!r) return `<section class="screen-card screen-empty">${kit.emptyState({ ic: 'build', title: 'Inspect what actually ran.', description: 'Select a recorded build and an existing GitHub run. Navyix reads job metadata; it never starts a workflow here.', secondary: '<ol class="stepper path" aria-label="Evidence path"><li>SOURCE</li><li>BUILD</li><li>RUN</li><li>OBSERVATION</li></ol>' })}</section>`;
    const jobs = r.criteria.map((c, i) => `<article class="job"><div><strong>${esc(c.name)}</strong><p>${esc(c.reason)}</p></div><div class="job-side">${kit.badge(c.state, c.state === 'Reported success' ? 'good' : 'warn')}${kit.button({ label: 'Details', variant: 'ghost', size: 'sm', icon: 'info', extra: `data-job="${i}"`, ariaLabel: `Details for ${c.name}` })}</div></article>`).join('');
    return `<section class="screen-card observation k-reveal" aria-label="Collected evidence"><div class="screen-head"><div><div class="eyebrow">GITHUB API OBSERVATION</div><h2>${esc(r.summary)}</h2><p>${esc(r.source.repository)} · Run ${esc(r.source.id)} · Attempt ${esc(r.source.attempt)}</p></div>${kit.badge('Advisory · no readiness change', 'info')}</div>
      <dl class="facts"><div><dt>Commit</dt><dd><code>${esc(r.target.commitSha)}</code></dd></div><div><dt>Collected</dt><dd>${esc(r.collectedAt)}</dd></div><div><dt>Local target</dt><dd>${esc(r.target.buildId)} / ${esc(r.target.environment)}</dd></div></dl>
      <h3 class="detail-h">Required jobs</h3><div class="jobs">${jobs}</div>
      <aside class="limits" role="note"><strong>What this evidence does not prove</strong>${r.limitations.map(s => `<p>${esc(s)}</p>`).join('')}</aside>
      <div class="result-actions"><a class="btn k-btn k-secondary k-md" href="${esc(r.source.url)}" target="_blank" rel="noopener noreferrer">View selected run${kit.icon('external', 16)}</a>${kit.button({ label: 'Export observation JSON', variant: 'secondary', icon: 'download', extra: 'data-export' })}</div>
      <p class="fine">Exported JSON is unsigned and editable. Its checksum is not a signature. It cannot satisfy release criteria by itself.</p></section>
      ${this.nextStep('Keep this observation reviewable', 'Inspecting does not save anything. To keep a server-side record for this exact build, capture the run in the evidence history, then review the remaining blockers in the workspace.', `${this.link('history', 'Record in history')}<a class="btn k-btn k-ghost k-md" href="/workspace">Review readiness blockers</a>`)}`;
  }
  ciSection() {
    if (!this.ciOn) return '';
    if (!this.api.project) return `<section class="screen-card screen-empty" aria-label="Signed CI deliveries">${kit.emptyState({ ic: 'inbox', title: 'Signed CI deliveries', description: 'Connect an organization and open a project to see the CI results it received.' })}</section>`;
    const off = this.busy;
    return `<section class="screen-card ci-card" aria-labelledby="ci-heading"><div class="screen-head"><div><div class="eyebrow">SIGNED CI DELIVERIES</div><h2 id="ci-heading">Results received from CI</h2><p>Immutable, signed records tied to an exact build, artifact, environment and test revision.</p></div><div class="screen-row">${kit.badge('FAKE LAB SOURCE · not independent', 'warn', { icon: false })}${kit.button({ label: 'Refresh', variant: 'ghost', size: 'sm', icon: 'refresh', extra: 'data-ci-refresh', disabled: off })}</div></div>
      ${kit.alert({ tone: 'warn', role: 'note', body: '<b>Test source only.</b> These deliveries come from a local fake CI source. Readiness cites matching deliveries with their provenance, but never as independent evidence.' })}
      ${this.ciError ? kit.alert({ tone: 'bad', role: 'alert', body: esc(this.ciError) }) : ''}
      <div aria-busy="${off}">${this.deliveryTable.html()}</div></section>
      <section class="screen-card" aria-labelledby="ci-sources-heading"><div class="screen-head"><div><div class="eyebrow">CI SOURCES</div><h2 id="ci-sources-heading">Registered senders</h2><p>${this.ci.canManage ? 'Each source has its own signing key and can be revoked at any time.' : 'Only organization and project owners or admins manage sources.'}</p></div>${this.ci.canManage ? kit.button({ label: 'Register CI source', variant: 'secondary', icon: 'plus', extra: 'data-ci-register', disabled: off }) : ''}</div>
      ${this.registrationTable.html()}</section>`;
  }
  updateResults() { const region = this.shadowRoot.querySelector('#results'); if (region) region.innerHTML = (this.githubOn ? this.results() : '') + this.ciSection(); }
  render() {
    const api = this.api, project = api.project, off = this.busy ? 'disabled' : '';
    this.slot('footer', '<span>No workflow dispatch · No source-code download · No automatic release approval</span><a href="/workspace">Back to engineering workspace →</a>');
    this.slot('actions', kit.badge(this.githubOn ? 'READ-ONLY CONNECTOR' : 'SIGNED DELIVERIES', 'info', { icon: false }));
    let content, heroAction = '';
    if (this.phase === 'loading') content = this.loading();
    else if (this.phase === 'signedout') content = this.signedOutCard('Sign in to inspect project evidence.', 'Your account’s organization and project permissions are checked on the server.', 'Continue to sign in', 'data-login');
    else if (this.phase === 'error') content = `<section class="screen-card screen-empty">${kit.emptyState({ ic: 'alert', title: 'Session unavailable', description: this.message, action: '<a class="btn k-btn k-primary primary k-md" href="/workspace/evidence">Reload page</a>' })}</section>`;
    else {
      const projects = api.projects.length ? kit.select({ label: 'Project', name: 'project', options: api.projects.map(p => [p.id, p.name]), value: project?.id }).replace('<select ', `<select aria-label="Project" ${off} `) : '';
      const builds = project?.builds.length ? `<form id="inspect">${kit.select({ label: 'Recorded build', name: 'buildId', options: project.builds.map(b => [b.id, `${b.id} · ${b.label}`]), value: this.buildId }).replace('<select ', `<select aria-label="Recorded build" ${off} `)}<div class="two">${kit.field({ label: 'Run ID', name: 'runId', value: this.runId, maxlength: 16, extra: `inputmode="numeric" pattern="${NUMBER}" title="Enter the numeric GitHub run ID" ${off}` })}${kit.field({ label: 'Attempt', name: 'attempt', value: this.attempt, maxlength: 4, extra: `inputmode="numeric" pattern="${NUMBER}" title="Enter the attempt number, starting at 1" ${off}` })}</div></form>` : `<p class="muted">${project ? 'This project has no recorded build yet. Record a build in the workspace first.' : 'Connect a project with a recorded build to continue.'}</p>`;
      if (this.githubOn && project?.builds.length) heroAction = kit.button({ label: this.busy ? 'Collecting…' : 'Inspect GitHub evidence', variant: 'primary', type: 'submit', icon: 'search', loading: this.busy, extra: 'form="inspect"' });
      const github = this.githubOn ? `<div class="divider"></div><p class="eyebrow">2 / INSPECT EXISTING RUN</p>${builds}<p class="fine">Repository and workflow approval are configured by your administrator. No repository token is entered or stored in this browser.</p>` : '<p class="fine">Signed CI deliveries for the selected project appear on the right.</p>';
      content = `<div class="screen-split"><aside class="screen-card controls" aria-label="Evidence context"><p class="eyebrow">1 / SELECT CONTEXT</p><form id="organization">${kit.field({ label: 'Organization ID', name: 'org', value: this.org, placeholder: 'Organization UUID', maxlength: 64, extra: `pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}" title="Enter the organization UUID" ${off}` })}${kit.button({ label: 'Connect organization', variant: 'secondary', type: 'submit', icon: 'building', disabled: this.busy, cls: 'wide' })}</form>
        ${projects}${github}</aside>
        <div id="results" aria-live="polite">${this.githubOn ? this.results() : ''}${this.ciSection()}</div></div>`;
    }
    this.paint(`${this.hero('BUILD & TEST / SOURCE EVIDENCE', 'Build and test evidence.', 'Inspect the exact run, expose missing checks, and keep proof separate from assumptions.', '', heroAction)}
      ${kit.alert({ tone: 'info', role: 'note', body: this.githubOn ? 'GitHub job success is not test coverage or artifact verification. Your readiness assessments are unchanged by this inspector.' : 'Signed CI deliveries are cited by readiness only when they match the exact build, artifact, environment and test revision.' })}
      ${this.message && this.phase === 'connected' ? kit.alert({ tone: 'bad', role: 'alert', body: esc(this.message) }) : ''}${content}`);
  }
  tourSteps() {
    return [
      { id: 'context', target: '[aria-label="Evidence context"]', icon: 'building', title: 'Organization and project', text: 'Choose which organization and project the evidence belongs to. Switching clears the observation on screen so old results never sit next to a new project.' },
      { id: 'inspect', target: '#inspect', icon: 'search', title: 'Inspect a run', text: 'Enter the repository and the run you want to read. The inspector is read-only: it does not start workflows or download source code.' },
      { id: 'observation', target: '[aria-label="Collected evidence"]', icon: 'file', title: 'What was reported', text: 'The run summary, each job\u2019s result and the exact commit. A job that succeeded is a reported success, not proof that the tests covered your requirement.' },
      { id: 'limits', target: '.limits', icon: 'alert', title: 'What this does not prove', text: 'Read this before relying on a result. It lists what the source cannot show, such as test coverage or artifact identity.' },
      { id: 'ci', target: '[aria-labelledby="ci-heading"]', icon: 'build', title: 'Results received from CI', text: 'Signed deliveries from registered CI senders, matched to a build and a test. Readiness can cite a matching delivery; it is never marked independently verified.' },
      { id: 'senders', target: '[aria-labelledby="ci-sources-heading"]', icon: 'shield', title: 'Registered senders', text: 'Which CI senders may deliver evidence and the state of their signing keys. A revoked sender\u2019s deliveries stay on record but stop counting.' }
    ];
  }
}
customElements.define('navyix-evidence-workbench', EvidenceWorkbench);
