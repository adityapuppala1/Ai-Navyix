/** Server-side switches decide which connected screens exist; the client only receives the list of enabled keys. */
export function enabledSections(): string {
  if (process.env.NAVYIX_BROWSER_ENABLED !== 'true') return '';
  const flags: Array<[string, string]> = [['team', 'NAVYIX_TEAM_ENABLED'], ['evidence', 'NAVYIX_GITHUB_ENABLED'], ['history', 'NAVYIX_JOURNAL_ENABLED'], ['invitations', 'NAVYIX_INVITATIONS_ENABLED'], ['members', 'NAVYIX_LIFECYCLE_ENABLED'], ['assistant', 'NAVYIX_AI_ENABLED']];
  return flags.filter(([, flag]) => process.env[flag] === 'true').map(([key]) => key).join(',');
}
