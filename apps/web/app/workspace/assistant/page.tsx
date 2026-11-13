import { createElement } from 'react';
import Script from 'next/script';
import { FeatureOff } from '../feature-off';
import { enabledSections } from '../sections';
export const dynamic = 'force-dynamic';
export default function AssistantPage() {
  if (process.env.NAVYIX_BROWSER_ENABLED !== 'true' || process.env.NAVYIX_AI_ENABLED !== 'true') {
    return <FeatureOff title="AI drafts are not enabled" />;
  }
  return <>{createElement('navyix-assistant', { sections: enabledSections() })}<Script src="/workbench/assistant.mjs" type="module" strategy="afterInteractive" />
    <noscript>JavaScript is required. No project records or drafts are embedded in this page.</noscript></>;
}
