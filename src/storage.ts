import { validateSnapshot } from './validate';
import type { SavedReport, ScanReport } from './shared/types';

const STORAGE_KEY = 'experimentInspectorReportsV1';
const MAX_REPORTS = 20;
const MAX_REPORT_BYTES = 128 * 1024;

function isoDate(value: unknown): string {
  if (typeof value !== 'string' || value.length > 40 || !Number.isFinite(Date.parse(value))) throw new Error('Invalid report date.');
  return new Date(value).toISOString();
}

/** Build the export from explicit fields, never by serializing an arbitrary page object. */
export function normalizeReportForExport(input: unknown): ScanReport {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid report.');
  const value = input as Record<string, unknown>;
  if (value.schemaVersion !== 1 || typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(value.id)) throw new Error('Unsupported report format.');
  if (typeof value.extensionVersion !== 'string' || !['0.2.0', '0.2.1', '0.2.2', '0.2.3'].includes(value.extensionVersion)) throw new Error('Unsupported report version. Existing data has been kept.');
  if (typeof value.origin !== 'string' || value.origin.length > 2048) throw new Error('Invalid origin.');
  const url = new URL(value.origin);
  if (!['http:', 'https:'].includes(url.protocol) || value.origin !== url.origin) throw new Error('Only the website origin may be saved.');
  if (!['complete', 'partial'].includes(String(value.status))) throw new Error('Only completed or partial snapshots can be saved.');
  const startedAt = isoDate(value.startedAt);
  const finishedAt = isoDate(value.finishedAt);
  const coverage = value.coverage as Record<string, unknown> | undefined;
  const snapshot = validateSnapshot({
    version: 1, startedAt, finishedAt, origin: url.origin,
    context: { url: url.origin + '/', timeOrigin: 0 },
    providers: value.providers, findings: value.findings, warnings: value.warnings,
    truncated: coverage?.truncated === true,
  });
  const result: ScanReport = {
    schemaVersion: 1, id: value.id, extensionVersion: value.extensionVersion, startedAt, finishedAt,
    origin: url.origin, status: value.status as 'complete' | 'partial',
    providers: snapshot.providers, findings: snapshot.findings, warnings: snapshot.warnings,
    coverage: { frameScope: 'top-level', snapshot: true, truncated: snapshot.truncated },
  };
  if (new TextEncoder().encode(JSON.stringify(result)).length > MAX_REPORT_BYTES) throw new Error('This report exceeds the 128 KiB save limit.');
  return result;
}

async function trustedStorage(): Promise<void> {
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
}

export async function loadSavedReports(): Promise<SavedReport[]> {
  await trustedStorage();
  const data = await chrome.storage.local.get(STORAGE_KEY);
  const records: unknown = data[STORAGE_KEY];
  if (records === undefined) return [];
  if (!Array.isArray(records) || records.length > MAX_REPORTS) throw new Error('Saved reports have an unsupported format. Existing data has been kept.');
  return records.map(record => {
    if (!record || typeof record !== 'object') throw new Error('A saved report could not be read. Existing data has been kept.');
    return { savedAt: isoDate(record.savedAt), report: normalizeReportForExport(record.report) };
  }).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export async function saveReport(report: ScanReport): Promise<SavedReport[]> {
  const safe = normalizeReportForExport(report);
  const saved = await loadSavedReports();
  const existing = saved.findIndex(r => r.report.id === safe.id);
  if (existing >= 0) return saved;
  if (saved.length >= MAX_REPORTS) throw new Error('You have 20 saved reports. Delete one before saving another.');
  const next = [{ savedAt: new Date().toISOString(), report: safe }, ...saved];
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  return next;
}

export async function deleteReport(id: string): Promise<SavedReport[]> {
  const saved = await loadSavedReports();
  const next = saved.filter(record => record.report.id !== id);
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  return next;
}

export function exportReport(report: ScanReport): void {
  const safe = normalizeReportForExport(report);
  const data = new Blob([JSON.stringify(safe, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  const hostname = new URL(safe.origin).hostname.replace(/[^a-zA-Z0-9.-]/g, '-');
  link.href = url;
  link.download = `experiment-inspector-${hostname}-${safe.finishedAt.slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
