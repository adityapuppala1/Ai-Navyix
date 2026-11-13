import { createElement } from 'react';
import Script from 'next/script';
import { enabledSections } from './sections';

export const dynamic = 'force-dynamic';
export default function WorkspacePage() {
  // An explicit server configuration switch, not a query parameter or browser preference.
  const connected = process.env.NAVYIX_BROWSER_ENABLED === 'true';
  const attributes: Record<string, string> = {};
  if (connected && process.env.NAVYIX_DIRECTORY_ENABLED === 'true') attributes['organization-picker'] = '';
  // The shell sidebar and command palette link to the other screens; only enabled ones are listed.
  if (connected) attributes.sections = enabledSections();
  return <>
    {createElement(connected ? 'navyix-connected-workbench' : 'navyix-workbench', attributes)}
    <Script src={connected ? '/workbench/connected.mjs' : '/workbench/app.mjs'} type="module" strategy="afterInteractive" />
    <noscript>This workspace needs JavaScript. No authenticated project data is embedded in this page.</noscript>
  </>;
}
