import assert from 'node:assert/strict';
import test from 'node:test';
import { validateSnapshot } from '../src/validate';
import { snapshotFixture } from './report-fixture';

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
