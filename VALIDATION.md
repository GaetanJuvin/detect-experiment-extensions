# Validation record

Version **0.2.0 alpha**, checked November 26, 2026.

This is an implemented prototype with passing automated synthetic checks. The full release gates in `SPEC.md` also require a real Chrome run, visual review, and controlled live-provider validation. Those gates are not implied by the unit-test results below.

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

Check the repository's **Actions** tab for the result associated with a particular commit. The local results above do not claim a remote CI outcome.

## Remaining release gates

1. Complete the packaged browser smoke test in an environment that supports Chromium. It exercises a real extension action, access denied before invocation, temporary access granted after invocation, cross-origin revocation, mixed/empty/malformed pages, native JSON downloads, explicit storage, deletion, and absence of external fixture requests.
2. Review the installed popup in desktop Chrome at normal and compact widths, including keyboard navigation, evidence expansion, refresh, empty/error/partial states, and saved-report controls. Visual layout has not been verified by a real-browser screenshot in this workspace.
3. Validate each declared mode on a controlled live deployment: Optimizely Web assignments and holdback; AB Tasty accepted, pending, rejected, and current-page campaign behavior; VWO/Wingify supported persisted assignment and exclusion formats. Record runtime shapes, configuration, and repeated-read side effects. Synthetic fixture success does not establish live-vendor compatibility.
4. Measure actual scan latency and large-data responsiveness in Chrome. The three-second coordinator limit and payload bounds are implemented; the specification's median latency target has not been benchmarked on live sites.

## Alpha boundaries

The initial implementation uses one self-contained MAIN-world snapshot collector and a separate validator in the trusted extension context. The draft specification's split into runtime and isolated-world signal collectors is not implemented. Runtime state is reported by the inspected page and is not independently authenticated.

VWO cookie findings remain stored evidence with unknown campaign kind and current activity. Only supported simple numeric combination values are parsed. Server-side decisions, cross-origin frames, additional providers, price capture/comparison, continuous observation, and AI analysis are outside this alpha.

No Chrome Web Store publication or production-release claim is made by this repository.
