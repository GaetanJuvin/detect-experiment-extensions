import assert from 'node:assert/strict';
import test from 'node:test';
import { validateSnapshot } from '../src/validate';
import { snapshotFixture } from './report-fixture';

function legalZoomFixture() {
  const snapshot = snapshotFixture();
  snapshot.origin = 'https://www.legalzoom.com';
  snapshot.context.url = snapshot.origin + '/checkout';
  snapshot.providers[0].detected = false;
  snapshot.providers[0].availability = 'not_detected';
  snapshot.providers[0].count = 0;
  snapshot.providers.push({ provider: 'legalzoom', label: 'LegalZoom site cookies', detected: true, availability: 'ready', capabilities: ['Stored variant labels'], limitations: [], errors: [], count: 1 });
  snapshot.findings = [{
    id: 'legalzoom:document:exp-checkout-layout:stored:1', provider: 'legalzoom', product: 'LegalZoom site cookies', projectId: null,
    kind: 'unknown', campaignId: 'exp-checkout-layout', name: 'exp-checkout-layout', variantId: null, variantName: 'Control',
    status: 'stored', activity: 'unknown', exclusion: 'unknown', holdback: 'unknown', application: 'unknown', exposure: 'unknown',
    providerStatus: 'stored_evidence', limitations: ['Current participation is unknown.'],
    evidence: [{ id: 'legalzoom:e:1', source: 'cookie', observedAt: snapshot.startedAt, summary: 'Stored site label.',
      fields: { adapterVersion: '0.2.1', scope: 'stored', campaignId: 'exp-checkout-layout', variantId: null, variantName: 'Control', cookieFamily: 'legalzoom_test_segment', assignment: 'yes' }, limitations: [] }],
  }];
  return snapshot;
}

test('validator returns an independent normalized tree and keeps URL only in transient context', () => {
  const input = snapshotFixture();
  const result = validateSnapshot(input);
  assert.notEqual(result, input);
  assert.notEqual(result.findings[0], input.findings[0]);
  assert.notEqual(result.findings[0].evidence[0].fields, input.findings[0].evidence[0].fields);
  assert.equal(result.origin, 'https://example.test');
  assert.equal(result.context.url, input.context.url);
  input.findings[0].name = 'Changed later';
  assert.equal(result.findings[0].name, 'Checkout copy');
});

test('unexpected visitor data and nested payloads fail closed', () => {
  const top = { ...snapshotFixture(), visitorId: 'secret' };
  assert.throws(() => validateSnapshot(top), /unexpected field/);
  const nested = snapshotFixture();
  (nested.findings[0].evidence[0].fields as Record<string, unknown>).audiences = [{ email: 'secret@example.test' }];
  assert.throws(() => validateSnapshot(nested), /unexpected field/);
  const objectValue = snapshotFixture();
  (objectValue.findings[0].evidence[0].fields as Record<string, unknown>).variantId = { secret: true };
  assert.throws(() => validateSnapshot(objectValue), /allowed primitives/);
});

test('accessor input is rejected without invoking it', () => {
  const input = snapshotFixture();
  let getterCalls = 0;
  Object.defineProperty(input.findings[0], 'name', { enumerable: true, get() { getterCalls++; return 'secret'; } });
  assert.throws(() => validateSnapshot(input), /accessor/);
  assert.equal(getterCalls, 0);
});

test('prototype pollution keys are rejected and do not affect ordinary objects', () => {
  const input = snapshotFixture();
  Object.defineProperty(input.findings[0].evidence[0].fields, '__proto__', { enumerable: true, value: { polluted: true } });
  assert.throws(() => validateSnapshot(input), /unexpected field/);
  assert.equal(({} as { polluted?: boolean }).polluted, undefined);
});

test('display strings redact URLs, email addresses, UUIDs and control characters', () => {
  const input = snapshotFixture();
  input.findings[0].name = '\u202eTest https://private.example.test/?token=123 person@example.test 123e4567-e89b-12d3-a456-426614174000';
  const result = validateSnapshot(input);
  assert.doesNotMatch(result.findings[0].name!, /private\.example|token=123|person@example|123e4567|\u202e/);
  assert.match(result.findings[0].name!, /URL removed/);
});

