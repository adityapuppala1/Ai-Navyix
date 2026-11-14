import { createElement } from 'react';
import Script from 'next/script';
import { FeatureOff } from '../../feature-off';
import { enabledSections } from '../../sections';
export const dynamic = 'force-dynamic';
export default function AiUsagePage() {
  if (process.env.NAVYIX_BROWSER_ENABLED !== 'true' || process.env.NAVYIX_AI_ENABLED !== 'true') {
    return <FeatureOff title="AI usage is not enabled" />;
  }
  return <>{createElement('navyix-ai-usage', { sections: enabledSections() })}<Script src="/workbench/ai-usage.mjs" type="module" strategy="afterInteractive" />
    <noscript>JavaScript is required. No usage records are embedded in this page.</noscript></>;
}
