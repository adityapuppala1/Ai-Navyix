import { createProject, applyCommand, assessProject, reportTemplate, MAX_REPORT_BYTES } from './workflow.mjs';
import { STORAGE_KEY, readWorkspace, saveWorkspace, emptyWorkspace } from './storage.mjs';
import { kit } from './ui-kit.mjs';
import { APP_VERSION, RELEASES } from './releases.mjs';

const e = kit.esc;
const when = value => new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const tone = status => ({ Ready: 'good', Met: 'good', passed: 'good', succeeded: 'good', Blocked: 'bad', Unmet: 'bad', failed: 'bad', error: 'bad', Stale: 'warn', skipped: 'warn', Reviewed: 'good' }[status] || 'neutral');
const pill = status => kit.badge(status, tone(status));
const stageLabel = { design: 'Ready for design', build: 'Ready to build', test: 'Ready to test', release: 'Ready for release' };
const views = [['overview', 'Overview', 'dashboard', 'Workflow'], ['requirements', 'Requirements', 'requirements', 'Workflow'], ['design', 'Design records', 'design', 'Workflow'], ['builds', 'Builds', 'build', 'Workflow'], ['tests', 'Tests & results', 'test', 'Workflow'], ['readiness', 'Readiness', 'gauge', 'Decide'], ['history', 'Assessment history', 'history', 'Decide']];
const viewTitle = Object.fromEntries(views.map(([key, label]) => [key, label]));
const criterionView = key => key.startsWith('design:') ? 'design' : key === 'build' ? 'builds' : (key.startsWith('coverage:') || key.startsWith('test')) ? 'tests' : 'requirements';
const button = (action, label, extra = '', primary = false, icon) => kit.button({ label, action, extra, variant: primary ? 'primary' : 'secondary', icon });
const empty = (title, description, action, label, ic) => kit.emptyState({ title, description, ic: ic || 'inbox', action: action ? button(action, e(label)) : '' });
const field = (label, name, value = '', type = 'text', hint = '') => kit.field({ label, name, value, type, hint, maxlength: name === 'goal' ? 4000 : 200 });
const area = (label, name, value = '', hint = '') => kit.field({ label, name, value, hint, textarea: true, maxlength: 8000 });
const option = (id, label, selected) => `<option value="${e(id)}" ${id === selected ? 'selected' : ''}>${e(label)}</option>`;
const SHORTCUTS = [['Search and commands', ['Ctrl K', '/']], ['Show keyboard shortcuts', ['?']], ['Go to Overview, Requirements, Design', ['g o', 'g r', 'g d']], ['Go to Builds, Tests, Readiness, History', ['g b', 'g t', 'g e', 'g h']], ['Collapse or expand the sidebar', ['[']], ['Toggle light / dark theme', ['g l']], ['Close dialogs, menus and popovers', ['Esc']]];

