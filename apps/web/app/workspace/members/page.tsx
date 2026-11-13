import { createElement } from 'react';
import Script from 'next/script';
import { FeatureOff } from '../feature-off';
import { enabledSections } from '../sections';
export const dynamic = 'force-dynamic';
export default function MembersPage() {
  if (process.env.NAVYIX_BROWSER_ENABLED !== 'true' || process.env.NAVYIX_LIFECYCLE_ENABLED !== 'true') {
    return <FeatureOff title="Organization members and data are not enabled" />;
  }
  return <>{createElement('navyix-members', { sections: enabledSections() })}<Script src="/workbench/members.mjs" type="module" strategy="afterInteractive" />
    <noscript>JavaScript is required. No member or export data is embedded in this page.</noscript></>;
}
