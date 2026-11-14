import { BrowserWorkspace } from './client.mjs';
import { AiClient, AiAdminClient } from './ai-client.mjs';
import { kit } from './ui-kit.mjs';
import { NavyixScreen } from './screen.mjs';
const esc = kit.esc;
const pick = ({ label, id, name, options, value, disabled = false }) => `<div class="field k-field"><label for="${id}">${label}</label><select class="k-input" id="${id}" name="${name}" ${disabled ? 'disabled' : ''}>${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
const PURPOSE = { gap_review: 'Requirement gap review', assessment_explanation: 'Explain a saved assessment' };
const SOURCE = { requirements: 'Requirements', designs: 'Designs', tests: 'Test definitions', assessment: 'Saved assessments' };
const KIND = { missing_test: 'Missing test', missing_design: 'Missing design', unreviewed: 'Not reviewed', unclear_acceptance: 'Unclear acceptance', missing_requirement: 'Missing requirement', inconsistency: 'Inconsistency' };
const STATUS_TONE = { completed: 'good', pending: 'warn', rejected: 'bad', failed: 'bad', revoked: 'warn' };
const DECISION_TONE = { accepted: 'good', edited: 'info', rejected: 'neutral' };
const DRAFT_LABEL = 'AI draft – not executed evidence. Nothing is applied automatically and readiness is never changed by this screen.';
/** Approved-source AI drafts. Every authority, approval, source and budget decision is made by the server. */
class NavyixAssistant extends NavyixScreen {
  constructor() {
    super(); this.screenKey = 'assistant'; this.screenLabel = 'AI drafts'; this.screenSheet = 'assistant.css'; this.screenIntro = 'AI drafts proposes gap reviews and assessment explanations, built only from records an Owner approved. Every result is a draft you accept, edit or reject; nothing is applied automatically.';
    this.phase = 'loading'; this.error = ''; this.busy = false; this.orgs = []; this.purpose = 'gap_review'; this.editing = null; this.prefill = null; this.initialization = 0;
    this.api = new BrowserWorkspace({ onSessionLost: () => this.signedOut() }); this.client = new AiClient(this.api); this.admin = new AiAdminClient(this.api);
    this.credentials = []; this.binding = 'env'; this.deepLink = /^#run=([0-9a-f-]{36})\/([0-9a-f-]{36})$/i.exec(location.hash || '');
    this.shadowRoot.addEventListener('click', e => { void this.click(e); });
    this.shadowRoot.addEventListener('submit', e => { void this.submit(e); });
    this.shadowRoot.addEventListener('change', e => this.change(e));
  }
  connectedCallback() {
    if (this.started) return; this.started = true; this.render(); void this.initialize();
    if (typeof BroadcastChannel !== 'undefined') { this.channel = new BroadcastChannel('navyix-browser-session'); this.channel.onmessage = e => { if (e.data === 'signed-out') this.signedOut(); }; }
  }
  disconnectedCallback() { this.started = false; this.signedOut(); this.channel?.close(); }
  signedOut() {
    this.initialization++; this.busy = false; this.api.generation++; this.api.clear(); this.client.reset(); this.orgs = []; this.editing = null; this.prefill = null;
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
      this.orgs = page.organizations;
    } catch (e) { if (current() && e.code !== 'STALE_CONTEXT') this.error = e.message; }
    if (current()) this.render();
  }
  async task(work) {
    if (this.busy || this.phase !== 'ready') return;
    this.busy = true; this.error = ''; const generation = this.api.generation; this.render();
    try { const result = await work(); this.api.assertCurrent(generation); return result; }
    catch (e) { if (generation === this.api.generation && e.code !== 'STALE_CONTEXT') this.error = e.message; }
    finally { if (generation === this.api.generation && this.isConnected) { this.busy = false; this.render(); this.main?.querySelector('[role="alert"]')?.focus(); } }
  }
  change(event) {
    const t = event.target;
    if (t.id === 'org' && t.value) void this.task(async () => { await this.client.load(t.value); await this.loadCredentials(); });
    else if (t.id === 'binding') { this.binding = t.value; this.render(); }
    else if (t.id === 'project' && t.value) { this.editing = null; this.prefill = null; void this.task(async () => { await this.client.selectProject(t.value); await this.followDeepLink(); }); }
    else if (t.id === 'purpose') { this.purpose = t.value; this.render(); }
  }
  /** Organization keys for the approval form (owners only; others never see credentials). */
  async loadCredentials() {
    this.credentials = []; this.binding = this.client.status?.provider ? 'env' : '';
    if (!this.client.status?.byok) return;
    try { this.admin.bind(this.client.orgId); this.credentials = (await this.admin.credentials()).credentials.filter(c => c.state === 'active'); }
    catch (e) { if (e.status !== 403 && e.status !== 404 && e.status !== 409) throw e; }
    if (!this.binding && this.credentials.length) this.binding = this.credentials[0].id;
  }
  /** "Open the stored draft" from the usage page: #run=<projectId>/<runId>. */
  async followDeepLink() {
    const d = this.deepLink; if (!d || d[1].toLowerCase() !== this.client.projectId) return;
    this.deepLink = null; await this.client.openRun(d[2].toLowerCase());
  }
  async reloadProject() {
    await this.client.refreshStatus();
    const open = this.client.run?.id;
    await this.client.selectProject(this.client.projectId);
    if (open) await this.client.openRun(open);
  }
  async submit(event) {
    const form = event.target; if (!['approval-form', 'run-form', 'edit-form', 'requirement-form'].includes(form.id)) return;
    event.preventDefault();
    const data = new FormData(form);
    if (form.id === 'approval-form') {
      const s = this.client.status;
      const cred = this.credentials.find(c => c.id === this.binding);
      const binding = cred ? { provider: cred.provider, model: String(data.get('model') || '').trim(), credentialId: cred.id } : { provider: s.provider, model: s.model };
      const value = { sources: data.getAll('sources'), purposes: data.getAll('purposes'), ...binding, region: String(data.get('region') || ''), retention: String(data.get('retention') || '').trim() };
      await this.task(async () => { await this.client.createApproval(value); await this.reloadProject(); this.notify('Approval recorded', 'The approval is audited. Revoke it at any time; revocation applies to the next run immediately.', 'good'); });
    } else if (form.id === 'run-form') {
      const value = { purpose: String(data.get('purpose')), approvalId: String(data.get('approvalId') || ''), assessmentId: String(data.get('assessmentId') || ''), note: String(data.get('note') || '') };
      await this.task(async () => {
        const r = await this.client.startRun(value);
        await this.reloadProject(); await this.client.openRun(r.run.id);
        this.notify(r.run.status === 'completed' ? 'Draft ready for review' : 'Run recorded without a usable draft', r.run.status === 'completed' ? 'Review each item; nothing has been changed.' : `Status: ${r.run.status}.`, r.run.status === 'completed' ? 'good' : 'warn');
      });
    } else if (form.id === 'edit-form') {
      const edited = { title: String(data.get('title') || '').trim(), acceptance: String(data.get('acceptance') || '').trim() };
      const itemId = this.editing;
      await this.task(async () => { await this.client.decide(itemId, 'edited', { edited }); this.editing = null; this.prefill = { itemId, ...edited }; await this.reloadProject(); this.notify('Edit recorded', 'Review the prefilled requirement below and save it through the normal workflow if you want it.', 'good'); });
    } else {
      const value = { title: String(data.get('title') || '').trim(), acceptance: String(data.get('acceptance') || '').trim() };
      await this.task(async () => { const r = await this.client.addRequirement(value); this.prefill = null; await this.reloadProject(); this.notify('Requirement saved', `Saved through the normal workflow command (project revision ${r.revision}). You saved it, not the assistant.`, 'good'); });
    }
  }
  async click(event) {
    const b = event.target.closest('[data-action]'); if (!b || b.disabled || this.busy) return;
    const action = b.dataset.action;
    if (action === 'theme') return;
    if (action === 'logout') { await this.task(async () => { await this.api.logout(); this.channel?.postMessage('signed-out'); this.signedOut(); }); return; }
    if (action === 'retry') { await this.task(async () => { const r = await this.client.retry(); await this.reloadProject(); if (r.run) await this.client.openRun(r.run.id); this.notify('Request confirmed', 'The original request was confirmed by the server.', 'good'); }); return; }
    if (this.client.pending) { this.error = 'Resolve the unconfirmed request first.'; this.render(); return; }
    if (action === 'open-run') { this.editing = null; await this.task(() => this.client.openRun(b.dataset.id)); return; }
    if (action === 'refresh') { await this.task(() => this.reloadProject()); return; }
    if (action === 'cancel-edit') { this.editing = null; this.render(); return; }
    if (action === 'discard-prefill') { this.prefill = null; this.render(); return; }
    if (action === 'revoke') {
      const ok = await this.ui.openDialog({ title: 'Revoke approval?', eyebrow: 'CONFIRM REVOCATION', size: 'sm', initialFocus: '[data-k-result="0"]',
        body: '<div class="dialog-facts"><p>New runs under this approval are refused immediately. A run already in progress is discarded when it finishes.</p><p class="fine">Existing drafts and decisions stay in the record.</p></div>',
        actions: [{ label: 'Cancel', value: false }, { label: 'Revoke approval', value: true, variant: 'danger' }] });
      if (ok !== true) return;
      await this.task(async () => { await this.client.revokeApproval(b.dataset.id); await this.reloadProject(); this.notify('Approval revoked', 'Recorded in the audit log.', 'good'); });
      return;
    }
    if (action === 'decide') {
      const item = b.dataset.item, decision = b.dataset.decision;
      if (decision === 'edited') { this.editing = item; this.render(); return; }
      await this.task(async () => {
        await this.client.decide(item, decision);
        const s = this.client.run?.output?.suggestions?.find(x => x.id === item);
        if (decision === 'accepted' && s?.proposedRequirement) this.prefill = { itemId: item, ...s.proposedRequirement };
        await this.reloadProject();
        this.notify(decision === 'accepted' ? 'Accepted (recorded)' : 'Rejected (recorded)', decision === 'accepted' && s?.proposedRequirement ? 'The proposed requirement is prefilled below. It is saved only if you save it.' : 'Only your decision was recorded. Nothing else changed.', 'good');
      });
    }
  }
  statusCard() {
    const s = this.client.status; if (!s) return '';
    const meter = (label, used, max) => `<div class="usage-item"><dt>${label}</dt><dd><strong>${used}</strong><small>of ${max} per rolling 24 hours</small><meter min="0" max="${max}" value="${Math.min(used, max)}" aria-label="${label} ${Math.round(used / max * 100)}% used"></meter></dd></div>`;
    const fake = s.fake ? kit.alert({ tone: 'warn', role: 'status', title: 'Fake provider active', body: 'Drafts come from a deterministic test adapter, not a language model. They prove the guardrails only.' }) : '';
    return `<section class="screen-card" aria-labelledby="ai-status"><div class="screen-head"><div><h2 id="ai-status">Provider and budget</h2><p>${s.provider ? `${esc(s.provider)} · <code>${esc(s.model)}</code>` : 'Organization keys only'} ${s.fake ? kit.badge('FAKE', 'warn') : ''}${s.byok ? ' · organization keys available' : ''}</p></div><div class="screen-row">${this.link('aiproviders', 'AI providers')}${this.link('aiusage', 'AI usage')}</div></div>${fake}<dl class="usage">${meter('Runs', s.usage.requests, s.limits.dailyRequests)}${meter('Estimated tokens', s.usage.tokens, s.limits.dailyTokens)}</dl><p class="fine">Counted from stored runs, including failed and discarded ones. Estimates, not a bill.</p></section>`;
  }
  approvalsCard() {
    const c = this.client, owner = c.actorRole === 'OWNER', disabled = this.busy || Boolean(c.pending);
    const rows = c.approvals.map(a => `<tr data-approval="${esc(a.id)}"><td>${kit.badge(a.state, a.state === 'active' ? 'good' : 'neutral')}</td><td>${a.purposes.map(p => esc(PURPOSE[p] || p)).join('<br>')}</td><td>${a.sources.map(x => esc(SOURCE[x] || x)).join(', ')}</td><td><code>${esc(a.provider)}/${esc(a.model)}</code><small>${a.credentialId ? `Key: ${esc(a.credentialLabel || 'organization key')}${a.credentialState && a.credentialState !== 'active' ? ` (${esc(a.credentialState)})` : ''} · ` : ''}Region ${esc(a.region)} · ${esc(a.retention)}</small></td><td><small>${esc(a.createdBy || '')}</small></td><td>${owner && a.state === 'active' ? kit.button({ label: 'Revoke', variant: 'danger', size: 'sm', action: 'revoke', extra: `data-id="${esc(a.id)}"`, disabled }) : ''}</td></tr>`).join('');
    const table = rows ? `<div class="k-table-wrap"><table class="k-table"><thead><tr><th>State</th><th>Purposes</th><th>Sources</th><th>Provider, region, retention</th><th>Approved by</th><th><span class="sr-only">Action</span></th></tr></thead><tbody>${rows}</tbody></table></div>`
      : kit.emptyState({ ic: 'shield', title: 'No approvals for this project', description: owner ? 'Approve sources below before anyone can run a review.' : 'Ask an organization owner to approve sources for this project.' });
    const form = owner ? `<form id="approval-form" class="approval-form"><fieldset ${disabled ? 'disabled' : ''}><legend>New approval</legend>
      <div class="checks"><span class="group-label">Purposes</span>${Object.entries(PURPOSE).map(([v, l]) => kit.checkbox({ label: l, name: 'purposes', value: v, checked: v === 'gap_review' })).join('')}</div>
      <div class="checks"><span class="group-label">Source types</span>${Object.entries(SOURCE).map(([v, l]) => kit.checkbox({ label: l, name: 'sources', value: v, checked: v !== 'assessment' })).join('')}</div>
      ${this.bindingFields()}
      ${kit.field({ label: 'Provider retention policy you accept', name: 'retention', maxlength: 200, placeholder: 'e.g. Provider standard retention per our agreement', extra: 'id="retention"' })}
      ${kit.button({ label: 'Approve sources', variant: 'secondary', type: 'submit', icon: 'shield' })}</fieldset></form>`
      : '<p class="fine">Only organization owners can create or revoke approvals.</p>';
    return `<section class="screen-card" aria-labelledby="approvals-title"><div class="screen-head"><div><h2 id="approvals-title">Source approvals</h2><p>An approval names the project, purposes, source types, provider, model, region and retention policy. Runs re-check it every time.</p></div></div>${table}${form}</section>`;
  }
  /** Provider for a new approval: the server-configured provider, or one of the organization's own keys and an exact model. */
  bindingFields() {
    const s = this.client.status, cred = this.credentials.find(c => c.id === this.binding);
    // Short option labels: the select must fit a 360px card; the model and key hint are shown below the choice.
    const options = [...(s.provider ? [['env', `Server (${s.provider})`]] : []), ...this.credentials.map(c => [c.id, `${c.label} (${c.provider})`])];
    if (!options.length) return `<p class="fine">No provider is available. <a href="/workspace/assistant/providers">Add an organization key</a> first.</p>`;
    const choose = pick({ label: 'Provider', id: 'binding', name: 'binding', options, value: this.binding });
    if (!cred) return `${choose}<p class="fine">Provider and model: <code>${esc(s.provider)}/${esc(s.model)}</code> (fixed by server configuration)</p>${kit.select({ label: 'Processing region', name: 'region', id: 'region', options: s.regions.map(r => [r, r]) })}`;
    return `${choose}${kit.field({ label: 'Exact model id (no fallback)', name: 'model', value: cred.settings?.defaultModel || cred.settings?.deployment || '', maxlength: 200, hint: 'The approval binds this one model. A different model needs a new approval.', extra: 'id="model" spellcheck="false"' })}
      ${kit.select({ label: 'Declared processing region', name: 'region', id: 'region', options: (s.byokRegions || ['global']).map(r => [r, r]), hint: 'Recorded on the approval. Check the provider’s own terms for where it processes data.' })}`;
  }
  runCard() {
    const c = this.client, disabled = this.busy || Boolean(c.pending) || c.projectRole === 'VIEWER';
    const active = c.approvals.filter(a => a.state === 'active' && a.purposes.includes(this.purpose));
    const assessments = (c.project?.assessments || []).map(a => [a.id, `${a.id} · ${a.status} · ${a.stage}`]).reverse();
    const viewer = c.projectRole === 'VIEWER' ? '<p class="fine">Viewers can read drafts but cannot start runs.</p>' : '';
    return `<section class="screen-card" aria-labelledby="run-title"><div class="screen-head"><div><h2 id="run-title">Request a draft</h2><p>The server builds the request only from the approved records of this project. You can add a short note; there is no free-form prompt.</p></div></div>${viewer}
      <form id="run-form"><fieldset ${disabled ? 'disabled' : ''}>
      ${pick({ label: 'Purpose', id: 'purpose', name: 'purpose', options: Object.entries(PURPOSE), value: this.purpose })}
      ${pick({ label: 'Approval', id: 'approvalId', name: 'approvalId', options: active.length ? active.map(a => [a.id, `${a.sources.map(x => SOURCE[x]).join(', ')} · ${a.region}`]) : [['', 'No active approval for this purpose']], value: '' })}
      ${this.purpose === 'assessment_explanation' ? pick({ label: 'Saved assessment', id: 'assessmentId', name: 'assessmentId', options: assessments.length ? assessments : [['', 'No saved assessments']], value: '' }) : ''}
      ${kit.field({ label: 'Note for the reviewer (optional, untrusted)', name: 'note', textarea: true, rows: 2, maxlength: 500, required: false, extra: 'id="note"' })}