test('wrong schema, bad enum, reversed times and mismatched origin are rejected', () => {
  assert.throws(() => validateSnapshot({ ...snapshotFixture(), version: 9 }), /schema/);
  const badEnum = snapshotFixture();
  (badEnum.findings[0] as unknown as Record<string, unknown>).holdback = false;
  assert.throws(() => validateSnapshot(badEnum), /enum/);
  assert.throws(() => validateSnapshot({ ...snapshotFixture(), finishedAt: '2026-11-25T00:00:00.000Z' }), /reversed/);
  assert.throws(() => validateSnapshot({ ...snapshotFixture(), origin: 'https://another.example' }), /page context/);
});

test('unsupported active and exposure claims fail independently of display text', () => {
  const holdback = snapshotFixture();
  holdback.findings[0].holdback = 'yes';
  assert.throws(() => validateSnapshot(holdback), /active status conflicts/);
  const missing = snapshotFixture();
  missing.findings[0].holdback = 'unknown';
  assert.throws(() => validateSnapshot(missing), /known holdback/);
  const noEvidence = snapshotFixture();
  noEvidence.findings[0].evidence = [];
  assert.throws(() => validateSnapshot(noEvidence), /requires evidence/);
  const exposure = snapshotFixture();
  exposure.findings[0].exposure = 'yes';
  assert.throws(() => validateSnapshot(exposure), /enum/);
});

test('counts, duplicate identities and identifier mismatches are rejected', () => {
  const count = snapshotFixture(); count.providers[0].count = 2;
  assert.throws(() => validateSnapshot(count), /count/);
  const duplicate = snapshotFixture(); duplicate.findings.push(structuredClone(duplicate.findings[0])); duplicate.providers[0].count = 2;
  assert.throws(() => validateSnapshot(duplicate), /duplicate finding/);
  const mismatch = snapshotFixture(); mismatch.findings[0].evidence[0].fields.campaignId = '999';
  assert.throws(() => validateSnapshot(mismatch), /identity does not match/);
});

test('record and string limits reject overlong payloads', () => {
  const length = snapshotFixture(); length.findings[0].name = 'x'.repeat(257);
  assert.throws(() => validateSnapshot(length), /string limit/);
  const count = snapshotFixture(); count.findings = Array.from({ length: 101 }, () => structuredClone(count.findings[0]));
  assert.throws(() => validateSnapshot(count), /array limit/);
  const context = snapshotFixture(); context.context.url = 'https://example.test/' + 'x'.repeat(16384);
  assert.throws(() => validateSnapshot(context), /string limit/);
});

test('historical records cannot claim current activity', () => {
  const input = snapshotFixture();
  input.findings[0].status = 'historical';
  input.findings[0].evidence[0].fields.scope = 'historical';
  input.findings[0].evidence[0].fields.api = 'getVariationMap';
  assert.throws(() => validateSnapshot(input), /historical evidence cannot/);
  input.findings[0].activity = 'unknown';
  assert.equal(validateSnapshot(input).findings[0].status, 'historical');
});

test('new site-cookie reports validate while legacy three-provider reports retain their original coverage', () => {
  const legacy = validateSnapshot(snapshotFixture());
  assert.equal(legacy.providers.length, 3);
  assert.equal(legacy.findings[0].evidence[0].fields.adapterVersion, '0.2.0');
  const current = validateSnapshot(legalZoomFixture());
  assert.equal(current.providers.length, 4);
  assert.equal(current.findings[0].variantId, null);
  assert.equal(current.findings[0].variantName, 'Control');
  assert.equal(current.findings[0].campaignId, 'exp-checkout-layout');
  assert.equal(current.findings[0].kind, 'unknown');
});

test('site-cookie findings require supported origins and their own complete provider coverage', () => {
  for (const origin of ['https://legalzoom.com.evil.test', 'https://evillegalzoom.com', 'https://example.test']) {
    const input = legalZoomFixture();
    input.origin = origin;
    input.context.url = origin + '/checkout';
    assert.throws(() => validateSnapshot(input), /outside its supported origin/);
  }
  const missingCoverage = legalZoomFixture();
  missingCoverage.providers.pop();
  assert.throws(() => validateSnapshot(missingCoverage), /matching provider coverage/);
  const replacedLegacy = legalZoomFixture();
  replacedLegacy.providers.splice(2, 1);
  assert.throws(() => validateSnapshot(replacedLegacy), /coverage must be complete and unique/);
  const duplicatedCoverage = legalZoomFixture();
  duplicatedCoverage.providers[2] = structuredClone(duplicatedCoverage.providers[3]);
  assert.throws(() => validateSnapshot(duplicatedCoverage), /coverage must be complete and unique/);
});

