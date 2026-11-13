import { createElement } from 'react';
import Script from 'next/script';
import { FeatureOff } from '../../feature-off';
import { enabledSections } from '../../sections';
export const dynamic = 'force-dynamic';
export default function EvidenceHistoryPage() {
  if (process.env.NAVYIX_BROWSER_ENABLED !== 'true' || process.env.NAVYIX_JOURNAL_ENABLED !== 'true') {
    return <FeatureOff title="Saved evidence is not enabled">Enable only after the documented database and authentication acceptance checks.</FeatureOff>;
  }
  return <>{createElement('navyix-evidence-history', { sections: enabledSections() })}<Script src="/workbench/journal.mjs" type="module" strategy="afterInteractive" /><noscript>JavaScript and an authenticated session are required. No project data is embedded in this page.</noscript></>;
}
