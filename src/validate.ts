import type { CollectorSnapshot, Evidence, Finding, ProviderCoverage, ProviderId } from './shared/types';

const MAX_BYTES = 128 * 1024;
const PROVIDERS = ['optimizely', 'abtasty', 'vwo', 'legalzoom'] as const;
const LEGACY_PROVIDERS = ['optimizely', 'abtasty', 'vwo'] as const;
const FIELD_KEYS = new Set([
  'adapterVersion', 'api', 'scope', 'campaignId', 'variantId', 'isActive',
  'isInExperimentHoldback', 'assignment', 'providerStatus', 'type', 'subType',
  'additionalType', 'executionTime', 'routeScope', 'cookieFamily', 'cookieKind', 'exclusion',
  'isInCampaignHoldback', 'relatedCampaignId', 'experimentId', 'variationId', 'variantName',
]);

function fail(message: string): never { throw new Error('Invalid snapshot: ' + message); }

function object(value: unknown, keys?: readonly string[], maximum = 32): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('expected a plain object.');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail('unsupported object prototype.');
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length > maximum) fail('object field limit exceeded.');
  for (const key of ownKeys) {
    if (typeof key !== 'string' || (keys && !keys.includes(key))) fail('unexpected field.');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) fail('accessor fields are not allowed.');
  }
  return value as Record<string, unknown>;
}

function valueAt(value: Record<string, unknown>, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function array(value: unknown, maximum: number): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) fail('array limit or shape is invalid.');
  const copy: unknown[] = [];
  for (let i = 0; i < value.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
    if (!descriptor || !('value' in descriptor)) fail('sparse arrays or accessors are not supported.');
    copy.push(descriptor.value);
  }
  return copy;
}

function string(value: unknown, maximum = 256, redact = true): string {
  if (typeof value !== 'string' || value.length > maximum) fail('string limit or shape is invalid.');
  if (!redact) return value;
  return value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/(?:https?|ftp|file|chrome-extension):\/\/[^\s<>]+/gi, '[URL removed]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email removed]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[identifier removed]');
}

function nullableString(value: unknown): string | null {
  return value === null ? null : string(value);
}

function identifier(value: unknown, nullable = false): string | null {
  if (value === null && nullable) return null;
  if (typeof value !== 'string' || !/^\d{1,64}$/.test(value)) fail('unsupported identifier.');
  return value;
}

function campaignIdentifier(value: unknown, provider: ProviderId): string {
  if (provider !== 'legalzoom') return identifier(value)!;
  if (typeof value !== 'string' || value.length > 128 || !/^(?:exp|experiment)-[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value)
    || /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(value)) fail('unsupported site campaign key.');
  return value;
}

function siteVariantLabel(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:Control|Variation (?:0|[1-9][0-9]{0,8}))$/.test(value)) fail('unsupported site variant label.');
  return value;
}

function enumeration<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) fail('unsupported enum value.');
  return value as T;
}

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') fail('expected a boolean.');
  return value;
}

function number(value: unknown, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > maximum) fail('invalid numeric field.');
  return value;
}

function timestamp(value: unknown): string {
  const date = string(value, 24, false);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(date) || !Number.isFinite(Date.parse(date))) fail('invalid timestamp.');
  return date;
}

function strings(value: unknown, max = 8): string[] {
  return array(value, max).map(item => string(item));
}