class NavyixWorkbench extends HTMLElement {
  constructor() {
    super(); this.attachShadow({ mode: 'open' }); this.tab = 'overview'; this.stage = 'release'; this.projectId = null; this.buildId = null; this.message = ''; this.error = '';
    this.theme = this.pref('theme', 'dark') === 'light' ? 'light' : 'dark'; this.collapsed = this.pref('collapsed', false) === true; this.navOpen = false;
    this.filters = { requirements: { q: '', status: 'all' }, design: { q: '', status: 'all' }, tests: { q: '' }, history: { q: '', status: 'all', since: '' }, readiness: { show: 'all' } }; this.tables = {};
  }
  connectedCallback() {
    if (this.started) return;
    this.started = true;
    this.shadowRoot.innerHTML = `<link rel="stylesheet" href="${new URL('./ui-kit.css', import.meta.url).href}"><link rel="stylesheet" href="${new URL('./workbench.css', import.meta.url).href}"><div class="root"></div>`;
    this.root = this.shadowRoot.querySelector('.root');
    this.ui = kit.install(this.shadowRoot, { getTheme: () => this.theme, getMotion: () => this.pref('motion', 'auto') });
    this.clickHandler = event => this.onClick(event);
    this.changeHandler = event => this.onChange(event);
    this.kitHandler = event => this.onKit(event);
    this.keyHandler = event => this.onKey(event);
    this.shadowRoot.addEventListener('click', this.clickHandler);
    this.shadowRoot.addEventListener('change', this.changeHandler);
    for (const type of ['click', 'input', 'change']) this.shadowRoot.addEventListener(type, this.kitHandler);
    document.addEventListener('keydown', this.keyHandler);
    this.storageHandler = event => { if (event.key === STORAGE_KEY) { this.error = 'Workspace changed in another tab. Reload local data before editing.'; this.renderAlert(); } };
    window.addEventListener('storage', this.storageHandler);
    this.load();
  }
  disconnectedCallback() {
    window.removeEventListener('storage', this.storageHandler); document.removeEventListener('keydown', this.keyHandler);
    this.shadowRoot.removeEventListener('click', this.clickHandler); this.shadowRoot.removeEventListener('change', this.changeHandler);
    for (const type of ['click', 'input', 'change']) this.shadowRoot.removeEventListener(type, this.kitHandler);
    this.ui?.destroy(); this.started = false;
  }
  get localMode() { return true; }
  /** Links to the other connected screens ({ key, label, icon, href }). Empty in the local preview; the connected workbench supplies them. */
  get toolLinks() { return []; }
  prefsBackend() { return localStorage; }
  pref(key, fallback) { return kit.prefs.get(key, fallback, () => this.prefsBackend()); }
  setPref(key, value) { kit.prefs.set(key, value, () => this.prefsBackend()); }
  load() {
    try { this.workspace = readWorkspace(this.store); this.loadError = false; this.error = ''; this.projectId = this.workspace.projects.some(p => p.id === this.projectId) ? this.projectId : this.workspace.projects[0]?.id; }
    catch (error) { this.workspace = emptyWorkspace(); this.loadError = true; this.error = error.message; }
    this.tables = {}; this.render();
  }
  get store() { return this.storage || localStorage; }
  get project() { return this.workspace.projects.find(p => p.id === this.projectId); }
  get targetBuild() { return this.buildId === null ? this.project?.builds.at(-1) : this.project?.builds.find(b => b.id === this.buildId); }
  assessment(stage = this.stage) { return assessProject(this.project, { stage, buildId: this.targetBuild?.id, environment: this.project.environment }); }
  async mutate(fn, message) {
    const write = () => { const next = fn(structuredClone(this.workspace)); this.workspace = saveWorkspace(this.store, next, this.workspace.revision); };
    try {
      if (navigator.locks?.request) await navigator.locks.request(STORAGE_KEY, write); else write();
      this.error = ''; this.message = message; return true;
    } catch (error) { this.error = error.message; this.renderAlert(); return false; }
  }
  async command(type, input, message) {
    return this.mutate(workspace => { const index = workspace.projects.findIndex(p => p.id === this.projectId); if (index < 0) throw new Error('Select a project.'); workspace.projects[index] = applyCommand(workspace.projects[index], { type, input }); return workspace; }, message);
  }
  download(value, name) {
    const blob = new Blob([typeof value === 'string' ? value : JSON.stringify(value, null, 2)], { type: 'application/json' });
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    this.ui?.toast({ title: 'Export ready', description: `${name} was generated in this browser.`, kind: 'good' });
  }
  toast(title, description = '', kind = 'info', action) { return this.ui?.toast({ title, description, kind, action }); }
  get kit() { return kit; }
  iconHtml(name, size = 16) { return kit.icon(name, size); }
  renderAlert() {
    const region = this.root.querySelector('#alerts');
    if (region) region.innerHTML = this.error ? `<div class="alert error k-alert k-tone-bad" role="alert">${kit.icon('alert', 18, 'k-alert-ico')}<div class="k-alert-text">${e(this.error)}</div> ${button('reload', 'Reload local data', '', false, 'refresh')}</div>` : this.message ? `<div class="alert success k-alert k-tone-good">${kit.icon('circle-check', 18, 'k-alert-ico')}<div class="k-alert-text">${e(this.message)}</div></div>` : '';
    if (!this.error && this.message && this.message !== this.toasted) { this.toasted = this.message; this.toast('Done', this.message, 'good'); }
  }
  /* ---------- Shell ---------- */
  render() {
    const p = this.project;
    this.root.dataset.theme = this.theme; this.root.dataset.motion = this.pref('motion', 'auto'); this.ui?.syncTheme();
    const dark = this.theme === 'dark', unmet = this.unmetCount();
    this.root.innerHTML = `<a class="skip" href="#content">Skip to main content</a><div class="shell" data-collapsed="${this.collapsed}" data-nav-open="${this.navOpen}"><div class="scrim" data-action="close-nav"></div>
      <aside class="sidebar" id="sidebar" aria-label="Sidebar"><div class="side-head"><a class="brand" href="/" aria-label="Navyix home"><span class="brand-mark" aria-hidden="true"></span><span class="brand-word">NAVYIX</span></a>${kit.button({ variant: 'ghost', size: 'sm', icon: 'panel', title: this.collapsed ? 'Expand sidebar' : 'Collapse sidebar', action: 'collapse', cls: 'collapse-btn', extra: `aria-pressed="${this.collapsed}"` })}</div>
        <div class="workspace-label">ENGINEERING WORKSPACE</div><div class="local-card"><span class="local-dot"></span><div>Local workbench<small>No customer data connections</small></div></div>
        <nav aria-label="Project navigation">${['Workflow', 'Decide'].map(group => `<div class="nav-group" role="group" aria-label="${group}"><div class="nav-heading">${group}</div>${views.filter(v => v[3] === group).map(([key, label, glyph]) => `<button type="button" class="nav-item ${key === this.tab ? 'active' : ''}" data-action="nav" data-view="${key}" data-tip="${e(label)}" data-tip-collapsed data-tip-placement="right" ${key === this.tab ? 'aria-current="page"' : ''}>${kit.icon(glyph, 18)}<span class="nav-label">${label}</span>${key === 'requirements' && p ? `<small>${p.requirements.length}</small>` : key === 'readiness' && p && unmet ? `<small class="nav-alert" title="Unmet release criteria">${unmet}<span class="sr-only"> unmet release criteria</span></small>` : ''}</button>`).join('')}</div>`).join('')}${this.toolLinks.length ? `<div class="nav-group" role="group" aria-label="Connected tools"><div class="nav-heading">Connected tools</div>${this.toolLinks.map(l => `<a class="nav-item" href="${e(l.href)}" data-tip="${e(l.label)}" data-tip-collapsed data-tip-placement="right">${kit.icon(l.icon, 18)}<span class="nav-label">${e(l.label)}</span></a>`).join('')}</div>` : ''}</nav>
        <div class="side-bottom"><div class="ai-card"><span>${kit.icon('sparkles', 20)}</span><strong>AI, with boundaries.</strong><p>No model is connected. Your content is not sent to an AI provider.</p></div><div class="side-note">Design. Build. Test.<br><b>Know what is ready.</b></div></div>
      </aside><div class="main-shell"><header class="topbar">${kit.button({ variant: 'ghost', icon: 'menu', title: 'Open navigation', action: 'toggle-nav', id: 'nav-toggle', cls: 'nav-toggle', extra: `aria-expanded="${this.navOpen}" aria-controls="sidebar"` })}${kit.breadcrumb([{ label: 'Workspace', action: 'goto-overview' }, { label: p?.name || 'Get started' }])}
        <div class="top-actions">${pill('Local · advisory')}<button type="button" class="search-trigger" data-action="search" aria-label="Search projects, records and actions" aria-keyshortcuts="Control+K Meta+K /">${kit.icon('search', 16)}<span class="st-label">Search</span><span class="st-keys" aria-hidden="true" data-keys="Ctrl K"></span></button>${kit.button({ variant: 'ghost', icon: 'bell', title: 'Notifications', action: 'notifications', extra: 'aria-haspopup="dialog" aria-expanded="false"' })}${kit.button({ variant: 'ghost', icon: dark ? 'sun' : 'moon', title: dark ? 'Light theme' : 'Dark theme', action: 'theme' })}${kit.button({ variant: 'ghost', icon: 'user', title: this.hasNewRelease ? 'Account and preferences, new release notes' : 'Account and preferences', action: 'user-menu', extra: `aria-haspopup="menu" aria-expanded="false" data-new="${this.hasNewRelease}"` })}</div></header>
      <main id="content" tabindex="-1"><div id="alerts" class="alerts"></div>
        <div class="context-bar"><label class="project-select">PROJECT<select id="project-select" aria-label="Active project"><option value="">Select a project</option>${this.workspace.projects.map(x => option(x.id, x.name, this.projectId)).join('')}</select></label>${button('project', '+ New project')}${p ? button('export-project', 'Export project ↗') : ''}</div>
        <div class="boundary"><span aria-hidden="true">${kit.icon('shield', 16)}</span><p>${p?.sample ? '<b>Sample project: synthetic evidence.</b> ' : '<b>Local preview.</b> '}Saved only in this browser. No authentication, tenant isolation, CI execution or production approval. Use non-sensitive data.</p></div>
        <div class="view${this.animateNext ? ' view-enter' : ''}">${this.loadError ? empty('Your stored data needs attention', this.error, 'raw-export', 'Export raw data', 'alert') + button('reset', 'Reset local workspace', '', false, 'trash') : p ? this.renderView() : this.welcome()}</div>
      </main><footer>NAVYIX <span>Evidence before confidence.</span><span>Local workbench v0.2 · ${this.workspace.projects.length} project(s)</span></footer></div></div><dialog aria-labelledby="dialog-title"><div class="dialog-body"></div></dialog>`;
    this.animateNext = false;
    this.renderAlert(); this.ui?.enhance(this.root); this.maybeOfferTour();
  }
  unmetCount() { try { return this.project ? this.assessment('release').criteria.filter(c => c.status !== 'Met').length : 0; } catch { return 0; } }
  heading(eyebrow, title, description, action = '') { return `<div class="page-heading"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><p>${description}</p></div>${action}</div>`; }
  welcome() {
    const steps = [['design', 'Design', 'Record requirements and decisions.'], ['build', 'Build', 'Identify the exact artifact.'], ['test', 'Test', 'Import observed results.'], ['gauge', 'Readiness', 'Inspect what the evidence proves.']];
    return `<section class="welcome"><div class="orb" aria-hidden="true"><span></span><i></i><b>N</b></div><div class="eyebrow">YOUR DELIVERY STORY STARTS HERE</div><h1>From intent<br>to <em>evidence.</em></h1><p>Create a project, connect design decisions to requirements, record a build, and evaluate what the tests actually prove.</p><div class="welcome-actions">${button('project', 'Create your first project →', '', true)}${button('sample', 'Explore sample workflow')}</div>
      <ol class="welcome-steps k-stagger">${steps.map(([ic, name, text], i) => `<li><span class="ws-ico">${kit.icon(ic, 20)}</span><span class="ws-n">0${i + 1}</span><b>${name}</b><small>${text}</small></li>`).join('')}</ol>
      <div class="welcome-faq">${kit.accordion({ id: 'faq', items: [{ title: 'What does this workbench do?', icon: 'info', content: '<p>It links requirements, design decisions, builds and test results so you can see exactly what is ready and what evidence is still missing.</p>' }, { title: 'Where is my data stored?', icon: 'shield', content: '<p>In this browser only. Nothing is uploaded, no AI model is connected and readiness is advisory, not an approval.</p>' }, { title: 'Is the sample project real?', icon: 'flag', content: '<p>No. The sample is synthetic and clearly labelled. Use it to explore the flow, then create your own project.</p>' }] })}</div></section>`;
  }
  nextStep(p) {
    const unreviewed = p.requirements.find(r => r.reviewedRevision !== r.revision);
    if (!p.requirements.length) return ['Add the first requirement', 'Describe observable behaviour and how you will know it works.', 'requirement', 'Add a requirement'];
    if (unreviewed) return [`Review ${unreviewed.id}`, 'Unreviewed requirements block build readiness. Confirm the wording is final.', 'nav-requirements', 'Open requirements'];
    if (!p.designs.length) return ['Record a design decision', 'Link at least one design to a reviewed requirement revision.', 'design', 'Add a design record'];
    if (!p.builds.length) return ['Record the build you want to assess', 'Keep the full commit SHA and artifact digest.', 'build', 'Record a build'];
    if (!p.testCases.length) return ['Define how the requirement is verified', 'Planned tests are not results, but they make coverage visible.', 'test', 'Define a test'];
    if (!p.reports.length) return ['Import observed test results', 'Execution evidence for the exact build is what readiness depends on.', 'import', 'Import results'];
    return ['Inspect release readiness', 'Review the criteria, owners and evidence, then save a snapshot.', 'show-readiness', 'Open readiness'];
  }
  reqCards() {
    const p = this.project, f = this.filters.requirements, q = f.q.toLowerCase();
    const list = p.requirements.filter(r => (!q || `${r.id} ${r.title} ${r.acceptance} ${r.owner}`.toLowerCase().includes(q)) && (f.status === 'all' || (f.status === 'reviewed') === (r.reviewedRevision === r.revision)));
    return list.length ? list.map(r => `<article class="record" data-record-id="${e(r.id)}" tabindex="-1"><div class="record-top"><span class="record-id">${e(r.id)} · v${r.revision}</span>${pill(r.reviewedRevision === r.revision ? 'Reviewed' : 'Draft')}</div><h2>${e(r.title)}</h2><div class="record-section"><span>ACCEPTANCE CRITERIA</span><p class="pre">${e(r.acceptance)}</p></div><div class="record-footer"><span>Owner · ${e(r.owner)}</span><div>${button('requirement', 'Edit', `data-id="${e(r.id)}"`)}${r.reviewedRevision !== r.revision ? button('review-requirement', 'Mark reviewed', `data-id="${e(r.id)}"`) : ''}</div></div></article>`).join('') : this.noMatch('requirements');
  }
  designCards() {
    const p = this.project, f = this.filters.design, q = f.q.toLowerCase();
    const rows = p.designs.map(d => ({ d, stale: d.requirements.some(ref => p.requirements.find(r => r.id === ref.id)?.revision !== ref.revision) }));
    const state = x => x.stale ? 'stale' : x.d.reviewedAt ? 'reviewed' : 'draft';
    const list = rows.filter(x => (!q || `${x.d.id} ${x.d.title} ${x.d.decision} ${x.d.owner}`.toLowerCase().includes(q)) && (f.status === 'all' || f.status === state(x)));
    return list.length ? list.map(({ d, stale }) => `<article class="record" data-record-id="${e(d.id)}" tabindex="-1"><div class="record-top"><span class="record-id">${e(d.id)}</span>${pill(stale ? 'Stale' : d.reviewedAt ? 'Reviewed' : 'Draft')}</div><h2>${e(d.title)}</h2><p class="pre">${e(d.decision)}</p><div class="chips">${d.requirements.map(r => `<span class="tag">${e(r.id)} · v${r.revision}</span>`).join('')}</div><div class="record-footer"><span>Owner · ${e(d.owner)}</span>${!d.reviewedAt && !stale ? button('review-design', 'Mark reviewed', `data-id="${e(d.id)}"`) : '<span class="muted">Revision-specific record</span>'}</div></article>`).join('') : this.noMatch('design');
  }
  testCards() {
    const p = this.project, q = this.filters.tests.q.toLowerCase();
    const list = p.testCases.filter(t => !q || `${t.id} ${t.title} ${t.steps} ${t.expected} ${t.owner} ${t.requirementId}`.toLowerCase().includes(q));
    return list.length ? list.map(t => `<article class="record" data-record-id="${e(t.id)}" tabindex="-1"><div class="record-top"><span class="record-id">${e(t.id)} · v${t.revision}</span><span class="tag">${e(t.requirementId)} · v${t.requirementRevision}</span></div><h2>${e(t.title)}</h2><div class="record-section"><span>STEPS</span><p class="pre">${e(t.steps)}</p><span>EXPECTED OUTCOME</span><p class="pre">${e(t.expected)}</p></div><div class="record-footer"><span>Owner · ${e(t.owner)}</span>${button('test', 'Edit test', `data-id="${e(t.id)}"`)}</div></article>`).join('') : this.noMatch('tests');
  }
  historyCards() {
    const p = this.project, f = this.filters.history, q = f.q.toLowerCase(), since = kit.parseIso(f.since);
    const list = [...p.assessments].reverse().filter(a => (!q || `${a.id} ${stageLabel[a.stage]} ${a.buildId} ${a.environment} ${a.status}`.toLowerCase().includes(q)) && (f.status === 'all' || a.status === f.status) && (!since || new Date(a.evaluatedAt) >= since));
    return list.length ? list.map(a => `<article class="record" data-record-id="${e(a.id)}" tabindex="-1"><div class="record-top"><span class="record-id">${e(a.id)}</span>${pill(a.status)}</div><h2>${e(stageLabel[a.stage])}</h2><p>${e(a.buildId || 'No build')} · ${e(a.environment)}</p><p>${a.met} / ${a.total} criteria met · ${e(a.policyVersion)}</p>${kit.progress({ value: a.met, max: a.total, label: `${a.met} of ${a.total} criteria met`, tone: tone(a.status) === 'neutral' ? 'info' : tone(a.status), showValue: false })}<small>Saved ${e(when(a.evaluatedAt))} · project revision ${a.projectRevision}</small><div class="record-footer"><span class="muted">Historical snapshot; not a live approval</span>${button('export-assessment', 'Export snapshot ↗', `data-id="${e(a.id)}"`)}</div></article>`).join('') : this.noMatch('history');
  }
  noMatch(view) { return `<div class="record-span">${kit.emptyState({ title: 'No matching records', description: 'Nothing matches the current filters.', ic: 'filter', action: button('clear-filters', 'Clear filters', `data-view="${view}"`) })}</div>`; }
  criteriaList(a) {
    const show = this.filters.readiness.show, list = a.criteria.filter(c => show === 'all' || (show === 'attention' ? c.status !== 'Met' : c.status === 'Met'));
    return list.length ? list.map(c => `<button class="criterion" data-action="criterion" data-key="${e(c.key)}"><div><strong>${e(c.title)}</strong><p>${e(c.reason)}</p><small>Owner · ${e(c.owner)}</small></div>${pill(c.status)}<span aria-hidden="true">${kit.icon('chevron-right', 16)}</span></button>`).join('') : '<p class="panel-empty">No criteria in this filter.</p>';
  }
  toolbar(view, { search = true, status, date } = {}) {
    const f = this.filters[view];
    return `<div class="filter-bar" role="search" aria-label="Filter ${e(viewTitle[view] || view)}">${search ? `<label class="k-search">${kit.icon('search', 16)}<span class="sr-only">Search ${e(viewTitle[view] || view)}</span><input type="search" class="k-input" data-filter="${view}" data-field="q" placeholder="Search…" value="${e(f.q)}" autocomplete="off"></label>` : ''}${status ? `<label class="filter-select"><span class="sr-only">Status</span><select class="k-input" data-filter="${view}" data-field="status" aria-label="Filter by status">${status.map(([v, l]) => option(v, l, f.status)).join('')}</select></label>` : ''}${date ? kit.dateField({ label: 'Saved since', name: 'since', value: f.since, id: 'filter-since' }) : ''}</div>`;
  }
  buildTable() {
    const p = this.project;
    return this.tables.builds ||= kit.createTable({
      id: 'builds', label: 'Recorded builds', placeholder: 'Search builds, commits, environments…', pageSize: 5, pageSizes: [5, 10, 25], rows: () => [...this.project.builds].reverse(),
      searchKeys: ['id', 'label', 'commitSha', 'artifactDigest', 'environment', 'status'], sort: null,
      columns: [
        { key: 'label', label: 'Build', sortable: true, sortValue: b => b.label, render: b => `<strong>${e(b.label)}</strong><small>${e(b.id)} · ${e(when(b.builtAt))}</small>` },
        { key: 'commitSha', label: 'Identity', render: b => `<code title="${e(b.commitSha)}">${e(b.commitSha.slice(0, 12))}…</code><small><code title="${e(b.artifactDigest)}">${e(b.artifactDigest.slice(0, 20))}…</code></small>` },
        { key: 'environment', label: 'Environment', sortable: true, render: b => e(b.environment) },
        { key: 'status', label: 'Outcome', sortable: true, render: b => pill(b.status) },
        { key: 'builtAt', label: 'Recorded scope', sortable: true, sortValue: b => b.builtAt, render: b => `Requirements v${b.requirementsVersion}<small>Design v${b.designVersion} · manual record</small>` }
      ],
      empty: p && empty('No builds match', 'Record a build to see it here.', 'build', '+ Record build')
    });
  }
  renderView() {
    const p = this.project;
    if (this.tab === 'overview') {
      const a = this.assessment(), [nTitle, nBody, nAction, nLabel] = this.nextStep(p);
      return this.heading('PROJECT / OVERVIEW', 'See the whole delivery story.', e(p.goal)) +
        `<aside class="next-step" aria-label="Next step"><span class="ns-ico">${kit.icon('flag', 20)}</span><div><strong>Next step · ${e(nTitle)}</strong><p>${e(nBody)}</p></div>${button(nAction, e(nLabel), '', true, 'arrow')}</aside>
        <section class="metrics k-stagger" aria-label="Project totals">${[['Requirements', p.requirements.length, 'Versioned intent', 'requirements'], ['Design decisions', p.designs.length, 'Linked reasoning', 'design'], ['Build records', p.builds.length, 'Exact artifact identity', 'build'], ['Test definitions', p.testCases.length, `${p.reports.length} imported execution(s)`, 'test']].map(([label, count, note, ic]) => `<article class="metric"><span class="m-ico">${kit.icon(ic, 18)}</span><span>${label}</span><strong data-count="${count}">${count}</strong><small>${note}</small></article>`).join('')}</section>
        <section class="panel"><div class="panel-head"><div><h2>Your readiness pathway</h2><p>Separate decisions. Shared evidence. No averaged readiness score.</p></div><span class="tag">${e(p.environment)}</span></div><div class="pathway"><div class="gauge-box">${kit.gauge({ value: a.met, max: Math.max(a.total, 1), label: `${a.met} of ${a.total} release criteria met`, tone: tone(a.status) === 'neutral' ? 'info' : tone(a.status) })}<div class="gauge-meta">${pill(a.status)}<small>Release criteria met for the selected target. Status words, not the ring, carry the decision.</small></div></div><div class="stage-grid">${Object.entries(stageLabel).map(([key, label], i) => { const x = this.assessment(key); return `<button class="stage-card" data-action="stage" data-stage="${key}"><span class="step">0${i + 1}</span><h3>${label}</h3>${pill(x.status)}${kit.progress({ value: x.met, max: Math.max(x.total, 1), label: `${label}: ${x.met} of ${x.total} criteria met`, showValue: false, tone: tone(x.status) === 'neutral' ? 'info' : tone(x.status) })}<small>${x.met} of ${x.total} criteria met <span>${kit.icon('chevron-right', 14)}</span></small></button>`; }).join('')}</div></div></section>
        <div class="two-col"><section class="panel"><div class="panel-head"><div><h2>What needs attention</h2><p>Owner and next action for the current target.</p></div></div>${a.criteria.filter(c => c.status !== 'Met').slice(0, 4).map(c => `<button class="blocker" data-action="criterion" data-key="${e(c.key)}"><span class="signal ${tone(c.status)}"></span><div><strong>${e(c.title)}</strong><p>${e(c.reason)}</p><small>${kit.icon('user', 12)} ${e(c.owner)} · Next: ${e(c.action)}</small></div><span aria-hidden="true">${kit.icon('chevron-right', 16)}</span></button>`).join('') || `<div class="all-clear">${kit.icon('circle-check', 22)} All starter criteria are met.<p>This is a local advisory result, not authorization to deploy.</p></div>`}</section>
        <section class="panel"><div class="panel-head"><div><h2>Recent activity</h2><p>Changes you have made in this browser.</p></div></div><div class="activity">${p.activity.slice(0, 5).map(x => `<article><span class="activity-dot"></span><div><p>${e(x.detail)}</p><small>${e(when(x.at))}</small></div></article>`).join('') || '<p class="muted">Add your first requirement to begin.</p>'}</div></section></div>`;
    }
    if (this.tab === 'requirements') return this.heading('01 / REQUIREMENTS', 'Make the intent explicit.', 'Define measurable acceptance criteria. Revisions invalidate dependent evidence.', button('requirement', '+ Add requirement', '', true)) +
      (p.requirements.length ? this.toolbar('requirements', { status: [['all', 'All statuses'], ['draft', 'Draft'], ['reviewed', 'Reviewed']] }) + `<div class="record-grid k-stagger" id="list">${this.reqCards()}</div>` : empty('Start with one clear requirement', 'Describe the behavior and how the team will know it works.', 'requirement', '+ Add requirement', 'requirements'));
    if (this.tab === 'design') return this.heading('02 / DESIGN', 'Connect decisions to intent.', 'Record architecture, interfaces and tradeoffs against requirement versions.', button('design', '+ Add design', '', true)) +
      (p.designs.length ? this.toolbar('design', { status: [['all', 'All statuses'], ['draft', 'Draft'], ['reviewed', 'Reviewed'], ['stale', 'Stale']] }) + `<div class="record-grid k-stagger" id="list">${this.designCards()}</div>` : empty('Capture why the system is designed this way', 'Link a design decision to at least one requirement.', 'design', '+ Add design', 'design'));
    if (this.tab === 'builds') return this.heading('03 / BUILD', 'Identify what was built.', 'Record a complete source revision, artifact digest and target environment. Navyix does not compile code here.', button('build', '+ Record build', '', true)) +
      (p.builds.length ? `<section class="panel">${this.buildTable().html()}</section>` : empty('Record an identifiable build', 'Keep the full commit SHA and artifact digest. Labels alone are not sufficient evidence.', 'build', '+ Record build', 'build'));
    if (this.tab === 'tests') return this.heading('04 / TEST', 'Distinguish a plan from a result.', 'Define test steps, then import observed results for an exact build. All tests are mandatory in the starter policy.', button('test', '+ Add test case', '', true)) +
      `<section class="panel import-panel"><div><h2>Bring execution evidence into the story.</h2><p>Upload a JSON report or paste it. Imports are validated atomically; old runs are retained.</p></div><div>${button('template', 'Download report template', '', false, 'download')}${button('import', 'Import test results', '', false, 'upload')}</div></section>` +
      (p.testCases.length ? this.toolbar('tests') + `<div class="record-grid k-stagger" id="list">${this.testCards()}</div>` : empty('Define what needs to be verified', 'A test definition is planned work, not a successful execution.', 'test', '+ Add test case', 'test')) +
      `<section class="panel runs"><div class="panel-head"><div><h2>Imported execution history</h2><p>User-supplied evidence · not independently verified</p></div><span class="tag">${p.reports.length} runs</span></div>${p.reports.length ? kit.accordion({ id: 'runs', single: false, items: [...p.reports].reverse().map(r => ({ title: `${r.runId} · ${r.buildId} · ${r.environment} · ${r.results.length} results · ${when(r.executedAt)}`, icon: 'file', content: `<div class="run-results">${r.results.map(x => `<div><span>${e(x.testCaseId)} · v${x.testCaseRevision}</span>${pill(x.status)}<span>${e(x.note)}</span></div>`).join('')}</div>` })) }) : '<p class="panel-empty">No execution evidence imported yet.</p>'}</section>`;
    if (this.tab === 'readiness') {
      const a = this.assessment(), t = tone(a.status);
      return this.heading('05 / READINESS', 'A decision you can inspect.', 'Mandatory failures block readiness. Missing and outdated evidence remain visible.', button('save-assessment', 'Save assessment', '', true, 'check')) +
        `<div class="target-controls"><label>ACTIVITY<select id="stage-select" aria-label="Readiness activity">${Object.entries(stageLabel).map(([key, label]) => option(key, label, this.stage)).join('')}</select></label><label>TARGET BUILD<select id="build-select" aria-label="Target build"><option value="">No build selected</option>${p.builds.map(b => option(b.id, `${b.id} · ${b.label} · ${b.environment}`, this.targetBuild?.id)).join('')}</select></label><div><span>ENVIRONMENT</span><strong>${e(p.environment)}</strong></div></div>
        <section class="decision-banner ${t}"><div class="decision-main">${kit.gauge({ value: a.met, max: Math.max(a.total, 1), label: `${a.met} of ${a.total} criteria met`, tone: t === 'neutral' ? 'info' : t, size: 96 })}<div><div class="eyebrow">LIVE LOCAL EVALUATION</div><h2>${e(a.status)}</h2><p>${a.met} of ${a.total} criteria met · ${e(a.policyVersion)}</p></div></div><div class="decision-note">${e(a.artifactDigest ? a.artifactDigest.slice(0, 23) + '…' : 'No artifact selected')}<small>Advisory only · unverified provenance</small></div></section>${a.verificationNotice ? kit.alert({ tone: 'warn', role: 'note', body: `<b>Not independently verified.</b> ${e(a.verificationNotice.replace(/^Not independently verified:\s*/, ''))}` }) : ''}
        <section class="panel"><div class="panel-head"><div><h2>Criteria & evidence</h2><p>Open any criterion to inspect the supporting records, its owner and the next action.</p></div><div class="head-tools"><label class="filter-select"><span class="sr-only">Show criteria</span><select class="k-input" data-filter="readiness" data-field="show" aria-label="Show criteria">${[['all', 'All criteria'], ['attention', 'Needs attention'], ['met', 'Met']].map(([v, l]) => option(v, l, this.filters.readiness.show)).join('')}</select></label><span class="tag">${e(stageLabel[this.stage])}</span></div></div><div class="criteria" id="list">${this.criteriaList(a)}</div></section>`;
    }
    return this.heading('06 / HISTORY', 'Keep the decision, not just the badge.', 'Saved assessments retain their original target, policy and evidence. Later edits do not rewrite history.') +
      (p.assessments.length ? this.toolbar('history', { status: [['all', 'All statuses'], ...[...new Set(p.assessments.map(a => a.status))].map(s => [s, s])], date: true }) + `<div class="record-grid k-stagger" id="list">${this.historyCards()}</div>` : empty('No assessment saved yet', 'Evaluate readiness, then save a version-specific snapshot.', 'show-readiness', 'Evaluate readiness', 'history'));
  }
  /* ---------- Navigation, search and shortcuts ---------- */
  navigate(view, focusId) {
    this.tab = view; this.message = ''; this.navOpen = false; this.animateNext = true;
    if (focusId) for (const f of Object.values(this.filters)) { if ('q' in f) f.q = ''; if ('status' in f) f.status = 'all'; if ('since' in f) f.since = ''; }
    this.render();
    if (focusId) { const el = this.root.querySelector(`[data-record-id="${CSS.escape(focusId)}"]`); if (el) { el.scrollIntoView?.({ block: 'center' }); el.classList.add('is-flash'); el.focus({ preventScroll: true }); return; } }
    this.root.querySelector('#content').focus();
  }
  async run(action, dataset = {}) { return this.onClick({ target: { closest: () => ({ dataset: { action, ...dataset } }) } }); }
  /* ---------- Onboarding tour, What's new ---------- */
  /** Role for tour wording only (never for access). The local preview has no roles; the connected workspace does not expose one to this screen. */
  get tourRole() { return null; }
  tourSteps() {
    const local = this.localMode, nav = key => `.nav-item[data-view="${key}"]`;
    return [
      { id: 'welcome', icon: 'flag', title: local ? 'Welcome to the local workbench' : 'Welcome to your workspace',
        text: local ? 'This is a local preview. It runs in your browser, keeps data only in this browser and has no sign-in, so there are no roles here and nothing is approved. The tour covers the project picker, every view in the sidebar, search and readiness.'
          : 'This workspace is connected to your organization. Data lives on the server and what you can change depends on your role. The tour explains each part; it never changes access.' },
      ...(local ? [] : [{ id: 'role', icon: 'shield', title: 'What you can change depends on your role', text: 'Owners and Admins manage people and keys, Contributors edit project records, Reviewers review, and Viewers read. If a button is missing or disabled, your role does not allow it; ask an Owner. The server checks every change again.' }]),
      { id: 'project', target: '.context-bar', icon: 'folder', title: 'Pick or create a project', text: 'Everything on screen belongs to the active project. Use the picker to switch, + New project to start another, and Export project to download its records as JSON.' },
      { id: 'overview', target: nav('overview'), icon: 'dashboard', title: 'Overview', text: 'The whole delivery story at a glance: totals, the readiness ring, what needs attention and recent activity. Start here and follow the Next step card.' },
      { id: 'ring', target: '.gauge-box, .decision-banner', icon: 'gauge', title: 'The readiness ring', text: 'It counts how many release criteria are met out of the total for the chosen build. It is a count, not a score: any mandatory failure still blocks readiness.' },
      { id: 'requirements', target: nav('requirements'), icon: 'requirements', title: 'Requirements', text: 'Write what the product must do, with acceptance criteria you can observe. Reviewing a requirement fixes its revision; changing it later marks the designs and tests that depend on it as stale.' },
      { id: 'design', target: nav('design'), icon: 'design', title: 'Design records', text: 'Record architecture and interface decisions against specific requirement versions. A design shows as stale when a requirement it links to has changed.' },
      { id: 'builds', target: nav('builds'), icon: 'build', title: 'Builds', text: 'Record exactly what was built: the full commit SHA, artifact digest and environment. Navyix does not compile code here, and a label alone is not evidence.' },
      { id: 'tests', target: nav('tests'), icon: 'test', title: 'Tests & results', text: 'Define tests, then import observed results from a JSON report for an exact build. A planned test is not a result, and imported results are supplied by you, not independently verified.' },
      { id: 'readiness', target: nav('readiness'), icon: 'gauge', title: 'Readiness', text: 'The decision view. Choose the activity and target build, read every criterion with its owner and reason, and save an assessment. Missing and outdated evidence stay visible.' },
      { id: 'history', target: nav('history'), icon: 'history', title: 'Assessment history', text: 'Saved assessments keep their original target, policy and evidence. Later edits never rewrite them, so you can show what was known at the time.' },
      ...(local ? [] : [{ id: 'tools', target: '[aria-label="Connected tools"]', icon: 'users', title: 'Connected tools', text: 'Other pages for team access, evidence, invitations and AI. Each one has its own tour, available from its profile menu.' }]),
      { id: 'search', target: '.search-trigger', icon: 'search', title: 'Search and commands', text: 'Press Ctrl K or / to find records, jump to a view, or run an action such as adding a requirement. Press ? for every keyboard shortcut.' },
      { id: 'account', target: '[data-action="user-menu"]', icon: 'user', title: 'Account and preferences', text: local ? 'Restart this tour, read What\u2019s new, check the version, change preferences, export the project, or reset the local workspace.' : 'Restart this tour, read What\u2019s new, check the version, change preferences, export the project, or sign out.' }
    ];
  }
  /** Opens the off-canvas sidebar at narrow widths while a sidebar step is shown, closes it otherwise. */
  prepareTourStep(step) {
    const shell = this.root?.querySelector('.shell'); if (!shell || !matchMedia('(max-width:900px)').matches) return;
    shell.dataset.navOpen = String(Boolean(step.target && (step.target.includes('.nav-item') || step.target.includes('Connected tools'))));
  }
  startTour({ doneLabel, onEnd, returnFocus } = {}) {
    return this.ui.tour({ steps: this.tourSteps(), role: this.tourRole, label: 'Workspace tour', pageKey: this.localMode ? 'workbench-local' : 'workbench', userKey: this.localMode ? 'local' : 'anon', doneLabel, returnFocus,
      onStep: step => this.prepareTourStep(step), onEnd: reason => { const shell = this.root?.querySelector('.shell'); if (shell && matchMedia('(max-width:900px)').matches) shell.dataset.navOpen = 'false'; onEnd?.(reason); } });
  }
  /** Once per page and user: a small non-blocking prompt after the first ready render. Continues a whole-app tour when one is running. */
  maybeOfferTour() {
    if (this.tourHandled || !this.root?.querySelector('.shell main') || this.loadError) return;
    this.tourHandled = true;
    const link = kit.tourChain.at(location.pathname);
    setTimeout(() => {
      if (!this.isConnected) return;
      if (link) {
        const run = this.startTour({ doneLabel: link.next ? 'Next page' : 'Finish tour', onEnd: reason => { if (reason === 'done' && link.next) { kit.tourChain.advance(); location.assign(link.next); } else if (reason !== 'replaced') kit.tourChain.clear(); } });
        if (!run && link.next) { kit.tourChain.advance(); location.assign(link.next); }
        return;
      }
      this.ui.tourOffer({ pageKey: this.localMode ? 'workbench-local' : 'workbench', userKey: this.localMode ? 'local' : 'anon', label: 'Workspace tour', text: 'A one-minute walk through the project picker, each view and readiness. You can restart it from the account menu.', onStart: () => this.startTour() });
    }, 700);
  }
  startAppTour() {
    const hrefs = ['/workspace', ...this.toolLinks.map(l => l.href)];
    kit.tourChain.start(hrefs);
    if (location.pathname === hrefs[0]) { const link = kit.tourChain.at(location.pathname); this.startTour({ doneLabel: link?.next ? 'Next page' : 'Finish tour', onEnd: reason => { if (reason === 'done' && link?.next) { kit.tourChain.advance(); location.assign(link.next); } else if (reason !== 'replaced') kit.tourChain.clear(); } }); }
    else location.assign(hrefs[0]);
  }
  get hasNewRelease() { return kit.isNewer(APP_VERSION, kit.seenStore.get()); }
  showWhatsNew() {
    kit.seenStore.set(APP_VERSION);
    const btn = this.root?.querySelector('[data-action="user-menu"]'); if (btn) { btn.dataset.new = 'false'; btn.setAttribute('aria-label', 'Account and preferences'); }
    return this.ui.drawer({ title: 'What\u2019s new', eyebrow: 'Release notes', description: `You are on version ${APP_VERSION}. This is a pre-1.0 release: nothing here is production accepted.`, body: kit.releaseNotes(RELEASES, { current: APP_VERSION }), actions: [{ label: 'Done', variant: 'primary' }] });
  }
  paletteItems() {
    const p = this.project, items = [];
    const add = (id, group, label, icon, run, extra = {}) => items.push({ id, group, label, icon, run, ...extra });
    for (const [key, label, glyph] of views) add(`nav:${key}`, 'Navigate', label, glyph, () => this.navigate(key), { keywords: 'go open view', hint: key === 'overview' ? 'g o' : '' });
    add('act:project', 'Actions', 'Create a new project', 'plus', () => this.run('project'), { keywords: 'new add start' });
    if (p) {
      add('act:req', 'Actions', 'Add a requirement', 'requirements', () => this.run('requirement'), { keywords: 'new create' });
      add('act:design', 'Actions', 'Add a design record', 'design', () => this.run('design'), { keywords: 'new create decision' });
      add('act:build', 'Actions', 'Record a build', 'build', () => this.run('build'), { keywords: 'new create artifact' });
      add('act:test', 'Actions', 'Add a test case', 'test', () => this.run('test'), { keywords: 'new create' });
      add('act:import', 'Actions', 'Import test results', 'upload', () => this.run('import'), { keywords: 'report json evidence' });
      add('act:save', 'Actions', 'Save readiness assessment', 'check', async () => { this.tab = 'readiness'; this.render(); await this.run('save-assessment'); }, { keywords: 'snapshot' });
      add('act:export', 'Actions', 'Export project JSON', 'download', () => this.run('export-project'), { keywords: 'download' });
    }
    for (const l of this.toolLinks) add(`tool:${l.key}`, 'Connected tools', l.label, l.icon, () => location.assign(l.href), { keywords: `${l.keywords || ''} open go screen` });
    add('act:theme', 'Actions', this.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme', this.theme === 'dark' ? 'sun' : 'moon', () => this.run('theme'), { keywords: 'appearance dark light', shortcut: 'g l' });
    add('act:sidebar', 'Actions', this.collapsed ? 'Expand sidebar' : 'Collapse sidebar', 'panel', () => this.run('collapse'), { shortcut: '[' });
    add('act:keys', 'Help', 'Keyboard shortcuts', 'keyboard', () => this.run('shortcuts'), { shortcut: '?', hideIdle: false });
    add('act:prefs', 'Help', 'Preferences', 'user', () => this.run('prefs'), { keywords: 'reduce motion settings' });
    add('act:tour', 'Help', 'Restart tour', 'flag', () => this.startTour({ returnFocus: this.root.querySelector('.search-trigger') }), { keywords: 'onboarding guide walkthrough help tutorial', hideIdle: false });
    add('act:whatsnew', 'Help', 'What\u2019s new', 'bell', () => this.showWhatsNew(), { keywords: 'release notes version changelog' });
    if (this.localMode) add('act:sample', 'Actions', 'Explore sample workflow', 'sparkles', () => this.run('sample'), { keywords: 'demo synthetic' });
    for (const proj of this.workspace.projects) add(`proj:${proj.id}`, 'Projects', proj.name, 'folder', () => { const s = this.root.querySelector('#project-select'); if (s) { s.value = proj.id; s.dispatchEvent(new Event('change', { bubbles: true })); } }, { hint: proj.id === this.projectId ? 'Current project' : proj.owner || '', hideIdle: true, keywords: proj.owner });
    if (p) {
      for (const r of p.requirements ?? []) add(`req:${r.id}`, 'Requirements', `${r.id} · ${r.title}`, 'requirements', () => this.navigate('requirements', r.id), { hint: r.owner, hideIdle: true, keywords: r.acceptance });
      for (const d of p.designs ?? []) add(`dsn:${d.id}`, 'Designs', `${d.id} · ${d.title}`, 'design', () => this.navigate('design', d.id), { hint: d.owner, hideIdle: true, keywords: d.decision });
      for (const b of p.builds ?? []) add(`bld:${b.id}`, 'Builds', `${b.id} · ${b.label}`, 'build', () => this.navigate('builds'), { hint: b.environment, hideIdle: true, keywords: `${b.commitSha} ${b.artifactDigest}` });
      for (const t of p.testCases ?? []) add(`tst:${t.id}`, 'Tests', `${t.id} · ${t.title}`, 'test', () => this.navigate('tests', t.id), { hint: t.requirementId, hideIdle: true, keywords: `${t.steps} ${t.expected}` });
      for (const a of p.assessments ?? []) add(`asm:${a.id}`, 'Assessments', `${a.id} · ${stageLabel[a.stage]}`, 'history', () => this.navigate('history', a.id), { hint: a.status, hideIdle: true });
      try { for (const c of this.assessment('release').criteria.filter(x => x.status !== 'Met')) add(`blk:${c.key}`, 'Readiness blockers', c.title, 'alert', () => this.run('criterion', { key: c.key }), { hint: c.owner, hideIdle: true, keywords: `${c.reason} ${c.action} blocker` }); } catch { /* readiness not loaded */ }
    }
    return items;
  }
  openPalette() { if (this.root?.querySelector('.shell') && !this.shadowRoot.querySelector('dialog[open]')) this.ui.palette({ getItems: () => this.paletteItems() }); }
  onKey(event) {
    if (!this.root?.querySelector('.shell') || !this.isConnected) return;
    const target = event.composedPath()[0], typing = target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); this.openPalette(); return; }
    if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (this.shadowRoot.querySelector('dialog[open]') || this.root.querySelector('.k-menu')) return;
    if (this.chord) { const key = event.key.toLowerCase(), map = { o: 'overview', r: 'requirements', d: 'design', b: 'builds', t: 'tests', e: 'readiness', h: 'history' }; clearTimeout(this.chordTimer); this.chord = false; if (map[key] && this.project) { event.preventDefault(); this.navigate(map[key]); } else if (key === 'l') { event.preventDefault(); this.run('theme'); } return; }
    if (event.key === '/') { event.preventDefault(); this.openPalette(); }
    else if (event.key === '?') { event.preventDefault(); this.run('shortcuts'); }
    else if (event.key === '[') { event.preventDefault(); this.run('collapse'); }
    else if (event.key.toLowerCase() === 'g') { this.chord = true; this.chordTimer = setTimeout(() => { this.chord = false; }, 1200); }
  }
  /* ---------- Delegated kit events: tables, filters ---------- */
  onKit(event) {
    const t = event.target;
    for (const table of Object.values(this.tables)) if (table.handle(event)) { table.refresh(this.root); return; }
    const filter = t.closest?.('[data-filter]');
    if (filter && (event.type === 'input' || event.type === 'change') && (filter.matches('input[type=search]') ? event.type === 'input' : event.type === 'change')) { this.setFilter(filter.dataset.filter, filter.dataset.field, filter.value); return; }
    if (event.type === 'change' && t.matches?.('#filter-since')) this.setFilter('history', 'since', t.value);
    if (event.type === 'input' && t.matches?.('#filter-since') && (t.value === '' || kit.parseIso(t.value))) this.setFilter('history', 'since', t.value);
    if (event.type === 'click' && t.closest?.('[data-action="clear-filters"]')) { const v = t.closest('[data-action]').dataset.view; Object.assign(this.filters[v], { q: '', status: 'all', since: '' }); this.render(); }
  }
  setFilter(view, field, value) {
    this.filters[view][field] = value;
    const list = this.root.querySelector('#list'); if (!list) return;
    const html = { requirements: () => this.reqCards(), design: () => this.designCards(), tests: () => this.testCards(), history: () => this.historyCards(), readiness: () => this.criteriaList(this.assessment()) }[view]?.();
    if (html != null) list.innerHTML = html;
  }
  /* ---------- Overlays ---------- */
  showShortcuts() { this.ui.openDialog({ title: 'Keyboard shortcuts', description: 'Shortcuts work when no field or dialog has focus.', size: 'md', body: `<dl class="k-shortcuts">${SHORTCUTS.map(([label, keys]) => `<div><dt>${label}</dt><dd>${keys.map(k => `<span>${kit.kbd(...k.split(' '))}</span>`).join('<i>or</i>')}</dd></div>`).join('')}</dl>`, actions: [{ label: 'Done', variant: 'primary' }] }); }
  showPrefs() {
    const dialog = this.ui.openDialog({ title: 'Preferences', description: 'Stored in this browser only. They never leave your device.', body: `<form class="k-prefs">${kit.toggle({ label: 'Reduce motion', name: 'motion', checked: this.pref('motion', 'auto') === 'reduced', hint: 'Turns off non-essential animation. Your system setting is always respected too.', id: 'pref-motion' })}${kit.toggle({ label: 'Compact sidebar', name: 'collapsed', checked: this.collapsed, hint: 'Show icons only on wide screens.', id: 'pref-collapsed' })}</form>`, actions: [{ label: 'Done', variant: 'primary' }] });
    const dlg = this.shadowRoot.querySelector('.kit-layer dialog[open]'); if (!dlg) return dialog;
    dlg.addEventListener('change', event => {
      if (event.target.id === 'pref-motion') { this.setPref('motion', event.target.checked ? 'reduced' : 'auto'); this.root.dataset.motion = event.target.checked ? 'reduced' : 'auto'; this.ui.syncTheme(); }
      if (event.target.id === 'pref-collapsed') { this.collapsed = event.target.checked; this.setPref('collapsed', this.collapsed); this.root.querySelector('.shell')?.setAttribute('data-collapsed', String(this.collapsed)); }
    });
    return dialog;
  }
  showNotifications(anchor) {
    const p = this.project, history = this.ui.toastHistory, activity = (p?.activity || []).slice(0, 5);
    const row = (kind, title, detail, ic) => `<li class="k-pop-item" data-kind="${kind}">${kit.icon(ic, 16)}<div>${e(title)}<small>${e(detail)}</small></div></li>`;
    const body = `<div class="k-pop-head"><span>Notifications</span>${kit.badge(`${history.length} this session`, 'info', { icon: false })}</div>${history.length || activity.length ? `<ul class="k-pop-list">${history.slice(0, 6).map(h => row(h.kind, h.title, h.description || new Date(h.at).toLocaleTimeString(), h.kind === 'bad' ? 'circle-x' : 'circle-check')).join('')}${activity.map(x => row('neutral', x.detail, when(x.at), 'history')).join('')}</ul>` : `<div class="k-pop-empty">${kit.icon('bell', 22)}<p>You are all caught up. Saves and exports will appear here.</p></div>`}`;
    this.ui.popover({ anchor, content: body, label: 'Notifications', placement: 'bottom-end' });
  }
  showUserMenu(anchor) {
    const goto = views.map(([key, label, glyph]) => ({ label, icon: glyph, onSelect: () => this.navigate(key) }));
    const items = [{ heading: this.project ? this.project.name : 'Workspace' }, { heading: this.localMode ? 'Local preview (no sign-in, no roles)' : 'Connected workspace' }, { label: 'Go to', icon: 'arrow', items: goto }, { label: 'Search\u2026', icon: 'search', shortcut: 'Ctrl K', onSelect: () => this.openPalette() }, { separator: true },
      { label: 'Restart tour', icon: 'flag', onSelect: () => this.startTour() }, ...(this.localMode ? [] : [{ label: 'Tour of the whole app', icon: 'sparkles', onSelect: () => this.startAppTour() }]), { label: 'What\u2019s new', icon: 'bell', onSelect: () => this.showWhatsNew() }, { separator: true },
      { label: 'Keyboard shortcuts', icon: 'keyboard', shortcut: '?', onSelect: () => this.run('shortcuts') }, { label: 'Preferences', icon: 'user', onSelect: () => this.run('prefs') }, { label: this.theme === 'dark' ? 'Light theme' : 'Dark theme', icon: this.theme === 'dark' ? 'sun' : 'moon', onSelect: () => this.run('theme') }];
    if (this.project) items.push({ separator: true }, { label: 'Export project', icon: 'download', onSelect: () => this.run('export-project') });
    items.push({ separator: true }, { heading: `Navyix version ${APP_VERSION} (pre-1.0)` });
    if (this.localMode) items.push({ label: 'Reset local workspace\u2026', icon: 'trash', danger: true, onSelect: () => this.run('reset') });
    else if (this.api?.authenticated) items.push({ label: 'Sign out', icon: 'logout', onSelect: () => this.run('logout') });
    this.ui.menu({ anchor, items, label: 'Account and preferences' });
  }
  async openCriterion(key) {
    const a = this.assessment(this.tab === 'overview' ? 'release' : this.stage), c = a.criteria.find(x => x.key === key);
    if (!c) return;
    const dialog = this.shadowRoot.querySelector('dialog'), view = criterionView(c.key);
    dialog.querySelector('.dialog-body').innerHTML = `<div class="dialog-head"><div><div class="eyebrow">EVIDENCE INSPECTOR</div><h2 id="dialog-title">${e(c.title)}</h2></div>${button('close-dialog', 'Close')}</div>${pill(c.status)}<p>${e(c.reason)}</p>${kit.tabs({ id: 'insp', label: 'Criterion details', active: 'next', items: [{ id: 'next', label: 'Next step', icon: 'flag', content: `<div class="next-action"><strong>Next action</strong><p>${e(c.action)}</p><small>Owner · ${e(c.owner)}</small></div>${c.status !== 'Met' ? `<div class="form-actions"><span>Work happens in ${e(viewTitle[view] || view)}.</span>${button('goto', `Go to ${e(viewTitle[view] || view)}`, `data-view="${view}"`, true, 'arrow')}</div>` : ''}` }, { id: 'evidence', label: 'Evidence', icon: 'file', content: `<h3>Captured evidence</h3><p class="muted">Local user-supplied records, not independently verified. No AI-generated claims.</p><pre class="evidence-json">${e(JSON.stringify(c.evidence, null, 2))}</pre>` }] })}`;
    const evidence = this.toolLinks.find(l => l.key === 'evidence');
    if (evidence && c.status !== 'Met' && ['builds', 'tests'].includes(view)) dialog.querySelector('.next-action')?.insertAdjacentHTML('beforeend', `<p><a class="btn k-btn k-secondary k-sm" href="${e(evidence.href)}">${kit.icon('build', 14)}<span>Inspect GitHub run evidence</span></a></p>`);
    dialog.showModal();
  }
  async onClick(event) {
    const el = event.target.closest('[data-action]'); if (!el) return;
    const action = el.dataset.action, p = this.project;
    try {
      if (action === 'nav') { this.navigate(el.dataset.view); return; }
      if (action === 'goto') { this.shadowRoot.querySelector('dialog').close(); this.navigate(el.dataset.view); return; }
      if (action === 'goto-overview') { if (this.project) this.navigate('overview'); return; }
      if (action === 'nav-requirements') { this.navigate('requirements'); return; }
      if (action === 'theme') { this.theme = this.theme === 'dark' ? 'light' : 'dark'; this.setPref('theme', this.theme); this.render(); this.root.querySelector('[data-action="theme"]')?.focus(); return; }
      if (action === 'reload') { this.load(); return; }
      if (action === 'toggle-nav' || action === 'close-nav') {
        this.navOpen = action === 'toggle-nav' ? !this.navOpen : false; const shell = this.root.querySelector('.shell'), toggle = this.root.querySelector('#nav-toggle');
        shell.dataset.navOpen = String(this.navOpen); toggle.setAttribute('aria-expanded', String(this.navOpen));
        if (this.navOpen) this.root.querySelector('.nav-item.active, .nav-item')?.focus(); else if (action === 'close-nav' || event.type === 'click') toggle.focus();
        return;
      }
      if (action === 'collapse') { this.collapsed = !this.collapsed; this.setPref('collapsed', this.collapsed); const shell = this.root.querySelector('.shell'), b = this.root.querySelector('.collapse-btn'); shell.dataset.collapsed = String(this.collapsed); b.setAttribute('aria-pressed', String(this.collapsed)); b.setAttribute('aria-label', this.collapsed ? 'Expand sidebar' : 'Collapse sidebar'); b.dataset.tip = b.getAttribute('aria-label'); return; }
      if (action === 'search') { this.openPalette(); return; }
      if (action === 'notifications') { this.showNotifications(el); return; }
      if (action === 'user-menu') { this.showUserMenu(el); return; }
      if (action === 'shortcuts') { this.showShortcuts(); return; }
      if (action === 'prefs') { this.showPrefs(); return; }
      if (action === 'project') { this.openForm('project'); return; }
      if (action === 'sample') { await this.addSample(); return; }
      if (action === 'raw-export') { this.download(this.store.getItem(STORAGE_KEY) || '{}', 'navyix-raw-recovery.json'); return; }
      if (action === 'reset') {
        const ok = await this.ui.confirm({ title: 'Delete the local workspace?', description: 'This permanently removes every project, record and saved assessment stored in this browser. Export your data first if you need it.', confirmLabel: 'Delete workspace', cancelLabel: 'Keep my data', destructive: true });
        if (ok) { this.store.removeItem(STORAGE_KEY); this.load(); this.toast('Local workspace deleted', 'The browser store was cleared.', 'warn'); }
        return;
      }
      if (action === 'close-dialog') { this.shadowRoot.querySelector('dialog').close(); return; }
      if (!p) throw new Error('Create or select a project first.');
      if (action === 'export-project') { this.download(p, 'navyix-project.json'); return; }
      if (action === 'export-assessment') { this.download(p.assessments.find(a => a.id === el.dataset.id), `navyix-${el.dataset.id}.json`); return; }
      if (action === 'show-readiness' || action === 'stage') { this.tab = 'readiness'; this.stage = el.dataset.stage || 'release'; this.animateNext = true; this.render(); return; }
      if (['requirement', 'design', 'build', 'test', 'import'].includes(action)) { this.toasted = ''; this.openForm(action, el.dataset.id); return; }
      if (action === 'review-requirement') { const r = p.requirements.find(x => x.id === el.dataset.id); if (await this.command('requirement.review', { id: r.id, expectedRevision: r.revision }, 'Local review recorded. This is not an authenticated approval.')) this.render(); return; }
      if (action === 'review-design') { if (await this.command('design.review', { id: el.dataset.id }, 'Local design review recorded.')) this.render(); return; }
      if (action === 'save-assessment') { if (await this.command('assessment.create', { stage: this.stage, buildId: this.targetBuild?.id, environment: p.environment }, 'Assessment snapshot saved. Open Assessment history to export it.')) this.render(); return; }
      if (action === 'template') { if (!this.targetBuild || !p.testCases.length) throw new Error('Record a build and define a test case before downloading a report template.'); this.download(reportTemplate(p, this.targetBuild.id), 'navyix-test-report-template.json'); return; }
      if (action === 'criterion') { await this.openCriterion(el.dataset.key); return; }
    } catch (error) { this.error = error.message; this.renderAlert(); }
  }
  onChange(event) {
    if (event.target.id === 'project-select') { this.projectId = event.target.value || null; this.buildId = null; this.message = ''; this.tables = {}; this.animateNext = true; this.render(); }
    if (event.target.id === 'stage-select') { this.stage = event.target.value; this.render(); }
    if (event.target.id === 'build-select') { this.buildId = event.target.value; this.render(); }
  }
  openForm(type, recordId) {
    const p = this.project, dialog = this.shadowRoot.querySelector('dialog');
    let title = '', fields = '', record;
    if (type === 'project') { title = 'Create a project'; fields = field('Project name', 'name') + area('Project goal', 'goal') + '<div class="form-grid">' + field('Owner', 'owner') + field('Environment', 'environment', 'staging') + '</div>'; }
    if (type === 'requirement') { record = p.requirements.find(r => r.id === recordId); title = record ? 'Revise requirement' : 'Add requirement'; fields = field('Requirement title', 'title', record?.title) + area('Acceptance criteria', 'acceptance', record?.acceptance, 'Describe observable behavior and measurable outcomes.') + field('Owner', 'owner', record?.owner || p.owner); }
    if (type === 'design') {
      if (!p.requirements.length) throw new Error('Add a requirement before creating a linked design.');
      title = 'Add design record'; fields = field('Design title', 'title') + area('Decision and tradeoffs', 'decision') + field('Owner', 'owner', p.owner) + `<fieldset><legend>Linked requirements</legend>${p.requirements.map(r => kit.checkbox({ label: `${e(r.id)} · v${r.revision} · ${e(r.title)}`, name: 'requirementIds', value: r.id })).join('')}</fieldset>`;
    }
    if (type === 'build') { title = 'Record a build'; fields = '<p class="form-note">Record an existing build. This form does not compile, deploy or independently verify code.</p>' + field('Build label', 'label') + field('Commit SHA', 'commitSha', '', 'text', 'Full 40- or 64-character hexadecimal source revision.') + field('Artifact digest', 'artifactDigest', '', 'text', 'sha256: followed by 64 hexadecimal characters.') + field('Environment', 'environment', p.environment) + kit.select({ label: 'Build outcome', name: 'status', options: [['succeeded', 'Succeeded'], ['failed', 'Failed']] }); }
    if (type === 'test') {
      if (!p.requirements.length) throw new Error('Add a requirement before defining a test case.');
      record = p.testCases.find(t => t.id === recordId); title = record ? 'Revise test case' : 'Add test case';
      fields = field('Test title', 'title', record?.title) + `<label class="field k-field">Requirement<select class="k-input" name="requirementId">${p.requirements.map(r => option(r.id, `${r.id} · v${r.revision} · ${r.title}`, record?.requirementId)).join('')}</select></label>` + area('Test steps', 'steps', record?.steps) + area('Expected outcome', 'expected', record?.expected) + field('Owner', 'owner', record?.owner || p.owner);
    }
    if (type === 'import') {
      if (!this.targetBuild || !p.testCases.length) throw new Error('Record a build and define test cases before importing results.');
      title = 'Import execution results'; fields = '<p class="form-note">Use a report from an actual test run. Match build ID, artifact digest, environment and test revisions. Template outcomes are skipped until replaced.</p><label class="field k-field">Choose JSON report<input id="report-file" class="k-input" type="file" accept=".json,application/json"><small>Maximum 1 MB. File contents stay in your browser.</small></label><label class="field k-field">Report JSON<textarea class="k-input" name="report" rows="12" required spellcheck="false" maxlength="1000000" placeholder="Paste your completed report JSON here"></textarea><small class="k-error" data-k-error></small></label>';
    }
    dialog.querySelector('.dialog-body').innerHTML = `<div class="dialog-head"><div><div class="eyebrow">LOCAL WORKFLOW</div><h2 id="dialog-title">${title}</h2></div>${button('close-dialog', 'Cancel')}</div><form><div class="form-error" role="alert"></div>${fields}<div class="form-actions"><span>Saved in this browser only.</span><button class="btn primary" type="submit">${type === 'import' ? 'Validate & import' : 'Save ' + (type === 'project' ? 'project' : 'record')}</button></div></form>`;
    const form = dialog.querySelector('form');
    const fileInput = form.querySelector('#report-file');
    if (fileInput) fileInput.addEventListener('change', async () => { try { const file = fileInput.files[0]; if (!file) return; if (file.size > MAX_REPORT_BYTES) throw new Error('Report exceeds the 1 MB limit.'); form.elements.report.value = await file.text(); } catch (error) { form.querySelector('.form-error').textContent = error.message; } });
    form.addEventListener('submit', async event => {
      event.preventDefault(); const submit = form.querySelector('[type="submit"]'); submit.disabled = true;
      try {
        const data = new FormData(form), input = Object.fromEntries(data.entries()); let ok;
        if (type === 'project') {
          const project = createProject(input); ok = await this.mutate(w => { w.projects.push(project); return w; }, 'Project created. Start with a requirement.');
          if (ok) { this.projectId = project.id; this.buildId = null; this.tab = 'requirements'; this.tables = {}; }
        } else {
          if (type === 'design') input.requirementIds = data.getAll('requirementIds');
          if (record) { input.id = record.id; input.expectedRevision = record.revision; }
          const operation = type === 'import' ? 'results.import' : `${type}.${record ? 'update' : 'add'}`;
          ok = await this.command(operation, input, type === 'import' ? 'Test report imported. Evaluate readiness to inspect the result.' : 'Record saved. Readiness now reflects the change.');
          if (ok && type === 'build') this.buildId = this.project.builds.at(-1).id;
        }
        if (!ok) throw new Error(this.error);
        dialog.close(); this.animateNext = true; this.render(); this.root.querySelector('#content').focus();
      } catch (error) { form.querySelector('.form-error').textContent = error.message; submit.disabled = false; }
    });
    dialog.showModal();
    form.querySelector('input:not([type=file]),textarea,select')?.focus();
  }
  async addSample() {
    const now = Date.now() - 60_000;
    let p = createProject({ name: 'Sample · Customer Portal', goal: 'Let customers sign in securely with a one-time code. Follow the requirement all the way to its release evidence.', owner: 'Sample team', environment: 'staging' }, now);
    const run = (type, input) => { p = applyCommand(p, { type, input }, now + 1000); };
    run('requirement.add', { title: 'One-time code sign-in', acceptance: 'A valid code signs the user in once. Reuse of the same code is rejected.', owner: 'Sample identity team' });
    run('requirement.review', { id: 'REQ-001', expectedRevision: 1 });
    run('design.add', { title: 'Single-use authentication flow', decision: 'Hash the code at rest and consume it atomically. Expire unused codes after five minutes. Return generic errors to avoid account discovery.', requirementIds: ['REQ-001'] });
    run('design.review', { id: 'DSN-001' });
    run('build.add', { label: 'Sample candidate 0.4', commitSha: 'a'.repeat(40), artifactDigest: `sha256:${'b'.repeat(64)}`, status: 'succeeded' });
    run('test.add', { title: 'Accept a valid code', requirementId: 'REQ-001', steps: 'Request a code. Submit it before expiry.', expected: 'A session is created.' });
    run('test.add', { title: 'Reject code reuse', requirementId: 'REQ-001', steps: 'Submit a valid code, then submit it a second time.', expected: 'The second attempt is rejected.' });
    const report = reportTemplate(p, 'BLD-001', now + 2000); report.runId = 'sample-run-1'; report.results[0].status = 'passed'; report.results[1].status = 'failed'; report.results.forEach(r => { r.note = 'Synthetic sample result, not a real execution.'; });
    p = applyCommand(p, { type: 'results.import', input: { report } }, now + 3000); p.sample = true;
    if (await this.mutate(w => { w.projects.push(p); return w; }, 'Sample project loaded. All sample evidence is synthetic.')) { this.projectId = p.id; this.tab = 'overview'; this.buildId = null; this.tables = {}; this.animateNext = true; this.render(); }
  }
}
if (!customElements.get('navyix-workbench')) customElements.define('navyix-workbench', NavyixWorkbench);
