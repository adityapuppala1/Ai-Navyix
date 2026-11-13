import { BrowserWorkspace } from './client.mjs';
import { GitHubEvidenceClient } from './evidence-client.mjs';
import { kit } from './ui-kit.mjs';
import { NavyixScreen } from './screen.mjs';
const esc = kit.esc;
const NUMBER = '[1-9][0-9]*';
class EvidenceWorkbench extends NavyixScreen {
  constructor() {
    super(); this.screenKey = 'evidence'; this.screenLabel = 'GitHub evidence'; this.screenSheet = 'evidence.css';
    this.phase = 'loading'; this.message = ''; this.busy = false;
    this.api = new BrowserWorkspace({ onSessionLost: () => this.signedOut() }); this.evidence = new GitHubEvidenceClient(this.api);
    this.runId = ''; this.attempt = '1'; this.buildId = ''; this.org = ''; this.bound = false;
  }
  connectedCallback() {
    if (this.bound) return; this.bound = true; this.phase = 'loading'; this.mountFrame();
    if (!this.listenersBound) {
      this.listenersBound = true;
      this.shadowRoot.addEventListener('submit', e => { if (['organization', 'inspect'].includes(e.target.id)) { e.preventDefault(); void this.submit(e.target); } });
      this.shadowRoot.addEventListener('change', e => { void this.change(e.target); });
      this.shadowRoot.addEventListener('input', e => { if (['runId', 'attempt'].includes(e.target.name)) { this[e.target.name] = e.target.value; this.evidence.clear(); this.updateResults(); } });
      this.shadowRoot.addEventListener('click', e => {
        if (e.target.closest('[data-export]')) this.export();
        const detail = e.target.closest('[data-job]'); if (detail) this.jobDetail(Number(detail.dataset.job));
      });
    }
    if (typeof BroadcastChannel !== 'undefined') { this.channel = new BroadcastChannel('navyix-browser-session'); this.channel.onmessage = e => { if (e.data === 'signed-out') this.signedOut(); }; }
    this.render(); void this.start();
  }
  disconnectedCallback() { this.channel?.close(); clearTimeout(this.expiry); this.evidence.clear(); this.api.generation++; this.api.clear(); this.bound = false; }
  signedOut() { this.evidence.clear(); this.api.generation++; this.api.clear(); clearTimeout(this.expiry); this.busy = false; this.phase = 'signedout'; this.message = ''; this.shadowRoot.querySelectorAll('.kit-layer dialog[open]').forEach(d => d.api?.close()); this.render(); }
  async start() { try { const yes = await this.api.init(); if (!this.isConnected) return; if (!yes) return this.signedOut(); this.phase = 'connected'; this.expiry = setTimeout(() => this.signedOut(), Math.max(0, Date.parse(this.api.expiresAt) - Date.now())); } catch (e) { this.phase = 'error'; this.message = e.message; } this.render(); }
  async submit(form) {
    if (this.busy) return; const data = Object.fromEntries(new FormData(form)); this.evidence.clear(); this.message = ''; this.busy = true; this.render();
    let ok = false;
    try {
      if (form.id === 'organization') { this.org = data.org; await this.api.connect(data.org); this.buildId = this.api.project?.builds.at(-1)?.id || ''; }
      else { this.runId = data.runId; this.attempt = data.attempt; this.buildId = data.buildId; await this.evidence.inspect(data); ok = true; }
    } catch (e) { if (e.code !== 'STALE_CONTEXT' && this.phase !== 'signedout') this.message = e.message; }
    finally { this.busy = false; this.render(); this.shadowRoot.querySelector(form.id === 'inspect' ? '#inspect button[type=submit]' : '#organization button')?.focus({ preventScroll: true }); }
    const r = this.evidence.value;
    if (ok && r) this.notify('Evidence collected', `Run ${r.source.id}, attempt ${r.source.attempt}: ${r.summary}. Readiness is unchanged.`, r.summary === 'Reported success' ? 'good' : 'warn');
  }
  async change(element) {
    this.evidence.clear(); this.message = '';
    if (element.name === 'project' && !this.busy) { this.busy = true; this.render(); try { await this.api.load(element.value); this.buildId = this.api.project?.builds.at(-1)?.id || ''; } catch (e) { if (this.phase !== 'signedout') this.message = e.message; } this.busy = false; this.render(); }
    else if (element.name === 'buildId') { this.buildId = element.value; this.updateResults(); }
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
  updateResults() { const region = this.shadowRoot.querySelector('#results'); if (region) region.innerHTML = this.results(); }
  render() {
    const api = this.api, project = api.project, off = this.busy ? 'disabled' : '';
    this.slot('footer', '<span>No workflow dispatch · No source-code download · No automatic release approval</span><a href="/workspace">Back to engineering workspace →</a>');
    this.slot('actions', kit.badge('READ-ONLY CONNECTOR', 'info', { icon: false }));
    let content;
    if (this.phase === 'loading') content = this.loading();
    else if (this.phase === 'signedout') content = this.signedOutCard('Sign in to inspect project evidence.', 'Your account’s organization and project permissions are checked on the server.', 'Continue to sign in', 'data-login');
    else if (this.phase === 'error') content = `<section class="screen-card screen-empty">${kit.emptyState({ ic: 'alert', title: 'Session unavailable', description: this.message, action: '<a class="btn k-btn k-primary primary k-md" href="/workspace/evidence">Reload page</a>' })}</section>`;
    else {
      const projects = api.projects.length ? kit.select({ label: 'Project', name: 'project', options: api.projects.map(p => [p.id, p.name]), value: project?.id }).replace('<select ', `<select aria-label="Project" ${off} `) : '';
      const builds = project?.builds.length ? `<form id="inspect">${kit.select({ label: 'Recorded build', name: 'buildId', options: project.builds.map(b => [b.id, `${b.id} · ${b.label}`]), value: this.buildId }).replace('<select ', `<select aria-label="Recorded build" ${off} `)}<div class="two">${kit.field({ label: 'Run ID', name: 'runId', value: this.runId, maxlength: 16, extra: `inputmode="numeric" pattern="${NUMBER}" title="Enter the numeric GitHub run ID" ${off}` })}${kit.field({ label: 'Attempt', name: 'attempt', value: this.attempt, maxlength: 4, extra: `inputmode="numeric" pattern="${NUMBER}" title="Enter the attempt number, starting at 1" ${off}` })}</div>${kit.button({ label: this.busy ? 'Collecting…' : 'Inspect GitHub evidence', variant: 'primary', type: 'submit', icon: 'search', loading: this.busy, cls: 'wide' })}</form>` : `<p class="muted">${project ? 'This project has no recorded build yet. Record a build in the workspace first.' : 'Connect a project with a recorded build to continue.'}</p>`;
      content = `<div class="screen-split"><aside class="screen-card controls" aria-label="Evidence context"><p class="eyebrow">1 / SELECT CONTEXT</p><form id="organization">${kit.field({ label: 'Organization ID', name: 'org', value: this.org, placeholder: 'Organization UUID', maxlength: 64, extra: `pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}" title="Enter the organization UUID" ${off}` })}${kit.button({ label: 'Connect organization', variant: 'secondary', type: 'submit', icon: 'building', disabled: this.busy, cls: 'wide' })}</form>
        ${projects}<div class="divider"></div><p class="eyebrow">2 / INSPECT EXISTING RUN</p>${builds}<p class="fine">Repository and workflow approval are configured by your administrator. No repository token is entered or stored in this browser.</p></aside>
        <div id="results" aria-live="polite">${this.results()}</div></div>`;
    }
    this.paint(`${this.hero('BUILD & TEST / SOURCE EVIDENCE', 'Engineering claims.', 'Inspect the exact run, expose missing checks, and keep proof separate from assumptions.', 'Source-backed observations.')}
      ${kit.alert({ tone: 'info', role: 'note', body: 'GitHub job success is not test coverage or artifact verification. Your readiness assessments are unchanged by this inspector.' })}
      ${this.message && this.phase === 'connected' ? kit.alert({ tone: 'bad', role: 'alert', body: esc(this.message) }) : ''}${content}`);
  }
}
customElements.define('navyix-evidence-workbench', EvidenceWorkbench);
