import test from 'node:test';
import assert from 'node:assert/strict';
import { scanCurrentTab, scanTab } from '../src/scan';
import type { CollectorSnapshot } from '../src/shared/types';
import { fixtureUrl, snapshotFixture } from './report-fixture';
import { BADGE_CHANNEL } from '../src/badge';

function scanMock(options: { restricted?: boolean; finalRoute?: string; collectorDocument?: string; injectionError?: boolean; snapshots?: CollectorSnapshot[] } = {}) {
  let calls = 0;
  let collectorCalls = 0;
  const invocations: any[] = [];
  globalThis.chrome = {
    tabs: { query: async () => [{ id: 42, url: options.restricted ? 'chrome://settings' : fixtureUrl }] },
    scripting: { executeScript: async (args: any) => {
      invocations.push(args);
      calls++;
      if (options.injectionError) throw new Error('Cannot access https://example.test/private?token=secret');
      const isCollector = args.func.name === 'collectPageSnapshot';
      const result = isCollector
        ? structuredClone(options.snapshots?.[collectorCalls++] ?? snapshotFixture())
        : { url: calls > 2 && options.finalRoute ? options.finalRoute : fixtureUrl, timeOrigin: 1234 };
      return [{ frameId: 0, documentId: isCollector && options.collectorDocument ? options.collectorDocument : 'document-one', result }];
    } },
  } as unknown as typeof chrome;
  return invocations;
}

test('snapshot uses the selected top-level document and exports only origin', async () => {
  const calls = scanMock();
  const report = await scanCurrentTab();
  assert.equal(report.status, 'complete');
  assert.equal(report.origin, 'https://example.test');
  assert.ok(report.findings.some(f => f.campaignId === '456'));
  assert.ok(!JSON.stringify(report).includes('private=never-export'));
  assert.equal(calls.length, 3);
  for (const call of calls) { assert.deepEqual(call.target, { tabId: 42, frameIds: [0] }); assert.equal(call.world, 'MAIN'); }
});

test('a SPA route change invalidates collected assignments', async () => {
  scanMock({ finalRoute: 'https://example.test/another-page' });
  const report = await scanCurrentTab();
  assert.equal(report.status, 'unavailable');
  assert.deepEqual(report.findings, []);
});

test('a new document invalidates a result even on the same URL', async () => {
  scanMock({ collectorDocument: 'replacement-document' });
  const report = await scanCurrentTab();
  assert.equal(report.status, 'unavailable');
  assert.deepEqual(report.findings, []);
});

test('restricted browser pages are never injected', async () => {
  const calls = scanMock({ restricted: true });
  const report = await scanCurrentTab();
  assert.equal(report.status, 'unavailable');
  assert.equal(calls.length, 0);
});

test('raw injection errors are not leaked into reports', async () => {
  scanMock({ injectionError: true });
  const report = await scanCurrentTab();
  assert.equal(report.status, 'unavailable');
  assert.ok(!JSON.stringify(report).includes('token=secret'));
});

