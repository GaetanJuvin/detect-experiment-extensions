# Continue Experiment Inspector

The user requested a multi-provider Chrome extension based on `SPEC.md`, with experiment detection first and price comparison later. Version 0.2.1 added LegalZoom site-cookie evidence; version 0.2.2 added a red toolbar count. The user then clarified that a badge appearing only after a click defeats its purpose. Version 0.2.3 therefore checks pages automatically and adds the HTTP(S) site access necessary for the badge to appear before opening the popup.

## First steps

Read `README.md`, `SPEC.md`, and `VALIDATION.md`. Install locked dependencies with `npm ci`, then run type checking, the automated tests, and the build. Do not assume that a passed synthetic fixture establishes compatibility with live vendor deployments.

## Next validation work

1. Keep `npm run test:browser` passing when modifying the implementation. See `VALIDATION.md` for observed results and the corresponding GitHub Actions run. Local execution requires an environment that permits Chromium's local IPC sockets.
2. Load the prebuilt `dist/` folder in desktop Chrome and review the popup at normal and compact widths, keyboard navigation, evidence expansion, empty/partial states, refresh, save, export, and deletion.
3. Validate read-only behavior against controlled live Optimizely Web, AB Tasty, and VWO/Wingify deployments. Record vendor/runtime configurations and exact evidence semantics. Do not use production customer data as fixture content.
4. Add additional platform adapters only when the evidence contract and passive read path are verified. SDK presence or a flag value does not establish experiment participation.

## Required invariants

- The authorized automatic badge uses `activeTab`, `scripting`, and `storage`, plus exactly `http://*/*` and `https://*/*` host access. Do not add unrelated permissions. Respect Chrome's site-access restrictions and unavailable browser pages.
- Keep `collectPageSnapshot` self-contained after bundling; Chrome serializes it for execution in another JavaScript world.
- Preserve independent assignment, activity, holdback, exclusion, application, and exposure fields. Preserve unknowns and conflicting records.
- VWO cookie records remain stored evidence. AB Tasty results and historical execution records do not automatically establish current-page membership.
- LegalZoom `test_segment_exp-…` and `test_segment_experiment-…` records are scoped to `legalzoom.com` and its subdomains. Keep decoded `Control`/`Variation N` as a label, not an invented numeric variant ID. Preserve stored status and unknown current participation and vendor. Keep old three-source 0.2.0 saved reports readable with their original version and coverage.
- Observation must not assign, activate, evaluate a previously unused flag, grant consent, force a variation, or emit exposure/conversion events.
- Save and export only the explicit report schema. Keep page URLs and browser document identifiers transient.
- Keep synthetic fixtures separate from production behavior. Never substitute sample data for a failed scan.
- Keep source and prebuilt output in sync with `npm run build`.
- The toolbar badge counts evidence records, including stored/historical evidence, not confirmed active participation. Keep it scoped to the scan's original tab, reject late/superseded scan tokens, and clear stale counts on navigation before checking the new page. Saved-report views must not replace it. Popup badge messages contain only tab IDs, transient tokens, and counts.
- Automatic checks must reuse the trusted collector and validator, have bounded retries, cancel superseded work, and discard their reports after updating the badge. Do not persist browsing history or automatically save reports. Manual scans supersede an automatic burst, while subsequent navigation or tab activation can refresh detection.

## Current environment history

The separate Codex CLI handoff was attempted, but its in-process app server could not initialize because of a read-only filesystem error. The implementation was completed by the coding agents in the shared workspace. No successful separate Codex task was created. Continue development from the `GaetanJuvin/detect-experiment-extensions` repository.

Browser launch in that executor was blocked before the extension loaded because Unix-domain stream sockets were unavailable. The real packaged browser smoke test subsequently passed in GitHub Actions. `VALIDATION.md` records those results and the remaining visual, live-provider, and performance checks.
