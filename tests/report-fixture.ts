import type { CollectorSnapshot, ProviderCoverage, ScanReport } from '../src/shared/types';

export const fixtureTime = '2026-11-26T23:00:00.000Z';
export const fixtureUrl = 'https://example.test/checkout?private=never-export#account';

export function snapshotFixture(): CollectorSnapshot {
  const providers: ProviderCoverage[] = [
    { provider: 'optimizely', label: 'Optimizely Web', detected: true, availability: 'ready', capabilities: ['runtime assignment'], limitations: [], errors: [], count: 1 },
    { provider: 'abtasty', label: 'AB Tasty', detected: false, availability: 'not_detected', capabilities: [], limitations: [], errors: [], count: 0 },
    { provider: 'vwo', label: 'VWO / Wingify', detected: false, availability: 'not_detected', capabilities: [], limitations: [], errors: [], count: 0 },
  ];
  return {
    version: 1, startedAt: fixtureTime, finishedAt: fixtureTime,
    origin: 'https://example.test', context: { url: fixtureUrl, timeOrigin: 1234 },
    providers, findings: [{
      id: 'optimizely:123:456', provider: 'optimizely', product: 'Web Experimentation', projectId: '123',
      kind: 'experiment', campaignId: '456', name: 'Checkout copy', variantId: '789', variantName: 'Short copy',
      status: 'active', activity: 'active', exclusion: 'no', holdback: 'no', application: 'unknown', exposure: 'unknown',
      providerStatus: 'active', limitations: ['Provider state does not prove rendering.'],
      evidence: [{ id: 'optimizely:e:1', source: 'runtime', observedAt: fixtureTime, summary: 'Runtime reports assignment.',
        fields: { adapterVersion: '0.2.0', api: 'getExperimentStates', scope: 'current', campaignId: '456', variantId: '789', assignment: 'yes', isActive: true, isInExperimentHoldback: false }, limitations: [] }],
    }], warnings: [], truncated: false,
  };
}

export function reportFixture(): ScanReport {
  const snapshot = snapshotFixture();
  return {
    schemaVersion: 1, id: 'scan-fixture-1', extensionVersion: '0.2.0', startedAt: fixtureTime,
    finishedAt: fixtureTime, origin: snapshot.origin, status: 'complete', providers: snapshot.providers,
    findings: snapshot.findings, warnings: [], coverage: { frameScope: 'top-level', snapshot: true, truncated: false },
  };
}