test('cancelled scans reject without presenting a completed snapshot', async () => {
  const calls = scanMock();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(scanCurrentTab(controller.signal), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

function retrySequence(): CollectorSnapshot[] {
  return [0, 1, 2].map(attempt => {
    const snapshot = snapshotFixture();
    const abtasty = snapshot.providers.find(p => p.provider === 'abtasty')!;
    abtasty.detected = true;
    abtasty.availability = 'not_ready';
    if (attempt > 0) {
      const optimizely = snapshot.providers.find(p => p.provider === 'optimizely')!;
      optimizely.availability = 'error';
      optimizely.count = 0;
      optimizely.errors = [`Optimizely was unavailable on retry ${attempt}.`];
      snapshot.findings = [];
      snapshot.warnings = [`A provider read failed on retry ${attempt}.`];
    }
    return snapshot;
  });
}

test('valid first-read evidence survives two consecutive provider failures', async () => {
  const snapshots = retrySequence();
  const originalFindings = structuredClone(snapshots[0].findings);
  const calls = scanMock({ snapshots });
  const report = await scanCurrentTab();
  assert.equal(calls.filter(call => call.func.name === 'collectPageSnapshot').length, 3);
  assert.equal(report.status, 'partial');
  assert.deepEqual(report.findings, originalFindings, 'Retained evidence and observation timestamps must remain unchanged.');
  const optimizely = report.providers.find(p => p.provider === 'optimizely')!;
  assert.equal(optimizely.availability, 'partial');
  assert.equal(optimizely.count, 1);
  assert.ok(optimizely.errors.includes('Optimizely was unavailable on retry 1.'));
  assert.ok(optimizely.errors.includes('Optimizely was unavailable on retry 2.'));
  assert.equal(report.warnings.filter(text => text.includes('earlier in this scan')).length, 1);
});

test('initially partial evidence retains its limitations, warnings, and truncation through failed retries', async () => {
  const snapshots = retrySequence();
  const initialProvider = snapshots[0].providers.find(p => p.provider === 'optimizely')!;
  initialProvider.availability = 'partial';
  initialProvider.errors = ['An optional historical source could not be read.'];
  initialProvider.limitations = ['Historical records reached the adapter budget.'];
  snapshots[0].warnings = ['The initial read omitted additional historical records.'];
  snapshots[0].truncated = true;
  const originalFindings = structuredClone(snapshots[0].findings);
  const calls = scanMock({ snapshots });
  const report = await scanCurrentTab();
  assert.equal(calls.filter(call => call.func.name === 'collectPageSnapshot').length, 3);
  assert.equal(report.status, 'partial');
  assert.deepEqual(report.findings, originalFindings);
  assert.equal(report.coverage.truncated, true);
  const optimizely = report.providers.find(p => p.provider === 'optimizely')!;
  assert.equal(optimizely.availability, 'partial');
  assert.equal(optimizely.count, 1);
  assert.ok(optimizely.errors.includes('An optional historical source could not be read.'));
  assert.ok(optimizely.limitations.includes('Historical records reached the adapter budget.'));
  assert.ok(report.warnings.includes('The initial read omitted additional historical records.'));
});

test('a later successful empty read supersedes earlier retained assignments', async () => {
  const snapshots = retrySequence();
  const final = snapshotFixture();
  final.findings = [];
  final.providers.find(p => p.provider === 'optimizely')!.count = 0;
  snapshots[2] = final;
  const calls = scanMock({ snapshots });
  const report = await scanCurrentTab();
  assert.equal(calls.filter(call => call.func.name === 'collectPageSnapshot').length, 3);
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.findings, []);
  assert.equal(report.providers.find(p => p.provider === 'optimizely')!.availability, 'ready');
  assert.deepEqual(report.warnings, []);
});

test('a completed scan publishes only its tab and evidence count and survives popup cancellation', async () => {
  const calls = scanMock();
  const messages: any[] = [];
  chrome.runtime = { sendMessage: async (message: any) => {
    messages.push(structuredClone(message));
    if (message.operation === 'begin') return { token: 'scan-badge-token' };
    assert.equal(calls.length, 3, 'Publish only after the final page identity check.');
    return { ok: true };
  } } as typeof chrome.runtime;
  const controller = new AbortController();
  const report = await scanCurrentTab(controller.signal);
  assert.deepEqual(messages, [
    { channel: BADGE_CHANNEL, operation: 'begin', tabId: 42 },
    { channel: BADGE_CHANNEL, operation: 'finish', tabId: 42, token: 'scan-badge-token', count: report.findings.length },
  ]);
  controller.abort();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages.length, 2, 'Closing a completed popup must keep its badge.');
  assert.doesNotMatch(JSON.stringify(messages), /example\.test|private|campaignId|variantId/);
});

test('a rejected document snapshot cancels only its own badge token', async () => {
  scanMock({ finalRoute: 'https://example.test/changed' });
  const messages: any[] = [];
  chrome.runtime = { sendMessage: async (message: any) => {
    messages.push(message);
    return message.operation === 'begin' ? { token: 'changed-page-token' } : { ok: true };
  } } as typeof chrome.runtime;
  assert.equal((await scanCurrentTab()).status, 'unavailable');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(messages[1], { channel: BADGE_CHANNEL, operation: 'finish', tabId: 42, token: 'changed-page-token', count: null });
});

test('an aborted scan cancels a badge token that arrives after cancellation', async () => {
  scanMock();
  const controller = new AbortController();
  const messages: any[] = [];
  let resolveBegin!: (value: { token: string }) => void;
  const response = new Promise<{ token: string }>(resolve => { resolveBegin = resolve; });
  chrome.runtime = { sendMessage: async (message: any) => {
    messages.push(message);
    return message.operation === 'begin' ? response : { ok: true };
  } } as typeof chrome.runtime;
  const original = chrome.scripting.executeScript;
  chrome.scripting.executeScript = (async (details: any) => {
    if (details.func.name === 'collectPageSnapshot') controller.abort();
    return original(details);
  }) as typeof chrome.scripting.executeScript;
  await assert.rejects(scanCurrentTab(controller.signal), { name: 'AbortError' });
  resolveBegin({ token: 'late-begin-token' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(messages[1], { channel: BADGE_CHANNEL, operation: 'finish', tabId: 42, token: 'late-begin-token', count: null });
});

test('automatic inspection stays bound to its supplied tab and uses the internal badge', async () => {
  const calls = scanMock();
  chrome.tabs.query = (async () => { throw new Error('Automatic inspection must not retarget the active tab.'); }) as typeof chrome.tabs.query;
  chrome.tabs.get = (async (tabId: number) => {
    assert.equal(tabId, 7);
    return { id: tabId, url: fixtureUrl };
  }) as typeof chrome.tabs.get;
  const counts: Array<number | null> = [];
  const report = await scanTab(7, { badge: { finish: async count => {
    assert.equal(calls.length, 3, 'Publish only after the same final document check as a popup scan.');
    counts.push(count);
  } } });
  assert.equal(report.status, 'complete');
  assert.deepEqual(counts, [report.findings.length]);
  assert(calls.every(call => call.target.tabId === 7));
  assert.doesNotMatch(JSON.stringify(report), /private=never-export|document-one|tabId/);
});

test('automatic inspection clears its initial badge when its target disappears before lookup', async () => {
  scanMock();
  chrome.tabs.get = (async () => { throw new Error('Closed https://private.example.test/?secret=never-export'); }) as typeof chrome.tabs.get;
  const counts: Array<number | null> = [];
  const report = await scanTab(7, { badge: { finish: async count => { counts.push(count); } } });
  assert.equal(report.status, 'unavailable');
  assert.deepEqual(counts, [null]);
  assert.doesNotMatch(JSON.stringify(report), /private\.example|never-export/);
});

test('automatic inspection rejects route changes and never publishes their mixed snapshot', async () => {
  scanMock({ finalRoute: 'https://example.test/new-route' });
  chrome.tabs.get = (async () => ({ id: 7, url: fixtureUrl } as chrome.tabs.Tab)) as typeof chrome.tabs.get;
  const counts: Array<number | null> = [];
  const report = await scanTab(7, { badge: { finish: async count => { counts.push(count); } } });
  assert.equal(report.status, 'unavailable');
  assert.deepEqual(report.findings, []);
  assert.deepEqual(counts, [null]);
});
