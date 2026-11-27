import { scanTab } from './scan';
import type { BadgeWorker } from './badge-worker';

// Four finite reads catch ordinary delayed initialization without continuously
// observing a page. Switching back to a tab starts a fresh bounded burst.
const DELAYS = [0, 1000, 2000, 5000];
const MANUAL_LEASE_MS = 5000;
const MAX_CONCURRENT = 2;

interface PendingScan {
  tabId: number;
  controller: AbortController;
  attempt: number;
  timer?: unknown;
  finished: boolean;
  completeSeen: boolean;
}

interface AutomaticOptions {
  api?: typeof chrome;
  inspect?: typeof scanTab;
  schedule?: (run: () => void, delay: number) => unknown;
  cancel?: (timer: unknown) => void;
  now?: () => number;
}

/** Automatic inspection retains no report, URL, or cookie after a read. */
export function installAutomaticDetection(badges: BadgeWorker, options: AutomaticOptions = {}): () => void {
  const api = options.api ?? chrome;
  const inspect = options.inspect ?? scanTab;
  const schedule = options.schedule ?? ((run, delay) => setTimeout(run, delay));
  const cancelTimer = options.cancel ?? (timer => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const now = options.now ?? Date.now;
  const states = new Map<number, PendingScan>();
  const suppressed = new Set<number>();
  const manual = new Map<number, { token: string; until: number }>();
  const touched = new Set<number>();
  let ready: PendingScan[] = [];
  let running = 0;
  let disposed = false;
  let lifecycle = 0;
  let enumerating = false;

  function touch(tabId: number): void { if (enumerating) touched.add(tabId); }

  const current = (state: PendingScan) => !disposed && states.get(state.tabId) === state && !state.controller.signal.aborted;

  function invalidate(tabId: number): void {
    const previous = states.get(tabId);
    // Delete before aborting: any continuation becomes stale synchronously.
    states.delete(tabId);
    if (previous?.timer !== undefined) cancelTimer(previous.timer);
    previous?.controller.abort();
    ready = ready.filter(state => state.tabId !== tabId);
  }

  function enqueue(state: PendingScan): void {
    state.timer = undefined;
    if (!current(state)) return;
    ready.push(state);
    drain();
  }

  function drain(): void {
    while (!disposed && running < MAX_CONCURRENT && ready.length) {
      const state = ready.shift()!;
      if (!current(state)) continue;
      running++;
      void run(state).finally(() => { running--; drain(); });
    }
  }

  async function run(state: PendingScan): Promise<void> {
    try {
      // Tab activation can precede the new document's load completion. Preserve
      // the scheduler generation across this lookup and wait for completion.
      const tab = await api.tabs.get(state.tabId);
      if (!current(state)) return;
      if (tab.status !== 'complete') { state.completeSeen = false; state.finished = true; return; }
      // Allocate the shared badge generation before the tab lookup inside scanTab.
      const badge = badges.beginAutomatic(state.tabId, state.controller.signal);
      const report = await inspect(state.tabId, { signal: state.controller.signal, badge });
      if (!current(state)) return;
      state.attempt++;
      if (report.status === 'unavailable' || state.attempt >= DELAYS.length) {
        state.finished = true;
        return;
      }
      state.timer = schedule(() => enqueue(state), DELAYS[state.attempt]);
    } catch {
      // Access can disappear or the tab can close during any asynchronous step.
      // The coordinator settles the badge; raw Chrome/page exceptions stay local.
      if (current(state)) state.finished = true;
    }
  }

  function start(tabId: number, restart = false, completeSeen = false): void {
    if (disposed || !Number.isSafeInteger(tabId) || tabId < 0 || suppressed.has(tabId)) return;
    const existing = states.get(tabId);
    if (existing && (!restart || !existing.finished)) return;
    invalidate(tabId);
    const state: PendingScan = { tabId, controller: new AbortController(), attempt: 0, finished: false, completeSeen };
    states.set(tabId, state);
    state.timer = schedule(() => enqueue(state), DELAYS[0]);
  }

  function onUpdated(tabId: number, change: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab): void {
    touch(tabId);
    if (change.status === 'loading' || typeof change.url === 'string') {
      invalidate(tabId);
      suppressed.delete(tabId);
      manual.delete(tabId);
      // A full navigation is inspected at completion; a completed SPA document
      // has no separate completion event, so its URL update starts the new read.
      if (change.status !== 'loading' && tab.status === 'complete') start(tabId, false, true);
      return;
    }
    if (change.status === 'complete' && !states.get(tabId)?.completeSeen) {
      // A completion supersedes work begun on activation during loading. Once a
      // document has a completion burst, duplicate events cannot extend it.
      invalidate(tabId);
      start(tabId, false, true);
    }
  }

  function onActivated(info: chrome.tabs.OnActivatedInfo): void {
    touch(info.tabId);
    const pending = manual.get(info.tabId);
    if (pending && pending.until > now()) return;
    // A popup may close before delivering finish. Its three-second inspection
    // cannot hold automatic activation indefinitely, even if its port disappears.
    manual.delete(info.tabId);
    suppressed.delete(info.tabId);
    start(info.tabId, true);
  }

  function onRemoved(tabId: number): void {
    invalidate(tabId);
    suppressed.delete(tabId);
    manual.delete(tabId);
    touch(tabId);
  }

  function onLifecycle(): void {
    const epoch = ++lifecycle;
    for (const tabId of states.keys()) invalidate(tabId);
    manual.clear();
    suppressed.clear();
    touched.clear();
    enumerating = true;
    void api.tabs.query({}).then(tabs => {
      if (disposed || lifecycle !== epoch) return;
      // Start visible tabs first if a browser session restores many pages.
      tabs.sort((a, b) => Number(b.active) - Number(a.active));
      for (const tab of tabs) {
        if (typeof tab.id !== 'number' || touched.has(tab.id) || tab.status !== 'complete') continue;
        if (!tab.url || !/^https?:\/\//i.test(tab.url)) continue;
        start(tab.id, false, true);
      }
    }, () => {}).finally(() => {
      if (lifecycle === epoch) { enumerating = false; touched.clear(); }
    });
  }

  const removeManualListener = badges.onManualScan((tabId, phase, token) => {
    touch(tabId);
    if (phase === 'begin') {
      invalidate(tabId);
      suppressed.add(tabId);
      manual.set(tabId, { token, until: now() + MANUAL_LEASE_MS });
    } else if (manual.get(tabId)?.token === token) {
      manual.delete(tabId);
    }
  });

  api.tabs.onUpdated.addListener(onUpdated);
  api.tabs.onActivated.addListener(onActivated);
  api.tabs.onRemoved.addListener(onRemoved);
  api.runtime.onInstalled.addListener(onLifecycle);
  api.runtime.onStartup.addListener(onLifecycle);

  return () => {
    disposed = true;
    for (const tabId of states.keys()) invalidate(tabId);
    ready = [];
    manual.clear();
    suppressed.clear();
    touched.clear();
    removeManualListener();
    api.tabs.onUpdated.removeListener(onUpdated);
    api.tabs.onActivated.removeListener(onActivated);
    api.tabs.onRemoved.removeListener(onRemoved);
    api.runtime.onInstalled.removeListener(onLifecycle);
    api.runtime.onStartup.removeListener(onLifecycle);
  };
}