test('site-cookie validation rejects personal-looking keys, unknown labels, unsupported fields, and adapter versions', () => {
  for (const key of ['exp-person@example.test', 'exp-https://example.test', 'exp-123e4567-e89b-12d3-a456-426614174000', 'exp-' + 'x'.repeat(129), '456']) {
    const input = legalZoomFixture();
    input.findings[0].campaignId = key;
    assert.throws(() => validateSnapshot(input), /unsupported site campaign key/);
  }
  for (const label of ['Variation%201', 'Variation 01', 'Visitor abc123', 'person@example.test']) {
    const input = legalZoomFixture();
    input.findings[0].evidence[0].fields.variantName = label;
    assert.throws(() => validateSnapshot(input), /unsupported site variant label/);
  }
  const extra = legalZoomFixture();
  extra.findings[0].evidence[0].fields.providerStatus = 'private runtime detail';
  assert.throws(() => validateSnapshot(extra), /unsupported site-cookie evidence field/);
  const wrongVersion = legalZoomFixture();
  wrongVersion.findings[0].evidence[0].fields.adapterVersion = '0.2.0';
  assert.throws(() => validateSnapshot(wrongVersion), /unsupported adapter version/);
  const legacyLabel = snapshotFixture();
  legacyLabel.findings[0].evidence[0].fields.variantName = 'Control';
  assert.throws(() => validateSnapshot(legacyLabel), /unsupported variant-label evidence field/);
  const legacySlug = snapshotFixture();
  legacySlug.findings[0].campaignId = 'exp-checkout-layout';
  assert.throws(() => validateSnapshot(legacySlug), /unsupported identifier/);
});

test('site-cookie findings cannot fabricate vendor identity, experiment kind, numeric IDs, or runtime claims', () => {
  const mutations = [
    { product: 'Optimizely Web' }, { projectId: '123' }, { kind: 'experiment' }, { variantId: '1' },
    { activity: 'active' }, { exclusion: 'yes' }, { holdback: 'no' }, { application: 'yes' },
    { status: 'assigned' }, { name: 'Unrelated private name' }, { id: 'legalzoom:document:unrelated:stored:1' },
  ];
  for (const mutation of mutations) {
    const input = legalZoomFixture();
    Object.assign(input.findings[0], mutation);
    assert.throws(() => validateSnapshot(input));
  }
  const wrongSource = legalZoomFixture();
  wrongSource.findings[0].evidence[0].source = 'runtime';
  assert.throws(() => validateSnapshot(wrongSource), /unsupported LegalZoom evidence source/);
  const forgedId = legalZoomFixture();
  forgedId.findings[0].evidence[0].fields.variantId = '1';
  assert.throws(() => validateSnapshot(forgedId), /unsupported LegalZoom evidence source/);
});

test('site-cookie conflicts require different supported labels and cannot select a winning variant', () => {
  const conflict = legalZoomFixture();
  const observation = structuredClone(conflict.findings[0].evidence[0]);
  observation.id = 'legalzoom:e:2';
  observation.fields.variantName = 'Variation 1';
  conflict.findings[0].evidence.push(observation);
  assert.throws(() => validateSnapshot(conflict), /stored site variant label does not match/);
  conflict.findings[0].status = 'conflicting';
  conflict.findings[0].providerStatus = 'conflicting_stored_evidence';
  conflict.findings[0].variantName = null;
  assert.equal(validateSnapshot(conflict).findings[0].status, 'conflicting');
  const selected = structuredClone(conflict);
  selected.findings[0].variantName = 'Control';
  assert.throws(() => validateSnapshot(selected), /conflict requires distinct stored labels/);
  conflict.findings[0].evidence[1].fields.variantName = 'Control';
  assert.throws(() => validateSnapshot(conflict), /conflict requires distinct stored labels/);
});
