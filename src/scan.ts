import { collectPageSnapshot } from './collector';
import { validateSnapshot } from './validate';
import { beginBadgeScan, type BadgeScan } from './badge';
import type { CollectorSnapshot, ProviderCoverage, ScanReport } from './shared/types';

const DEADLINE_MS = 3000;
const EXTENSION_VERSION = '0.2.3';

function pageContext() {
  return { url: window.location.href, timeOrigin: performance.timeOrigin };
}

function abortError(): DOMException {
  return new DOMException('Inspection cancelled.', 'AbortError');
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

async function bounded<T>(promise: Promise<T>, deadline: number, signal?: AbortSignal): Promise<T> {
  checkAbort(signal);
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw new Error('Inspection reached its three-second limit. Refresh to try again.');
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => { cleanup(); reject(abortError()); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('Inspection reached its three-second limit. Refresh to try again.')); }, remaining);
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
  });
}

async function pause(ms: number, deadline: number, signal?: AbortSignal): Promise<void> {
  await bounded(new Promise<void>(resolve => setTimeout(resolve, ms)), deadline, signal);
}

function emptyProviders(): ProviderCoverage[] {
  return [
    { provider: 'optimizely', label: 'Optimizely Web' },
    { provider: 'abtasty', label: 'AB Tasty' },
    { provider: 'vwo', label: 'VWO / Wingify' },
    { provider: 'legalzoom', label: 'LegalZoom site cookies' },
  ].map(p => ({ ...p, detected: false, availability: 'error', capabilities: [], limitations: [], errors: ['Inspection did not complete.'], count: 0 } as ProviderCoverage));
}

function unavailable(origin: string, startedAt: string, reason: string): ScanReport {
  return {
    schemaVersion: 1, id: crypto.randomUUID(), extensionVersion: EXTENSION_VERSION,
    startedAt, finishedAt: new Date().toISOString(), origin, status: 'unavailable',
    providers: emptyProviders(), findings: [], warnings: [reason],
    coverage: { frameScope: 'top-level', snapshot: true, truncated: false },
  };
}

function sameContext(snapshot: CollectorSnapshot, context: { url: string; timeOrigin: number }): boolean {
  return snapshot.context.url === context.url && snapshot.context.timeOrigin === context.timeOrigin;
}