function evidence(input: unknown, provider: ProviderId): Evidence {
  const source = object(input, ['id', 'source', 'observedAt', 'summary', 'fields', 'limitations']);
  const evidenceId = string(valueAt(source, 'id'), 128, false);
  if (!new RegExp('^' + provider + ':e:\\d+$').test(evidenceId)) fail('evidence identity is invalid.');
  const rawFields = object(valueAt(source, 'fields'), [...FIELD_KEYS], FIELD_KEYS.size);
  const fields: Evidence['fields'] = {};
  for (const key of Object.keys(rawFields)) {
    const raw = valueAt(rawFields, key);
    if (raw === null || typeof raw === 'boolean') fields[key] = raw;
    else if (typeof raw === 'number') fields[key] = number(raw);
    else if (typeof raw === 'string') fields[key] = string(raw);
    else fail('evidence fields must be allowed primitives.');
  }
  if (fields.adapterVersion !== (provider === 'legalzoom' ? '0.2.1' : '0.2.0')) fail('unsupported adapter version.');
  if (!['current', 'historical', 'stored'].includes(String(fields.scope))) fail('evidence scope is missing.');
  campaignIdentifier(fields.campaignId, provider);
  if (fields.variantId !== undefined) identifier(fields.variantId, true);
  if (fields.assignment !== undefined) enumeration(fields.assignment, ['yes', 'no', 'unknown']);
  if (fields.exclusion !== undefined) enumeration(fields.exclusion, ['yes', 'no', 'unknown']);
  for (const key of ['isActive', 'isInExperimentHoldback', 'isInCampaignHoldback']) {
    if (fields[key] !== undefined && fields[key] !== null && typeof fields[key] !== 'boolean') fail('invalid runtime boolean evidence.');
  }
  if (fields.executionTime !== undefined && fields.executionTime !== null) fail('this adapter does not support execution timestamps.');
  const kind = enumeration(valueAt(source, 'source'), ['runtime', 'cookie', 'event-state', 'signature'] as const);
  const api = fields.api;
  for (const key of ['relatedCampaignId', 'experimentId', 'variationId']) if (fields[key] !== undefined) identifier(fields[key], true);
  if (provider === 'optimizely' && (kind !== 'runtime' || !['getExperimentStates', 'getVariationMap', 'getCampaignStates'].includes(String(api)))) fail('unsupported Optimizely evidence source.');
  if (provider === 'abtasty' && !((kind === 'runtime' && ['getTestsOnPage', 'results'].includes(String(api))) || (kind === 'event-state' && api === 'eventState.executedCampaign'))) fail('unsupported AB Tasty evidence source.');
  if (provider === 'vwo') {
    if (kind !== 'cookie' || fields.scope !== 'stored' || !['vwo_legacy', 'wingify'].includes(String(fields.cookieFamily)) || !['combi', 'exclude', 'split', 'combi_choose'].includes(String(fields.cookieKind))) fail('unsupported VWO evidence source.');
  }
  if (provider === 'legalzoom') {
    const allowed = ['adapterVersion', 'scope', 'campaignId', 'variantId', 'variantName', 'cookieFamily', 'assignment'];
    if (Object.keys(fields).some(key => !allowed.includes(key))) fail('unsupported site-cookie evidence field.');
    if (kind !== 'cookie' || fields.scope !== 'stored' || fields.cookieFamily !== 'legalzoom_test_segment'
      || fields.variantId !== null || fields.assignment !== 'yes') fail('unsupported LegalZoom evidence source.');
    siteVariantLabel(fields.variantName);
  } else if (fields.variantName !== undefined) fail('unsupported variant-label evidence field.');
  return {
    id: evidenceId,
    source: kind,
    observedAt: timestamp(valueAt(source, 'observedAt')),
    summary: string(valueAt(source, 'summary')),
    fields,
    limitations: strings(valueAt(source, 'limitations')),
  };
}

