import assert from 'node:assert/strict';
import test from 'node:test';
import { installBadgeWorker } from '../src/badge-worker';

const channel = 'experiment-inspector:badge';
const defaultTitle = 'Inspect experiments on this page';
const extensionId = 'synthetic-extension';
const popupSender: chrome.runtime.MessageSender = { id: extensionId, url: `chrome-extension://${extensionId}/popup.html` };
type Reply = { token?: string; ok?: boolean };
type Setter = 'setBadgeText' | 'setBadgeBackgroundColor' | 'setBadgeTextColor' | 'setTitle';
type ActionValue = { tabId?: number; text?: string; title?: string; color?: string };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function event<T extends (...args: any[]) => unknown>() {
  const listeners = new Set<T>();
  return {
    addListener(listener: T) { listeners.add(listener); },
    removeListener(listener: T) { listeners.delete(listener); },
    emit(...args: Parameters<T>) { return [...listeners].map(listener => listener(...args)); },
  };
}

function fixture() {
  const onMessage = event<(value: unknown, sender: chrome.runtime.MessageSender, respond: (reply: Reply) => void) => boolean>();
  const onUpdated = event<(tabId: number, change: chrome.tabs.OnUpdatedInfo) => void>();
  const onRemoved = event<(tabId: number) => void>();
  const onInstalled = event<() => void>();
  const onStartup = event<() => void>();
  const values = new Map<number | 'global', { text?: string; title?: string; background?: string; foreground?: string }>();
  const calls: Array<{ method: Setter; value: ActionValue }> = [];
  let writeHook: ((method: Setter, value: ActionValue) => void | Promise<void>) | undefined;
  let queryHook = async () => [{ id: 1 }, { id: 2 }];
  let queryCount = 0;
  const set = (method: Setter) => async (value: ActionValue) => {
    calls.push({ method, value: { ...value } });
    await writeHook?.(method, value);
    const key = value.tabId ?? 'global';
    const state = values.get(key) ?? {};
    if (method === 'setBadgeText') state.text = value.text;
    if (method === 'setTitle') state.title = value.title;
    if (method === 'setBadgeBackgroundColor') state.background = value.color;
    if (method === 'setBadgeTextColor') state.foreground = value.color;
    values.set(key, state);
  };
  const api = {
    action: { setBadgeText: set('setBadgeText'), setBadgeBackgroundColor: set('setBadgeBackgroundColor'), setBadgeTextColor: set('setBadgeTextColor'), setTitle: set('setTitle') },
    runtime: { id: extensionId, getURL: (path: string) => `chrome-extension://${extensionId}/${path}`, onMessage, onInstalled, onStartup },
    tabs: { onUpdated, onRemoved, query: async (options: unknown) => { assert.deepEqual(options, {}); queryCount++; return queryHook(); } },
  } as unknown as typeof chrome;
  let dispose = installBadgeWorker(api);
  function send(value: unknown, sender = popupSender): Promise<Reply | undefined> {
    return new Promise(resolve => {
      const pending = onMessage.emit(value, sender, resolve);
      if (!pending.some(Boolean)) resolve(undefined);
    });
  }
  async function begin(tabId: number): Promise<string> {
    const response = await send({ channel, operation: 'begin', tabId });
    assert.equal(typeof response?.token, 'string');
    return response!.token!;
  }
  const finish = (tabId: number, token: string, count: number | null) => send({ channel, operation: 'finish', tabId, token, count });
  return {
    calls, begin, finish, send, onUpdated, onRemoved, onInstalled, onStartup,
    read: (tabId: number) => ({ text: '', title: defaultTitle, ...values.get('global'), ...values.get(tabId) }),
    setWriteHook(hook: typeof writeHook) { writeHook = hook; },
    setQueryHook(hook: typeof queryHook) { queryHook = hook; },
    automatic: (tabId: number, signal?: AbortSignal) => dispose.beginAutomatic(tabId, signal),
    queryCount: () => queryCount,
    restart() { dispose(); dispose = installBadgeWorker(api); },
    dispose: () => dispose(),
  };
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

test('badge shows a red evidence count, white text, 99+ cap, and clears on zero', async () => {
  const f = fixture();
  try {
    let token = await f.begin(1);
    assert.deepEqual(await f.finish(1, token, 4), { ok: true });
    assert.deepEqual(f.read(1), { text: '4', background: '#D93025', foreground: '#FFFFFF', title: 'Experiment Inspector: 4 evidence records in the latest scan (includes stored or historical evidence).' });
    token = await f.begin(1);
    await f.finish(1, token, 1);
    assert.match(f.read(1).title, /1 evidence record in/);
    token = await f.begin(1);
    await f.finish(1, token, 100);
    assert.equal(f.read(1).text, '99+');
    assert.match(f.read(1).title, /100 evidence records/);
    token = await f.begin(1);
    await f.finish(1, token, 0);
    assert.equal(f.read(1).text, '');
    assert.equal(f.read(1).title, defaultTitle);
    assert.equal(f.queryCount(), 0, 'Ordinary scans must not enumerate tabs.');
  } finally { f.dispose(); }
});

test('tab badge state is independent and removed tabs reject their previous token', async () => {
  const f = fixture();
  try {
    const first = await f.begin(1), second = await f.begin(2);
    await f.finish(1, first, 4);
    await f.finish(2, second, 7);
    assert.equal(f.read(1).text, '4');
    assert.equal(f.read(2).text, '7');
    f.onRemoved.emit(1);
    const before = f.calls.length;
    assert.deepEqual(await f.finish(1, first, null), { ok: false });
    assert.equal(f.calls.length, before);
    f.onUpdated.emit(3, { status: 'loading' });
    await flush();
    assert.equal(f.read(2).text, '7');
  } finally { f.dispose(); }
});

test('only exact popup messages with bounded fields may change badges', async () => {
  const f = fixture();
  try {
    const token = await f.begin(1);
    const before = f.calls.length;
    const valid = { channel, operation: 'finish', tabId: 1, token, count: 4 };
    for (const sender of [
      { ...popupSender, id: 'another-extension' },
      { ...popupSender, url: `chrome-extension://${extensionId}/background.js` },
      { ...popupSender, url: popupSender.url + '?other=1' },
      { ...popupSender, tab: { id: 1 } as chrome.tabs.Tab },
      {},
    ]) assert.deepEqual(await f.send(valid, sender), { ok: false });
    for (const count of [-1, 101, 1.5, NaN, Infinity, '4', undefined]) assert.deepEqual(await f.send({ ...valid, count }), { ok: false });
    for (const tabId of [-1, 1.5, NaN, Infinity, '1', 2147483648]) assert.deepEqual(await f.send({ ...valid, tabId }), { ok: false });
    assert.deepEqual(await f.send({ ...valid, token: 'arbitrary-token' }), { ok: false });
    assert.deepEqual(await f.send({ channel, operation: 'begin', tabId: 1, url: 'https://private.example.test/' }), { ok: false });
    assert.equal(await f.send({ ...valid, channel: 'unrelated' }), undefined);
    let getterCalls = 0;
    const accessor = { ...valid };
    Object.defineProperty(accessor, 'count', { get() { getterCalls++; return 4; } });
    assert.equal(await f.send(accessor), undefined);
    assert.equal(getterCalls, 0);
    assert.equal(f.calls.length, before);
    assert.deepEqual(await f.finish(1, token, 4), { ok: true });
  } finally { f.dispose(); }
});

test('a new scan invalidates both positive results and cancellation from an older token', async () => {
  const f = fixture();
  try {
    const old = await f.begin(1), current = await f.begin(1);
    assert.notEqual(old, current);
    assert.deepEqual(await f.finish(1, old, 9), { ok: false });
    assert.deepEqual(await f.finish(1, current, 3), { ok: true });
    assert.deepEqual(await f.finish(1, old, null), { ok: false });
    assert.equal(f.read(1).text, '3');
  } finally { f.dispose(); }
});

test('navigation clears an in-flight Chrome badge write and rejects its stale token', async () => {
  const f = fixture();
  try {
    const token = await f.begin(1);
    const started = deferred<void>(), release = deferred<void>();
    f.setWriteHook(async (method, value) => {
      if (method === 'setBadgeText' && value.text === '8') { started.resolve(); await release.promise; }
    });
    const finish = f.finish(1, token, 8);
    await started.promise;
    f.onUpdated.emit(1, { url: 'https://different.example.test/private?do-not-store=1' });
    release.resolve();
    assert.deepEqual(await finish, { ok: false });
    await flush();
    assert.equal(f.read(1).text, '');
    assert.equal(f.read(1).title, defaultTitle);
    assert.deepEqual(await f.finish(1, token, 6), { ok: false });
    assert.doesNotMatch(JSON.stringify(f.calls), /different\.example|do-not-store/);
  } finally { f.dispose(); }
});

test('a delayed old write cannot overwrite the result of a newer scan', async () => {
  const f = fixture();
  try {
    const old = await f.begin(1);
    const started = deferred<void>(), release = deferred<void>();
    let blocked = false;
    f.setWriteHook(async (method, value) => {
      if (!blocked && method === 'setBadgeBackgroundColor' && value.tabId === 1) { blocked = true; started.resolve(); await release.promise; }
    });
    const oldFinish = f.finish(1, old, 8);
    await started.promise;
    const newBegin = f.begin(1);
    release.resolve();
    assert.deepEqual(await oldFinish, { ok: false });
    const current = await newBegin;
    await f.finish(1, current, 2);
    assert.equal(f.read(1).text, '2');
    assert.ok(!f.calls.some(call => call.method === 'setBadgeText' && call.value.text === '8'));
  } finally { f.dispose(); }
});

test('a null finish cancels a pending positive finish and prevents its later reuse', async () => {
  const f = fixture();
  try {
    const token = await f.begin(1);
    const started = deferred<void>(), release = deferred<void>();
    f.setWriteHook(async (method, value) => {
      if (method === 'setBadgeText' && value.text === '4') { started.resolve(); await release.promise; }
    });
    const positive = f.finish(1, token, 4);
    await started.promise;
    const cancelled = f.finish(1, token, null);
    release.resolve();
    assert.deepEqual(await positive, { ok: false });
    assert.deepEqual(await cancelled, { ok: true });
    assert.equal(f.read(1).text, '');
    assert.deepEqual(await f.finish(1, token, 7), { ok: false });
  } finally { f.dispose(); }
});

test('idle worker restart retains the displayed result but rejects orphan finishes and still clears on navigation', async () => {
  const f = fixture();
  try {
    const token = await f.begin(1);
    await f.finish(1, token, 4);
    f.restart();
    assert.equal(f.read(1).text, '4');
    assert.deepEqual(await f.finish(1, token, 9), { ok: false });
    f.onUpdated.emit(1, { status: 'loading' });
    await flush();
    assert.equal(f.read(1).text, '');
    const next = await f.begin(1);
    await f.finish(1, next, 2);
    assert.equal(f.read(1).text, '2');
  } finally { f.dispose(); }
});

test('startup clears older tab badges without erasing a scan started while tab enumeration was pending', async () => {
  const f = fixture();
  try {
    const first = await f.begin(1), second = await f.begin(2);
    await f.finish(1, first, 4);
    await f.finish(2, second, 9);
    const query = deferred<Array<{ id: number }>>();
    f.setQueryHook(() => query.promise);
    f.onStartup.emit();
    const current = await f.begin(1);
    await f.finish(1, current, 7);
    query.resolve([{ id: 1 }, { id: 2 }]);
    await flush();
    assert.equal(f.read(1).text, '7');
    assert.equal(f.read(2).text, '');
    assert.equal(f.read(2).title, defaultTitle);
    assert.equal(f.queryCount(), 1);
    assert.deepEqual(await f.finish(2, second, 3), { ok: false });
  } finally { f.dispose(); }
});

test('a rejected Chrome write does not poison the next scan queue', async () => {
  const f = fixture();
  try {
    let shouldReject = true;
    f.setWriteHook((method) => {
      if (method === 'setBadgeBackgroundColor' && shouldReject) { shouldReject = false; throw new Error('Tab no longer exists'); }
    });
    const first = await f.begin(1);
    assert.deepEqual(await f.finish(1, first, 4), { ok: false });
    const second = await f.begin(1);
    assert.deepEqual(await f.finish(1, second, 2), { ok: true });
    assert.equal(f.read(1).text, '2');
  } finally { f.dispose(); }
});

test('automatic same-document rechecks keep the visible badge until their replacement is ready', async () => {
  const f = fixture();
  try {
    const token = await f.begin(1);
    await f.finish(1, token, 4);
    const automatic = f.automatic(1);
    await flush();
    assert.equal(f.read(1).text, '4');
    await automatic.finish(2);
    assert.equal(f.read(1).text, '2');
    assert.deepEqual(await f.finish(1, token, 9), { ok: false });
  } finally { f.dispose(); }
});

test('automatic scans clear an old navigation badge even when a previous Chrome write is delayed', async () => {
  const f = fixture();
  try {
    const token = await f.begin(1);
    const started = deferred<void>(), release = deferred<void>();
    f.setWriteHook(async (method, value) => {
      if (method === 'setBadgeText' && value.text === '8') { started.resolve(); await release.promise; }
    });
    const oldFinish = f.finish(1, token, 8);
    await started.promise;
    f.onUpdated.emit(1, { status: 'loading' });
    const automatic = f.automatic(1);
    release.resolve();
    assert.deepEqual(await oldFinish, { ok: false });
    await flush();
    assert.equal(f.read(1).text, '', 'The new automatic generation cannot preserve a previous document count.');
    await automatic.finish(2);
    assert.equal(f.read(1).text, '2');
  } finally { f.dispose(); }
});
