import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Chromium reports native extension popups as CDP "other" targets. Playwright
// otherwise detaches those targets instead of exposing a BrowserContext page.
// This changes only the test driver's attachment policy, not browser permissions.
// Upstream: packages/playwright-core/src/server/chromium/crBrowser.ts
process.env.PW_CHROMIUM_ATTACH_TO_OTHER = '1';
const { chromium } = await import('playwright');

// Integration test for the packaged extension against synthetic, local fixtures.
// This never navigates to a real vendor site or reuses a personal browser profile.
// Run `npm run build`, `npx playwright install chromium`, then `npm run test:browser`.
// Optional: CHROMIUM_EXECUTABLE_PATH=/absolute/path/to/full/chromium
// Optional: BROWSER_SMOKE_HEADED=1 (requires a working display server).
// A missing browser, blocked OS facility, or unsupported CDP command is a failure,
// not a successful skip. No manifest permissions are added for this test.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensionPath = path.join(root, 'dist');
const fixturePath = path.join(root, 'tests', 'fixtures');
const storageKey = 'experimentInspectorReportsV1';
const timeout = 15_000;
const secretMarkers = [
  'SYNTHETIC_COOKIE_SECRET_NEVER_EXPORT',
  'SYNTHETIC_STORAGE_SECRET_NEVER_EXPORT',
  'SYNTHETIC_VISITOR_SECRET_NEVER_EXPORT',
  'SYNTHETIC_AB_VISITOR_SECRET_NEVER_EXPORT',
  'SYNTHETIC_EMPTY_SECRET_NEVER_EXPORT',
  'SYNTHETIC_EXCEPTION_SECRET_NEVER_EXPORT',
  'SYNTHETIC_OBJECT_SECRET_NEVER_EXPORT',
  'SYNTHETIC_QUERY_SECRET_NEVER_EXPORT',
  'SYNTHETIC_FRAGMENT_SECRET_NEVER_EXPORT',
  'SYNTHETIC_LEGALZOOM_SESSION_SECRET_NEVER_EXPORT',
  'SYNTHETIC_LEGALZOOM_VISITOR_SECRET_NEVER_EXPORT',
  'SYNTHETIC_LEGALZOOM_STORAGE_SECRET_NEVER_EXPORT',
];

let stage = 'preflight';
let context;
let server;
let temporaryDirectory;
const passed = [];

function pass(label) {
  passed.push(label);
  console.log(`PASS ${label}`);
}

function assertPrivateFieldsExcluded(value, expectedOrigin) {
  const text = JSON.stringify(value);
  for (const marker of secretMarkers) assert(!text.includes(marker), `Export contains ${marker}`);
  assert.equal(value.origin, expectedOrigin, 'Export must retain only the origin');
  const forbidden = new Set(['url', 'href', 'tabId', 'documentId', 'frameId', 'visitorId', 'userId', 'rawCookie', 'cookieValue']);
  const visit = item => {
    if (!item || typeof item !== 'object') return;
    for (const [key, child] of Object.entries(item)) {
      assert(!forbidden.has(key), `Export contains forbidden field ${key}`);
      visit(child);
    }
  };
  visit(value);
}

