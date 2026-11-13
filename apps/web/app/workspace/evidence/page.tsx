import { createElement } from 'react';
import Script from 'next/script';
import { FeatureOff } from '../feature-off';
import { enabledSections } from '../sections';
export const dynamic = 'force-dynamic';
export default function GitHubEvidencePage() {
  if (process.env.NAVYIX_BROWSER_ENABLED !== 'true' || process.env.NAVYIX_GITHUB_ENABLED !== 'true')
    return <FeatureOff title="GitHub evidence is not enabled">The authenticated backend, an approved project connection, and the acceptance checks are required.</FeatureOff>;
  return <>{createElement('navyix-evidence-workbench', { sections: enabledSections() })}<Script src="/workbench/evidence.mjs" type="module" strategy="afterInteractive" /><noscript>This inspector requires JavaScript. No project evidence is embedded in this page.</noscript></>;
}
