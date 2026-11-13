/** G3 connected lab. Default: read-only prerequisite check. --run: disposable local Keycloak +
 * PostgreSQL, real API and Next build, rendered Chromium journey, then cleanup. See docs/CONNECTED_LAB.md.
 */
import { mkdirSync, writeFileSync, lstatSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute, options } from './lib/connected-lab.mjs';

const controller = new AbortController();
const stop = () => controller.abort();
process.once('SIGINT', stop); process.once('SIGTERM', stop);
try {
  const settings = options(process.argv.slice(2));
  if (settings.report) {
    try { lstatSync(resolve(settings.report)); throw new Error('Report path already exists. Choose a new file; existing files are never overwritten.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const report = await execute(fileURLToPath(new URL('../', import.meta.url)), settings, {
    signal: controller.signal, progress: name => console.error(`[Navyix connected lab] ${name}`)
  });
  if (settings.report) {
    const path = resolve(settings.report); mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  }
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.status === 'requested-checks-passed' || report.status === 'prerequisites-passed' ? 0
    : report.status === 'blocked' ? 2 : report.status === 'interrupted' ? 130 : 1;
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
