export type ProviderId = 'optimizely' | 'abtasty' | 'vwo' | 'legalzoom';
export type FindingKind = 'experiment' | 'feature_flag' | 'personalization' | 'unknown';
export type TriState = 'yes' | 'no' | 'unknown';
export type Activity = 'active' | 'inactive' | 'unknown';
export type FindingStatus = 'active' | 'assigned' | 'excluded' | 'stored' | 'historical' | 'conflicting' | 'unresolved';
export type EvidenceSource = 'runtime' | 'cookie' | 'event-state' | 'signature';

export interface Evidence {
  id: string;
  source: EvidenceSource;
  observedAt: string;
  summary: string;
  fields: Record<string, string | number | boolean | null>;
  limitations: string[];
}

export interface Finding {
  id: string;
  provider: ProviderId;
  product: string;
  projectId: string | null;
  kind: FindingKind;
  campaignId: string;
  name: string | null;
  variantId: string | null;
  variantName: string | null;
  status: FindingStatus;
  activity: Activity;
  exclusion: TriState;
  holdback: TriState;
  application: TriState;
  exposure: TriState;
  providerStatus: string | null;
  evidence: Evidence[];
  limitations: string[];
}

export interface ProviderCoverage {
  provider: ProviderId;
  label: string;
  detected: boolean;
  availability: 'ready' | 'not_detected' | 'not_ready' | 'partial' | 'error';
  capabilities: string[];
  limitations: string[];
  errors: string[];
  count: number;
}

export interface CollectorSnapshot {
  version: 1;
  startedAt: string;
  finishedAt: string;
  origin: string;
  context: { url: string; timeOrigin: number };
  providers: ProviderCoverage[];
  findings: Finding[];
  warnings: string[];
  truncated: boolean;
}

export interface ScanReport {
  schemaVersion: 1;
  id: string;
  extensionVersion: string;
  startedAt: string;
  finishedAt: string;
  origin: string;
  status: 'complete' | 'partial' | 'unavailable';
  providers: ProviderCoverage[];
  findings: Finding[];
  warnings: string[];
  coverage: { frameScope: 'top-level'; snapshot: true; truncated: boolean };
}

export interface SavedReport {
  savedAt: string;
  report: ScanReport;
}
