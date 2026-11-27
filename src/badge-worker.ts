import { createBadgeScan, type BadgeScan } from './badge';

const CHANNEL = 'experiment-inspector:badge';
const DEFAULT_TITLE = 'Inspect experiments on this page';
const RED = '#D93025';
const WHITE = '#FFFFFF';

type BadgeMessage =
  | { channel: typeof CHANNEL; operation: 'begin'; tabId: number }
  | { channel: typeof CHANNEL; operation: 'finish'; tabId: number; token: string; count: number | null };
type ScanState = { token: string; finishing: boolean; automatic: boolean };
type ManualListener = (tabId: number, phase: 'begin' | 'finish', token: string) => void;

export interface BadgeWorker {
  (): void;
  beginAutomatic(tabId: number, signal?: AbortSignal): BadgeScan;
  onManualScan(listener: ManualListener): () => void;
}

function plainMessage(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const keys = Reflect.ownKeys(value);
  if (keys.length > 5 || keys.some(key => typeof key !== 'string')) return null;
  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys as string[]) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) return null;
    result[key] = descriptor.value;
  }
  return result;
}

function parseMessage(value: Record<string, unknown>): BadgeMessage | null {
  if (value.channel !== CHANNEL || !Number.isSafeInteger(value.tabId) || (value.tabId as number) < 0 || (value.tabId as number) > 2147483647) return null;
  const keys = Object.keys(value);
  if (value.operation === 'begin' && keys.length === 3 && keys.every(key => ['channel', 'operation', 'tabId'].includes(key))) {
    return value as BadgeMessage;
  }
  if (value.operation !== 'finish' || keys.length !== 5 || !keys.every(key => ['channel', 'operation', 'tabId', 'token', 'count'].includes(key))) return null;
  if (typeof value.token !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.token)) return null;
  if (value.count !== null && (!Number.isInteger(value.count) || (value.count as number) < 0 || (value.count as number) > 100)) return null;
  return value as BadgeMessage;
}

