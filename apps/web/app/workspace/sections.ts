/** Server-side switches decide which connected screens exist; the client only receives the list of enabled keys. */
export function enabledSections(): string {
  if (process.env.NAVYIX_BROWSER_ENABLED !== 'true') return '';
  const flags: Array<[string, string]> = [['team', 'NAVYIX_TEAM_ENABLED'], ['evidence', 'NAVYIX_GITHUB_ENABLED'], ['history', 'NAVYIX_JOURNAL_ENABLED'], ['invitations', 'NAVYIX_INVITATIONS_ENABLED'], ['members', 'NAVYIX_LIFECYCLE_ENABLED'], ['assistant', 'NAVYIX_AI_ENABLED'], ['aiproviders', 'NAVYIX_AI_ENABLED'], ['aiusage', 'NAVYIX_AI_ENABLED']];
  // The evidence screen also exists when only signed CI evidence (G5 part 2) is enabled.
  const on = (key: string, flag: string) => process.env[flag] === 'true' || (key === 'evidence' && process.env.NAVYIX_CI_EVIDENCE_ENABLED === 'true');
  return flags.filter(([key, flag]) => on(key, flag)).map(([key]) => key).join(',');
}
