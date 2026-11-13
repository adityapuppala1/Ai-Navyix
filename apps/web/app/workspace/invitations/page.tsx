import { createElement } from 'react';
import Script from 'next/script';
import { FeatureOff } from '../feature-off';
import { enabledSections } from '../sections';
export const dynamic = 'force-dynamic';
export default function InvitationsPage() {
  if (process.env.NAVYIX_BROWSER_ENABLED !== 'true' || process.env.NAVYIX_INVITATIONS_ENABLED !== 'true') {
    return <FeatureOff title="Invitations are not enabled" />;
  }
  return <>{createElement('navyix-invitations', { sections: enabledSections() })}<Script src="/workbench/invitations.mjs" type="module" strategy="afterInteractive" />
    <noscript>JavaScript is required. No invitation code is embedded in this page.</noscript></>;
}