/** Install tab-scoped badge messaging. No reports, URLs, or counts are persisted. */
export function installBadgeWorker(api: typeof chrome = chrome): BadgeWorker {
  const scans = new Map<number, ScanState>();
  const queues = new Map<number, Promise<void>>();
  const dirtyTabs = new Set<number>();
  const manualListeners = new Set<ManualListener>();
  let lifecycle = 0;
  let disposed = false;

  function enqueue<T>(tabId: number, operation: () => Promise<T>): Promise<T> {
    const prior = queues.get(tabId) ?? Promise.resolve();
    const pending = prior.then(operation);
    const settled = pending.then(() => {}, () => {});
    queues.set(tabId, settled);
    void settled.then(() => { if (queues.get(tabId) === settled) queues.delete(tabId); });
    return pending;
  }

  async function clear(tabId: number, current: () => boolean): Promise<boolean> {
    if (disposed || !current()) return false;
    await api.action.setBadgeText({ tabId, text: '' });
    if (disposed || !current()) return false;
    await api.action.setTitle({ tabId, title: DEFAULT_TITLE });
    return !disposed && current();
  }

  async function publish(tabId: number, state: ScanState, count: number): Promise<boolean> {
    const current = () => !disposed && scans.get(tabId) === state;
    if (!current()) return false;
    await api.action.setBadgeBackgroundColor({ tabId, color: RED });
    if (!current()) return false;
    await api.action.setBadgeTextColor({ tabId, color: WHITE });
    if (!current()) return false;
    await api.action.setTitle({ tabId, title: `Experiment Inspector: ${count} evidence ${count === 1 ? 'record' : 'records'} in the latest scan (includes stored or historical evidence).` });
    if (!current()) return false;
    await api.action.setBadgeText({ tabId, text: count > 99 ? '99+' : String(count) });
    return current();
  }

  function notifyManual(tabId: number, phase: 'begin' | 'finish', state: ScanState): void {
    if (!state.automatic) for (const listener of manualListeners) listener(tabId, phase, state.token);
  }

  async function begin(tabId: number, automatic = false): Promise<{ token: string } | { ok: false }> {
    // Allocate before the first await so a later begin or navigation invalidates it.
    const state: ScanState = { token: crypto.randomUUID(), finishing: false, automatic };
    scans.set(tabId, state);
    notifyManual(tabId, 'begin', state);
    try {
      // Same-document automatic rechecks retain the previous count while reading.
      // Navigation has already invalidated and cleared any older document's badge.
      const mustClear = !automatic || dirtyTabs.has(tabId);
      const cleared = await enqueue(tabId, () => mustClear
        ? clear(tabId, () => scans.get(tabId) === state)
        : Promise.resolve(!disposed && scans.get(tabId) === state));
      if (cleared && scans.get(tabId) === state) dirtyTabs.delete(tabId);
      if (!cleared) notifyManual(tabId, 'finish', state);
      return cleared ? { token: state.token } : { ok: false };
    } catch {
      if (scans.get(tabId) === state) scans.delete(tabId);
      notifyManual(tabId, 'finish', state);
      return { ok: false };
    }
  }

  async function finish(message: Extract<BadgeMessage, { operation: 'finish' }>): Promise<{ ok: boolean }> {
    const state = scans.get(message.tabId);
    if (!state || state.token !== message.token) return { ok: false };
    if (message.count !== null && message.count > 0 && state.finishing) return { ok: false };
    try {
      if (message.count === null || message.count === 0) {
        // A cancellation can supersede a positive finish whose Chrome write is
        // still pending. Invalidate first; a late positive finish must be rejected.
        scans.delete(message.tabId);
        return { ok: await enqueue(message.tabId, () => clear(message.tabId, () => !scans.has(message.tabId))) };
      }
      state.finishing = true;
      return { ok: await enqueue(message.tabId, () => publish(message.tabId, state, message.count as number)) };
    } catch {
      return { ok: false };
    } finally {
      notifyManual(message.tabId, 'finish', state);
    }
  }

  function onMessage(value: unknown, sender: chrome.runtime.MessageSender, respond: (response: unknown) => void): boolean {
    let raw: Record<string, unknown> | null;
    try { raw = plainMessage(value); } catch { return false; }
    if (!raw || raw.channel !== CHANNEL) return false;
    const message = parseMessage(raw);
    if (!message || sender.id !== api.runtime.id || sender.url !== api.runtime.getURL('popup.html') || sender.tab !== undefined) {
      respond({ ok: false });
      return false;
    }
    const operation = message.operation === 'begin' ? begin(message.tabId) : finish(message);
    void operation.then(respond, () => respond({ ok: false }));
    return true;
  }

  function onUpdated(tabId: number, change: chrome.tabs.OnUpdatedInfo): void {
    if (change.status !== 'loading' && typeof change.url !== 'string') return;
    scans.delete(tabId);
    dirtyTabs.add(tabId);
    // This runs even after an idle worker restart when no scan token remains.
    void enqueue(tabId, () => clear(tabId, () => !scans.has(tabId))).catch(() => {});
  }

  function onRemoved(tabId: number): void {
    scans.delete(tabId);
    dirtyTabs.delete(tabId);
    queues.delete(tabId);
  }

  function resetForLifecycle(): void {
    const epoch = ++lifecycle;
    scans.clear();
    void Promise.allSettled([
      api.action.setBadgeText({ text: '' }),
      api.action.setTitle({ title: DEFAULT_TITLE }),
      api.action.setBadgeBackgroundColor({ color: RED }),
      api.action.setBadgeTextColor({ color: WHITE }),
    ]);
    // Querying tab IDs needs no tabs permission and does not inspect page URLs.
    void api.tabs.query({}).then(tabs => {
      for (const tab of tabs) {
        if (typeof tab.id !== 'number' || scans.has(tab.id)) continue;
        const tabId = tab.id;
        dirtyTabs.add(tabId);
        void enqueue(tabId, () => clear(tabId, () => lifecycle === epoch && !scans.has(tabId))).catch(() => {});
      }
    }, () => {});
  }

  api.runtime.onMessage.addListener(onMessage);
  api.tabs.onUpdated.addListener(onUpdated);
  api.tabs.onRemoved.addListener(onRemoved);
  api.runtime.onInstalled.addListener(resetForLifecycle);
  api.runtime.onStartup.addListener(resetForLifecycle);

  const dispose = () => {
    disposed = true;
    scans.clear();
    queues.clear();
    dirtyTabs.clear();
    manualListeners.clear();
    api.runtime.onMessage.removeListener(onMessage);
    api.tabs.onUpdated.removeListener(onUpdated);
    api.tabs.onRemoved.removeListener(onRemoved);
    api.runtime.onInstalled.removeListener(resetForLifecycle);
    api.runtime.onStartup.removeListener(resetForLifecycle);
  };

  return Object.assign(dispose, {
    beginAutomatic(tabId: number, signal?: AbortSignal): BadgeScan {
      return createBadgeScan(
        () => begin(tabId, true),
        (token, count) => finish({ channel: CHANNEL, operation: 'finish', tabId, token, count }),
        signal,
      );
    },
    onManualScan(listener: ManualListener): () => void {
      manualListeners.add(listener);
      return () => { manualListeners.delete(listener); };
    },
  });
}
