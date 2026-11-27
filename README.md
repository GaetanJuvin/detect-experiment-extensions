# Experiment Inspector

Version 0.2.3 alpha. A Chrome extension that automatically checks web pages for existing experiment assignment evidence and shows a red toolbar badge before you open the popup.

The package contains a prebuilt extension in `dist/`, TypeScript and React source, the specification, synthetic test pages, and reproducible build and test scripts.

## Load the extension

1. [Download the repository ZIP](https://github.com/GaetanJuvin/detect-experiment-extensions/archive/refs/heads/main.zip) and extract it into a folder you will keep on your computer, or clone this repository.
2. In desktop Chrome, open `chrome://extensions`.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the `dist` folder inside the extracted or cloned repository. For a GitHub ZIP, this is usually `detect-experiment-extensions-main/dist`. Select the folder containing `manifest.json`.
5. Pin **Experiment Inspector** from the Extensions puzzle menu. Allow site access on the websites you want inspected; choose **On all sites** for automatic detection across normal web pages.
6. Open or reload a normal website. When supported evidence is found, a red count appears on the icon automatically. Click the icon to inspect the details.

Automatic checks run as pages load and routes change. Opening the popup takes a fresh detailed snapshot of that tab. **Refresh** takes another snapshot. **Save snapshot** retains a report on this computer; **Saved** reopens or deletes it. **Export JSON** downloads normalized evidence for the selected report.

You do not need Node.js or npm to load the prebuilt extension. Chrome 120 or later is required. The alpha is not published in the Chrome Web Store.

### Update an existing installation

Download the latest repository ZIP, replace the contents of the **same `dist` folder you originally loaded**, and click **Reload** on Experiment Inspector in `chrome://extensions`. Version 0.2.3 adds HTTP(S) site access for automatic checks; accept Chrome's permission prompt if shown and check **Details → Site access → On all sites** for automatic detection everywhere. Refresh the website after updating. The popup's version label is **ALPHA 0.2.3**. Keeping the same extension folder preserves its local saved reports.

### Red toolbar badge

Pin Experiment Inspector from Chrome's Extensions menu to keep its icon visible. A background scan checks pages automatically, and the toolbar icon shows the number of records in **white on a red badge** when evidence is found. You do not need to click the extension first. Stored and historical records count too: the LegalZoom four-cookie example produces **4** even though current participation is unverified. The tooltip describes it as evidence from the latest scan; it is not a count of confirmed active experiments. Counts above 99 display as `99+`.

The badge belongs to the scanned tab and stays after the popup closes. Navigation and reloads clear the previous page's count, then automatically inspect the new page. SPA route changes also trigger a new check. Empty or inaccessible pages leave the badge blank. Opening a saved report does not replace the current tab's badge.

Each page-load or activation check has a finite set of delayed rechecks for libraries that initialize later. There is no endless polling. If consent or another interaction initializes a platform after that window, switch away and back to the tab, or use **Refresh** in the popup. Manual inspection cancels the current automatic retry burst. Automatic reports are discarded after updating the badge; only **Save snapshot** retains a report.

## Supported sources

| Provider | Existing evidence read | Interpretation |
| --- | --- | --- |
| Optimizely Web | Experiment states, relevant campaign holdback where available, historical variation map | Current assignment and explicit holdback remain separate from rendering or exposure. Historical mappings stay historical. |
| AB Tasty | Current-page campaign map, campaign results, already-recorded execution events | Preserve accepted, pending, rejected, redirected, and conflicting states. Personalizations and patches do not automatically count as experiments. |
| VWO / Wingify | Recognized legacy and current assignment, exclusion, and pending-choice cookies | Stored evidence with unknown current activity. Conflicting aliases remain conflicting. Campaign kind stays unknown. |
| LegalZoom site cookies | On `legalzoom.com` and its subdomains, recognized `test_segment_exp-…` and `test_segment_experiment-…` cookie names with `Control` or `Variation N` labels | Stored assignment evidence. Decode the known label, preserve the campaign slug, and keep current participation, campaign kind, and underlying vendor unknown. |

The extension can display several providers and several findings on one page. Its participating-experiment count includes only current experiment records with supported participation evidence. A vendor signature alone appears in coverage, not as a fabricated assignment.

The **Sources** count includes vendor adapters and supported site-specific cookie formats. A `test_segment_` name does not identify Segment, Optimizely, or another vendor. LegalZoom cookie evidence appears under **Stored records**; those cookies alone do not establish that the user is currently participating in four active experiments.

These adapters have been checked against controlled synthetic fixtures. Compatibility with actual vendor deployments still requires controlled live validation. See `VALIDATION.md` for the exact checks completed and remaining.

## Scope and limits

- Each scan inspects one tab's top-level page. Automatic checks respond to page loads, route changes, and tab activation. Cross-origin frames and browser history are not inspected.
- Decisions made entirely on a server may leave no readable browser evidence. An empty result does not establish that a site has no experiments.
- Snapshot evidence cannot prove that a change rendered, remained visible, affected a price, or was seen by a person.
- Scans do not force variants, create assignments, evaluate unused flags, grant consent, register ongoing vendor callbacks, or emit tracking events.
- Names are shown only when the provider supplies them. Unknown states stay unknown.
- Cookie support is intentionally narrow. This alpha accepts simple numeric VWO combination values and the recognized LegalZoom variant labels above. Compound, malformed, and unknown formats are reported as unsupported without returning their raw values.
- The maximum is 100 findings and a 128 KiB normalized report, with a fair bounded budget for each adapter. Truncation is reported.
- Scans have a three-second wait limit. The extension cannot interrupt arbitrary synchronous code inside a page's vendor getter.
- Save up to 20 local reports. Delete an older report before saving another. No report is removed automatically to make space.
- Price capture and comparison, further vendor adapters, and continuous event observation are later phases in `SPEC.md`.

## Privacy and permissions

The manifest requests `activeTab`, `scripting`, and `storage`, plus `http://*/*` and `https://*/*` host access. Site access enables the requested badge before any toolbar click. Chrome's extension settings can restrict it to selected sites. Restricted browser pages and the Chrome Web Store remain inaccessible. No `cookies`, `history`, `tabs`, `webRequest`, or `debugger` permission is requested.

Automatic scans run locally and retain no reports, cookies, page URLs, or browsing history. The extension has no analytics, server, remote detector code, or model calls.

The collector reads only known fields and keeps raw cookie strings transient. A separate validator reconstructs the permitted report. Saved reports and JSON exports include the website origin and normalized experiment evidence. They omit full page URLs, query strings, fragments, browser tab/document IDs, raw cookie values, visitor IDs, authentication values, and arbitrary SDK objects. Report data is limited to trusted extension contexts.

Website state is untrusted. “Reported” means reported by the inspected page; this extension is not an independent audit of a hostile site's internal experiments. Deleting a saved report removes the extension's retained copy. Exported JSON files are ordinary downloaded files under your control.

## Develop

Use Node.js 24.15 or later in the Node 24 release line. CI uses Node 24. The locked test dependencies also support Node 22.22.2 or later in the Node 22 release line and Node 26 or later.

```bash
git clone https://github.com/GaetanJuvin/detect-experiment-extensions.git
cd detect-experiment-extensions
npm ci
npm run typecheck
npm test
npm run build
```

After rebuilding, click **Reload** for the extension in `chrome://extensions`, then reopen its popup.

GitHub Actions runs type checking, automated tests, a reproducible-build check against the committed `dist/`, and the packaged browser smoke test. The latest run's result is available on the repository's **Actions** tab. The prebuilt extension includes the licenses of its bundled React dependencies in `dist/THIRD_PARTY_NOTICES.txt`.

`src/collector.ts` is a self-contained function injected into the page's MAIN execution world. `src/validate.ts` validates its returned data in the extension. `src/scan.ts` fixes the target tab, checks page identity, and manages the deadline. The background automatic coordinator schedules bounded checks from browser tab events and uses the same validated scan path. `src/badge-worker.ts` serializes tab-specific badge writes and rejects stale scan tokens. `src/storage.ts` reconstructs saved/exported reports. `src/popup.tsx` presents findings and local report controls.

## Controlled browser check

```bash
npx playwright install chromium
npm run build
npm run test:browser
```

The browser check uses synthetic pages with the production HTTP(S) permissions. It verifies automatic badges before any toolbar action, late runtime initialization, navigation, and tab isolation, then opens the real native popup to exercise detailed reports. It requires a Chromium version supporting the CDP `Extensions.triggerAction` command. The script exits with an error if the browser cannot launch or an assertion fails; it does not silently report a skipped run as a pass.

To inspect fixtures manually, serve the project directory locally, visit `tests/fixtures/mixed.html`, and click the installed extension. Fixture pages are prominently labeled synthetic and never load real vendor libraries.

## Continue with Codex

Open this project directory in Codex and start with `CODEX_HANDOFF.md`. The complete revised product specification is `SPEC.md`.
