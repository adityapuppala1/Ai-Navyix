/**
 * Generates CHANGELOG.md (Keep a Changelog style) and docs/releases/v<version>.md from the single release data module
 * apps/web/workbench/releases.mjs. Never edit those files by hand.
 *
 *   node scripts/release-notes.mjs           write the files
 *   node scripts/release-notes.mjs --check   exit 1 when a file differs from the data (no writes)
 *
 * Does not create git tags, commits or releases.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));

const bullets = list => list.map(item => `- ${item}`).join('\n');

export function renderRelease(release, { heading = 2 } = {}) {
  const h = '#'.repeat(heading);
  return `${h} [${release.version}] - ${release.date}\n\n**${release.name}.** ${release.summary}\n\n${'#'.repeat(heading + 1)} Changed\n\n${bullets(release.highlights)}\n\n${'#'.repeat(heading + 1)} Not proven\n\n${bullets(release.limits)}\n`;
}

export function renderChangelog(releases) {
  const head = `# Changelog

All notable changes to Navyix are listed here, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) with one addition: every version has a **Not proven** list, so planned, mock-only or unexecuted work is never read as accepted.

Versions below 1.0.0 are pre-release: no delivery gate (G1-G6) is accepted for production. Generated from \`apps/web/workbench/releases.mjs\` by \`node scripts/release-notes.mjs\`; do not edit by hand. No git tags are created.

`;
  return `${head}${releases.map(r => renderRelease(r)).join('\n')}`;
}

export function renderReleasePage(release) {
  return `# Navyix ${release.version}\n\nReleased ${release.date}. ${release.name}.\n\n${release.summary}\n\n## Changed\n\n${bullets(release.highlights)}\n\n## Not proven\n\n${bullets(release.limits)}\n\nGenerated from \`apps/web/workbench/releases.mjs\` by \`node scripts/release-notes.mjs\`; do not edit by hand.\n`;
}

/** Every file this script owns: { path (relative to the repository root), text }. */
export async function expectedFiles() {
  const { RELEASES } = await import(pathToFileURL(path.join(root, 'apps/web/workbench/releases.mjs')).href);
  return [{ path: 'CHANGELOG.md', text: renderChangelog(RELEASES) }, ...RELEASES.map(r => ({ path: `docs/releases/v${r.version}.md`, text: renderReleasePage(r) }))];
}

const normalise = text => text.replace(/\r\n/g, '\n');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes('--check');
  const files = await expectedFiles();
  let drift = 0;
  for (const file of files) {
    const target = path.join(root, file.path);
    let current = null;
    try { current = normalise(await readFile(target, 'utf8')); } catch { /* missing */ }
    if (current === file.text) continue;
    drift++;
    if (check) { console.error(`Out of date: ${file.path}`); continue; }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.text, 'utf8');
    console.log(`Wrote ${file.path}`);
  }
  if (check && drift) { console.error('Run: node scripts/release-notes.mjs'); process.exit(1); }
  if (!drift) console.log('Release notes are up to date.');
}