async function inspectTab(
  resolveTab: () => Promise<chrome.tabs.Tab | undefined>,
  signal?: AbortSignal,
  badgeForTab?: (tabId: number) => BadgeScan,
  initialBadge?: BadgeScan,
): Promise<ScanReport> {
  const startedAt = new Date().toISOString();
  const deadline = performance.now() + DEADLINE_MS;
  let origin = '';
  let best: CollectorSnapshot | null = null;
  let completedContextCheck = false;
  let badge = initialBadge;
  let badgeFinished = false;
  try {
    checkAbort(signal);
    const tab = await bounded(resolveTab(), deadline, signal);
    if (typeof tab?.id !== 'number' || !Number.isSafeInteger(tab.id) || tab.id < 0) return unavailable('', startedAt, 'Open a website and click the extension icon to inspect it.');
    badge ??= badgeForTab?.(tab.id);
    if (!tab.url) return unavailable('', startedAt, 'Open a website and click the extension icon to inspect it.');
    const initialUrl = new URL(tab.url);
    if (!['http:', 'https:'].includes(initialUrl.protocol)) {
      return unavailable('', startedAt, 'Chrome does not allow inspection of this page. Open a regular website, then click the extension icon.');
    }
    if (initialUrl.hostname === 'chromewebstore.google.com' || (initialUrl.hostname === 'chrome.google.com' && initialUrl.pathname.startsWith('/webstore'))) {
      return unavailable(initialUrl.origin, startedAt, 'Chrome protects the Web Store from extension inspection. Try another website.');
    }
    origin = initialUrl.origin;
    const target = { tabId: tab.id, frameIds: [0] };
    const baselineResults = await bounded(chrome.scripting.executeScript({ target, world: 'MAIN', injectImmediately: true, func: pageContext }), deadline, signal);
    const baseline = baselineResults.find(r => r.frameId === 0);
    if (!baseline?.result || !baseline.documentId || baseline.result.url !== tab.url || !Number.isFinite(baseline.result.timeOrigin)) {
      return unavailable(origin, startedAt, 'The page changed as inspection started. Refresh the scan when the page is ready.');
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      checkAbort(signal);
      const results = await bounded(chrome.scripting.executeScript({ target, world: 'MAIN', injectImmediately: true, func: collectPageSnapshot }), deadline, signal);
      const result = results.find(r => r.frameId === 0);
      if (!result || result.documentId !== baseline.documentId) {
        return unavailable(origin, startedAt, 'The document changed during inspection. Refresh to inspect the new page.');
      }
      const snapshot = validateSnapshot(result.result);
      if (snapshot.origin !== origin || !sameContext(snapshot, baseline.result)) {
        return unavailable(origin, startedAt, 'The page or route changed during inspection. Refresh to take a new snapshot.');
      }
      // A usable partial read may itself contain evidence retained from an earlier attempt.
      // Carry that evidence through every retry without changing its observation time.
      if (best) {
        const mergeDetails = (...groups: string[][]): string[] => {
          const values = [...new Set(groups.flat())];
          if (values.length <= 8) return values;
          snapshot.truncated = true;
          return [...values.slice(0, 7), 'Additional retry details were omitted.'];
        };
        for (const prior of best.providers) {
          const next = snapshot.providers.find(p => p.provider === prior.provider);
          if (next && ['error', 'not_ready'].includes(next.availability) && ['ready', 'partial'].includes(prior.availability) && prior.count > 0) {
            snapshot.findings = snapshot.findings.filter(f => f.provider !== prior.provider).concat(best.findings.filter(f => f.provider === prior.provider));
            const errors = mergeDetails(
              ['A later read was unavailable; evidence is from an earlier read in this same scan.'],
              prior.errors, next.errors,
            );
            const limitations = mergeDetails(prior.limitations, next.limitations);
            Object.assign(next, prior, { availability: 'partial', errors, limitations });
            snapshot.warnings = mergeDetails(
              ['One provider was read earlier in this scan because a later read was unavailable.'],
              best.warnings, snapshot.warnings,
            );
            snapshot.truncated ||= best.truncated;
          }
        }
      }
      best = snapshot;
      if (!snapshot.providers.some(p => p.availability === 'not_ready') || attempt === 2) break;
      await pause(attempt === 0 ? 120 : 220, deadline, signal);
    }
    const finalResults = await bounded(chrome.scripting.executeScript({ target, world: 'MAIN', injectImmediately: true, func: pageContext }), deadline, signal);
    const final = finalResults.find(r => r.frameId === 0);
    if (!final?.result || final.documentId !== baseline.documentId || final.result.url !== baseline.result.url || final.result.timeOrigin !== baseline.result.timeOrigin) {
      return unavailable(origin, startedAt, 'The page changed before inspection finished. Refresh to take a new snapshot.');
    }
    completedContextCheck = true;
    checkAbort(signal);
    if (!best) return unavailable(origin, startedAt, 'The page did not return a readable snapshot.');
    const partial = best.truncated || best.providers.some(p => ['partial', 'error', 'not_ready'].includes(p.availability));
    const report: ScanReport = {
      schemaVersion: 1, id: crypto.randomUUID(), extensionVersion: EXTENSION_VERSION,
      startedAt, finishedAt: new Date().toISOString(), origin,
      status: partial ? 'partial' : 'complete', providers: best.providers, findings: best.findings,
      warnings: [...new Set(best.warnings)], coverage: { frameScope: 'top-level', snapshot: true, truncated: best.truncated },
    };
    badgeFinished = true;
    await badge?.finish(report.findings.length, Math.max(0, Math.min(100, deadline - performance.now())));
    return report;
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw abortError();
    // Never expose browser exception text, which may include full URLs or page data.
    const timedOut = performance.now() >= deadline;
    const reason = timedOut
      ? 'Inspection reached its three-second limit. Refresh to try again.'
      : 'Inspection was unavailable. The page may have navigated, access may have expired, or the page returned unsupported data. Click the extension icon again to retry.';
    // Without the final identity check even a partial snapshot could belong to a previous route.
    if (!completedContextCheck) return unavailable(origin, startedAt, reason);
    return unavailable(origin, startedAt, reason);
  } finally {
    if (!badgeFinished) await badge?.finish(null, 0);
  }
}

/** Inspect only the tab that was active when the user invoked the popup. */
export function scanCurrentTab(signal?: AbortSignal): Promise<ScanReport> {
  return inspectTab(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0], signal, tabId => beginBadgeScan(tabId, signal));
}

export interface TabScanOptions {
  signal?: AbortSignal;
  badge?: BadgeScan;
}

/** Background scans use an explicit tab; switching focus cannot retarget them. */
export function scanTab(tabId: number, options: TabScanOptions = {}): Promise<ScanReport> {
  return inspectTab(() => chrome.tabs.get(tabId), options.signal, undefined, options.badge);
}
