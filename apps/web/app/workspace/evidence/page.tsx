import { createElement } from 'react';
import Script from 'next/script';
import { FeatureOff } from '../feature-off';
import { enabledSections } from '../sections';
export const dynamic = 'force-dynamic';
/** One evidence screen: the GitHub inspector and/or signed CI deliveries, each behind its own server-side flag. */
export default function EvidencePage() {
  const github = process.env.NAVYIX_GITHUB_ENABLED === 'true', ci = process.env.NAVYIX_CI_EVIDENCE_ENABLED === 'true';
  if (process.env.NAVYIX_BROWSER_ENABLED !== 'true' || (!github && !ci))
    return <FeatureOff title="Build and test evidence is not enabled">The authenticated backend, an approved evidence source, and the acceptance checks are required.</FeatureOff>;
  return <>{createElement('navyix-evidence-workbench', { sections: enabledSections(), github: String(github), ci: String(ci) })}<Script src="/workbench/evidence.mjs" type="module" strategy="afterInteractive" /><noscript>This screen requires JavaScript. No project evidence is embedded in this page.</noscript></>;
}