async function main() {
  const manifest = JSON.parse(await readFile(path.join(extensionPath, 'manifest.json'), 'utf8'));
  assert.deepEqual([...manifest.permissions].sort(), ['activeTab', 'scripting', 'storage']);
  assert.deepEqual([...manifest.host_permissions].sort(), ['http://*/*', 'https://*/*'],
    'Automatic inspection must request only HTTP(S) host access');
  assert(!manifest.optional_host_permissions?.length, 'Smoke test must not depend on optional host grants');
  assert(!manifest.content_scripts?.length, 'Automatic inspection must use the trusted worker coordinator');
  pass('production automatic-inspection permission boundary');

  const fixtures = new Map(await Promise.all(
    ['mixed.html', 'empty.html', 'malformed.html', 'legalzoom.html'].map(async name => [name, await readFile(path.join(fixturePath, name))]),
  ));
  server = createServer((request, response) => {
    const pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname;
    const content = fixtures.get(pathname.slice(1));
    response.writeHead(content ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(content || 'Synthetic fixture not found');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  // Different loopback hostname gives a genuinely different origin for navigation.
  const otherOrigin = `http://localhost:${port}`;
  // This exact URL is fulfilled from memory below. The live website is never fetched.
  const legalzoomOrigin = 'https://www.legalzoom.com';
  const legalzoomPath = '/__experiment-inspector-fixture';
  const isLegalzoomFixture = request => {
    const url = new URL(request.url());
    return url.origin === legalzoomOrigin && url.pathname === legalzoomPath
      && request.method() === 'GET' && request.resourceType() === 'document';
  };
  temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'experiment-inspector-smoke-'));

  stage = 'launch-browser';
  context = await chromium.launchPersistentContext(path.join(temporaryDirectory, 'profile'), {
    channel: 'chromium',
    ...(process.env.CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH } : {}),
    headless: process.env.BROWSER_SMOKE_HEADED !== '1',
    viewport: null, // Preserve the native popup's own size.
    acceptDownloads: true,
    timeout,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--enable-unsafe-extension-debugging',
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
    ],
  });
  context.setDefaultTimeout(timeout);
  const unexpectedRequests = new Set();
  let legalzoomFixtureLoads = 0;
  // Route before any fixture navigation, so a domain-scoped test cannot accidentally
  // contact the real site. Only the two local server origins may use the network.
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (isLegalzoomFixture(request)) {
      legalzoomFixtureLoads++;
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8',
        headers: { 'cache-control': 'no-store' }, body: fixtures.get('legalzoom.html') });
    } else if (!['http:', 'https:'].includes(url.protocol) || [origin, otherOrigin].includes(url.origin)) {
      await route.continue();
    } else {
      unexpectedRequests.add(url.origin);
      await route.abort('blockedbyclient');
    }
  });
  context.on('request', request => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && ![origin, otherOrigin].includes(url.origin) && !isLegalzoomFixture(request)) {
      // Fresh test profile only. Keep origins, never arbitrary request payloads.
      unexpectedRequests.add(url.origin);
    }
  });
  const browser = context.browser();
  console.log(`Chromium ${browser.version()}; synthetic fixtures only`);
  const worker = context.serviceWorkers().find(item => item.url().startsWith('chrome-extension://'))
    || await context.waitForEvent('serviceworker', { timeout });
  const extensionId = new URL(worker.url()).host;
  const cdp = await browser.newBrowserCDPSession();
  const page = context.pages()[0] || await context.newPage();
  let actionInvocations = 0;

  function targetSummary(info) {
    let url = '';
    try {
      const parsed = new URL(info.url);
      url = parsed.protocol === 'chrome-extension:'
        ? `chrome-extension://${parsed.host}${parsed.pathname}`
        : `${parsed.origin}${parsed.pathname}`;
    } catch { url = String(info.url || '').slice(0, 120); }
    return { type: info.type, subtype: info.subtype, url };
  }
  const targetEvents = [];
  const recordTarget = (event, info) => {
    if (targetEvents.length === 12) targetEvents.shift();
    targetEvents.push({ event, ...targetSummary(info) });
  };
  cdp.on('Target.targetCreated', ({ targetInfo }) => recordTarget('created', targetInfo));
  cdp.on('Target.targetInfoChanged', ({ targetInfo }) => recordTarget('changed', targetInfo));
  await cdp.send('Target.setDiscoverTargets', { discover: true, filter: [{}] });

  async function permissionProbe(focusFixture = true) {
    // Focusing the fixture while a native popup is open would dismiss the popup.
    if (focusFixture) await page.bringToFront();
    return worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab || typeof tab.id !== 'number') throw new Error('No active fixture tab');
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => document.title,
        });
        return { granted: true, title: results[0]?.result };
      } catch (error) {
        return { granted: false, error: String(error).slice(0, 500) };
      }
    });
  }

  async function savedReports() {
    return worker.evaluate(async key => (await chrome.storage.local.get(key))[key] || [], storageKey);
  }

  async function activeTabId() {
    return worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (typeof tab?.id !== 'number') throw new Error('No active fixture tab');
      return tab.id;
    });
  }

  async function readBadge(tabId) {
    // Reading action state through the worker does not focus the page or dismiss
    // its native popup. Keep the original tab ID across navigation and tab switches.
    return worker.evaluate(async tabId => {
      const [text, background, foreground, title] = await Promise.all([
        chrome.action.getBadgeText({ tabId }),
        chrome.action.getBadgeBackgroundColor({ tabId }),
        chrome.action.getBadgeTextColor({ tabId }),
        chrome.action.getTitle({ tabId }),
      ]);
      return { text, background, foreground, title };
    }, tabId);
  }

  async function waitForBadge(tabId, count, waitMs = 5000) {
    const expectedText = count === 0 ? '' : count > 99 ? '99+' : String(count);
    const expectedTitle = count === 0 ? manifest.action.default_title
      : `Experiment Inspector: ${count} evidence ${count === 1 ? 'record' : 'records'} in the latest scan (includes stored or historical evidence).`;
    const deadline = Date.now() + waitMs;
    let observed;
    do {
      observed = await readBadge(tabId);
      if (observed.text === expectedText && observed.title === expectedTitle
        && (count === 0 || (JSON.stringify(observed.background) === '[217,48,37,255]'
          && JSON.stringify(observed.foreground) === '[255,255,255,255]'))) return observed;
      await new Promise(resolve => setTimeout(resolve, 25));
    } while (Date.now() < deadline);
    assert.fail(`Badge did not reach count ${count}: ${JSON.stringify(observed)}`);
  }

  async function openAction({ unavailable = false } = {}) {
    await page.bringToFront();
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab', exclude: false }] });
    const target = targetInfos.find(info => info.url === page.url())
      || (targetInfos.length === 1 ? targetInfos[0] : null);
    assert(target, 'Could not identify the fixture tab target');
    // Attach the rejection handler immediately, including when triggering fails.
    const popupPromise = context.waitForEvent('page', {
      predicate: candidate => candidate.url().startsWith(`chrome-extension://${extensionId}/`),
      timeout,
    }).then(popup => ({ popup }), error => ({ error }));
    try {
      actionInvocations++;
      await cdp.send('Extensions.triggerAction', { id: extensionId, targetId: target.targetId });
      if (!unavailable) {
        const permission = await permissionProbe(false);
        assert.equal(permission.granted, true, 'The website must be accessible through the production host grant');
      }
      const result = await popupPromise;
      if (result.error) throw result.error;
      const popup = result.popup;
      await popup.waitForURL(`chrome-extension://${extensionId}/**`);
      await popup.getByTestId('export-report').waitFor({ state: 'visible' });
      if (unavailable) {
        await popup.waitForFunction(() => document.querySelector('[data-testid="scan-status"]')?.getAttribute('data-state') === 'unavailable');
        assert.equal(await popup.getByTestId('export-report').isEnabled(), false);
        return popup;
      }
      await popup.getByTestId('export-report').isEnabled().then(async enabled => {
        if (!enabled) await popup.waitForFunction(() => {
          const button = document.querySelector('[data-testid="export-report"]');
          return button && !button.disabled;
        });
      });
      return popup;
    } catch (error) {
      // Diagnostics are bounded and contain only this disposable test profile.
      // Do not reopen the popup as a tab or grant broader permissions to pass.
      let diagnosticTimer;
      try {
        const diagnostics = await Promise.race([
          Promise.all([
            cdp.send('Target.getTargets', { filter: [{}] }),
            permissionProbe(false),
          ]),
          new Promise((_, reject) => {
            diagnosticTimer = setTimeout(() => reject(new Error('diagnostic timeout')), 2000);
          }),
        ]);
        console.error('Native popup diagnostics:', JSON.stringify({
          websiteAccessible: diagnostics[1].granted,
          targets: diagnostics[0].targetInfos.slice(0, 8).map(targetSummary),
          recentTargets: targetEvents,
        }));
      } catch (diagnosticError) {
        console.error('Native popup diagnostics unavailable:', String(diagnosticError.message).slice(0, 160));
      } finally { clearTimeout(diagnosticTimer); }
      throw error;
    }
  }

  async function exportFrom(popup, button = popup.getByTestId('export-report')) {
    const downloadPromise = popup.waitForEvent('download', { timeout });
    await button.click();
    const download = await downloadPromise;
    const failure = await download.failure();
    assert.equal(failure, null, `JSON download failed: ${failure}`);
    const file = await download.path();
    assert(file, 'JSON download path unavailable');
    return JSON.parse(await readFile(file, 'utf8'));
  }

  stage = 'automatic-mixed-fixture-before-action';
  await page.goto(`${origin}/mixed.html?private=SYNTHETIC_QUERY_SECRET_NEVER_EXPORT#SYNTHETIC_FRAGMENT_SECRET_NEVER_EXPORT`);
  await page.waitForFunction(() => window.__fixture?.ready === true);
  const before = await permissionProbe();
  assert.equal(before.granted, true, 'HTTP(S) host access must allow inspection before a toolbar action');
  const fixtureTabId = await activeTabId();
  await waitForBadge(fixtureTabId, 12);
  assert.equal(actionInvocations, 0, 'Automatic badge must be verified before the first toolbar action');
  assert(!context.pages().some(item => item.url().startsWith(`chrome-extension://${extensionId}/`)),
    'Automatic inspection must not open a popup');
  assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get(null)), {},
    'Automatic inspection must not persist reports, counts, or page context');
  pass('red badge appears automatically on a loaded page before any toolbar action');

  stage = 'automatic-delayed-runtime-before-action';
  await context.clearCookies();
  await page.goto(`${origin}/mixed.html?delay=1500&private=SYNTHETIC_QUERY_SECRET_NEVER_EXPORT#SYNTHETIC_FRAGMENT_SECRET_NEVER_EXPORT`);
  assert.equal(await page.evaluate(() => Boolean(window.__fixture?.ready)), false,
    'Delayed fixture must not initialize before the automatic retry is exercised');
  await waitForBadge(fixtureTabId, 0);
  await page.waitForFunction(() => window.__fixture?.ready === true);
  await waitForBadge(fixtureTabId, 12, 12_000);
  assert.equal(actionInvocations, 0, 'Delayed detection must not depend on opening the extension');
  assert.equal((await savedReports()).length, 0);
  pass('bounded automatic rechecks detect a runtime that loads after the initial page scan');

  stage = 'native-popup-details';
  let popup = await openAction();
  const mixed = await exportFrom(popup);
  assert.equal(mixed.schemaVersion, 1);
  assert.equal(mixed.coverage.frameScope, 'top-level');
  assert.equal(mixed.coverage.snapshot, true);
  assert.equal(mixed.findings.length, 12, 'Popup and pre-click badge must describe the same fixture evidence');
  assertPrivateFieldsExcluded(mixed, origin);
  assert.deepEqual([...new Set(mixed.findings.map(item => item.provider))].sort(), ['abtasty', 'optimizely', 'vwo']);
  for (const provider of ['optimizely', 'abtasty', 'vwo']) {
    assert(mixed.findings.some(item => item.provider === provider && item.campaignId === '101'), `Missing ${provider} campaign 101`);
    assert(mixed.providers.some(item => item.provider === provider && item.detected), `Missing ${provider} coverage`);
  }
  const sharedIds = mixed.findings.filter(item => item.campaignId === '101').map(item => item.id);
  assert.equal(new Set(sharedIds).size, sharedIds.length, 'Cross-provider IDs collided');
  const holdback = mixed.findings.find(item => item.provider === 'optimizely' && item.campaignId === '102');
  assert.equal(holdback?.holdback, 'yes');
  assert.equal(holdback?.exclusion, 'unknown', 'Holdback alone must not invent a targeting exclusion');
  assert.equal(holdback?.variantId, '202', 'Holdback must not erase assignment');
  const stored = mixed.findings.find(item => item.provider === 'vwo' && item.campaignId === '101');
  assert.equal(stored?.kind, 'unknown');
  assert.equal(stored?.activity, 'unknown');
  assert.equal(stored?.status, 'stored');
  const excluded = mixed.findings.find(item => item.provider === 'vwo' && item.campaignId === '111');
  assert.equal(excluded?.exclusion, 'yes');
  assert.equal(excluded?.holdback, 'unknown', 'Exclusion must not become holdback');
  assert(mixed.findings.some(item => item.provider === 'vwo' && item.campaignId === '112' && item.status === 'conflicting'));
  assert(!mixed.findings.some(item => item.provider === 'abtasty' && ['105', '106'].includes(item.campaignId) && item.activity === 'active'));
  const priorExecution = mixed.findings.filter(item => item.provider === 'abtasty' && item.campaignId === '109');
  assert(priorExecution.some(item => item.status === 'historical' && item.application === 'yes'));
  assert(!priorExecution.some(item => item.activity === 'active'), 'Contradictory current-page sources must not assert current activity');
  const fixtureState = await page.evaluate(() => window.__fixture);
  assert.deepEqual(fixtureState.sideEffects, { activation: 0, tracking: 0, callbacks: 0 });
  pass('native popup scans mixed synthetic providers and preserves independent status');
  pass('normalized JSON excludes fixture secrets and private page context');
  await waitForBadge(fixtureTabId, mixed.findings.length);
  pass('red toolbar badge counts every evidence record with white text and an explanatory title');

  stage = 'explicit-save-export-delete';
  assert.equal((await savedReports()).length, 0, 'A scan must not save automatically');
  await popup.getByTestId('save-report').click();
  await popup.getByTestId('saved-tab').click();
  await popup.getByTestId('saved-report-card').waitFor();
  let records = await savedReports();
  assert.equal(records.length, 1);
  assertPrivateFieldsExcluded(records[0].report, origin);
  assert.deepEqual(records[0].report.findings, mixed.findings);
  await popup.getByTestId('view-saved-report').click();
  const savedExport = await exportFrom(popup);
  assert.deepEqual(savedExport, records[0].report);
  await popup.getByTestId('saved-tab').click();
  await popup.getByTestId('delete-saved-report').click();
  await popup.getByTestId('saved-report-card').waitFor({ state: 'detached' });
  records = await savedReports();
  assert.equal(records.length, 0, 'Deleted report remains in local storage');
  pass('explicit save, saved JSON roundtrip, and deletion');
  await popup.close();
  assert.equal((await permissionProbe()).granted, true, 'Host access must remain available after popup closure');
  await waitForBadge(fixtureTabId, mixed.findings.length);

  stage = 'badge-retention-and-tab-isolation';
  const anotherTab = await context.newPage();
  await anotherTab.goto(`${otherOrigin}/empty.html`);
  await anotherTab.bringToFront();
  const otherTabId = await activeTabId();
  assert.notEqual(otherTabId, fixtureTabId);
  await waitForBadge(otherTabId, 0);
  await waitForBadge(fixtureTabId, mixed.findings.length);
  await anotherTab.close();
  await page.bringToFront();
  pass('badge survives popup closure and remains isolated to the inspected tab');

  stage = 'automatic-cross-origin-and-empty';
  await context.clearCookies();
  await page.goto(`${otherOrigin}/empty.html`);
  const navigated = await permissionProbe();
  assert.equal(navigated.granted, true, 'Automatic inspection must work on a new HTTP(S) origin without a toolbar action');
  await waitForBadge(fixtureTabId, 0);
  pass('cross-origin navigation automatically clears prior evidence without another toolbar action');
  popup = await openAction();
  const empty = await exportFrom(popup);
  assert.equal(empty.status, 'complete');
  assert.equal(empty.findings.length, 0);
  assert(empty.providers.every(provider => provider.detected === false));
  await popup.getByRole('heading', { name: 'No supported experiment evidence found', exact: true }).waitFor();
  assertPrivateFieldsExcluded(empty, otherOrigin);
  pass('empty fixture reports limited coverage without inventing experiments');
  await waitForBadge(fixtureTabId, 0);
  pass('cross-origin navigation clears the previous badge and an empty scan leaves it blank');
  await popup.close();

  stage = 'malformed-fixture';
  await context.clearCookies();
  await page.goto(`${origin}/malformed.html`);
  popup = await openAction();
  const malformed = await exportFrom(popup);
  assert.equal(malformed.status, 'partial');
  assert(malformed.providers.some(provider => provider.provider === 'optimizely' && ['partial', 'error'].includes(provider.availability)));
  assert(malformed.findings.some(item => item.provider === 'vwo' && item.campaignId === '114' && item.variantId === '2'));
  assert.equal(await popup.locator('img[onerror]').count(), 0, 'Untrusted campaign text rendered as executable markup');
  assert.equal(await page.evaluate(() => window.__fixture.unexpectedExecution), false);
  assertPrivateFieldsExcluded(malformed, origin);
  pass('malformed vendor isolation, safe rendering, and sanitized export');
  await popup.close();

  stage = 'legalzoom-stored-cookie-fixture';
  await context.clearCookies();
  await page.goto(`${legalzoomOrigin}${legalzoomPath}?private=SYNTHETIC_QUERY_SECRET_NEVER_EXPORT#SYNTHETIC_FRAGMENT_SECRET_NEVER_EXPORT`);
  await page.waitForFunction(() => window.__fixture?.ready === true);
  assert.equal(legalzoomFixtureLoads, 1, 'Domain-scoped fixture must be served exactly once from memory');
  assert.equal((await permissionProbe()).granted, true, 'HTTPS host access must support the domain-scoped fixture');
  const cookiesBefore = (await context.cookies(legalzoomOrigin)).sort((a, b) => a.name.localeCompare(b.name));
  const actionsBeforeLegalzoom = actionInvocations;
  await waitForBadge(fixtureTabId, 4);
  assert.equal(actionInvocations, actionsBeforeLegalzoom, 'LegalZoom badge must update before its popup is opened');
  assert.equal((await savedReports()).length, 0, 'Automatic domain-specific inspection must not save a report');
  pass('four stored LegalZoom records produce an automatic badge before opening the popup');
  popup = await openAction();
  const legalzoom = await exportFrom(popup);
  assert.equal(legalzoom.status, 'complete');
  assertPrivateFieldsExcluded(legalzoom, legalzoomOrigin);
  const expectedLabels = {
    'exp-checkout-layout': 'Control',
    'exp-offer-copy': 'Variation 1',
    'exp-service-card': 'Variation 1',
    'experiment-flow-order': 'Variation 1',
  };
  assert.equal(legalzoom.findings.length, 4);
  assert.deepEqual(Object.fromEntries(legalzoom.findings.map(item => [item.campaignId, item.variantName])), expectedLabels);
  for (const finding of legalzoom.findings) {
    assert.equal(finding.provider, 'legalzoom');
    assert.equal(finding.kind, 'unknown');
    assert.equal(finding.status, 'stored');
    assert.equal(finding.variantId, null, 'A variation label must not become an invented numeric ID');
    for (const field of ['activity', 'exclusion', 'holdback', 'application', 'exposure']) assert.equal(finding[field], 'unknown');
    assert(finding.evidence.every(item => item.source === 'cookie' && item.fields.scope === 'stored'));
    const card = popup.locator(`[data-testid="finding-card"][data-provider="legalzoom"][data-campaign-id="${finding.campaignId}"]`);
    assert((await card.textContent()).includes(finding.variantName), 'A stored label with no variation ID must remain visible');
  }
  assert.equal(legalzoom.providers.filter(item => item.detected).length, 1);
  assert.equal(legalzoom.providers.find(item => item.provider === 'legalzoom')?.count, 4);
  assert.equal((await popup.getByTestId('participating-count').textContent()).trim(), '0');
  assert.equal((await popup.getByTestId('stored-record-count').textContent()).trim(), '4');
  assert.equal((await popup.getByTestId('source-count').textContent()).trim(), '1');
  await waitForBadge(fixtureTabId, 4);
  pass('LegalZoom cookie-format fixture shows four stored labels without current participation');
  pass('four stored LegalZoom records produce badge 4 despite zero active participation');

  stage = 'legalzoom-save-export-and-cookie-integrity';
  assert.equal((await savedReports()).length, 0, 'A domain-specific scan must not be saved automatically');
  await popup.getByTestId('save-report').click();
  await popup.getByTestId('saved-tab').click();
  await popup.getByTestId('saved-report-card').waitFor();
  records = await savedReports();
  assert.equal(records.length, 1);
  assertPrivateFieldsExcluded(records[0].report, legalzoomOrigin);
  assert.deepEqual(records[0].report.findings, legalzoom.findings);
  await popup.getByTestId('view-saved-report').click();
  assert.deepEqual(await exportFrom(popup), records[0].report);
  await popup.getByTestId('saved-tab').click();
  await popup.getByTestId('delete-saved-report').click();
  await popup.getByTestId('saved-report-card').waitFor({ state: 'detached' });
  assert.deepEqual((await context.cookies(legalzoomOrigin)).sort((a, b) => a.name.localeCompare(b.name)), cookiesBefore,
    'Inspection and local reports must not change the inspected page cookies');
  assert.equal(await page.evaluate(() => localStorage.getItem('synthetic-unrelated-value')), 'SYNTHETIC_LEGALZOOM_STORAGE_SECRET_NEVER_EXPORT');
  pass('LegalZoom stored evidence survives save/export/delete without altering page storage');

  stage = 'badge-refresh-and-saved-report-isolation';
  await popup.getByRole('button', { name: 'Current scan', exact: true }).click();
  await popup.getByTestId('save-report').click();
  await popup.getByText('Snapshot saved on this device.', { exact: true }).waitFor();
  assert.equal((await savedReports())[0].report.findings.length, 4);
  // Deliberately change only this synthetic page. A not-ready runtime keeps the
  // scan in its bounded retry window so clearing at scan start is observable.
  await page.evaluate(() => {
    document.cookie = 'test_segment_exp-offer-copy=; Max-Age=0; Path=/; SameSite=Lax';
    window.optimizely = {};
  });
  await popup.getByRole('button', { name: 'Refresh page inspection', exact: true }).click();
  await waitForBadge(fixtureTabId, 0);
  await waitForBadge(fixtureTabId, 3);
  await popup.waitForFunction(() => document.querySelector('[data-testid="stored-record-count"]')?.textContent === '3');
  pass('refresh clears the old count before publishing the new scan result');
  await popup.getByTestId('saved-tab').click();
  await popup.getByTestId('view-saved-report').click();
  assert.equal((await popup.getByTestId('stored-record-count').textContent()).trim(), '4');
  await waitForBadge(fixtureTabId, 3);
  await popup.getByTestId('delete-saved-report').click();
  await popup.getByRole('heading', { name: 'No saved snapshots yet', exact: true }).waitFor();
  pass('viewing a saved four-record snapshot does not replace the current three-record badge');
  await popup.close();

  stage = 'badge-spa-navigation';
  await waitForBadge(fixtureTabId, 3);
  const actionsBeforeRoute = actionInvocations;
  await page.evaluate(() => {
    delete window.optimizely;
    document.cookie = 'test_segment_exp-service-card=; Max-Age=0; Path=/; SameSite=Lax';
    history.pushState({}, '', '?route=after-scan');
  });
  await waitForBadge(fixtureTabId, 2);
  assert.equal(actionInvocations, actionsBeforeRoute, 'Route inspection must not depend on opening the extension');
  pass('SPA route changes automatically replace stale counts with current evidence');

  stage = 'badge-unavailable-page';
  await page.goto('chrome://version/');
  await waitForBadge(fixtureTabId, 0);
  assert.equal((await permissionProbe()).granted, false, 'HTTP(S) access must not permit restricted browser pages');
  pass('navigation to a restricted browser page clears the automatic badge and cannot inject');
  popup = await openAction({ unavailable: true });
  await waitForBadge(fixtureTabId, 0);
  pass('an unavailable browser-page scan keeps the toolbar badge blank');
  await popup.close();

  assert.equal(unexpectedRequests.size, 0, `Unexpected network origins: ${[...unexpectedRequests].join(', ')}`);
  assert.equal((await savedReports()).length, 0, 'Later scans must not recreate deleted reports');
  pass('no external page requests or implicit report retention');
  console.log(`Browser smoke passed ${passed.length} checks. All pages were synthetic fixtures; live vendor validation remains separate.`);
}

try {
  await main();
} catch (error) {
  console.error(`Browser smoke FAILED at ${stage}; ${passed.length} checks completed.`);
  const message = String(error?.message || error);
  const relevant = message.split('\n').filter(line => /FATAL|socket\(\)|Operation not permitted|Executable doesn't exist|browserType\.|Cannot find|Protocol error|AssertionError/.test(line));
  console.error(relevant.slice(0, 5).join('\n') || message.slice(0, 1600));
  if (process.env.BROWSER_SMOKE_VERBOSE === '1') console.error(error);
  console.error('This is not a successful skip. Run in a normal local environment with full Playwright Chromium. No production permissions were changed.');
  process.exitCode = 1;
} finally {
  if (context) await context.close().catch(() => {});
  if (server) await new Promise(resolve => server.close(resolve));
  if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
}