function finding(input: unknown): Finding {
  const source = object(input, ['id', 'provider', 'product', 'projectId', 'kind', 'campaignId', 'name', 'variantId', 'variantName', 'status', 'activity', 'exclusion', 'holdback', 'application', 'exposure', 'providerStatus', 'evidence', 'limitations']);
  const provider = enumeration(valueAt(source, 'provider'), PROVIDERS);
  const findingId = string(valueAt(source, 'id'), 256, false);
  if (!new RegExp('^' + provider + ':[A-Za-z0-9:._-]+$').test(findingId)) fail('finding identity is invalid.');
  const result: Finding = {
    id: findingId,
    provider,
    product: string(valueAt(source, 'product')),
    projectId: identifier(valueAt(source, 'projectId'), true),
    kind: enumeration(valueAt(source, 'kind'), ['experiment', 'feature_flag', 'personalization', 'unknown'] as const),
    campaignId: campaignIdentifier(valueAt(source, 'campaignId'), provider),
    name: nullableString(valueAt(source, 'name')),
    variantId: identifier(valueAt(source, 'variantId'), true),
    variantName: nullableString(valueAt(source, 'variantName')),
    status: enumeration(valueAt(source, 'status'), ['active', 'assigned', 'excluded', 'stored', 'historical', 'conflicting', 'unresolved'] as const),
    activity: enumeration(valueAt(source, 'activity'), ['active', 'inactive', 'unknown'] as const),
    exclusion: enumeration(valueAt(source, 'exclusion'), ['yes', 'no', 'unknown'] as const),
    holdback: enumeration(valueAt(source, 'holdback'), ['yes', 'no', 'unknown'] as const),
    application: enumeration(valueAt(source, 'application'), ['yes', 'no', 'unknown'] as const),
    exposure: enumeration(valueAt(source, 'exposure'), ['unknown'] as const),
    providerStatus: nullableString(valueAt(source, 'providerStatus')),
    evidence: array(valueAt(source, 'evidence'), 8).map(item => evidence(item, provider)),
    limitations: strings(valueAt(source, 'limitations')),
  };
  if (!result.evidence.length) fail('a finding requires evidence.');
  for (const item of result.evidence) if (item.fields.campaignId !== result.campaignId) fail('campaign evidence identity does not match.');
  if (result.status === 'active') {
    if (result.variantId === null || result.activity !== 'active' || result.exclusion === 'yes' || result.holdback === 'yes') fail('active status conflicts with participation fields.');
    if (provider === 'optimizely' && result.holdback !== 'no') fail('Optimizely active status requires known holdback state.');
    if (!result.evidence.some(item => item.source === 'runtime' && item.fields.scope === 'current' && item.fields.assignment === 'yes' && item.fields.variantId === result.variantId)) fail('active status requires current assignment evidence.');
  }
  if (result.status === 'assigned' && (result.variantId === null || !result.evidence.some(item => item.source === 'runtime' && item.fields.scope === 'current' && item.fields.variantId === result.variantId))) fail('assignment status lacks current evidence.');
  if (result.status === 'excluded' && result.exclusion !== 'yes' && result.holdback !== 'yes') fail('exclusion status lacks exclusion evidence.');
  if (result.status === 'historical' && (result.activity !== 'unknown' || result.evidence.some(item => item.fields.scope !== 'historical'))) fail('historical evidence cannot establish current activity.');
  if (result.status === 'stored' && (result.activity !== 'unknown' || result.evidence.some(item => item.fields.scope !== 'stored'))) fail('stored evidence cannot establish current activity.');
  if (provider !== 'optimizely' && result.holdback !== 'unknown') fail('unsupported holdback claim.');
  if (provider === 'vwo' && (result.kind !== 'unknown' || result.activity !== 'unknown' || result.application !== 'unknown' || !['stored', 'conflicting'].includes(result.status))) fail('VWO cookie evidence cannot support current participation claims.');
  if (provider === 'legalzoom') {
    if (result.product !== 'LegalZoom site cookies' || result.projectId !== null || result.name !== result.campaignId
      || !new RegExp('^legalzoom:document:' + result.campaignId + ':stored:\\d+$').test(result.id)) fail('site-cookie finding identity is invalid.');
    if (result.kind !== 'unknown' || result.variantId !== null || result.activity !== 'unknown' || result.exclusion !== 'unknown'
      || result.holdback !== 'unknown' || result.application !== 'unknown' || !['stored', 'conflicting'].includes(result.status)) fail('site cookies cannot support runtime or numeric variant claims.');
    const variants = new Set(result.evidence.map(item => siteVariantLabel(item.fields.variantName)));
    if (result.status === 'stored' && (variants.size !== 1 || result.variantName !== [...variants][0] || result.providerStatus !== 'stored_evidence')) fail('stored site variant label does not match its evidence.');
    if (result.status === 'conflicting' && (variants.size < 2 || result.variantName !== null || result.providerStatus !== 'conflicting_stored_evidence')) fail('site-cookie conflict requires distinct stored labels.');
  }
  return result;
}

