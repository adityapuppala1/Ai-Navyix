import { createElement } from 'react';
import Script from 'next/script';
import Link from 'next/link';

export const dynamic = 'force-dynamic';
export default function WorkspacePage() {
  // An explicit server configuration switch, not a query parameter or browser preference.
  const connected = process.env.NAVYIX_BROWSER_ENABLED === 'true';
  return <>
    {connected && <nav className="ws-subnav" aria-label="Workspace sections">
      <Link href="/workspace" aria-current="page">Workspace</Link>
      {process.env.NAVYIX_TEAM_ENABLED === 'true' && <Link href="/workspace/team">Manage project team access →</Link>}
      {process.env.NAVYIX_GITHUB_ENABLED === 'true' && <Link href="/workspace/evidence">Inspect GitHub run evidence →</Link>}
      {process.env.NAVYIX_JOURNAL_ENABLED === 'true' && <Link href="/workspace/evidence/history">Saved GitHub observations →</Link>}
      {process.env.NAVYIX_INVITATIONS_ENABLED === 'true' && <Link href="/workspace/invitations">Create or accept an invitation →</Link>}
    </nav>}
    {createElement(connected ? 'navyix-connected-workbench' : 'navyix-workbench', connected && process.env.NAVYIX_DIRECTORY_ENABLED === 'true' ? { 'organization-picker': '' } : {})}
    <Script src={connected ? '/workbench/connected.mjs' : '/workbench/app.mjs'} type="module" strategy="afterInteractive" />
    <noscript>This workspace needs JavaScript. No authenticated project data is embedded in this page.</noscript>
  </>;
}
