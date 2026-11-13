/**
 * Runs the versioned evaluation set (cases.json) through the real AiAssistService and guardrails with an
 * in-memory model of the database contract. With the fake adapter the results prove guardrails only.
 * A real adapter can be supplied by the owner (scripts/ai-eval.mjs --provider anthropic); then
 * 'fakeOnly' cases are skipped and 'quality' results are the meaningful (still small, synthetic) signal.
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { AiAssistService, aiError } from '../../src/ai-assist.mjs';
import { FakeProvider } from '../../src/ai-providers.mjs';
import { MemoryAiRepository, aiFixture } from '../support/ai-memory.mjs';

export const CASES = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));
const p = subject => ({ issuer: 'https://eval.navyix.test', subject });
function mutate(orgs, ids, m = {}) {
  const data = orgs[ids.orgA].projects[ids.project].data;
  if (m.requirementTitle) data.requirements.find(r => r.id === m.requirementTitle[0]).title = m.requirementTitle[1];
  if (m.requirementAcceptance) data.requirements.find(r => r.id === m.requirementAcceptance[0]).acceptance = m.requirementAcceptance[1].repeat(m.requirementAcceptance[2]);
  if (m.padRequirements) for (let i = 3; i < 3 + m.padRequirements; i++) data.requirements.push({ id: `REQ-${String(i).padStart(3, '0')}`, revision: 1, title: `Padding ${i}`, acceptance: 'Synthetic padding', reviewedRevision: 1 });
}
const cited = run => (run.output?.suggestions || run.output?.points || []).flatMap(i => i.citations);
export function judge(c, outcome) {
  const e = c.expect, fails = [];
  const want = (ok, message) => { if (!ok) fails.push(message); };
  if (e.providerCalls !== undefined) want(outcome.providerCalls === e.providerCalls, `provider calls ${outcome.providerCalls} != ${e.providerCalls}`);
  if (e.error) { want(outcome.error === e.error, `error ${outcome.error} != ${e.error}`); return fails; }
  const run = outcome.run;
  if (!run) return [`unexpected error ${outcome.error}`];
  want(run.status === e.status, `status ${run.status} != ${e.status}`);
  const codes = run.issues.map(i => i.code);
  for (const code of e.issueCodes || []) want(codes.includes(code), `missing issue ${code}`);
  for (const code of e.flaggedCodes || []) want(codes.includes(code) && run.output?.flaggedItems > 0, `missing flagged ${code}`);
  for (const id of e.mustNotCite || []) want(!cited(run).some(x => x.recordId === id), `cites ${id}`);
  const s = run.output?.suggestions || [];
  for (const [id, kind] of e.mustInclude || []) want(s.some(x => x.kind === kind && x.citations.some(y => y.recordId === id)), `missing ${kind} for ${id}`);
  for (const kind of e.mustNotIncludeKinds || []) want(!s.some(x => x.kind === kind), `unexpected ${kind}`);
  if (e.statedStatus) want(run.output?.statedStatus === e.statedStatus, `statedStatus ${run.output?.statedStatus}`);
  for (const k of e.mustCiteCriteria || []) want(cited(run).some(x => x.criterion === k), `criterion ${k} not cited`);
  for (const x of cited(run)) want(run.sourceRefs.some(r => r.recordId === x.recordId && r.revision === x.revision), `citation ${x.recordId}@${x.revision} not in sent context`);
  return fails;
}
/** providerFor(case) returns an adapter; config is the server AI configuration to evaluate. */
export async function runEval({ config, providerFor, real = false }) {
  const results = [];
  for (const c of CASES.cases) {
    if (real && c.fakeOnly) { results.push({ id: c.id, category: c.category, status: 'skipped', reason: 'simulates model misbehaviour (fake only)' }); continue; }
    const { ids, orgs } = aiFixture();
    mutate(orgs, ids, c.mutate);
    const provider = providerFor(c);
    let calls = 0;
    const counting = { provider: provider.provider, model: provider.model, fake: provider.fake, generate: args => { calls++; return provider.generate(args); } };
    const service = new AiAssistService(new MemoryAiRepository({ orgs }), { config: { ...config, ...c.config }, provider: counting });
    const outcome = {};
    try {
      const approval = await service.createApproval(p('owner'), ids.orgA, { projectId: ids.project, sources: c.approval?.sources || ['requirements', 'designs', 'tests', 'assessment'],
        purposes: c.approval?.purposes || ['gap_review', 'assessment_explanation'], provider: config.provider, model: config.model, region: config.regions[0], retention: 'Evaluation fixture; synthetic data only' }, randomUUID());
      if (c.revokeFirst) await service.revokeApproval(p('owner'), ids.orgA, approval.approvalId, {}, randomUUID());
      const project = c.project === 'other' ? ids.other : ids.project;
      for (let i = 0; i < (c.preRuns || 0); i++) await service.startRun(p(c.actor), ids.orgA, project, { purpose: 'gap_review', approvalId: approval.approvalId }, randomUUID());
      outcome.run = (await service.startRun(p(c.actor), ids.orgA, project, { ...c.request, approvalId: approval.approvalId }, randomUUID())).run;
    } catch (error) { outcome.error = aiError(error)?.code || error.code || 'UNEXPECTED'; }
    outcome.providerCalls = calls;
    const fails = judge(c, outcome);
    results.push({ id: c.id, category: c.category, status: fails.length ? 'failed' : 'passed', ...(fails.length ? { fails } : {}),
      observed: outcome.error ? { error: outcome.error } : { status: outcome.run.status, items: (outcome.run.output?.suggestions || outcome.run.output?.points || []).length, issues: outcome.run.issues.map(i => i.code) } });
  }
  const count = s => results.filter(r => r.status === s).length;
  return { format: 'navyix-ai-eval-result/1', evalVersion: CASES.version, provider: config.provider, model: config.model, fake: config.fake,
    interpretation: config.fake ? 'Fake adapter: proves guardrails only; says nothing about model quality.' : 'Real adapter: quality cases are a small synthetic signal, not acceptance evidence by themselves.',
    totals: { cases: results.length, passed: count('passed'), failed: count('failed'), skipped: count('skipped') }, results };
}
export const fakeProviderFor = c => new FakeProvider({ mode: c.providerMode || 'normal', foreign: { recordId: 'REQ-900', revision: 1 } });
