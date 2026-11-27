import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import type { ScanReport } from '../src/shared/types';

async function exercisePopup(options: {
  fixtureName: string;
  url: string;
  assertScan: () => void;
  assertExport?: (report: ScanReport) => void;
}) {
  const generated = path.resolve('tests/.generated');
  await mkdir(generated, { recursive: true });
  const modulePath = path.join(generated, `popup-${options.fixtureName}.mjs`);
  await build({ entryPoints: ['src/popup.tsx'], outfile: modulePath, bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', loader: { '.css': 'empty' }, jsx: 'automatic' });
  const fixtureHtml = await readFile(`tests/fixtures/${options.fixtureName}.html`, 'utf8');
  const fixture = new JSDOM(fixtureHtml, {
    url: options.url, runScripts: 'dangerously',
    beforeParse(window) { Object.assign(window, { TextEncoder, TextDecoder }); },
  });
  const ui = new JSDOM('<!doctype html><html><body><div id="test-app"></div></body></html>', { url: 'https://popup.example.test', pretendToBeVisual: true });
  const stored: Record<string, unknown> = {};
  let downloaded: Blob | undefined;
  let downloadName = '';
  Object.assign(globalThis, { window: ui.window, document: ui.window.document, HTMLElement: ui.window.HTMLElement, Node: ui.window.Node, MutationObserver: ui.window.MutationObserver, getComputedStyle: ui.window.getComputedStyle, IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperty(globalThis, 'navigator', { value: ui.window.navigator, configurable: true });
  URL.createObjectURL = (blob: Blob) => { downloaded = blob; return 'blob:synthetic-download'; };
  URL.revokeObjectURL = () => {};
  ui.window.HTMLAnchorElement.prototype.click = function () { downloadName = this.download; };
  globalThis.chrome = {
    tabs: { query: async () => [{ id: 71, url: fixture.window.location.href }] },
    scripting: { executeScript: async (options: { func: (...args: any[]) => unknown }) => {
      const result = fixture.window.eval(`(${options.func.toString()})()`);
      return [{ frameId: 0, documentId: 'synthetic-ui-document', result: structuredClone(result) }];
    } },
    storage: { local: {
      setAccessLevel: async () => {},
      get: async (key: string) => ({ [key]: structuredClone(stored[key]) }),
      set: async (value: Record<string, unknown>) => { Object.assign(stored, structuredClone(value)); },
    } },
  } as unknown as typeof chrome;
  const React = await import('react');
  const { render, within, fireEvent, waitFor, cleanup } = await import('@testing-library/react');
  const screen = within(document.body);
  const { App } = await import(pathToFileURL(modulePath).href);
  try {
    render(React.createElement(App), { container: document.getElementById('test-app')! });
    await waitFor(() => assert.ok(['complete', 'partial'].includes(screen.getByTestId('scan-status').getAttribute('data-state')!)));
    options.assertScan();
    assert.equal(Object.keys(stored).length, 0, 'Opening a scan must not persist it automatically.');
    fireEvent.click(screen.getByTestId('save-report'));
    await waitFor(() => assert.ok(screen.getByText('Snapshot saved on this device.')));
    assert.equal((stored.experimentInspectorReportsV1 as unknown[]).length, 1);
    fireEvent.click(screen.getByTestId('saved-tab'));
    await waitFor(() => assert.equal(screen.getAllByTestId('saved-report-card').length, 1));
    fireEvent.click(screen.getByTestId('view-saved-report'));
    await waitFor(() => assert.ok(screen.getByText('Saved snapshot')));
    fireEvent.click(screen.getByTestId('export-report'));
    await waitFor(() => assert.ok(downloaded));
    const json = await downloaded!.text();
    const exported = JSON.parse(json);
    assert.equal(exported.origin, new URL(options.url).origin);
    assert.equal(exported.schemaVersion, 1);
    assert.ok(downloadName.endsWith('.json'));
    for (const secret of ['DO_NOT_EXPORT', 'SYNTHETIC_COOKIE_SECRET', 'SYNTHETIC_STORAGE_SECRET', 'SYNTHETIC_VISITOR_SECRET', 'SYNTHETIC_AB_VISITOR_SECRET', 'documentId', 'tabId']) assert.ok(!json.includes(secret), `Export leaked ${secret}`);
    assert.doesNotMatch(json, /SYNTHETIC_[A-Z0-9_]*SECRET|"(?:rawCookie|cookieValue|visitorId|userId)"/);
    options.assertExport?.(exported);
    assert.deepEqual({ ...(fixture.window as any).__fixture.sideEffects }, { activation: 0, tracking: 0, callbacks: 0 });
    fireEvent.click(screen.getByTestId('delete-saved-report'));
    await waitFor(() => assert.ok(screen.getByText('No saved snapshots yet')));
    assert.equal((stored.experimentInspectorReportsV1 as unknown[]).length, 0);
  } finally {
    cleanup();
    ui.window.close();
    fixture.window.close();
    await rm(generated, { recursive: true, force: true });
  }
}

test('popup runs a synthetic scan and supports safe save, reopen, export and delete', async () => {
  await exercisePopup({
    fixtureName: 'mixed',
    url: 'https://fixture.example.test/checkout?private=DO_NOT_EXPORT#profile',
    assertScan() {
      for (const provider of ['optimizely', 'abtasty', 'vwo']) assert.ok(document.querySelector(`[data-testid="finding-card"][data-provider="${provider}"]`));
      const current = document.querySelector('[data-provider="optimizely"][data-campaign-id="101"]');
      assert.equal(current?.getAttribute('data-status'), 'active');
      const cookie = document.querySelector('[data-provider="vwo"][data-campaign-id="101"]');
      assert.equal(cookie?.getAttribute('data-status'), 'stored');
      assert.equal(cookie?.getAttribute('data-kind'), 'unknown');
    },
  });
});

test('LegalZoom stored labels display with no invented IDs or participating experiments and survive the saved export flow', async () => {
  await exercisePopup({
    fixtureName: 'legalzoom',
    url: 'https://www.legalzoom.com/__experiment-inspector-fixture?private=DO_NOT_EXPORT#profile',
    assertScan() {
      const cards = [...document.querySelectorAll('[data-testid="finding-card"]')];
      assert.equal(cards.length, 4);
      for (const card of cards) {
        assert.equal(card.getAttribute('data-provider'), 'legalzoom');
        assert.equal(card.getAttribute('data-status'), 'stored');
        assert.equal(card.getAttribute('data-kind'), 'unknown');
        assert.match(card.textContent!, /LegalZoom site cookies/);
        assert.match(card.textContent!, /Cookie campaign/);
        assert.equal(card.querySelector('.variant-value code'), null, 'Labels must not be invented numeric variation IDs.');
      }
      assert.deepEqual(cards.map(card => card.querySelector('.variant-value > span')?.textContent).sort(), ['Control', 'Variation 1', 'Variation 1', 'Variation 1']);
      assert.equal(document.querySelector('[data-campaign-id="exp-checkout-layout"] h3')?.textContent, 'Checkout layout');
      assert.equal(document.querySelector('[data-testid="participating-count"]')?.textContent, '0');
      assert.equal(document.querySelector('[data-testid="stored-record-count"]')?.textContent, '4');
      assert.equal(document.querySelector('[data-testid="source-count"]')?.textContent, '1');
      assert.match(document.querySelector('[data-testid="snapshot-summary"]')!.textContent!, /Sources/);
    },
    assertExport(report) {
      assert.equal(report.findings.length, 4);
      assert.ok(report.findings.every(finding => finding.provider === 'legalzoom' && finding.variantId === null && finding.activity === 'unknown'));
      assert.deepEqual(report.findings.map(finding => finding.variantName).sort(), ['Control', 'Variation 1', 'Variation 1', 'Variation 1']);
      assert.ok(report.findings.every(finding => finding.evidence.every(evidence => evidence.fields.scope === 'stored')));
    },
  });
});
