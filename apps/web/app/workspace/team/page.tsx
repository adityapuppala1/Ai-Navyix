import { createElement } from 'react';
import Script from 'next/script';
import { FeatureOff } from '../feature-off';
import { enabledSections } from '../sections';
export const dynamic = 'force-dynamic';
export default function TeamPage() {
  const enabled = process.env.NAVYIX_BROWSER_ENABLED === 'true' && process.env.NAVYIX_TEAM_ENABLED === 'true';
  if (!enabled) return <FeatureOff title="Project team access is not enabled">This capability requires authenticated server storage and the project-team database acceptance checks.</FeatureOff>;
  return <>{createElement('navyix-project-team', { sections: enabledSections() })}
    <Script src="/workbench/team.mjs" type="module" strategy="afterInteractive" />
    <noscript>JavaScript is required. Customer member details are not embedded in this page.</noscript></>;
}