function provider(input: unknown): ProviderCoverage {
  const source = object(input, ['provider', 'label', 'detected', 'availability', 'capabilities', 'limitations', 'errors', 'count']);
  const count = number(valueAt(source, 'count'), 100);
  if (!Number.isInteger(count)) fail('provider count must be an integer.');
  return {
    provider: enumeration(valueAt(source, 'provider'), PROVIDERS),
    label: string(valueAt(source, 'label')),
    detected: boolean(valueAt(source, 'detected')),
    availability: enumeration(valueAt(source, 'availability'), ['ready', 'not_detected', 'not_ready', 'partial', 'error'] as const),
    capabilities: strings(valueAt(source, 'capabilities')),
    limitations: strings(valueAt(source, 'limitations')),
    errors: strings(valueAt(source, 'errors')),
    count,
  };
}

/** Reconstruct a bounded payload in the trusted extension world. Never trust a page object. */
export function validateSnapshot(input: unknown): CollectorSnapshot {
  try {
    const source = object(input, ['version', 'startedAt', 'finishedAt', 'origin', 'context', 'providers', 'findings', 'warnings', 'truncated']);
    if (valueAt(source, 'version') !== 1) fail('unsupported schema version.');
    const context = object(valueAt(source, 'context'), ['url', 'timeOrigin']);
    const origin = string(valueAt(source, 'origin'), 2048, false);
    const url = string(valueAt(context, 'url'), 16384, false);
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.origin !== origin || new URL(origin).href !== origin + '/') fail('invalid page context.');
    const result: CollectorSnapshot = {
      version: 1,
      startedAt: timestamp(valueAt(source, 'startedAt')),
      finishedAt: timestamp(valueAt(source, 'finishedAt')),
      origin,
      context: { url, timeOrigin: number(valueAt(context, 'timeOrigin')) },
      providers: array(valueAt(source, 'providers'), 4).map(provider),
      findings: array(valueAt(source, 'findings'), 100).map(finding),
      warnings: strings(valueAt(source, 'warnings')),
      truncated: boolean(valueAt(source, 'truncated')),
    };
    if (Date.parse(result.finishedAt) < Date.parse(result.startedAt)) fail('observation times are reversed.');
    const coverageIds = new Set(result.providers.map(item => item.provider));
    if (![3, 4].includes(result.providers.length) || coverageIds.size !== result.providers.length
      || !LEGACY_PROVIDERS.every(id => coverageIds.has(id))) fail('provider coverage must be complete and unique.');
    const isLegalZoom = parsed.hostname === 'legalzoom.com' || parsed.hostname.endsWith('.legalzoom.com');
    if (!isLegalZoom && result.providers.some(item => item.provider === 'legalzoom' && item.detected)) fail('site-cookie evidence is outside its supported origin.');
    const identities = new Set<string>();
    const evidenceIds = new Set<string>();
    for (const item of result.findings) {
      if (!coverageIds.has(item.provider)) fail('finding has no matching provider coverage.');
      if (item.provider === 'legalzoom' && !isLegalZoom) fail('site-cookie evidence is outside its supported origin.');
      if (identities.has(item.id)) fail('duplicate finding identity.');
      identities.add(item.id);
      for (const observation of item.evidence) {
        if (evidenceIds.has(observation.id)) fail('duplicate evidence identity.');
        evidenceIds.add(observation.id);
      }
    }
    for (const item of result.providers) {
      const actual = result.findings.filter(candidate => candidate.provider === item.provider).length;
      if (actual !== item.count || (actual > 0 && !item.detected)) fail('provider coverage count does not match findings.');
    }
    if (new TextEncoder().encode(JSON.stringify(result)).length > MAX_BYTES) fail('normalized payload limit exceeded.');
    return result;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Invalid snapshot: ')) throw error;
    throw new Error('Invalid snapshot: unsafe or unreadable payload.');
  }
}
