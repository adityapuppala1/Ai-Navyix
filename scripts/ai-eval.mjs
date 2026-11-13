/** Runs packages/server/test/ai-eval against the fake adapter (default) or, when the owner explicitly asks,
 * the configured real adapter. Usage: node scripts/ai-eval.mjs [--provider fake|anthropic] [--report PATH]
 * The real mode needs NAVYIX_AI_ENABLED=true, NAVYIX_API_ENABLED=true and ANTHROPIC_API_KEY, and spends money.
 * Reports are never overwritten. */
import { existsSync, writeFileSync } from 'node:fs';
import { runEval, fakeProviderFor } from '../packages/server/test/ai-eval/runner.mjs';
import { aiConfig, createProvider } from '../packages/server/src/ai-providers.mjs';
const args = process.argv.slice(2); let provider = 'fake', report = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--provider' && ['fake', 'anthropic'].includes(args[i + 1])) provider = args[++i];
  else if (args[i] === '--report' && args[i + 1]) report = args[++i];
  else { console.error('Usage: node scripts/ai-eval.mjs [--provider fake|anthropic] [--report PATH]'); process.exit(2); }
}
if (report && existsSync(report)) { console.error('Report exists; choose a new path.'); process.exit(2); }
const real = provider === 'anthropic';
const config = real ? aiConfig({ ...process.env, NAVYIX_AI_PROVIDER: 'anthropic' })
  : aiConfig({ NAVYIX_AI_ENABLED: 'true', NAVYIX_API_ENABLED: 'true', NAVYIX_AI_PROVIDER: 'fake-lab', NODE_ENV: 'test' });
if (!config) { console.error('AI is not enabled for the real adapter (NAVYIX_AI_ENABLED=true required).'); process.exit(2); }
const result = await runEval({ config, real, providerFor: real ? () => createProvider(config) : fakeProviderFor });
const text = JSON.stringify({ ...result, executedAt: new Date().toISOString() }, null, 2);
if (report) writeFileSync(report, text + '\n', { flag: 'wx' });
console.log(text);
process.exitCode = result.totals.failed ? 1 : 0;
