import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeReportForExport, saveReport, loadSavedReports, deleteReport } from '../src/storage';
import { reportFixture } from './report-fixture';

function storageMock() {
  const values: Record<string, unknown> = {};
  let trustedCalls = 0;
  globalThis.chrome = { storage: { local: {
    setAccessLevel: async (arg: {accessLevel: string}) => { assert.equal(arg.accessLevel, 'TRUSTED_CONTEXTS'); trustedCalls++; },
    get: async (key: string) => ({ [key]: structuredClone(values[key]) }),
    set: async (data: Record<string, unknown>) => { Object.assign(values, structuredClone(data)); },
  } } } as unknown as typeof chrome;
  return { values, get trustedCalls() { return trustedCalls; } };
}

test('export omits transient URL, browser identities, and unknown top-level data', () => {
  const source = { ...reportFixture(), context: { url: 'https://example.test/account?token=secret', tabId: 42 }, visitorId: 'private-visitor-id', rawCookies: 'auth=secret' };
  const safe = normalizeReportForExport(source);
  const json = JSON.stringify(safe);
  assert.equal(safe.origin, 'https://example.test');
  for (const secret of ['token=secret', 'private-visitor-id', 'rawCookies', 'tabId']) assert.ok(!json.includes(secret));
  assert.ok(safe.findings.some(f => f.campaignId === '456'));
});

test('save refuses a full URL disguised as an origin', () => {
  assert.throws(() => normalizeReportForExport({ ...reportFixture(), origin: 'https://example.test/account?token=private' }), /origin/i);
});

test('unavailable scans cannot be saved as successful reports', () => {
  assert.throws(() => normalizeReportForExport({ ...reportFixture(), status: 'unavailable' }), /completed|partial/);
});

test('local reports can be saved, reopened, deduplicated and deleted', async () => {
  const mock = storageMock();
  assert.equal((await loadSavedReports()).length, 0);
  assert.equal((await saveReport(reportFixture())).length, 1);
  assert.equal((await saveReport(reportFixture())).length, 1);
  assert.equal((await loadSavedReports())[0].report.id, 'scan-fixture-1');
  assert.equal((await deleteReport('scan-fixture-1')).length, 0);
  assert.equal((await loadSavedReports()).length, 0);
  assert.ok(mock.trustedCalls >= 5);
});

test('storage preserves unsupported data instead of silently overwriting it', async () => {
  const mock = storageMock();
  mock.values.experimentInspectorReportsV1 = [{ savedAt: '2026-11-26T23:00:00.000Z', report: { schemaVersion: 99 } }];
  await assert.rejects(() => saveReport(reportFixture()));
  assert.equal((mock.values.experimentInspectorReportsV1 as any[])[0].report.schemaVersion, 99);
});

test('opening saved reports after an upgrade preserves their original version and coverage', async () => {
  const mock = storageMock();
  const legacy = reportFixture();
  mock.values.experimentInspectorReportsV1 = [{ savedAt: legacy.finishedAt, report: legacy }];
  const reopened = (await loadSavedReports())[0].report;
  assert.equal(reopened.extensionVersion, '0.2.0');
  assert.equal(reopened.providers.length, 3);
  assert.deepEqual(reopened.findings, legacy.findings);
  for (const version of ['0.2.1', '0.2.2', '0.2.3']) {
    await saveReport({ ...legacy, id: `scan-${version.replaceAll('.', '-')}`, extensionVersion: version });
  }
  const saved = await loadSavedReports();
  for (const version of ['0.2.1', '0.2.2', '0.2.3']) {
    assert.equal(saved.find(record => record.report.id === `scan-${version.replaceAll('.', '-')}`)!.report.extensionVersion, version);
  }
  assert.equal(saved.find(record => record.report.id === legacy.id)!.report.extensionVersion, '0.2.0');
  assert.throws(() => normalizeReportForExport({ ...legacy, extensionVersion: '99.0.0' }), /Unsupported report version/);
});
