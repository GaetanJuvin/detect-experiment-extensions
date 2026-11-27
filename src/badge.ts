export const BADGE_CHANNEL = 'experiment-inspector:badge';

export interface BadgeScan {
  finish(count: number | null, waitMs?: number): Promise<void>;
}

function briefly(promise: Promise<void>, waitMs: number): Promise<void> {
  if (waitMs <= 0) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(resolve, Math.min(waitMs, 150));
    void promise.finally(() => { clearTimeout(timer); resolve(); });
  });
}

/** Badge messages contain only a transient tab ID, scan token, and evidence count. */
export function beginBadgeScan(tabId: number, signal?: AbortSignal): BadgeScan {
  if (signal?.aborted) return { finish: async () => {} };
  const response = Promise.resolve().then(() => chrome.runtime.sendMessage({
    channel: BADGE_CHANNEL, operation: 'begin', tabId,
  })).catch(() => null);
  let completion: Promise<void> | undefined;
  const onAbort = () => { void finish(null, 0); };

  function finish(count: number | null, waitMs = 100): Promise<void> {
    if (!completion) {
      // A completed snapshot keeps its badge when the popup subsequently closes.
      // A cancelled scan settles once with null, even if its token arrives later.
      signal?.removeEventListener('abort', onAbort);
      const finalCount = signal?.aborted ? null : count;
      completion = response.then(async value => {
        if (!value || typeof value !== 'object' || typeof value.token !== 'string'
          || value.token.length < 1 || value.token.length > 128) return;
        await chrome.runtime.sendMessage({
          channel: BADGE_CHANNEL, operation: 'finish', tabId, token: value.token, count: finalCount,
        });
      }).catch(() => {});
    }
    // A cosmetic badge API failure or delay must not prevent a readable report.
    return briefly(completion, waitMs);
  }

  signal?.addEventListener('abort', onAbort, { once: true });
  return { finish };
}
