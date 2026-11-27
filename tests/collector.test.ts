import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';
import { collectPageSnapshot } from '../src/collector';
import { validateSnapshot } from '../src/validate';

type PageOptions = { globals?: Record<string, unknown>; cookies?: string; scripts?: string[]; cookieError?: boolean; url?: string };

function environment(options: PageOptions = {}) {
  const url = new URL(options.url ?? 'https://shop.example.test/checkout?private=keep-transient#cart');
  const location = { href: url.href, origin: url.origin };
  const window = { ...options.globals, location };
  const document = {
    scripts: (options.scripts ?? []).map(src => ({ src })),
    get cookie() { if (options.cookieError) throw new Error('secret cookie error'); return options.cookies ?? ''; },
  };
  return { window, document, performance: { timeOrigin: 1234 }, URL, TextEncoder };
}

function scan(options: PageOptions = {}) {
  const env = environment(options);
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(env)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  try { return validateSnapshot(collectPageSnapshot()); }
  finally {
    for (const [key, value] of saved) {
      if (value) Object.defineProperty(globalThis, key, value);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

function opt(states: unknown, history: unknown = {}, campaigns?: unknown) {
  return { get(key: string) {
    assert.equal(key, 'state');
    return {
      getExperimentStates: () => states,
      getVariationMap: () => history,
      ...(campaigns === undefined ? {} : { getCampaignStates: () => campaigns }),
    };
  } };
}

test('Optimizely preserves holdback, unknown flags and inactive assignments independently', () => {
  const result = scan({ globals: { optimizely: opt({
    '101': { id: '101', variation: { id: '201', name: 'Control' }, isActive: true, isInExperimentHoldback: false },
    '102': { id: '102', variation: { id: '202' }, isActive: true, isInExperimentHoldback: true },
    '103': { id: '103', variation: { id: '203' }, isActive: true },
    '104': { id: '104', variation: { id: '204' }, isActive: false, isInExperimentHoldback: false },
  }) } });
  const find = (id: string) => result.findings.find(item => item.campaignId === id)!;
  assert.equal(find('101').status, 'active');
  assert.equal(find('101').application, 'unknown');
  assert.equal(find('102').status, 'excluded');
  assert.equal(find('102').holdback, 'yes');
  assert.equal(find('102').exclusion, 'unknown');
  assert.equal(find('102').variantId, '202');
  assert.equal(find('103').status, 'assigned');
  assert.equal(find('103').holdback, 'unknown');
  assert.equal(find('104').status, 'assigned');
  assert.equal(find('104').activity, 'inactive');
});

test('relevant campaign holdback overrides active experiment participation without overwriting source flags', () => {
  const result = scan({ globals: { optimizely: opt({
    '101': { id: '101', variation: { id: '201' }, isActive: true, isInExperimentHoldback: false },
  }, {}, {
    '501': { id: '501', experiment: { id: '101' }, variation: { id: '201' }, isInCampaignHoldback: true },
    '502': { id: '502', experiment: { id: '999' }, variation: { id: '201' }, isInCampaignHoldback: true },
  }) } });
  const item = result.findings[0];
  assert.equal(item.status, 'excluded');
  assert.equal(item.holdback, 'yes');
  assert.equal(item.exclusion, 'unknown');
  assert.equal(item.evidence[0].fields.isInExperimentHoldback, false);
  assert.equal(item.evidence[1].fields.isInCampaignHoldback, true);
  assert.equal(item.evidence[1].fields.relatedCampaignId, '501');
  assert.equal(item.evidence.length, 2);
});

test('Optimizely historical variants are not promoted to current activity or leaked with audience data', () => {
  const result = scan({ globals: { optimizely: opt({
    '101': { id: '101', variation: { id: '201' }, isActive: true, isInExperimentHoldback: false,
      audiences: [{ name: 'secret customer', id: 'private-id' }], visitorId: 'do-not-return' },
  }, { '101': { id: '202', name: 'Previous variant', index: 0 }, '103': { id: '203', name: null } }) } });
  assert.equal(result.findings.filter(item => item.status === 'historical').length, 2);
  assert.equal(result.findings.find(item => item.status === 'active')!.variantId, '201');
  assert.ok(result.findings.filter(item => item.status === 'historical').every(item => item.activity === 'unknown'));
  assert.doesNotMatch(JSON.stringify(result), /secret customer|private-id|visitorId|do-not-return|audiences/);
});

test('AB Tasty map, zero variant, redirect, patch, personalization and rejected status semantics', () => {
  const map = {
    '101': { name: 'Original', type: 'ab', status: 'accepted', variationID: 0, variationName: null },
    '102': { type: 'ab', status: 'accepted_by_redirection', variationID: 302 },
    '103': { type: 'ab', sub_type: 'patch', additionalType: 'patch', status: 'accepted', variationID: 303 },
    '104': { type: 'subsegment', status: 'accepted', variationID: 304 },
  };
  const result = scan({ globals: { ABTasty: { getTestsOnPage: () => map, results: {
    ...map,
    '105': { type: 'ab', status: 'pending' },
    '106': { type: 'ab', status: 'target_pages_rejected' },
  } } } });
  const find = (id: string) => result.findings.find(item => item.campaignId === id)!;
  assert.equal(find('101').variantId, '0');
  assert.equal(find('101').status, 'active');
  assert.equal(find('102').application, 'no');
  assert.equal(find('103').kind, 'unknown');
  assert.equal(find('104').kind, 'personalization');
  assert.equal(find('105').status, 'unresolved');
  assert.equal(find('105').activity, 'unknown');
  assert.equal(find('106').status, 'excluded');
  assert.equal(find('106').activity, 'inactive');
  assert.ok(result.findings.every(item => item.holdback === 'unknown' && item.exposure === 'unknown'));
});

test('AB Tasty successful current-page omission cannot become an active assignment from results or event history', () => {
  const result = scan({ globals: { ABTasty: {
    getTestsOnPage: () => ({}),
    results: { '109': { type: 'ab', status: 'accepted', variationID: 309 } },
    eventState: { executedCampaign: { status: 'complete', detail: [{ campaignId: 109, variationId: 309, type: 'ab', status: 'accepted' }] } },
  } } });
  const current = result.findings.find(item => item.status !== 'historical')!;
  const historical = result.findings.find(item => item.status === 'historical')!;
  assert.equal(current.status, 'unresolved');
  assert.equal(current.activity, 'unknown');
  assert.equal(current.evidence.length, 2);
  assert.equal(historical.activity, 'unknown');
  assert.equal(historical.application, 'yes');
  assert.equal(historical.evidence[0].fields.executionTime, null);
  assert.equal(historical.evidence[0].fields.routeScope, 'unknown');
  assert.equal(result.findings.filter(item => item.status === 'active').length, 0);
});

test('AB Tasty differing current variants remain a conflict; missing page API is an explicit coverage limitation', () => {
  const result = scan({ globals: { ABTasty: {
    getTestsOnPage: () => ({ '101': { type: 'ab', status: 'accepted', variationID: 301 } }),
    results: { '101': { type: 'ab', status: 'accepted', variationID: 302 } },
  } } });
  assert.equal(result.findings[0].status, 'conflicting');
  assert.equal(result.findings[0].variantId, null);
  assert.deepEqual(result.findings[0].evidence.map(item => item.fields.variantId), ['301', '302']);
  const fallback = scan({ globals: { ABTasty: { results: { '101': { type: 'ab', status: 'accepted', variationID: 301 } } } } });
  assert.equal(fallback.findings[0].status, 'active');
  assert.match(fallback.findings[0].limitations.join(' '), /current-page map was unavailable/);
});

test('VWO aliases deduplicate identity but preserve variant conflicts, exclusions and pending provenance', () => {
  const result = scan({ cookies: [
    '_vis_opt_exp_101_combi=2', '_wingify_exp_101_combi=2',
    '_vis_opt_exp_102_combi=2', '_wingify_exp_102_combi=3',
    '_wingify_exp_103_exclude=1', '_vis_opt_exp_104_split=2', '_vis_opt_exp_105_combi_choose=3',
    '_vwo_uuid=do-not-return-this', 'debug_vis_opt_exp_106_combi=2',
  ].join('; ') });
  const find = (id: string) => result.findings.find(item => item.campaignId === id)!;
  assert.equal(find('101').status, 'stored');
  assert.equal(find('101').evidence.length, 2);
  assert.equal(find('102').status, 'conflicting');
  assert.equal(find('102').variantId, null);
  assert.equal(find('103').exclusion, 'yes');
  assert.equal(find('103').status, 'stored');
  assert.equal(find('104').providerStatus, 'stored_pending_choice');
  assert.equal(find('105').providerStatus, 'stored_pending_choice');
  assert.ok(result.findings.every(item => item.kind === 'unknown' && item.activity === 'unknown' && item.application === 'unknown'));
  assert.equal(result.findings.some(item => item.campaignId === '106'), false);
  assert.doesNotMatch(JSON.stringify(result), /do-not-return-this|_vwo_uuid|document\.cookie/);
});

test('malformed VWO cookies do not crash valid records or fabricate a first component', () => {
  const result = scan({ cookies: '_vis_opt_exp_101_combi=%E0%A4%A; _wingify_exp_102_combi=1,2; _vis_opt_exp_103_combi=2; _vis_opt_exp_104_exclude=2' });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].campaignId, '103');
  assert.equal(result.providers.find(item => item.provider === 'vwo')!.availability, 'partial');
  assert.doesNotMatch(JSON.stringify(result), /%E0%A4%A|1,2/);
});

test('provider failures are isolated and exception text cannot leak into results', () => {
  const result = scan({ globals: {
    optimizely: { get() { throw new Error('private account token'); } },
    ABTasty: { getTestsOnPage: () => ({ '101': { type: 'ab', status: 'accepted', variationID: 301 } }) },
  }, cookieError: true });
  assert.equal(result.findings[0].provider, 'abtasty');
  assert.equal(result.findings[0].status, 'active');
  assert.equal(result.providers.find(item => item.provider === 'optimizely')!.availability, 'error');
  assert.equal(result.providers.find(item => item.provider === 'vwo')!.availability, 'error');
  assert.doesNotMatch(JSON.stringify(result), /private account token|secret cookie error/);
});

test('signatures detect vendor domains without counting assignments or accepting lookalike hosts', () => {
  const fake = scan({ scripts: ['https://cdn.optimizely.com.evil.test/js/123.js'] });
  assert.ok(fake.providers.every(item => !item.detected));
  const real = scan({ scripts: ['https://cdn.optimizely.com/js/123.js', 'https://try.abtasty.com/123.js'] });
  assert.equal(real.findings.length, 0);
  assert.equal(real.providers[0].detected, true);
  assert.equal(real.providers[1].detected, true);
  assert.equal(real.providers[0].availability, 'not_ready');
});

test('large provider data has bounded output and leaves capacity for other providers', () => {
  const states: Record<string, unknown> = {};
  for (let i = 1; i < 300; i++) states[String(i)] = { id: String(i), experimentName: 'x'.repeat(5000), variation: { id: String(1000 + i), name: 'y'.repeat(5000) }, isActive: true, isInExperimentHoldback: false };
  const result = scan({ globals: { optimizely: opt(states), ABTasty: { getTestsOnPage: () => ({ '1': { type: 'ab', status: 'accepted', variationID: 1 } }) } }, cookies: '_vis_opt_exp_1_combi=2' });
  assert.equal(result.truncated, true);
  assert.ok(result.findings.length <= 100);
  assert.ok(new TextEncoder().encode(JSON.stringify(result)).length <= 128 * 1024);
  assert.ok(result.findings.every(item => (item.name?.length ?? 0) <= 256 && (item.variantName?.length ?? 0) <= 256));
  assert.ok(result.findings.some(item => item.provider === 'abtasty'));
  assert.ok(result.findings.some(item => item.provider === 'vwo'));
});

test('bundled injectable collector executes with no module closure or callback registrations', async () => {
  const bundle = await build({ entryPoints: ['src/collector.ts'], bundle: true, write: false, format: 'iife', globalName: 'Collector', platform: 'browser', target: 'chrome120' });
  const module = vm.runInNewContext(bundle.outputFiles![0].text + '; Collector.collectPageSnapshot.toString();') as string;
  let forbiddenCalls = 0;
  const env = environment({ globals: {
    optimizely: { ...opt({ '101': { id: '101', variation: { id: '201' }, isActive: true, isInExperimentHoldback: false } }), push() { forbiddenCalls++; } },
    VWO: { push() { forbiddenCalls++; } },
    ABTastyStartTest() { forbiddenCalls++; },
    ABTastyReload() { forbiddenCalls++; },
  }, cookies: '_vis_opt_exp_101_combi=2' });
  const result = vm.runInNewContext('(' + module + ')()', env);
  const validated = validateSnapshot(JSON.parse(JSON.stringify(result)));
  assert.equal(validated.findings.length, 2);
  assert.equal(forbiddenCalls, 0);
});

test('LegalZoom site cookies expose four decoded labels without fabricated numeric IDs or current participation', () => {
  const result = scan({ url: 'https://www.legalzoom.com/business/business-formation/?private=keep-transient', cookies: [
    'test_segment_exp-checkout-layout=Control',
    'test_segment_exp-package-copy=Variation%201',
    'test_segment_exp-service-options=Variation%201',
    'test_segment_experiment-offer-model=Variation%201',
    'session=SECRET_SESSION_DO_NOT_COPY', 'tdid=SECRET_VISITOR_DO_NOT_COPY',
  ].join('; ') });
  const findings = result.findings.filter(item => item.provider === 'legalzoom');
  assert.equal(findings.length, 4);
  assert.deepEqual(findings.map(item => item.variantName), ['Control', 'Variation 1', 'Variation 1', 'Variation 1']);
  assert.equal(findings[0].campaignId, 'exp-checkout-layout');
  assert.ok(findings.every(item => item.name === item.campaignId && item.variantId === null && item.kind === 'unknown' && item.status === 'stored'));
  assert.ok(findings.every(item => [item.activity, item.exclusion, item.holdback, item.application, item.exposure].every(value => value === 'unknown')));
  assert.ok(findings.every(item => item.evidence[0].fields.adapterVersion === '0.2.1' && item.evidence[0].fields.scope === 'stored'));
  assert.equal(result.providers.find(item => item.provider === 'legalzoom')!.availability, 'ready');
  assert.ok(result.providers.filter(item => item.provider !== 'legalzoom').every(item => !item.detected));
  assert.doesNotMatch(JSON.stringify(result), /SECRET_SESSION|SECRET_VISITOR|Variation%201|tdid/);
});

test('LegalZoom convention is limited to the exact site and its subdomains', () => {
  const cookies = 'test_segment_exp-checkout-layout=Variation%202';
  for (const host of ['legalzoom.com', 'www.legalzoom.com', 'checkout.legalzoom.com']) {
    assert.equal(scan({ url: `https://${host}/`, cookies }).findings[0].variantName, 'Variation 2');
  }
  for (const host of ['legalzoom.com.evil.test', 'evillegalzoom.com', 'legalzoom.test', 'shop.example.test']) {
    const result = scan({ url: `https://${host}/`, cookies });
    assert.equal(result.findings.length, 0);
    assert.equal(result.providers.find(item => item.provider === 'legalzoom')!.detected, false);
  }
});

test('unsupported LegalZoom names, values, and encoding retain coverage uncertainty without returning their contents', () => {
  const result = scan({ url: 'https://www.legalzoom.com/', cookies: [
    'test_segment_exp-valid=Variation%200',
    'test_segment_exp-malformed=%E0%A4%A',
    'test_segment_exp-double-encoded=Variation%25201',
    'test_segment_exp-unknown=SECRET_PERSONAL_VALUE',
    'test_segment_exp-email=private@example.test',
    'test_segment_exp-url=https%3A%2F%2Fprivate.example.test%2Fsecret',
    'test_segment_exp-leading-zero=Variation%2001',
    'test_segment_exp-long=' + 'SECRET'.repeat(100),
    'test_segment_exp-' + 'a'.repeat(129) + '=Control',
    'test_segment_exp-123e4567-e89b-12d3-a456-426614174000=Control',
    'test_segment_exp-bad%2Fkey=Control',
    '_vis_opt_exp_101_combi=2',
  ].join('; ') });
  const findings = result.findings.filter(item => item.provider === 'legalzoom');
  assert.equal(findings.length, 1);
  assert.equal(findings[0].variantName, 'Variation 0');
  const coverage = result.providers.find(item => item.provider === 'legalzoom')!;
  assert.equal(coverage.detected, true);
  assert.equal(coverage.availability, 'partial');
  assert.ok(coverage.errors.length > 0);
  assert.equal(result.findings.find(item => item.provider === 'vwo')!.variantId, '2');
  assert.doesNotMatch(JSON.stringify(result), /SECRET|private@example|private\.example|123e4567|%E0|%2520|a{129}/);
});

test('duplicate LegalZoom labels deduplicate but differing labels preserve a conflict after repeated matching cookies', () => {
  const result = scan({ url: 'https://www.legalzoom.com/', cookies: [
    ...Array.from({ length: 12 }, () => 'test_segment_exp-checkout-layout=Control'),
    'test_segment_exp-checkout-layout=Variation%201',
    'test_segment_exp-package-copy=Variation%202',
    'test_segment_exp-package-copy=Variation%202',
  ].join('; ') });
  const conflict = result.findings.find(item => item.campaignId === 'exp-checkout-layout')!;
  assert.equal(conflict.status, 'conflicting');
  assert.equal(conflict.variantName, null);
  assert.equal(conflict.variantId, null);
  assert.deepEqual(conflict.evidence.map(item => item.fields.variantName), ['Control', 'Variation 1']);
  const matching = result.findings.find(item => item.campaignId === 'exp-package-copy')!;
  assert.equal(matching.status, 'stored');
  assert.equal(matching.variantName, 'Variation 2');
  assert.equal(matching.evidence.length, 1);
});

test('large LegalZoom cookie sets leave bounded capacity for every other adapter', () => {
  const states = Object.fromEntries(Array.from({ length: 80 }, (_, index) => [String(index + 1), {
    id: index + 1, variation: { id: index + 101 }, isActive: true, isInExperimentHoldback: false,
  }]));
  const ab = Object.fromEntries(Array.from({ length: 80 }, (_, index) => [String(index + 1), { type: 'ab', status: 'accepted', variationID: index + 1 }]));
  const cookies = [
    ...Array.from({ length: 80 }, (_, index) => `test_segment_exp-layout-${index}=Variation%201`),
    ...Array.from({ length: 80 }, (_, index) => `_vis_opt_exp_${index + 1}_combi=2`),
  ].join('; ');
  const result = scan({ url: 'https://www.legalzoom.com/', globals: { optimizely: opt(states), ABTasty: { getTestsOnPage: () => ab } }, cookies });
  assert.ok(result.truncated);
  assert.ok(result.findings.length <= 100);
  assert.ok(new TextEncoder().encode(JSON.stringify(result)).length <= 128 * 1024);
  for (const provider of ['optimizely', 'abtasty', 'vwo', 'legalzoom']) {
    const count = result.findings.filter(item => item.provider === provider).length;
    assert.ok(count > 0 && count <= 25, `${provider} lost its bounded share`);
  }
});

test('LegalZoom cookie-access errors leave valid runtime findings intact and omit exception details', () => {
  const result = scan({ url: 'https://www.legalzoom.com/', cookieError: true, globals: { optimizely: opt({
    '101': { id: '101', variation: { id: '201' }, isActive: true, isInExperimentHoldback: false },
  }) } });
  assert.equal(result.findings[0].provider, 'optimizely');
  assert.equal(result.providers.find(item => item.provider === 'legalzoom')!.availability, 'error');
  assert.doesNotMatch(JSON.stringify(result), /secret cookie error/);
});
