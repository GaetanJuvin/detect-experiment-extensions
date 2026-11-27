# Validation record

## Version 0.2.3 alpha

Checked November 27, 2026. The user reported that a badge appearing only after opening the popup defeats its purpose. This update moves automatic detection into the background worker so supported evidence produces a badge before the first toolbar click.

| Check | Result | Scope |
| --- | --- | --- |
| Type checking | Passed | Source and tests |
| Automated tests | **78 passed, 0 failed, 0 skipped** | 10 automatic scheduler, 12 badge worker, 18 collector, 15 validator, 15 coordinator, 6 storage, and 2 popup tests |
| Packaged build | Passed | Source rebuilt into committed `dist/`; exact HTTP(S) permission boundary checked |
| Updated browser smoke suite | **22 passed** | Real Chrome 159.0.8154.6, including before-click and delayed-runtime regressions |

Both CI jobs passed in [workflow run 45995840626](https://github.com/GaetanJuvin/detect-experiment-extensions/actions/runs/45995840626) for implementation commit [`c8c3c51`](https://github.com/GaetanJuvin/detect-experiment-extensions/commit/c8c3c511239b846f009c99e7f5347b55977818ad). The source job confirmed all 78 tests and that committed `dist/` matches a fresh build. The browser log explicitly confirms the badge appeared before any toolbar action, including on the delayed-runtime and LegalZoom-shaped fixtures.

The manifest now includes exactly `http://*/*` and `https://*/*` host access alongside `activeTab`, `scripting`, and `storage`. This is the intended capability change needed for the requested automatic badge. It adds no cookies, history, tabs, webRequest, webNavigation, or debugger API permissions. Chrome's site-access restrictions still apply.

The browser suite verifies a red mixed-provider count before any toolbar action or popup, detection of a runtime initialized 1.5 seconds after page load, automatic LegalZoom cookie detection, cross-origin and SPA navigation, restricted browser pages, tab isolation, and the existing save/export/delete flow. Automatic reports are discarded after badge updates, and storage is checked for the absence of implicit report or page-context retention.

Automatic checks use a finite delayed retry burst rather than continuous event tracking. Consent or runtime initialization after that window requires a later tab activation, navigation, or manual refresh. This release does not broaden adapter compatibility or establish live-vendor behavior from synthetic fixtures.

## Version 0.2.2 alpha

Checked November 26, 2026. This update adds the requested visible red toolbar badge for the latest scan's evidence count.

| Check | Result | Scope |
| --- | --- | --- |
| Type checking | Passed | Source and tests |
| Automated tests | **63 passed, 0 failed, 0 skipped** | 10 badge worker, 18 collector, 15 validator, 12 coordinator, 6 storage, and 2 popup integration tests |
| Packaged build | Passed | Source rebuilt into committed `dist/`; permissions unchanged |
| Updated browser smoke suite | **19 passed** | Real Chrome 159.0.8154.6, including eight new badge regressions |

Both CI jobs passed in [workflow run 45916460236](https://github.com/GaetanJuvin/detect-experiment-extensions/actions/runs/45916460236) for implementation commit [`152fbe6`](https://github.com/GaetanJuvin/detect-experiment-extensions/commit/152fbe64624f3a00cf0a7780aaf4355b2c7a8ab0). The source job also confirmed that committed `dist/` matches a fresh build.

The worker tests cover the red background and white text, the `99+` cap, independent tabs, strict popup-only message validation, cancellation, stale scan tokens, navigation during pending Chrome writes, newer scans overtaking older writes, idle worker restart, startup cleanup races, and recovery after rejected Chrome API writes. Coordinator tests verify that completed scans retain their badges after popup closure, rejected document snapshots clear their own token, and aborted scans clear tokens that arrive late.

The packaged browser suite checks the actual `chrome.action` badge state through the extension worker while opening the native action popup. It checks mixed-provider counts, the four stored LegalZoom records despite zero participating experiments, persistence after popup closure, separate tabs, clearing on navigation and refresh, saved-report isolation, SPA route changes, and unavailable pages. These are synthetic fixture checks, not a scan of the user's browser session.

The manifest still requests only `activeTab`, `scripting`, and `storage`. Badge counts and scan tokens are not added to saved reports or persisted separately. Scanning remains user-invoked.

## Version 0.2.1 alpha

Checked November 26, 2026. This update addresses the reported LegalZoom coverage gap: four visible `test_segment_…` cookies were not recognized by the original three vendor adapters.

| Check | Result | Scope |
| --- | --- | --- |
| Type checking | Passed | Source and tests |
| Automated tests | **50 passed, 0 failed, 0 skipped** | 18 collector, 15 validator, 9 coordinator, 6 storage, and 2 popup integration tests |
| Packaged build | Passed | Source rebuilt into committed `dist/`; permissions unchanged |
| Updated browser smoke suite | **11 passed** | Real Chrome 159.0.8154.6, including two LegalZoom-format regressions |

Both CI jobs passed in [workflow run 45914594534](https://github.com/GaetanJuvin/detect-experiment-extensions/actions/runs/45914594534) for implementation commit [`dae14c4`](https://github.com/GaetanJuvin/detect-experiment-extensions/commit/dae14c46f299afe4ff562d5595df78e319a1d3ce). The source job also confirmed that committed `dist/` matches a fresh build.

The regression uses synthetic campaign names at a LegalZoom-shaped origin. It verifies **four stored records, zero participating experiments, and one source**, with decoded `Control` and `Variation 1` labels and no invented numeric IDs. It covers domain boundaries and lookalikes, unknown and malformed values, duplicate conflicts, private-data exclusion, fair payload budgets, and compatibility with previously saved three-provider reports. Saved reports retain their original extension version and coverage.

The Chrome regression serves the LegalZoom-shaped page entirely from memory and blocks other non-local HTTP(S) requests. It also checks that scanning and saved-report operations leave the fixture's cookies and local storage unchanged. These fixtures do not constitute a live scan of the user's browser session.

LegalZoom's public [ExperimentsTracker script](https://legalzoomcdn.net/growth/_astro/ExperimentsTracker.astro_astro_type_script_index_0_lang._FeLEzTS.js) references experiment names through the `test_segment_` integration key. This corroborates the naming convention without identifying the underlying vendor or establishing current participation. The extension does not invoke the script's analytics functions.

The release remains an alpha. A live rescan on the user's page and the broader visual, vendor-compatibility, and performance checks below remain separate from these synthetic results.

## Version 0.2.0 alpha: historical validation

Checked November 26, 2026.

This is an implemented prototype with passing automated synthetic checks and a successful packaged Chrome run in GitHub Actions. Manual visual review, controlled live-provider validation, and live performance measurements remain release gates in `SPEC.md`.

## Completed in the implementation workspace

| Check | Result | Scope |
| --- | --- | --- |
| `npm run typecheck` | Passed | TypeScript source and tests |
| `npm test` | **37 passed, 0 failed, 0 skipped** | Deterministic adapter, validation, scan, storage, and popup tests |
| `npm run build` | Passed | Bundled local MV3 extension in `dist/`; exact three-permission manifest checked |
| Browser smoke permission preflight | Passed | Packaged manifest has `activeTab`, `scripting`, and `storage`, without permanent or optional host grants or content scripts |
| Packaged Chromium smoke run | **Blocked before browser startup completed** | OS denied the browser's local IPC socket; no browser interaction assertion ran |

The workspace used Node.js 24.22.3 and the dependency versions pinned in `package-lock.json`.

### Automated test coverage

| Test file | Tests | What is verified |
| --- | ---: | --- |
| `tests/collector.test.ts` | 12 | Optimizely holdback and history; AB Tasty current-page membership, variant zero, redirect, personalization, patch, and conflicting states; VWO aliases and malformed cookies; isolated provider errors; bounded output; serialized collector execution without module closures or callback registration |
| `tests/validate.test.ts` | 10 | Independent normalized output; strict fields, enums, bounds, identity, and status invariants; rejection of accessors and prototype pollution keys; redaction; historical/current distinctions |
| `tests/scan.test.ts` | 9 | Fixed top-level target; document and SPA route changes; restricted pages; cancellation; sanitized errors; evidence retained across repeated failed retries; partial provenance and truncation; later successful empty reads superseding earlier assignments |
| `tests/storage.test.ts` | 5 | Export field allowlist; origin-only persistence; unavailable-result rejection; save, deduplication, reopen, and delete; preservation of unsupported stored data |
| `tests/ui.test.ts` | 1 | React popup with the real collector and synthetic page state: multi-provider scan, no automatic save, explicit save, reopen, JSON export, deletion, secret sentinels absent, and zero fixture activation/tracking/callback calls |

The popup test uses jsdom and mocked Chrome APIs. It establishes component and data-flow behavior, not actual Chrome permission grants, layout, or browser download behavior. Vendor fixtures are explicitly synthetic and load no vendor libraries.

### Browser launch limitation

The packaged smoke command was attempted with a full Chrome for Testing binary. It stopped during `launchPersistentContext` with:

```text
FATAL:chrome/browser/process_singleton_posix.cc:297
socket() failed: Operation not permitted (1)
```

The script exited with status 1 after its manifest preflight. This is a blocked test, not a successful skip. No production permissions were broadened to make the test pass.

## GitHub Actions

`.github/workflows/ci.yml` configures two jobs: source/tests/build verification, followed by the packaged browser smoke test on a standard Ubuntu runner. The first job also rebuilds `dist/` and fails if the committed package differs from its source.

**Observed result: both jobs passed** in [workflow run 45907653020](https://github.com/GaetanJuvin/detect-experiment-extensions/actions/runs/45907653020), for implementation commit [`222e9f2`](https://github.com/GaetanJuvin/detect-experiment-extensions/commit/222e9f2fe6d378f0c58cd324962d994161af3bee).

The source job passed type checking, all 37 tests, the build, and the check that committed `dist/` matches the rebuilt package. Chrome for Testing **159.0.8154.6** passed all **9 browser smoke checks**:

- Exact production permission boundary.
- Injection denied before the real toolbar action.
- Native popup scan of multiple synthetic providers with independent statuses.
- JSON export excludes secret sentinels and private page context.
- Explicit save, saved JSON roundtrip, and deletion.
- Temporary access revoked after cross-origin navigation.
- Empty fixture reports limited coverage without invented findings.
- Malformed vendor isolation, safe rendering, and sanitized export.
- No external fixture requests or implicit report retention.

The initial CI attempt passed source verification but timed out attaching the native popup. Chrome exposes that popup as a CDP `other` target. The test driver now enables Playwright's `PW_CHROMIUM_ATTACH_TO_OTHER` option before launch; the subsequent run passed without changing application code or production permissions. The test continues to use the real `Extensions.triggerAction` command and confirms its temporary access grant.

The local browser-startup failure above remains a limitation of the implementation workspace. It did not occur on the GitHub runner. Check **Actions** for later commits; these results refer to the linked run, not an unobserved future run.

## Remaining release gates

1. Review the installed popup in desktop Chrome at normal and compact widths, including keyboard navigation, evidence expansion, refresh, empty/error/partial states, and saved-report controls. Automated browser interaction passed, but a visual layout review has not been completed.
2. Validate each declared mode on a controlled live deployment: Optimizely Web assignments and holdback; AB Tasty accepted, pending, rejected, and current-page campaign behavior; VWO/Wingify supported persisted assignment and exclusion formats. Record runtime shapes, configuration, and repeated-read side effects. Synthetic fixture success does not establish live-vendor compatibility.
3. Measure actual scan latency and large-data responsiveness in Chrome. The three-second coordinator limit and payload bounds are implemented; the specification's median latency target has not been benchmarked on live sites.

## Alpha boundaries

The initial implementation uses one self-contained MAIN-world snapshot collector and a separate validator in the trusted extension context. The draft specification's split into runtime and isolated-world signal collectors is not implemented. Runtime state is reported by the inspected page and is not independently authenticated.

VWO cookie findings remain stored evidence with unknown campaign kind and current activity. Only supported simple numeric combination values are parsed. Server-side decisions, cross-origin frames, additional providers, price capture/comparison, continuous observation, and AI analysis are outside this alpha.

No Chrome Web Store publication or production-release claim is made by this repository.
