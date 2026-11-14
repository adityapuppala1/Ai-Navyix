import { BrowserWorkspace } from './client.mjs';
import { AiAdminClient } from './ai-client.mjs';
import { kit } from './ui-kit.mjs';
import { NavyixScreen } from './screen.mjs';
import { providerLogo } from './ai-providers.mjs';
const esc = kit.esc;
const OUTCOME_TONE = { succeeded: 'good', rejected: 'warn', failed: 'bad', revoked: 'warn', completion_failed: 'bad' };
const PURPOSE = { gap_review: 'Gap review', assessment_explanation: 'Assessment explanation', connection_test: 'Connection test' };
const FIELDS = ['occurredAt', 'projectName', 'actor', 'purpose', 'provider', 'model', 'credentialId', 'inputTokens', 'outputTokens', 'totalTokens', 'contextWindow',
  'estimatedCost', 'currency', 'latencyMs', 'httpStatus', 'providerRequestId', 'finishReason', 'outcome', 'errorCode', 'errorMessage', 'runId', 'valuesClamped'];
const num = v => v == null ? '—' : Number(v).toLocaleString();
const money = (v, c = 'USD') => v == null ? 'not priced' : `${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 })} ${esc(c || 'USD')}`;
const pick = ({ label, id, name, options, value, disabled = false }) => `<div class="field k-field"><label for="${id}">${label}</label><select class="k-input" id="${id}" name="${name}" ${disabled ? 'disabled' : ''}>${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
/** CSV in the browser from the JSON rows already shown (spreadsheet formula cells are neutralised). */
export function usageCsv(rows) {
  const cell = v => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [FIELDS.join(','), ...rows.map(r => FIELDS.map(f => cell(r[f])).join(','))].join('\n');
}
const isoDay = d => d.toISOString().slice(0, 10);

/** Inline SVG daily bar chart. Accessible name states the totals; the data table below has every value. */
function seriesChart(series, key, label) {
  if (!series.length) return '';
  const w = 640, h = 160, pad = 28, max = Math.max(1, ...series.map(d => d[key] || 0)), bw = Math.max(2, (w - pad * 2) / series.length - 4);
  const bars = series.map((d, i) => { const v = d[key] || 0, bh = Math.round((h - pad * 2) * v / max), x = pad + i * ((w - pad * 2) / series.length);
    return `<rect x="${x.toFixed(1)}" y="${h - pad - bh}" width="${bw.toFixed(1)}" height="${bh}" rx="2"><title>${esc(d.day)}: ${num(v)}</title></rect>`; }).join('');
  const total = series.reduce((t, d) => t + (d[key] || 0), 0);
  return `<figure class="chart"><figcaption>${esc(label)} per day</figcaption><svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)} per day from ${esc(series[0].day)} to ${esc(series.at(-1).day)}, total ${num(Math.round(total * 1e6) / 1e6)}, peak ${num(max)}" preserveAspectRatio="none">
    <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" class="axis"></line><text x="${pad}" y="${pad - 8}" class="tick">${num(max)}</text>
    <text x="${pad}" y="${h - 8}" class="tick">${esc(series[0].day)}</text><text x="${w - pad}" y="${h - 8}" class="tick end">${esc(series.at(-1).day)}</text><g class="bars">${bars}</g></svg></figure>`;
}
function breakdownList(items, label, logo) {
  if (!items.length) return '';
  const max = Math.max(1, ...items.map(i => i.calls));
  return `<section class="screen-card" aria-labelledby="bd-${esc(label)}"><h2 id="bd-${esc(label)}">By ${esc(label)}</h2><ul class="bd">${items.slice(0, 12).map(i => `<li><span class="bd-name">${logo ? providerLogo(i.key, 16) : ''}<code title="${esc(i.key)}">${esc(i.key)}</code></span>
    <span class="bd-bar"><meter min="0" max="${max}" value="${i.calls}" aria-label="${esc(i.key)}: ${i.calls} calls"></meter></span><span class="bd-num">${i.calls} calls · ${num(i.inputTokens + i.outputTokens)} tokens · ${money(i.estimatedCost)}${i.unpricedCalls ? ` (${i.unpricedCalls} not priced)` : ''} · ${Math.round(i.errorRate * 100)}% errors</span></li>`).join('')}</ul></section>`;
}

/** AI usage analytics (owner/admin). Rows are response metadata only; costs are estimates from the price table. */
class NavyixAiUsage extends NavyixScreen {
  constructor() {
    super(); this.screenKey = 'aiusage'; this.screenLabel = 'AI usage'; this.screenSheet = 'ai-usage.css'; this.screenIntro = 'AI usage lists every provider call as metadata: tokens, estimated cost, time taken and the response status. Prompts and answers are not stored here, and costs are estimates, not a bill.';
    this.phase = 'loading'; this.error = ''; this.busy = false; this.orgs = []; this.orgId = ''; this.data = null; this.prices = null; this.catalogue = null; this.forbidden = false;
    const to = new Date(), from = new Date(Date.now() - 29 * 86400000);
    this.filters = { from: isoDay(from), to: isoDay(to), provider: '', model: '', projectId: '', user: '', status: '' }; this.initialization = 0;
    this.api = new BrowserWorkspace({ onSessionLost: () => this.signedOut() }); this.client = new AiAdminClient(this.api);
    this.table = kit.createTable({ id: 'usage', label: 'AI calls', pageSize: 10, pageSizes: [10, 25, 50], placeholder: 'Search provider, model, project, user, status, request id…',
      rows: () => this.data?.rows || [], sort: { key: 'occurredAt', dir: 'desc' },
      searchKeys: ['provider', 'model', 'projectName', 'actor', 'outcome', 'providerRequestId', 'errorCode', 'finishReason', 'purpose'],
      empty: kit.emptyState({ ic: 'sparkles', title: 'No AI calls in this range', description: 'Calls appear here after a draft run or a connection test.' }),
      columns: [
        { key: 'occurredAt', label: 'Time', sortable: true, render: r => `<button type="button" class="link" data-action="detail" data-id="${esc(r.id)}">${esc(new Date(r.occurredAt).toLocaleString())}</button>` },
        { key: 'provider', label: 'Provider · model', sortable: true, render: r => `<span class="who">${providerLogo(r.provider, 16)}<span>${esc(r.provider)}<small><code title="${esc(r.model)}">${esc(r.model)}</code></small></span></span>` },
        { key: 'projectName', label: 'Project · user', sortable: true, render: r => `${esc(r.projectName || '—')}<small>${esc(r.actor || '')}</small>` },
        { key: 'totalTokens', label: 'Tokens in / out', sortable: true, align: 'end', sortValue: r => String(r.totalTokens ?? -1).padStart(12, '0'), render: r => `${num(r.inputTokens)} / ${num(r.outputTokens)}` },
        { key: 'estimatedCost', label: 'Est. cost', sortable: true, align: 'end', sortValue: r => String(Math.round((r.estimatedCost ?? -1) * 1e6)).padStart(16, '0'), render: r => money(r.estimatedCost, r.currency) },
        { key: 'latencyMs', label: 'Time taken', sortable: true, align: 'end', sortValue: r => String(r.latencyMs ?? -1).padStart(9, '0'), render: r => r.latencyMs == null ? '—' : `${num(r.latencyMs)} ms` },
        { key: 'httpStatus', label: 'HTTP', sortable: true, align: 'end', render: r => esc(r.httpStatus ?? '—') },
        { key: 'outcome', label: 'Status', sortable: true, render: r => kit.badge(r.outcome, OUTCOME_TONE[r.outcome]) }
      ] });
    this.shadowRoot.addEventListener('click', e => { void this.click(e); });
    this.shadowRoot.addEventListener('submit', e => { void this.submit(e); });
    this.shadowRoot.addEventListener('change', e => { if (e.target.id === 'org' && e.target.value) void this.task(() => this.load(e.target.value)); });
  }
  connectedCallback() { if (this.started) return; this.started = true; this.render(); void this.initialize(); }
  disconnectedCallback() { this.started = false; this.signedOut(); }
  signedOut() { this.initialization++; this.busy = false; this.api.generation++; this.api.clear(); this.orgs = []; this.data = null; this.phase = 'signedout'; this.render(); }
  onKitEvent(event) { if (this.table.handle(event)) this.table.refresh(this.main); }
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
  query() {
    const f = this.filters, q = {};
    if (f.from) q.from = new Date(`${f.from}T00:00:00`).toISOString();
    if (f.to) q.to = new Date(`${f.to}T23:59:59.999`).toISOString();
    for (const k of ['provider', 'model', 'projectId', 'user', 'status']) if (f[k]) q[k] = f[k];
    return q;
  }
  async load(orgId) {
    this.orgId = orgId; this.client.bind(orgId); this.forbidden = false; this.data = null;
    try {
      const [data, prices, catalogue] = await Promise.all([this.client.usage(this.query()), this.client.prices(), this.client.catalogue()]);
      this.data = data; this.prices = prices.prices; this.catalogue = catalogue; this.all = this.all?.orgId === orgId ? this.all : { orgId, rows: data.rows };
    } catch (e) { if (e.status === 403 || e.status === 404) { this.forbidden = true; return; } throw e; }
  }
  async task(work) {
    if (this.busy || this.phase !== 'ready') return;
    this.busy = true; this.error = ''; const generation = this.api.generation; this.render();
    try { return await work(); }
    catch (e) { if (generation === this.api.generation && e.code !== 'STALE_CONTEXT') this.error = e.message; }
    finally { if (generation === this.api.generation && this.isConnected) { this.busy = false; this.render(); this.main?.querySelector('[role="alert"]')?.focus(); } }
  }
  async submit(event) {
    const form = event.target; if (!['filters', 'price-form'].includes(form.id)) return;
    event.preventDefault();
    const d = new FormData(form);
    if (form.id === 'filters') {
      for (const k of Object.keys(this.filters)) this.filters[k] = String(d.get(k) || '').trim();
      if (this.filters.from && this.filters.to && this.filters.from > this.filters.to) { this.error = 'The start date must be on or before the end date.'; this.render(); return; }
      await this.task(async () => { this.data = await this.client.usage(this.query()); this.table.state.page = 1; });
      return;
    }
    const [provider, model] = String(d.get('target') || '').split('|');
    const value = { provider, model: model || String(d.get('model') || '').trim(), input: Number(d.get('input')), output: Number(d.get('output')), currency: 'USD', source: String(d.get('source') || '').trim() || undefined };
    await this.task(async () => { await this.client.setPrice(value); this.prices = (await this.client.prices()).prices; this.data = await this.client.usage(this.query());
      this.notify('Price saved', 'Applies to calls recorded from now on. Past rows keep the estimate made when they were recorded.', 'good'); });
  }
  async click(event) {
    const b = event.target.closest('[data-action]'); if (!b || b.disabled || this.busy) return;
    const a = b.dataset.action;
    if (a === 'logout') { await this.task(async () => { await this.api.logout(); this.signedOut(); }); return; }
    if (a === 'csv') { this.download(); return; }
    if (a === 'clear') { const t = this.filters; Object.assign(t, { provider: '', model: '', projectId: '', user: '', status: '' }); await this.task(async () => { this.data = await this.client.usage(this.query()); }); return; }
    if (a === 'detail') this.detail(b.dataset.id);
  }
  download() {
    const rows = this.data?.rows || [];
    const blob = new Blob([usageCsv(rows)], { type: 'text/csv;charset=utf-8' }), url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = `navyix-ai-usage-${this.filters.from}-to-${this.filters.to}.csv`;
    this.shadowRoot.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.notify('CSV exported', `${rows.length} row(s). Costs are estimates.`, 'good');
  }
  detail(id) {
    const r = this.data?.rows.find(x => x.id === id); if (!r) return;
    const row = (k, v) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`;
    const share = r.contextWindow && r.inputTokens != null ? `${(r.inputTokens / r.contextWindow * 100).toFixed(2)}% of ${num(r.contextWindow)}` : '—';
    const draft = r.runId && r.projectId ? `<a class="btn k-btn k-secondary k-sm" href="/workspace/assistant#run=${esc(r.projectId)}/${esc(r.runId)}">Open the stored draft</a>` : '<small>No draft (connection test or call failed before a run).</small>';
    void this.ui.drawer({ title: `${r.provider} · ${r.model}`, eyebrow: 'AI CALL', body: `<dl class="detail">
      ${row('Date and time', esc(new Date(r.occurredAt).toLocaleString()))}${row('Status', kit.badge(r.outcome, OUTCOME_TONE[r.outcome]))}${row('HTTP status code', esc(r.httpStatus ?? '—'))}
      ${row('Purpose', esc(PURPOSE[r.purpose] || r.purpose))}${row('Project', esc(r.projectName || '—'))}${row('User', esc(r.actor || '—'))}
      ${row('Provider', `${providerLogo(r.provider, 16)} ${esc(r.provider)}`)}${row('Model', `<code>${esc(r.model)}</code>`)}${row('Credential', r.credentialId ? `<code>${esc(r.credentialId)}</code>` : 'Server configuration')}
      ${row('Input tokens', num(r.inputTokens))}${row('Output tokens', num(r.outputTokens))}${row('Total tokens', num(r.totalTokens))}${row('Context window used', share)}
      ${row('Estimated cost', money(r.estimatedCost, r.currency))}${row('Time taken', r.latencyMs == null ? '—' : `${num(r.latencyMs)} ms`)}
      ${row('Provider request / response id', r.providerRequestId ? `<code>${esc(r.providerRequestId)}</code>` : '—')}${row('Finish reason', esc(r.finishReason || '—'))}
      ${row('Error', r.errorCode ? `<code>${esc(r.errorCode)}</code> ${esc(r.errorMessage || '')}` : '—')}</dl>
      <p class="fine">API response: only metadata is stored. Request and response bodies contain organization content and are not kept.</p>${draft}`, actions: [{ label: 'Close', value: true, variant: 'primary' }] });
  }
  filtersCard() {
    const rows = this.all?.rows || [], uniq = k => [...new Set(rows.map(r => r[k]).filter(Boolean))].sort();
    const projects = [...new Map(rows.filter(r => r.projectId).map(r => [r.projectId, r.projectName])).entries()];
    const f = this.filters, disabled = this.busy;
    return `<section class="screen-card"><form id="filters" class="filters"><fieldset ${disabled ? 'disabled' : ''}><legend class="sr-only">Filters</legend>
      ${kit.dateField({ label: 'From', name: 'from', value: f.from, id: 'from' })}${kit.dateField({ label: 'To', name: 'to', value: f.to, id: 'to' })}
      ${pick({ label: 'Provider', id: 'f-provider', name: 'provider', options: [['', 'All providers'], ...(this.catalogue?.providers || []).map(p => [p.id, p.name]), ['fake', 'Fake (lab)']], value: f.provider })}
      ${pick({ label: 'Model', id: 'f-model', name: 'model', options: [['', 'All models'], ...uniq('model').map(m => [m, m])], value: f.model })}
      ${pick({ label: 'Project', id: 'f-project', name: 'projectId', options: [['', 'All projects'], ...projects.map(([id, n]) => [id, n || id])], value: f.projectId })}
      ${pick({ label: 'User', id: 'f-user', name: 'user', options: [['', 'All users'], ...uniq('actor').map(u => [u, u])], value: f.user })}
      ${pick({ label: 'Status', id: 'f-status', name: 'status', options: [['', 'All'], ['succeeded', 'Succeeded'], ['failed', 'Failed'], ['rejected', 'Rejected'], ['revoked', 'Revoked'], ['completion_failed', 'Result not saved']], value: f.status })}
      <div class="screen-row">${kit.button({ label: 'Apply filters', variant: 'secondary', type: 'submit', icon: 'search' })}${kit.button({ label: 'Clear', variant: 'ghost', action: 'clear' })}</div></fieldset></form></section>`;
  }
  cards() {
    const s = this.data.summary, card = (label, value, hint = '') => `<div class="stat"><dt>${esc(label)}</dt><dd><strong>${value}</strong>${hint ? `<small>${hint}</small>` : ''}</dd></div>`;
    return `<section class="screen-card" aria-labelledby="sum-title"><h2 id="sum-title">Summary</h2><dl class="stats">${card('Calls', num(s.calls))}${card('Tokens in', num(s.inputTokens))}${card('Tokens out', num(s.outputTokens))}
      ${card('Estimated cost', money(s.estimatedCost), s.unpricedCalls ? `${s.unpricedCalls} call(s) not priced` : 'estimate')}${card('Average time', s.avgLatencyMs == null ? '—' : `${num(s.avgLatencyMs)} ms`)}
      ${card('p95 time', s.p95LatencyMs == null ? '—' : `${num(s.p95LatencyMs)} ms`)}${card('Error rate', `${(s.errorRate * 100).toFixed(1)}%`)}</dl></section>`;
  }
  pricesCard() {
    const seeded = [];
    for (const p of this.catalogue?.providers || []) for (const m of p.pricedModels || []) seeded.push([p.id, m]);
    const rows = (this.prices || []).map(p => `<tr><td>${esc(p.provider)}</td><td><code>${esc(p.model)}</code></td><td class="k-end">${esc(p.input)}</td><td class="k-end">${esc(p.output)}</td><td>${esc(p.currency)}</td><td><small>${esc(new Date(p.updatedAt).toLocaleDateString())}${p.source ? ` · ${esc(p.source)}` : ''}</small></td></tr>`).join('');
    const targets = [...new Set([...seeded.map(x => x.join('|')), ...(this.all?.rows || []).filter(r => r.provider !== 'fake').map(r => `${r.provider}|${r.model}`)])];
    return `<section class="screen-card" aria-labelledby="price-title"><div class="screen-head"><div><h2 id="price-title">Price table (estimates)</h2><p>Per million tokens. Organization prices override the catalogue prices, which were checked on the providers’ official pricing pages on 2026-11-14. Local runtimes cost 0. Calls with no price show “not priced”.</p></div></div>
      ${rows ? `<div class="k-table-wrap" tabindex="0" role="region" aria-label="Organization prices"><table class="k-table"><caption class="sr-only">Organization prices</caption><thead><tr><th scope="col">Provider</th><th scope="col">Model</th><th scope="col" class="k-end">Input / 1M</th><th scope="col" class="k-end">Output / 1M</th><th scope="col">Currency</th><th scope="col">Last updated</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="muted">No organization prices yet; catalogue prices apply where verified.</p>'}
      <form id="price-form" class="price-form"><fieldset ${this.busy ? 'disabled' : ''}><legend>Set a price</legend>${pick({ label: 'Provider and model', id: 'target', name: 'target', options: targets.map(t => [t, t.replace('|', ' · ')]), value: targets[0] || '' })}
      ${kit.field({ label: 'Input price per 1M tokens (USD)', name: 'input', type: 'number', extra: 'min="0" max="100000" step="0.000001" inputmode="decimal"' })}${kit.field({ label: 'Output price per 1M tokens (USD)', name: 'output', type: 'number', extra: 'min="0" max="100000" step="0.000001" inputmode="decimal"' })}
      ${kit.field({ label: 'Source (pricing page URL)', name: 'source', required: false, maxlength: 300 })}${kit.button({ label: 'Save price', variant: 'secondary', type: 'submit', disabled: !targets.length })}</fieldset></form></section>`;
  }
  render() {
    this.slot('actions', this.api.authenticated ? kit.button({ label: 'Sign out', variant: 'ghost', size: 'sm', icon: 'logout', action: 'logout' }) : '');
    this.slot('footer', '<span>Metadata only. Costs are estimates, not a bill.</span><a href="/workspace/assistant">AI drafts →</a>');
    const failure = this.error ? kit.alert({ tone: 'bad', role: 'alert', body: esc(this.error) }).replace('<div class="k-alert', '<div tabindex="-1" class="k-alert') : '';
    let body = `<section class="screen-card screen-grid">${pick({ label: 'Organization', id: 'org', name: 'org', options: [['', 'Choose an organization'], ...this.orgs.map(o => [o.id, o.name])], value: this.orgId, disabled: this.busy })}</section>`;
    if (this.forbidden) body += `<section class="screen-card">${kit.emptyState({ ic: 'shield', title: 'Owners and admins only', description: 'AI usage and cost analytics are visible to organization owners and admins.' })}</section>`;
    else if (this.busy && !this.data && this.orgId) body += `<section class="screen-card" aria-busy="true">${kit.skeleton('text', 4)}</section>`;
    else if (this.data) {
      body += `${this.filtersCard()}${this.cards()}<section class="screen-card" aria-labelledby="ts-title"><h2 id="ts-title">Over time</h2><div class="charts">${seriesChart(this.data.series, 'calls', 'Calls')}${seriesChart(this.data.series, 'inputTokens', 'Input tokens')}</div></section>
        <div class="screen-grid">${breakdownList(this.data.byProvider, 'provider', true)}${breakdownList(this.data.byModel, 'model', false)}</div>
        <section class="screen-card" aria-labelledby="calls-title"><h2 id="calls-title">Calls</h2>${this.table.html()}</section>${this.pricesCard()}`;
    }
    if (this.phase === 'loading') body = this.loading();
    else if (this.phase === 'signedout') body = this.signedOutCard('Sign in to see AI usage', 'Organization owners and admins can see AI usage and cost estimates.');
    this.paint(`${this.hero('WORKSPACE / AI USAGE', 'AI usage and cost estimates.', 'Every provider call: tokens, context used, estimated cost, time taken and the provider’s response status.', 'Metadata only.', this.data && !this.forbidden ? kit.button({ label: 'Export CSV', variant: 'primary', action: 'csv', icon: 'download', disabled: !this.data.rows.length }) : '')}${failure}${body}`);
  }
  tourSteps() {
    return [
      { id: 'filters', target: '#filters', icon: 'filter', title: 'Filter the period', text: 'Choose dates, provider or model to narrow everything below. The summary, charts and call list all follow the same filters.' },
      { id: 'summary', target: '[aria-labelledby="sum-title"]', icon: 'gauge', title: 'Summary', text: 'Calls, tokens and estimated cost for the current filter. The cost uses the price table below, so it is only as accurate as those prices.' },
      { id: 'time', target: '[aria-labelledby="ts-title"]', icon: 'history', title: 'Over time', text: 'Usage per day with a text equivalent under each chart. Look for spikes, then narrow the filter to that day.' },
      { id: 'calls', target: '[aria-labelledby="calls-title"]', icon: 'file', title: 'Calls', text: 'One row per provider call with its status. Sort or search to find a failed call. Export CSV at the top right downloads the same data.' },
      { id: 'prices', target: '[aria-labelledby="price-title"]', icon: 'edit', title: 'Price table', text: 'Prices per million tokens used for the estimates. If you can edit them a form appears; otherwise the table is read-only. Change a price only to match your contract.' }
    ];
  }
}
if (!customElements.get('navyix-ai-usage')) customElements.define('navyix-ai-usage', NavyixAiUsage);
