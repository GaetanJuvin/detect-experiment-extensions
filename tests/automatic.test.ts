import assert from 'node:assert/strict';
import test from 'node:test';
import { installAutomaticDetection } from '../src/automatic';
import { installBadgeWorker } from '../src/badge-worker';
import type { TabScanOptions } from '../src/scan';
import type { ScanReport } from '../src/shared/types';
import { reportFixture } from './report-fixture';

function event<T extends (...args: any[]) => unknown>() {
  const listeners = new Set<T>();
  return {
    addListener(listener: T) { listeners.add(listener); },
    removeListener(listener: T) { listeners.delete(listener); },
    emit(...args: Parameters<T>) { return [...listeners].map(listener => listener(...args)); },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function fixture() {
  const onUpdated = event<(tabId: number, change: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) => void>();
  const onActivated = event<(info: chrome.tabs.OnActivatedInfo) => void>();
  const onRemoved = event<(tabId: number) => void>();
  const onInstalled = event<() => void>();
  const onStartup = event<() => void>();
  const onMessage = event<(value: unknown, sender: chrome.runtime.MessageSender, respond: (value: any) => void) => boolean>();
  const tabs = new Map<number, chrome.tabs.Tab>();
  const counts = new Map<number, number>();
  const values = new Map<number, string>();
  const writes: Array<{ tabId?: number; text?: string }> = [];
  const calls: Array<{ tabId: number; signal?: AbortSignal }> = [];
  let storageWrites = 0;
  let inspectHook: ((tabId: number, options: TabScanOptions) => Promise<ScanReport>) | undefined;
  let queryHook = async () => [...tabs.values()];
  let now = 0;
  let nextTimer = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const api = {
    action: {
      async setBadgeText(value: { tabId?: number; text: string }) { writes.push(value); if (value.tabId !== undefined) values.set(value.tabId, value.text); },
      async setBadgeBackgroundColor() {}, async setBadgeTextColor() {}, async setTitle() {},
    },
    runtime: { id: 'fixture', getURL: (path: string) => `chrome-extension://fixture/${path}`, onMessage, onInstalled, onStartup },
    tabs: { onUpdated, onActivated, onRemoved, query: () => queryHook(), get: async (tabId: number) => {
      const tab = tabs.get(tabId); if (!tab) throw new Error('Closed synthetic tab'); return { ...tab };
    } },
    storage: { local: { async set() { storageWrites++; } } },
  } as unknown as typeof chrome;
  const badges = installBadgeWorker(api);
  const disposeAutomatic = installAutomaticDetection(badges, {
    api,
    inspect: async (tabId, options = {}) => {
      calls.push({ tabId, signal: options.signal });
      if (inspectHook) return inspectHook(tabId, options);
      await options.badge!.finish(counts.get(tabId) ?? 0);
      return reportFixture();
    },
    schedule(run, delay) { const id = ++nextTimer; timers.set(id, { run, at: now + delay }); return id; },
    cancel(timer) { timers.delete(timer as number); },
    now: () => now,
  });

  function setTab(tabId: number, count = 4, extra: Partial<chrome.tabs.Tab> = {}) {
    tabs.set(tabId, { id: tabId, url: `https://example.test/${tabId}`, status: 'complete', active: false, ...extra } as chrome.tabs.Tab);
    counts.set(tabId, count);
  }

  function update(tabId: number, change: chrome.tabs.OnUpdatedInfo) {
    const tab = { ...tabs.get(tabId), ...change } as chrome.tabs.Tab;
    tabs.set(tabId, tab);
    onUpdated.emit(tabId, change, tab);
  }

  async function advance(ms: number) {
    const end = now + ms;
    for (;;) {
      await flush();
      const entry = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry) break;
      now = entry[1].at;
      timers.delete(entry[0]);
      entry[1].run();
    }
    now = end;
    await flush();
  }

  function send(value: unknown): Promise<any> {
    return new Promise(resolve => {
      const pending = onMessage.emit(value, { id: 'fixture', url: 'chrome-extension://fixture/popup.html' }, resolve);
      if (!pending.some(Boolean)) resolve(undefined);
    });
  }

  return {
    setTab, update, advance, tabs, counts, calls, writes, onStartup, onInstalled,
    read: (id: number) => values.get(id) ?? '',
    activate: (id: number) => onActivated.emit({ tabId: id, windowId: 1 }),
    remove(id: number) { tabs.delete(id); onRemoved.emit(id); },
    storageWrites: () => storageWrites,
    setInspect(hook: typeof inspectHook) { inspectHook = hook; },
    setQuery(hook: typeof queryHook) { queryHook = hook; },
    manualBegin: (tabId: number) => send({ channel: 'experiment-inspector:badge', operation: 'begin', tabId }),
    manualFinish: (tabId: number, token: string, count: number | null) => send({ channel: 'experiment-inspector:badge', operation: 'finish', tabId, token, count }),
    dispose() { disposeAutomatic(); badges(); },
  };
}

test('page completion produces a badge without a toolbar action or saved report', async () => {
  const f = fixture();
  try {
    f.setTab(1, 4);
    f.update(1, { status: 'complete' });
    await f.advance(0);
    assert.equal(f.read(1), '4');
    assert.deepEqual(f.calls.map(call => call.tabId), [1]);
    assert.equal(f.storageWrites(), 0);
  } finally { f.dispose(); }
});

test('late assignments are discovered through a finite burst without clearing an existing count', async () => {
  const f = fixture();
  try {
    f.setTab(1, 0);
    f.update(1, { status: 'complete' });
    await f.advance(0);
    assert.equal(f.read(1), '');
    f.counts.set(1, 4);
    await f.advance(1000);
    assert.equal(f.read(1), '4');
    const before = f.writes.length;
    await f.advance(50000);
    assert.equal(f.calls.length, 4, 'A completed page must not be polled indefinitely.');
    assert(!f.writes.slice(before).some(write => write.tabId === 1 && write.text === ''));
    f.update(1, { status: 'complete' });
    await f.advance(50000);
    assert.equal(f.calls.length, 4, 'Duplicate completion cannot rearm the burst.');
  } finally { f.dispose(); }
});

test('activation during loading waits for completion and then scans the new page', async () => {
  const f = fixture();
  try {
    f.setTab(1, 4, { status: 'loading' });
    f.activate(1);
    await f.advance(10000);
    assert.equal(f.calls.length, 0, 'Do not inspect the document being replaced.');
    f.update(1, { status: 'complete' });
    await f.advance(0);
    assert.equal(f.read(1), '4');
    assert.equal(f.calls.length, 1);
  } finally { f.dispose(); }
});

test('navigation cancels an old read before a new route can publish', async () => {
  const f = fixture();
  try {
    f.setTab(1, 2);
    const release = deferred<void>();
    f.setInspect(async (tabId, options) => {
      if (f.calls.length === 1) { await release.promise; await options.badge!.finish(9); }
      else await options.badge!.finish(f.counts.get(tabId)!);
      return reportFixture();
    });
    f.update(1, { status: 'complete' });
    await f.advance(0);
    f.update(1, { url: 'https://example.test/new-route?private=never-store' });
    assert.equal(f.calls[0].signal!.aborted, true);
    await f.advance(0);
    assert.equal(f.read(1), '2');
    release.resolve();
    await flush();
    assert.equal(f.read(1), '2');
    assert(!f.writes.some(write => write.text === '9'));
    assert.doesNotMatch(JSON.stringify(f.writes), /private|new-route/);
  } finally { f.dispose(); }
});

test('separate tabs retain separate counts and removed tabs cancel their remaining checks', async () => {
  const f = fixture();
  try {
    f.setTab(1, 4); f.setTab(2, 2);
    f.update(1, { status: 'complete' }); f.update(2, { status: 'complete' });
    await f.advance(0);
    assert.equal(f.read(1), '4'); assert.equal(f.read(2), '2');
    f.remove(1);
    await f.advance(50000);
    assert.equal(f.calls.filter(call => call.tabId === 1).length, 1);
    assert.equal(f.calls.filter(call => call.tabId === 2).length, 4);
    assert.equal(f.read(2), '2');
  } finally { f.dispose(); }
});

test('unavailable automatic reads clear the badge and stop their burst', async () => {
  const f = fixture();
  try {
    f.setTab(1, 4);
    f.update(1, { status: 'complete' });
    await f.advance(0);
    f.setInspect(async (_tabId, options) => {
      await options.badge!.finish(null);
      return { ...reportFixture(), status: 'unavailable', findings: [] };
    });
    f.update(1, { url: 'chrome://settings' });
    await f.advance(50000);
    assert.equal(f.read(1), '');
    assert.equal(f.calls.length, 2);
  } finally { f.dispose(); }
});

test('manual scans cancel automatic work but a later activation can inspect again', async () => {
  const f = fixture();
  try {
    f.setTab(1, 4);
    f.update(1, { status: 'complete' });
    await f.advance(0);
    const { token } = await f.manualBegin(1);
    f.activate(1); f.update(1, { status: 'complete' });
    await f.advance(1000);
    assert.equal(f.calls.length, 1);
    await f.manualFinish(1, token, 7);
    f.update(1, { status: 'complete' });
    await f.advance(10000);
    assert.equal(f.read(1), '7');
    assert.equal(f.calls.length, 1);
    f.counts.set(1, 2);
    f.activate(1);
    await f.advance(0);
    assert.equal(f.read(1), '2');
    assert.equal(f.calls.length, 2);
  } finally { f.dispose(); }
});

test('a destroyed popup cannot hold activation behind a permanent manual lock', async () => {
  const f = fixture();
  try {
    f.setTab(1, 2);
    const { token } = await f.manualBegin(1);
    f.activate(1);
    await f.advance(0);
    assert.equal(f.calls.length, 0);
    await f.advance(5001);
    f.activate(1);
    await f.advance(0);
    assert.equal(f.read(1), '2');
    assert.deepEqual(await f.manualFinish(1, token, 9), { ok: false });
  } finally { f.dispose(); }
});

test('startup prioritizes active tabs and bounds simultaneous automatic inspections', async () => {
  const f = fixture();
  try {
    f.setTab(1, 1); f.setTab(2, 2, { active: true }); f.setTab(3, 3);
    const releases = new Map<number, ReturnType<typeof deferred<void>>>();
    f.setInspect(async (tabId, options) => {
      const release = deferred<void>(); releases.set(tabId, release);
      await release.promise;
      await options.badge!.finish(tabId);
      return reportFixture();
    });
    f.onStartup.emit();
    await f.advance(0);
    assert.deepEqual(f.calls.map(call => call.tabId), [2, 1]);
    releases.get(2)!.resolve();
    await flush();
    assert.deepEqual(f.calls.map(call => call.tabId), [2, 1, 3]);
    releases.get(1)!.resolve(); releases.get(3)!.resolve();
    await flush();
    assert.equal(f.read(3), '3');
  } finally { f.dispose(); }
});

test('startup enumeration cannot resurrect a removed tab or supersede a manual scan', async () => {
  const f = fixture();
  try {
    f.setTab(1, 4); f.setTab(2, 2);
    const query = deferred<chrome.tabs.Tab[]>();
    const original = [...f.tabs.values()];
    f.setQuery(() => query.promise);
    f.onStartup.emit();
    const { token } = await f.manualBegin(1);
    await f.manualFinish(1, token, 7);
    f.remove(2);
    query.resolve(original);
    await f.advance(0);
    assert.equal(f.read(1), '7');
    assert.equal(f.calls.length, 0);
  } finally { f.dispose(); }
});
