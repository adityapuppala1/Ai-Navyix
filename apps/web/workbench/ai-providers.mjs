import { BrowserWorkspace } from './client.mjs';
import { AiAdminClient } from './ai-client.mjs';
import { kit } from './ui-kit.mjs';
import { NavyixScreen } from './screen.mjs';
import { PROVIDER_LOGOS } from './provider-logos.mjs';
const esc = kit.esc;
const STATE_TONE = { active: 'good', disabled: 'warn' };
/** Logo tile: CC0 simple-icons path data embedded at build time, or a neutral monogram. Decorative (the name is beside it). */
export function providerLogo(id, size = 28) {
  const l = PROVIDER_LOGOS[id];
  if (l?.path) return `<span class="logo" aria-hidden="true"><svg viewBox="0 0 24 24" width="${size}" height="${size}" focusable="false"><path d="${esc(l.path)}"></path></svg></span>`;
  return `<span class="logo mono" aria-hidden="true">${esc(l?.monogram || String(id).slice(0, 2))}</span>`;
}
const pick = ({ label, id, name, options, value, disabled = false }) => `<div class="field k-field"><label for="${id}">${label}</label><select class="k-input" id="${id}" name="${name}" ${disabled ? 'disabled' : ''}>${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;

/**
 * AI providers (bring your own key). Owners and admins add an organization key for a provider, test the connection,
 * pick a default model and manage the key. Keys are sent once and never shown again: only a masked hint returns.
 * Configuring a key never enables a run; an owner approval naming the credential and exact model is still required.
 */
class NavyixAiProviders extends NavyixScreen {
  constructor() {
    super(); this.screenKey = 'aiproviders'; this.screenLabel = 'AI providers'; this.screenSheet = 'ai-providers.css'; this.screenIntro = 'AI providers is where an organization connects its own AI key or an allowed local runtime. Keys are encrypted and never shown again; connecting a provider does not by itself allow any AI run.';
    this.phase = 'loading'; this.error = ''; this.busy = false; this.orgs = []; this.orgId = ''; this.catalogue = null; this.credentials = null;
    this.forbidden = false; this.choice = null; this.step = 'choose'; this.created = null; this.test = null; this.initialization = 0;
    this.api = new BrowserWorkspace({ onSessionLost: () => this.signedOut() }); this.client = new AiAdminClient(this.api);
    this.shadowRoot.addEventListener('click', e => { void this.click(e); });
    this.shadowRoot.addEventListener('submit', e => { void this.submit(e); });
    this.shadowRoot.addEventListener('change', e => this.change(e));
  }
  connectedCallback() { if (this.started) return; this.started = true; this.render(); void this.initialize(); }
  disconnectedCallback() { this.started = false; this.signedOut(); }
  signedOut() { this.initialization++; this.busy = false; this.api.generation++; this.api.clear(); this.orgs = []; this.credentials = null; this.catalogue = null; this.phase = 'signedout'; this.render(); }
  async initialize() {
    const attempt = ++this.initialization, generation = this.api.generation;
    const current = () => attempt === this.initialization && generation === this.api.generation && this.isConnected;
    try {
      if (!await this.api.init()) { if (current()) { this.phase = 'signedout'; this.render(); } return; }
      if (!current()) return;
      this.phase = 'ready';
      const page = await this.api.request('api/me/organizations?limit=50'); this.api.assertCurrent(generation);
      this.orgs = Array.isArray(page.organizations) ? page.organizations : [];
      if (this.orgs.length === 1) await this.load(this.orgs[0].id);
    } catch (e) { if (current() && e.code !== 'STALE_CONTEXT') this.error = e.message; }
    if (current()) this.render();
  }
  async load(orgId) {
    this.orgId = orgId; this.client.bind(orgId); this.forbidden = false; this.credentials = null; this.resetFlow();
    this.catalogue = await this.client.catalogue();
    try { this.credentials = (await this.client.credentials()).credentials; }
    catch (e) { if (e.status === 403 || e.status === 404) { this.forbidden = true; return; } throw e; }
  }
  resetFlow() { this.choice = null; this.step = 'choose'; this.created = null; this.test = null; }
  async task(work) {
    if (this.busy || this.phase !== 'ready') return;
    this.busy = true; this.error = ''; const generation = this.api.generation; this.render();
    try { return await work(); }
    catch (e) { if (generation === this.api.generation && e.code !== 'STALE_CONTEXT') this.error = e.message; }
    finally { if (generation === this.api.generation && this.isConnected) { this.busy = false; this.render(); this.main?.querySelector('[role="alert"]')?.focus(); } }
  }
  change(event) {
    if (event.target.id === 'org' && event.target.value) void this.task(() => this.load(event.target.value));
  }
  entry(id) { return this.catalogue?.providers.find(p => p.id === id); }
  async click(event) {
    const b = event.target.closest('[data-action]'); if (!b || b.disabled || this.busy) return;
    const a = b.dataset.action, id = b.dataset.id;
    if (a === 'theme') return;
    if (a === 'logout') { await this.task(async () => { await this.api.logout(); this.signedOut(); }); return; }
    if (a === 'choose') { this.choice = b.dataset.provider; this.step = 'form'; this.created = null; this.test = null; this.render(); this.main.querySelector('#setup-form input, #setup-form select')?.focus(); return; }
    if (a === 'cancel-setup') { this.resetFlow(); this.render(); return; }
    if (a === 'test') { await this.task(async () => { this.test = { id, ...(await this.client.testCredential(id)) }; this.notify(this.test.ok ? 'Connection works' : 'Connection failed', this.test.ok ? `HTTP ${this.test.status ?? '—'} in ${this.test.latencyMs ?? '—'} ms.` : this.test.message, this.test.ok ? 'good' : 'bad'); }); return; }
    if (a === 'rotate') {
      const key = await this.askKey(); if (!key) return;
      await this.task(async () => { await this.client.rotateCredential(id, key); await this.reload(); this.notify('Key rotated', 'The previous key was replaced. Recorded in the audit log.', 'good'); });
      return;
    }
    if (a === 'disable' || a === 'enable' || a === 'delete') {
      const copy = { disable: ['Disable this key?', 'Runs under approvals that use it are refused until you enable it again.', 'Disable key', 'danger'],
        enable: ['Enable this key?', 'Approvals that name it can run again.', 'Enable key', 'primary'],
        delete: ['Delete this key?', 'The encrypted key is erased and cannot be recovered. Approvals that use it stop working. Usage history stays.', 'Delete key', 'danger'] }[a];
      const ok = await this.ui.openDialog({ title: copy[0], eyebrow: 'CONFIRM', size: 'sm', initialFocus: '[data-k-result="0"]', body: `<p>${esc(copy[1])}</p>`,
        actions: [{ label: 'Cancel', value: false }, { label: copy[2], value: true, variant: copy[3] }] });
      if (ok !== true) return;
      await this.task(async () => { await this.client.changeCredential(id, a); if (this.test?.id === id) this.test = null; await this.reload(); this.notify(`Key ${a}d`, 'Recorded in the audit log.', 'good'); });
    }
  }
  async askKey() {
    const fieldId = `rotate-${Date.now()}`;
    const pending = this.ui.openDialog({ title: 'Rotate API key', eyebrow: 'NEW KEY', size: 'sm', initialFocus: `#${fieldId}`,
      body: `<label class="field k-field">New API key<input class="k-input" id="${fieldId}" type="password" autocomplete="new-password" spellcheck="false" maxlength="512"></label><p class="fine">Sent once over this session and stored encrypted. It is never shown again.</p>`,
      actions: [{ label: 'Cancel', value: false }, { label: 'Rotate key', value: true, variant: 'primary' }] });
    // The dialog element is removed when it closes; keep the input reference and clear it after reading.
    const input = this.ui.openDialog.last?.querySelector(`#${fieldId}`);
    const ok = await pending, value = input?.value || '';
    if (input) input.value = '';
    return ok === true ? value : '';
  }
  async reload() { this.credentials = (await this.client.credentials()).credentials; }
  async submit(event) {
    const form = event.target; if (!['setup-form', 'model-form'].includes(form.id)) return;
    event.preventDefault();
    const data = new FormData(form);
    if (form.id === 'setup-form') {
      const e = this.entry(this.choice), settings = {};
      for (const k of ['resource', 'deployment', 'apiVersion', 'baseUrl']) if (data.get(k)) settings[k] = String(data.get(k)).trim();
      const value = { provider: e.id, label: String(data.get('label') || e.name).trim(), settings, ...(data.get('apiKey') ? { apiKey: String(data.get('apiKey')) } : {}) };
      form.querySelector('[name="apiKey"]')?.setAttribute('value', ''); form.reset();
      await this.task(async () => {
        this.created = await this.client.createCredential(value);
        await this.reload(); this.step = 'test';
        this.test = { id: this.created.credentialId, ...(await this.client.testCredential(this.created.credentialId)) };
        this.step = this.test.ok ? 'model' : 'test';
        this.notify('Key saved (encrypted)', this.test.ok ? 'Connection works. Pick a default model.' : 'Saved, but the connection test failed. Check the details below.', this.test.ok ? 'good' : 'warn');
      });
    } else {
      const model = String(data.get('model') || '');
      await this.task(async () => { await this.client.setModel(this.created.credentialId, model); await this.reload(); this.resetFlow();
        this.notify('Provider ready', 'Next, an owner creates an approval naming this key and model on the AI drafts screen. The key alone never enables a run.', 'good'); });
    }
  }
  grid() {
    const c = this.catalogue; if (!c) return '';
    const tile = p => `<li><button type="button" class="tile ${this.choice === p.id ? 'on' : ''}" data-action="choose" data-provider="${esc(p.id)}" aria-pressed="${this.choice === p.id}" ${this.busy || (p.local && !c.localEndpoints.length) ? 'disabled' : ''}>${providerLogo(p.id)}<span class="tile-name">${esc(p.name)}</span><small>${p.local ? 'Local runtime' : esc(p.auth)}</small></button></li>`;
    const hosted = c.providers.filter(p => !p.local), local = c.providers.filter(p => p.local);
    const localNote = c.localEndpoints.length ? `<p class="fine">Allowed local origins: ${c.localEndpoints.map(o => `<code>${esc(o)}</code>`).join(', ')}</p>` : kit.alert({ tone: 'info', role: 'note', title: 'Local runtimes are off', body: esc(c.localEndpointsHint) });
    return `<section class="screen-card" aria-labelledby="grid-title"><div class="screen-head"><div><h2 id="grid-title">1. Choose a provider</h2><p>Each provider uses its own documented API. Logos identify the provider only and are trademarks of their owners.</p></div></div>
      <h3 class="group">Hosted</h3><ul class="tiles">${hosted.map(tile).join('')}</ul><h3 class="group">Local</h3>${localNote}<ul class="tiles">${local.map(tile).join('')}</ul>
      ${c.notBuilt.length ? `<p class="fine">Not available yet: ${c.notBuilt.map(n => `${esc(n.name)} (${esc(n.reason)})`).join('; ')}</p>` : ''}</section>`;
  }
  setupForm() {
    const e = this.entry(this.choice); if (!e || this.step === 'choose') return '';
    if (this.step !== 'form') return this.testCard();
    const f = new Set(e.fields), key = f.has('apiKey') || f.has('optionalApiKey');
    const local = e.local ? pick({ label: 'Runtime base URL (from the server allowlist)', id: 'baseUrl', name: 'baseUrl', options: this.catalogue.localEndpoints.map(o => [o, o]), value: '' }) : '';
    const azure = f.has('resource') ? `${kit.field({ label: 'Resource endpoint', name: 'resource', placeholder: 'https://my-resource.openai.azure.com', maxlength: 200, hint: 'Must end in .openai.azure.com or .services.ai.azure.com.' })}
      ${kit.field({ label: 'Deployment name', name: 'deployment', maxlength: 64 })}${kit.field({ label: 'API version', name: 'apiVersion', value: 'v1', maxlength: 40, hint: 'v1 (current GA) or a dated version such as 2024-10-21.' })}` : '';
    return `<section class="screen-card" aria-labelledby="form-title"><div class="screen-head"><div class="head-logo">${providerLogo(e.id, 32)}<div><h2 id="form-title">2. Connect ${esc(e.name)}</h2><p><a href="${esc(e.docs)}" rel="noopener noreferrer" target="_blank">Provider API documentation</a> · auth: ${esc(e.auth)}</p></div></div></div>
      <form id="setup-form" autocomplete="off"><fieldset ${this.busy ? 'disabled' : ''}>
      ${kit.field({ label: 'Label', name: 'label', value: e.name, maxlength: 80 })}${azure}${local}
      ${key ? kit.field({ label: f.has('optionalApiKey') ? 'API token (optional)' : 'API key', name: 'apiKey', type: 'password', required: f.has('apiKey'), maxlength: 512, extra: 'autocomplete="new-password" spellcheck="false"', hint: 'Encrypted on the server (AES-256-GCM). Never shown again; only the last four characters are displayed.' }) : ''}
      <div class="screen-row">${kit.button({ label: 'Save and test connection', variant: 'primary', type: 'submit', icon: 'shield' })}${kit.button({ label: 'Cancel', variant: 'ghost', action: 'cancel-setup' })}</div></fieldset></form></section>`;
  }
  testCard() {
    const t = this.test, e = this.entry(this.choice); if (!t) return '';
    const facts = `<dl class="facts"><div><dt>Result</dt><dd>${kit.badge(t.ok ? 'Connected' : 'Failed', t.ok ? 'good' : 'bad')}</dd></div><div><dt>HTTP status</dt><dd>${esc(t.status ?? '—')}</dd></div><div><dt>Latency</dt><dd>${esc(t.latencyMs ?? '—')} ms</dd></div>${t.requestId ? `<div><dt>Request id</dt><dd><code>${esc(t.requestId)}</code></dd></div>` : ''}</dl>`;
    const err = t.ok ? '' : kit.alert({ tone: 'bad', role: 'status', title: esc(t.message || 'The provider refused the request.'), body: t.providerMessage ? `Provider said: ${esc(t.providerMessage)}` : '' });
    const models = t.ok && this.step === 'model' ? `<form id="model-form"><fieldset ${this.busy ? 'disabled' : ''}>${pick({ label: '3. Pick the default model', id: 'model', name: 'model', options: t.models.map(m => [m.id, `${m.name || m.id}${m.contextWindow ? ` · ${m.contextWindow.toLocaleString()} token context` : ''}${m.curated ? ' (curated list)' : ''}`]), value: e?.defaultModel || t.models[0]?.id })}
      ${t.note ? `<p class="fine">${esc(t.note)}</p>` : ''}<div class="screen-row">${kit.button({ label: 'Save provider', variant: 'primary', type: 'submit' })}</div></fieldset></form>` : '';
    return `<section class="screen-card" aria-labelledby="test-title"><div class="screen-head"><div><h2 id="test-title">Connection test${e ? ` · ${esc(e.name)}` : ''}</h2><p>A minimal real call: the provider's model list (or a 16-token fixed request when no list exists). No organization data is sent.</p></div></div>${facts}${err}${models}
      ${t.ok ? '' : `<div class="screen-row">${kit.button({ label: 'Test again', variant: 'secondary', action: 'test', extra: `data-id="${esc(t.id)}"` })}${kit.button({ label: 'Done', variant: 'ghost', action: 'cancel-setup' })}</div>`}</section>`;
  }
  list() {
    if (!this.credentials) return '';
    const disabled = this.busy;
    const rows = this.credentials.map(c => { const e = this.entry(c.provider);
      return `<tr><td><span class="who">${providerLogo(c.provider, 20)}<span><strong>${esc(c.label)}</strong><small>${esc(e?.name || c.provider)}</small></span></span></td><td>${c.keyHint ? `<code>${esc(c.keyHint)}</code>` : '<small>No key</small>'}</td><td>${kit.badge(c.state, STATE_TONE[c.state])}</td><td><code class="model" title="${esc(c.settings?.defaultModel || c.settings?.deployment || '')}">${esc(c.settings?.defaultModel || c.settings?.deployment || '—')}</code></td><td><small>${esc(c.createdBy || '')}<br>${esc(new Date(c.rotatedAt || c.createdAt).toLocaleDateString())}${c.rotatedAt ? ' (rotated)' : ''}</small></td>
        <td class="k-end"><div class="screen-row end">${kit.button({ label: 'Test', variant: 'secondary', size: 'sm', action: 'test', extra: `data-id="${esc(c.id)}"`, disabled: disabled || c.state !== 'active' })}${c.hasKey ? kit.button({ label: 'Rotate', variant: 'ghost', size: 'sm', action: 'rotate', extra: `data-id="${esc(c.id)}"`, disabled }) : ''}${kit.button({ label: c.state === 'active' ? 'Disable' : 'Enable', variant: 'ghost', size: 'sm', action: c.state === 'active' ? 'disable' : 'enable', extra: `data-id="${esc(c.id)}"`, disabled })}${kit.button({ label: 'Delete', variant: 'danger', size: 'sm', action: 'delete', extra: `data-id="${esc(c.id)}"`, disabled })}</div></td></tr>`; }).join('');
    const test = this.test && this.step === 'choose' ? this.testCard() : '';
    return `<section class="screen-card" aria-labelledby="keys-title"><div class="screen-head"><div><h2 id="keys-title">Organization keys</h2><p>Keys are encrypted at rest and never returned to any browser. Every change is audited.</p></div></div>
      ${rows ? `<div class="k-table-wrap"><table class="k-table"><caption class="sr-only">Organization provider keys</caption><thead><tr><th scope="col">Provider</th><th scope="col">Key</th><th scope="col">State</th><th scope="col">Default model</th><th scope="col">Added by</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>${rows}</tbody></table></div>`
        : kit.emptyState({ ic: 'shield', title: 'No provider keys yet', description: 'Choose a provider below to add your organization’s own key.' })}</section>${test}`;
  }
  render() {
    this.slot('actions', this.api.authenticated ? kit.button({ label: 'Sign out', variant: 'ghost', size: 'sm', icon: 'logout', action: 'logout' }) : '');
    this.slot('footer', '<span>Your keys, your providers. A key never enables a run without an owner approval.</span><a href="/workspace/assistant">AI drafts →</a>');
    const failure = this.error ? kit.alert({ tone: 'bad', role: 'alert', body: esc(this.error) }).replace('<div class="k-alert', '<div tabindex="-1" class="k-alert') : '';
    let body = `<section class="screen-card screen-grid">${pick({ label: 'Organization', id: 'org', name: 'org', options: [['', 'Choose an organization'], ...this.orgs.map(o => [o.id, o.name])], value: this.orgId, disabled: this.busy })}</section>`;
    if (this.catalogue && !this.catalogue.keysEnabled) body += `<section class="screen-card">${kit.emptyState({ ic: 'shield', title: 'Organization keys are off on this server', description: esc(this.catalogue.keysHint) })}</section>`;
    else if (this.forbidden) body += `<section class="screen-card">${kit.emptyState({ ic: 'shield', title: 'Owners and admins only', description: 'Only organization owners and admins can manage AI provider keys.' })}</section>`;
    else if (this.credentials) body += `${this.list()}${this.grid()}${this.setupForm()}`;
    if (this.phase === 'loading') body = this.loading();
    else if (this.phase === 'signedout') body = this.signedOutCard('Sign in to manage AI providers', 'Organization owners and admins can add provider keys.');
    this.paint(`${this.hero('WORKSPACE / AI PROVIDERS', 'Bring your own AI provider.', 'Connect your organization’s own key for a major provider, or a local runtime the operator allowed. Keys are encrypted and never shown again.', 'Approval is still required.')}${failure}${body}`);
  }
  tourSteps() {
    return [
      { id: 'choose', target: '[aria-labelledby="grid-title"]', icon: 'shield', title: 'Choose a provider', text: 'Pick one of the supported providers, or a local runtime your operator allowed. Logos only identify the provider. Nothing is sent anywhere until you save a key and run the connection test.' },
      { id: 'connect', target: '[aria-labelledby="form-title"]', icon: 'edit', title: 'Connect it', text: 'Paste the key and choose a model. The key is encrypted on the server and afterwards shown only as a short fingerprint. If this form is missing or disabled, your role cannot connect providers.', roles: ['OWNER', 'ADMIN'] },
      { id: 'test', target: '[aria-labelledby="test-title"]', icon: 'check', title: 'Connection test', text: 'Sends one small request to check that the key, model and region work. The result is the provider\u2019s status, not a judgement of answer quality.' },
      { id: 'keys', target: '[aria-labelledby="keys-title"]', icon: 'file', title: 'Organization keys', text: 'Every stored key by fingerprint and state. Remove a key when it should stop working; any run that depends on it stops.' }
    ];
  }
}
if (!customElements.get('navyix-ai-providers')) customElements.define('navyix-ai-providers', NavyixAiProviders);
