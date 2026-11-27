import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { scanCurrentTab } from './scan';
import { deleteReport, exportReport, loadSavedReports, saveReport } from './storage';
import type { Evidence, Finding, ProviderCoverage, ProviderId, SavedReport, ScanReport, TriState } from './shared/types';
import './popup.css';

type IconName = 'inspect' | 'refresh' | 'save' | 'download' | 'trash' | 'chevron' | 'arrow' | 'globe' | 'shield' | 'layers' | 'check' | 'alert' | 'clock' | 'folder';
function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  const paths: Record<IconName, ReactNode> = {
    inspect: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 4.5 4.5M7.5 9h6M7.5 12h4" /></>,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.8 7a7 7 0 0 1 11.6-1L20 9M4 15l2.6 3A7 7 0 0 0 18.2 17" /></>,
    save: <><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z" /></>,
    download: <><path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4" /></>,
    trash: <><path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6" /></>,
    chevron: <path d="m9 5 7 7-7 7" />,
    arrow: <path d="m10 5-7 7 7 7M3 12h18" />,
    globe: <><circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18" /></>,
    shield: <><path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z" /><path d="m8.5 12 2.5 2.5 4.5-5" /></>,
    layers: <><path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    alert: <><path d="m12 3 10 18H2L12 3Z" /><path d="M12 9v5m0 3v.2" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    folder: <path d="M3 6h7l2 3h9v11H3V6Z" />,
  };
  return <svg className={`icon ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

const PROVIDERS: Record<ProviderId, { label: string; symbol: string }> = {
  optimizely: { label: 'Optimizely', symbol: 'O' },
  abtasty: { label: 'AB Tasty', symbol: 'AB' },
  vwo: { label: 'VWO / Wingify', symbol: 'V' },
  legalzoom: { label: 'LegalZoom site cookies', symbol: 'LZ' },
};
const KINDS: Record<Finding['kind'], string> = {
  experiment: 'Experiment', feature_flag: 'Feature flag', personalization: 'Personalization', unknown: 'Campaign type unknown',
};
const SOURCES: Record<Evidence['source'], string> = {
  runtime: 'Runtime state', cookie: 'Stored cookie', 'event-state': 'Recorded event', signature: 'Platform signal',
};
const AVAILABILITY: Record<ProviderCoverage['availability'], string> = {
  ready: 'Read complete', not_detected: 'Not detected', not_ready: 'Not ready', partial: 'Partial', error: 'Unavailable',
};

function hostname(origin: string) {
  try { return new URL(origin).host || origin || 'Current page'; } catch { return 'Current page'; }
}
function dateLabel(value: string, withDate = false) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Time unavailable';
  return date.toLocaleString(undefined, withDate
    ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
    : { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}
function readable(value: string) {
  return value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^./, (s) => s.toUpperCase());
}
function message(error: unknown, fallback: string) {
  if (!(error instanceof Error) || !error.message) return fallback;
  if (/\b(?:https?|file|chrome-extension):\/\/|[\w.+%-]+@[\w.-]+\.[a-z]{2,}/i.test(error.message)) return fallback;
  return error.message.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 240);
}
function isHistorical(finding: Finding) {
  return finding.status === 'stored' || finding.status === 'historical' || finding.provider === 'vwo'
    || (finding.evidence.length > 0 && finding.evidence.every((e) => e.source !== 'runtime'));
}
function isParticipating(finding: Finding) {
  return finding.kind === 'experiment' && finding.status === 'active' && finding.activity === 'active'
    && finding.holdback !== 'yes' && finding.exclusion !== 'yes' && !isHistorical(finding);
}
function status(finding: Finding): { text: string; tone: string } {
  const stored = isHistorical(finding);
  if (finding.status === 'conflicting') return { text: 'Conflicting evidence', tone: 'amber' };
  if (finding.holdback === 'yes') return { text: stored ? 'Stored holdback' : 'Holdback reported', tone: 'amber' };
  if (finding.exclusion === 'yes') return { text: stored ? 'Stored exclusion' : 'Exclusion reported', tone: 'muted' };
  const labels: Record<Finding['status'], { text: string; tone: string }> = {
    active: { text: 'Participation reported', tone: 'green' },
    assigned: { text: 'Assignment reported', tone: 'blue' },
    excluded: { text: 'Exclusion reported', tone: 'muted' },
    stored: { text: 'Stored assignment', tone: 'amber' },
    historical: { text: 'Historical record', tone: 'muted' },
    conflicting: { text: 'Conflicting evidence', tone: 'amber' },
    unresolved: { text: 'Status unresolved', tone: 'amber' },
  };
  if (finding.activity === 'inactive' && !stored) return { text: 'Inactive record', tone: 'muted' };
  return labels[finding.status];
}
function Tri({ value }: { value: TriState }) {
  return <span className={value === 'unknown' ? 'unknown-value' : ''}>{readable(value)}</span>;
}
function ProviderSymbol({ provider }: { provider: ProviderId }) {
  return <span className={`provider-symbol provider-${provider}`} aria-hidden="true">{PROVIDERS[provider].symbol}</span>;
}

export function FindingCard({ finding }: { finding: Finding }) {
  const badge = status(finding);
  const historical = isHistorical(finding);
  const siteCookie = finding.provider === 'legalzoom';
  const title = siteCookie
    ? readable((finding.name || finding.campaignId).replace(/^(?:exp|experiment)-/, ''))
    : finding.name || `Campaign ${finding.campaignId}`;
  const limitations = [...new Set(finding.limitations)];
  return <article className="finding-card" data-testid="finding-card" data-provider={finding.provider} data-campaign-id={finding.campaignId} data-status={finding.status} data-kind={finding.kind}>
    <div className="finding-topline">
      <div className="provider-label"><ProviderSymbol provider={finding.provider} /><span>{PROVIDERS[finding.provider].label}</span></div>
      <span className={`status-badge tone-${badge.tone}`}><span className="status-dot" />{badge.text}</span>
    </div>
    <div className="finding-title-row"><h3>{title}</h3><span className="kind-label">{KINDS[finding.kind]}</span></div>
    <div className="campaign-id">{!finding.name && !siteCookie && <span>Name unavailable <span aria-hidden="true">·</span> </span>}{siteCookie ? 'Cookie campaign' : 'ID'} <code>{finding.campaignId}</code></div>
    <div className="variant-box">
      <span className="eyebrow">{historical ? 'Stored variant' : 'Assigned variant'}</span>
      <div className="variant-value"><span>{finding.variantName || (finding.variantId !== null ? 'Name unavailable' : 'Not reported')}</span>{finding.variantId !== null && <code>{finding.variantId}</code>}</div>
    </div>
    <details className="evidence-details">
      <summary><span><Icon name="layers" />Evidence &amp; status <span className="detail-count">{finding.evidence.length}</span></span><Icon name="chevron" className="disclosure-chevron" /></summary>
      <div className="evidence-body">
        <dl className="state-grid">
          <div><dt>Activity</dt><dd className={finding.activity === 'unknown' ? 'unknown-value' : ''}>{readable(finding.activity)}</dd></div>
          <div><dt>Exclusion</dt><dd><Tri value={finding.exclusion} /></dd></div>
          <div><dt>Holdback</dt><dd><Tri value={finding.holdback} /></dd></div>
          <div><dt>Application reported</dt><dd><Tri value={finding.application} /></dd></div>
          <div><dt>Exposure reported</dt><dd><Tri value={finding.exposure} /></dd></div>
          {finding.providerStatus && <div><dt>Provider status</dt><dd><code>{finding.providerStatus}</code></dd></div>}
        </dl>
        {finding.evidence.map((evidence, i) => <div className="evidence-record" key={`${evidence.id}-${i}`}>
          <div className="evidence-heading"><span>{SOURCES[evidence.source]}</span><time dateTime={evidence.observedAt}>Read at {dateLabel(evidence.observedAt)}</time></div>
          <p>{evidence.summary}</p>
          {Object.keys(evidence.fields).length > 0 && <dl className="evidence-fields">{Object.entries(evidence.fields).map(([key, value]) => <div key={key}><dt>{readable(key)}</dt><dd><code>{value === null ? 'Unknown' : String(value)}</code></dd></div>)}</dl>}
          {evidence.limitations.length > 0 && <ul className="limitation-list">{[...new Set(evidence.limitations)].map((text) => <li key={text}>{text}</li>)}</ul>}
        </div>)}
        {limitations.length > 0 && <div className="finding-limitations"><Icon name="alert" /><ul>{limitations.map((text) => <li key={text}>{text}</li>)}</ul></div>}
        <p className="evidence-note">{siteCookie ? 'Site cookies preserve a stored label. The underlying experimentation platform and current participation remain unverified.' : 'Provider reports describe the available evidence. They do not prove that a change was visible.'}</p>
      </div>
    </details>
  </article>;
}

function Coverage({ report }: { report: ScanReport }) {
  const detected = report.providers.filter((p) => p.detected).length;
  return <details className="coverage-panel" data-testid="coverage-panel">
    <summary><span className="coverage-summary-label"><Icon name="inspect" /><span>Scan coverage</span></span><span className="coverage-summary-value">{detected} of {report.providers.length} detected<Icon name="chevron" className="disclosure-chevron" /></span></summary>
    <div className="coverage-body">
      <p className="coverage-intro">Top-level page only. Each source has its own supported evidence.</p>
      {report.providers.map((provider) => <div className="coverage-provider" key={provider.provider}>
        <div className="coverage-provider-heading"><span className="provider-label"><ProviderSymbol provider={provider.provider} />{provider.label}</span><span className={`coverage-state ${provider.availability === 'error' || provider.availability === 'partial' ? 'warning-text' : ''}`}>{AVAILABILITY[provider.availability]}</span></div>
        {provider.capabilities.length > 0 && <p className="capabilities">{provider.capabilities.map(readable).join(' · ')}</p>}
        {[...new Set([...provider.errors, ...provider.limitations])].map((text) => <p className="coverage-note" key={text}>{text}</p>)}
      </div>)}
      <p className="coverage-disclaimer">Experiments that leave no supported evidence in the browser remain unknown.</p>
    </div>
  </details>;
}

function Findings({ report }: { report: ScanReport }) {
  const runtime = report.findings.filter((f) => !isHistorical(f) && f.kind === 'experiment');
  const other = report.findings.filter((f) => !isHistorical(f) && f.kind !== 'experiment');
  const historical = report.findings.filter(isHistorical);
  const groups = [
    { title: 'Runtime experiment records', hint: 'Participation, assignment, and exclusion evidence', items: runtime },
    { title: 'Other runtime decisions', hint: 'Flags, personalizations, and unclassified campaigns', items: other },
    { title: 'Stored & historical records', hint: 'Current participation is unverified', items: historical },
  ];
  return <>{groups.filter((group) => group.items.length > 0).map((group) => <section className="finding-group" key={group.title} aria-label={group.title}>
    <div className="section-heading"><h2>{group.title}</h2><span>{group.items.length}</span></div><p className="section-hint">{group.hint}</p>
    {group.items.map((finding, index) => <FindingCard finding={finding} key={`${finding.id}-${index}`} />)}
  </section>)}</>;
}

function EmptyResults({ report }: { report: ScanReport }) {
  const unavailable = report.status === 'unavailable';
  return <div className="empty-state">
    <span className={`empty-symbol ${unavailable ? 'empty-warning' : ''}`}><Icon name={unavailable ? 'alert' : 'inspect'} /></span>
    <h2>{unavailable ? 'Inspection unavailable' : 'No supported experiment evidence found'}</h2>
    <p>{unavailable ? 'This scan could not inspect the page. Check the details below, or try opening the extension on a regular website.' : 'No assignments matched the supported runtime or cookie formats. Review coverage below; other site-specific formats may be unrecognized.'}</p>
  </div>;
}

function LoadingState() {
  return <div className="loading-state" role="status" aria-live="polite"><div className="scan-visual"><div className="scan-visual-ring" /><Icon name="inspect" /></div><h2>Reading the page</h2><p>Checking supported runtimes and site cookies.</p><div className="loading-providers"><span>Optimizely</span><span>AB Tasty</span><span>VWO</span><span>Site cookies</span></div></div>;
}

export function ReportView({ report, saved, refreshing }: { report: ScanReport; saved: SavedReport | null; refreshing: boolean }) {
  const participating = report.findings.filter(isParticipating).length;
  const stored = report.findings.filter(isHistorical).length;
  const detected = report.providers.filter((p) => p.detected).length;
  return <>
    {saved && <div className="saved-banner"><Icon name="clock" /><div><strong>Saved snapshot</strong><span>Saved {dateLabel(saved.savedAt, true)}. These findings describe an earlier scan.</span></div></div>}
    {refreshing && <div className="refreshing-banner" role="status"><Icon name="refresh" className="spinning" />Refreshing. Previous snapshot shown below.</div>}
    <section className="page-summary" aria-label="Snapshot summary" data-testid="snapshot-summary">
      <div className="site-heading"><span className="site-symbol"><Icon name="globe" /></span><div><span className="eyebrow">{saved ? 'Saved website' : 'Inspected website'}</span><h2 title={report.origin}>{hostname(report.origin)}</h2></div><span data-testid="scan-status" data-state={report.status} className={`scan-status ${report.status === 'complete' ? 'scan-complete' : 'scan-partial'}`}><span />{report.status === 'complete' ? 'Complete' : report.status === 'partial' ? 'Partial' : 'Unavailable'}</span></div>
      <div className="snapshot-meta"><Icon name="clock" /><time dateTime={report.finishedAt}>Snapshot {dateLabel(report.finishedAt, Boolean(saved))}</time><span aria-hidden="true">·</span><span>Top-level page</span></div>
      {report.status !== 'unavailable' && <div className="metric-grid">
        <div><strong data-testid="participating-count">{participating}</strong><span>Participating</span><small>experiments reported</small></div>
        <div><strong data-testid="stored-record-count">{stored}</strong><span>Stored records</span><small>activity unverified</small></div>
        <div><strong data-testid="source-count">{detected}</strong><span>Sources</span><small>detected in this scan</small></div>
      </div>}
    </section>
    {report.findings.length > 0 ? <Findings report={report} /> : <EmptyResults report={report} />}
    {report.warnings.length > 0 && <div className="report-warnings"><div><Icon name="alert" /><strong>{report.status === 'unavailable' ? 'Why inspection was unavailable' : 'Coverage notes'}</strong></div><ul>{[...new Set(report.warnings)].map((warning) => <li key={warning}>{warning}</li>)}</ul></div>}
    <Coverage report={report} />
  </>;
}

function SavedList({ reports, busy, onOpen, onDelete }: { reports: SavedReport[]; busy: boolean; onOpen: (id: string) => void; onDelete: (id: string) => void }) {
  if (!reports.length) return <div className="empty-state saved-empty"><span className="empty-symbol"><Icon name="save" /></span><h2>No saved snapshots yet</h2><p>Save a scan to revisit its evidence later. Saved reports stay on this device.</p></div>;
  return <section className="saved-list" aria-label="Saved snapshots"><div className="section-heading"><h2>Your saved snapshots</h2><span>{reports.length}</span></div><p className="section-hint">Earlier observations, kept on this device.</p>{reports.map((item) => <article className="saved-row" data-testid="saved-report-card" key={item.report.id}>
    <button className="saved-open" data-testid="view-saved-report" onClick={() => onOpen(item.report.id)} aria-label={`Open saved snapshot of ${hostname(item.report.origin)} from ${dateLabel(item.savedAt, true)}`}><span className="saved-row-symbol"><Icon name="globe" /></span><span className="saved-row-text"><strong>{hostname(item.report.origin)}</strong><span>{dateLabel(item.savedAt, true)}</span><small>{item.report.findings.length} records · {item.report.status === 'complete' ? 'Complete scan' : 'Partial or unavailable scan'}</small></span><Icon name="chevron" /></button>
    <button className="icon-button delete-button" data-testid="delete-saved-report" disabled={busy} onClick={() => onDelete(item.report.id)} title="Delete saved snapshot" aria-label={`Delete saved snapshot of ${hostname(item.report.origin)} from ${dateLabel(item.savedAt, true)}`}><Icon name="trash" /></button>
  </article>)}</section>;
}

export function App() {
  const [view, setView] = useState<'scan' | 'saved'>('scan');
  const [report, setReport] = useState<ScanReport | null>(null);
  const [savedReports, setSavedReports] = useState<SavedReport[]>([]);
  const [selectedSavedId, setSelectedSavedId] = useState<string | null>(null);
  const [scanning, setScanning] = useState(true);
  const [busy, setBusy] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const scanController = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  const runScan = useCallback(async () => {
    scanController.current?.abort();
    const controller = new AbortController();
    scanController.current = controller;
    setScanning(true);
    setScanError(null);
    setNotice(null);
    setView('scan');
    setSelectedSavedId(null);
    try {
      const next = await scanCurrentTab(controller.signal);
      if (!controller.signal.aborted && mounted.current) setReport(next);
    } catch (error) {
      if (!controller.signal.aborted && mounted.current) setScanError(message(error, 'The page could not be inspected. Open a regular website and try again.'));
    } finally {
      if (!controller.signal.aborted && mounted.current) setScanning(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void runScan();
    void loadSavedReports().then((items) => { if (mounted.current) setSavedReports(items); }).catch(() => {
      if (mounted.current) setNotice({ kind: 'error', text: 'Saved reports could not be loaded. Your current scan is still available.' });
    });
    const cancel = () => scanController.current?.abort();
    window.addEventListener('pagehide', cancel);
    return () => { mounted.current = false; cancel(); window.removeEventListener('pagehide', cancel); };
  }, [runScan]);

  const selectedSaved = view === 'saved' ? savedReports.find((s) => s.report.id === selectedSavedId) || null : null;
  const displayedReport = view === 'scan' ? report : selectedSaved?.report || null;
  const alreadySaved = Boolean(report && savedReports.some((s) => s.report.id === report.id));

  async function handleSave() {
    if (!report || busy) return;
    setBusy(true);
    try { const items = await saveReport(report); if (mounted.current) { setSavedReports(items); setNotice({ kind: 'success', text: 'Snapshot saved on this device.' }); } }
    catch (error) { if (mounted.current) setNotice({ kind: 'error', text: message(error, 'This snapshot could not be saved.') }); }
    finally { if (mounted.current) setBusy(false); }
  }
  async function handleDelete(id: string) {
    if (busy) return;
    setBusy(true);
    try { const items = await deleteReport(id); if (mounted.current) { setSavedReports(items); if (selectedSavedId === id) setSelectedSavedId(null); setNotice({ kind: 'success', text: 'Saved snapshot deleted.' }); } }
    catch (error) { if (mounted.current) setNotice({ kind: 'error', text: message(error, 'The saved snapshot could not be deleted.') }); }
    finally { if (mounted.current) setBusy(false); }
  }
  function handleExport() {
    if (!displayedReport) return;
    try { exportReport(displayedReport); setNotice({ kind: 'success', text: 'JSON export prepared. It contains normalized evidence only.' }); }
    catch (error) { setNotice({ kind: 'error', text: message(error, 'This snapshot could not be exported.') }); }
  }
  function switchView(next: 'scan' | 'saved') { setView(next); setSelectedSavedId(null); setNotice(null); }

  return <div className="app-shell">
    <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{!scanning && view === 'scan' && report ? `Scan ${report.status}. ${report.findings.filter(isParticipating).length} participating experiments reported. ${report.findings.filter(isHistorical).length} stored or historical records.` : ''}</div>
    <header className="app-header"><span className="brand-symbol"><Icon name="inspect" /></span><div className="brand-text"><h1>Experiment Inspector</h1><p>See the evidence behind the page</p></div><span className="alpha-badge">ALPHA 0.2.3</span></header>
    <nav className="view-nav" aria-label="Report views"><div className="view-switch"><button className={`view-button ${view === 'scan' ? 'selected' : ''}`} aria-pressed={view === 'scan'} onClick={() => switchView('scan')}><Icon name="inspect" />Current scan</button><button data-testid="saved-tab" className={`view-button ${view === 'saved' ? 'selected' : ''}`} aria-pressed={view === 'saved'} onClick={() => switchView('saved')}><Icon name="folder" />Saved<span className="nav-count">{savedReports.length}</span></button></div><button className="icon-button refresh-button" onClick={() => void runScan()} disabled={scanning} aria-label="Refresh page inspection" title="Read a new snapshot of the active page"><Icon name="refresh" className={scanning ? 'spinning' : ''} /></button></nav>
    <main className="main-content">
      {notice && <div className={`notice notice-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}><Icon name={notice.kind === 'error' ? 'alert' : 'check'} /><p>{notice.text}</p><button className="notice-dismiss" aria-label="Dismiss message" onClick={() => setNotice(null)}>×</button></div>}
      {view === 'scan' && scanError && <div className="scan-error" role="alert"><Icon name="alert" /><div><strong>{report ? 'Refresh did not complete' : 'Inspection unavailable'}</strong><p>{scanError}</p>{report && <p>The earlier snapshot remains below.</p>}</div></div>}
      {view === 'scan' && scanning && !report && <LoadingState />}
      {view === 'scan' && report && <ReportView report={report} saved={null} refreshing={scanning} />}
      {view === 'scan' && !scanning && !report && <div className="retry-panel"><button className="primary-button" onClick={() => void runScan()}><Icon name="refresh" />Try again</button><p>Allow this extension on the website, then refresh the inspection.</p></div>}
      {view === 'saved' && !selectedSaved && <SavedList reports={savedReports} busy={busy} onOpen={setSelectedSavedId} onDelete={(id) => void handleDelete(id)} />}
      {view === 'saved' && selectedSaved && <><button className="back-button" onClick={() => setSelectedSavedId(null)}><Icon name="arrow" />All saved snapshots</button><ReportView report={selectedSaved.report} saved={selectedSaved} refreshing={false} /></>}
    </main>
    {displayedReport && <div className="report-actions">{view === 'scan' ? <button data-testid="save-report" className={`primary-button ${alreadySaved ? 'saved-button' : ''}`} disabled={busy || scanning || alreadySaved || displayedReport.status === 'unavailable'} onClick={() => void handleSave()}><Icon name={alreadySaved ? 'check' : 'save'} />{alreadySaved ? 'Saved on this device' : busy ? 'Saving…' : 'Save snapshot'}</button> : <button data-testid="delete-saved-report" className="secondary-button" disabled={busy} onClick={() => void handleDelete(displayedReport.id)}><Icon name="trash" />Delete snapshot</button>}<button data-testid="export-report" className="secondary-button" disabled={(scanning && view === 'scan') || displayedReport.status === 'unavailable'} onClick={handleExport}><Icon name="download" />Export JSON</button></div>}
    <footer className="app-footer"><Icon name="shield" /><span>Automatic checks. On this device. No uploads.</span></footer>
  </div>;
}

const root = typeof document !== 'undefined' ? document.getElementById('root') : null;
if (root) createRoot(root).render(<App />);
