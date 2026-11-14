import { createElement } from 'react';
import Script from 'next/script';
import { FeatureOff } from '../../feature-off';
import { enabledSections } from '../../sections';
export const dynamic = 'force-dynamic';
export default function AiProvidersPage() {
  if (process.env.NAVYIX_BROWSER_ENABLED !== 'true' || process.env.NAVYIX_AI_ENABLED !== 'true') {
    return <FeatureOff title="AI providers are not enabled" />;
  }
  return <>{createElement('navyix-ai-providers', { sections: enabledSections() })}<Script src="/workbench/ai-providers.mjs" type="module" strategy="afterInteractive" />
    <noscript>JavaScript is required. No keys or provider settings are embedded in this page.</noscript></>;
}