</fieldset></form></section>`;
  }
  runsCard() {
    const c = this.client;
    const items = c.runs.map(r => `<li><button type="button" class="run-link ${c.run?.id === r.id ? 'current' : ''}" data-action="open-run" data-id="${esc(r.id)}">${kit.badge(r.status, STATUS_TONE[r.status])}<span>${esc(PURPOSE[r.purpose])}${r.assessmentId ? ` · ${esc(r.assessmentId)}` : ''}</span><small>${esc(new Date(r.createdAt).toLocaleString())} · ${esc(r.createdBy)} · ${r.itemCount} item(s)${r.issueCount ? ` · ${r.issueCount} flagged` : ''}</small></button></li>`).join('');
    return `<section class="screen-card" aria-labelledby="runs-title"><div class="screen-head"><div><h2 id="runs-title">Recent runs</h2><p>Latest 20 for this project.</p></div>${kit.button({ label: 'Refresh', variant: 'ghost', size: 'sm', icon: 'refresh', action: 'refresh', disabled: this.busy })}</div>${items ? `<ul class="runs">${items}</ul>` : '<p class="muted">No runs yet.</p>'}</section>`;
  }
  cite(c) { return `<a class="cite" href="#src-${esc(c.recordId)}">${esc(c.recordId)} v${c.revision}${c.criterion ? ` · ${esc(c.criterion)}` : ''}</a>`; }
  decisionControls(item) {
    const d = this.client.run.decisions.find(x => x.itemId === item.id);
    if (d) return `<p class="decided">${kit.badge(`Your team ${d.decision}`, DECISION_TONE[d.decision])}<small>${esc(d.decidedBy)} · ${esc(new Date(d.decidedAt).toLocaleString())}</small></p>`;
    if (this.client.projectRole === 'VIEWER') return '';
    const disabled = this.busy || Boolean(this.client.pending), extra = `data-item="${esc(item.id)}"`;
    return `<div class="screen-row">${kit.button({ label: 'Accept', variant: 'secondary', size: 'sm', action: 'decide', extra: `${extra} data-decision="accepted"`, disabled })}${item.proposedRequirement ? kit.button({ label: 'Edit', variant: 'secondary', size: 'sm', action: 'decide', extra: `${extra} data-decision="edited"`, disabled }) : ''}${kit.button({ label: 'Reject', variant: 'ghost', size: 'sm', action: 'decide', extra: `${extra} data-decision="rejected"`, disabled })}</div>`;
  }
  sourcesPanel(run) {
    const p = this.client.project, find = (list, id) => (list || []).find(x => x.id === id);
    const rows = run.sourceRefs.map(ref => {
      const record = ref.type === 'requirements' ? find(p.requirements, ref.recordId) : ref.type === 'designs' ? find(p.designs, ref.recordId) : ref.type === 'tests' ? find(p.testCases, ref.recordId) : find(p.assessments, ref.recordId);
      const now = record ? (record.revision ?? (ref.type === 'assessment' ? record.projectRevision : 1)) : null;
      const changed = record && now !== ref.revision ? kit.badge(`now v${now}`, 'warn') : '';
      return `<li id="src-${esc(ref.recordId)}" tabindex="-1"><strong>${esc(ref.recordId)}</strong> <small>v${ref.revision} sent</small> ${changed}<span>${esc(record?.title || record?.status || 'Record no longer present')}</span></li>`;
    }).join('');
    return `<details class="sources" open><summary>Records sent to the provider (${run.sourceRefs.length})</summary><p class="fine">Only identifiers and revisions are stored with the run. The text shown is the current record from the workflow.</p><ul>${rows}</ul></details>`;
  }
  runDetail() {
    const run = this.client.run; if (!run) return '';
    const o = run.output, fake = o?.fake || run.provider === 'fake';
    const issues = run.issues.length ? kit.alert({ tone: run.status === 'completed' ? 'warn' : 'bad', role: 'status', title: run.status === 'completed' ? 'Some draft items were removed' : 'No usable draft',
      body: `<ul class="issues">${run.issues.map(i => `<li><code>${esc(i.code)}</code> ${esc(i.message || '')}</li>`).join('')}</ul>` }) : '';
    let body = '';
    if (o && run.purpose === 'gap_review') {
      body = o.suggestions.length ? `<ol class="drafts">${o.suggestions.map(s => `<li class="draft" data-item="${esc(s.id)}"><div class="draft-head">${kit.badge(KIND[s.kind] || s.kind, 'info')}<strong>${esc(s.title)}</strong></div><p>${esc(s.rationale)}</p>
        ${s.proposedRequirement ? `<div class="proposal"><span class="group-label">Proposed requirement (draft)</span><p><strong>${esc(s.proposedRequirement.title)}</strong></p><p>${esc(s.proposedRequirement.acceptance)}</p></div>` : ''}
        <p class="cites">Cites ${s.citations.map(c => this.cite(c)).join(' ')}</p>${this.editing === s.id ? this.editForm(s) : this.decisionControls(s)}</li>`).join('')}</ol>` : '<p class="muted">No gaps were suggested.</p>';
    } else if (o) {
      body = `<p class="summary">${esc(o.summary)}</p><p>Saved assessment status: ${kit.badge(o.statedStatus, o.statedStatus === 'Ready' ? 'good' : o.statedStatus === 'Blocked' ? 'bad' : 'warn')}</p>
        <ol class="drafts">${o.points.map(x => `<li class="draft" data-item="${esc(x.id)}"><p>${esc(x.text)}</p><p class="cites">Cites ${x.citations.map(c => this.cite(c)).join(' ')}</p>${this.decisionControls(x)}</li>`).join('')}</ol>`;
    }
    return `<section class="screen-card run-detail" aria-labelledby="run-detail-title"><div class="screen-head"><div><h2 id="run-detail-title">${esc(PURPOSE[run.purpose])} ${kit.badge(run.status, STATUS_TONE[run.status])}</h2><p>${esc(run.provider)} · <code>${esc(run.model)}</code> · region ${esc(run.region)} · ${esc(new Date(run.createdAt).toLocaleString())} · ~${run.tokenEstimate} tokens estimated</p></div></div>
      ${kit.alert({ tone: 'info', role: 'note', title: fake ? 'FAKE PROVIDER OUTPUT · AI draft' : 'AI draft', body: esc(DRAFT_LABEL) })}${issues}${body}
      ${o?.limitations ? `<p class="fine">Limitations stated by the draft: ${esc(o.limitations)}</p>` : ''}${this.prefillForm()}${this.sourcesPanel(run)}</section>`;
  }
  editForm(s) {
    return `<form id="edit-form" class="edit-form"><fieldset ${this.busy ? 'disabled' : ''}><legend>Edit before recording</legend>${kit.field({ label: 'Title', name: 'title', value: s.proposedRequirement.title, maxlength: 160 })}${kit.field({ label: 'Acceptance', name: 'acceptance', value: s.proposedRequirement.acceptance, textarea: true, rows: 3, maxlength: 2000 })}<div class="screen-row">${kit.button({ label: 'Record edit', variant: 'secondary', size: 'sm', type: 'submit' })}${kit.button({ label: 'Cancel', variant: 'ghost', size: 'sm', action: 'cancel-edit' })}</div></fieldset></form>`;
  }
  prefillForm() {
    if (!this.prefill) return '';
    return `<form id="requirement-form" class="prefill"><fieldset ${this.busy ? 'disabled' : ''}><legend>New requirement (prefilled from ${esc(this.prefill.itemId)})</legend><p class="fine">Saving uses the normal workflow command with your own permissions. Nothing is saved until you choose Save requirement.</p>
      ${kit.field({ label: 'Title', name: 'title', value: this.prefill.title, maxlength: 160 })}${kit.field({ label: 'Acceptance criteria', name: 'acceptance', value: this.prefill.acceptance, textarea: true, rows: 3, maxlength: 2000 })}
      <div class="screen-row">${kit.button({ label: 'Save requirement', variant: 'secondary', size: 'sm', type: 'submit' })}${kit.button({ label: 'Discard', variant: 'ghost', size: 'sm', action: 'discard-prefill' })}</div></fieldset></form>`;
  }
  render() {
    const c = this.client, disabled = this.busy || Boolean(c.pending);
    this.slot('actions', this.api.authenticated ? kit.button({ label: 'Sign out', variant: 'ghost', size: 'sm', icon: 'logout', action: 'logout' }) : '');
    this.slot('footer', '<span>Drafts for humans. Approved sources only. Nothing applied automatically.</span><a href="/workspace">Back to engineering workspace →</a>');
    const focusable = html => html.replace('<div class="k-alert', '<div tabindex="-1" class="k-alert');
    const failure = this.error ? focusable(kit.alert({ tone: 'bad', role: 'alert', body: esc(this.error) })) : '';
    const retry = c.pending ? kit.alert({ tone: 'warn', role: 'status', title: 'Request not confirmed.', body: 'Retry the original request; the server returns the same result instead of running twice.', action: kit.button({ label: 'Retry original request', variant: 'secondary', size: 'sm', action: 'retry' }) }) : '';
    const pickers = `<section class="screen-card screen-grid">${pick({ label: 'Organization', id: 'org', name: 'org', options: [['', 'Choose an organization'], ...this.orgs.map(o => [o.id, o.name])], value: c.orgId || '', disabled })}
      ${c.status ? pick({ label: 'Project', id: 'project', name: 'project', options: [['', 'Choose a project'], ...c.projects.map(p => [p.id, p.name])], value: c.projectId || '', disabled }) : ''}</section>`;
    let body = `${pickers}`;
    if (c.unavailable) body += `<section class="screen-card">${kit.emptyState({ ic: 'shield', title: 'AI drafts are not available', description: c.unavailable })}</section>`;
    if (c.status) body += this.statusCard();
    if (c.project) body += `${this.approvalsCard()}<div class="screen-grid">${this.runCard()}${this.runsCard()}</div>${this.runDetail()}`;
    if (this.phase === 'loading') body = this.loading();
    else if (this.phase === 'signedout') body = this.signedOutCard('Sign in to use AI drafts', 'You need membership in an organization and access to a project.');
    this.paint(`${this.hero('WORKSPACE / AI DRAFTS', 'Approved-source AI drafts.', 'Gap reviews and assessment explanations built only from records an owner approved. Every result is a draft for a person to accept, edit or reject.', 'Never applied automatically.', c.project ? kit.button({ label: 'Run review', variant: 'primary', type: 'submit', icon: 'sparkles', disabled: disabled || c.projectRole === 'VIEWER' || !c.approvals.some(a => a.state === 'active' && a.purposes.includes(this.purpose)), extra: 'form="run-form"' }) : '')}${kit.alert({ tone: 'info', role: 'note', body: esc(DRAFT_LABEL) })}${failure}${retry}${body}`);
  }
  tourSteps() {
    return [
      { id: 'status', target: '[aria-labelledby="ai-status"]', icon: 'gauge', title: 'Provider and budget', text: 'Which provider and model will answer, and how much of the daily budget is used. If it says fake provider, drafts come from a test adapter, not a real language model.' },
      { id: 'approvals', target: '[aria-labelledby="approvals-title"]', icon: 'shield', title: 'Source approvals', text: 'An approval names which project records an AI run may read, with provider, model, region and retention. Without an active approval nobody can run a draft.', byRole: { VIEWER: 'You can read the approvals for this project. Only an organization Owner creates or revokes them; ask an Owner if a source should be approved.', CONTRIBUTOR: 'You can read the approvals for this project. Only an organization Owner creates or revokes them; ask an Owner if a source should be approved.', REVIEWER: 'You can read the approvals for this project. Only an organization Owner creates or revokes them; ask an Owner if a source should be approved.', ADMIN: 'You can read the approvals for this project. Only an organization Owner creates or revokes them.' } },
      { id: 'approve', target: '#approval-form', icon: 'check', roles: ['OWNER'], title: 'Approve sources', text: 'As an Owner you choose the purposes, source types, provider, model, region and retention, then save. Approve the smallest set that is needed; you can revoke it later.' },
      { id: 'run', target: '[aria-labelledby="run-title"]', icon: 'sparkles', title: 'Request a draft', text: 'Choose a purpose and run it. If Run review is disabled, your role, the approval or the budget does not allow it right now. Viewers can read results but changes to project records need a Contributor.', byRole: { VIEWER: 'Viewers can read AI results but cannot change project records; saving anything from a draft needs a Contributor. If Run review is disabled, your role or the approval does not allow it.' } },
      { id: 'runs', target: '[aria-labelledby="runs-title"]', icon: 'history', title: 'Recent runs', text: 'Each run with its status. Open one to read the draft, see its citations, and decide per suggestion to accept, edit or reject. A decision records only that decision.' }
    ];
  }
}
if (!customElements.get('navyix-assistant')) customElements.define('navyix-assistant', NavyixAssistant);
