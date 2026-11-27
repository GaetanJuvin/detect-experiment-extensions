# Experiment Detection Chrome Extension Specification

**Implementation specification · 0.2.3 alpha · November 27, 2026**

Build a Chrome extension that detects website experimentation across multiple providers and reports the assignments visible to the current browser session. The first release targets Optimizely Web, AB Tasty, and VWO/Wingify, with a distinct evidence capability for each adapter. Every finding includes its source and uncertainty. A later release will associate observed prices with assignments and compare equivalent offers.

The inspector has a provider-neutral core. It checks pages automatically for the toolbar badge and takes a fresh detailed snapshot when the popup opens. Platform recognition, assignment extraction, and evidence of application are separate capabilities. The implementation choices and acceptance criteria below define the build.

## Implementation addendum: 0.2.3 alpha

The user clarified that a badge appearing only after clicking the extension defeats its purpose. Automatic detection therefore runs before the popup opens, using HTTP(S) host access. This supersedes the click-only collection boundary of earlier versions.

The background worker checks a tab after page completion, SPA route changes, and tab activation, with a finite set of delayed rechecks for late runtime initialization. Existing tabs are checked after installation or browser startup. Each check uses the same fixed-tab, fixed-document collector and validator as the popup. Navigation immediately invalidates old work. Delayed rechecks preserve the visible badge while collecting, and a valid newer result replaces it.

Manual inspection cancels the current automatic burst. A later tab activation or navigation can start a fresh burst, including after consent initializes a previously unavailable library. There is no endless polling or vendor callback registration. Automatic reports are discarded after updating the badge; reports are persisted only through the explicit save action. This release adds no cookies, history, tabs, webRequest, or debugger API permissions.

## Historical addendum: 0.2.2 alpha

The toolbar icon displays a white evidence-record count on a red badge after a completed scan. The count includes stored and historical records; it does not imply confirmed active participation. Zero findings leave the badge blank, and counts above 99 display as `99+`. The tooltip identifies the count as evidence from the latest scan.

Badge state belongs to the inspected tab and persists after the popup closes. Starting a scan clears the previous count. Navigation, reloads, SPA route changes, cancelled scans, and unavailable scans clear stale results. Viewing a saved report does not change the current tab's badge. Token-bound worker messages and serialized per-tab writes prevent delayed or superseded scans from restoring an old count.

Scanning remains user-invoked. Badge messages carry only a transient tab ID, scan token, and bounded count. They add no permissions, background collection, or automatic report persistence. Reports from versions 0.2.0 and 0.2.1 remain readable with their original version and coverage.

## Historical addendum: 0.2.1 alpha

A user-reported LegalZoom page showed `test_segment_exp-…` and `test_segment_experiment-…` cookies with `Control` and URL-encoded `Variation 1` labels, while the initial vendor-only inspector returned no findings. Version 0.2.1 adds a site-specific cookie adapter scoped to `legalzoom.com` and its subdomains.

The adapter preserves the bounded campaign slug and a decoded allowlisted variant label. It reports **stored evidence**, leaves current participation and campaign kind unknown, and does not infer an underlying vendor or a numeric variation ID. Unknown cookie values are omitted with partial coverage. Duplicate campaign cookies with different recognized labels remain conflicting. The interface calls the combined vendor/site-adapter count **Sources**.

The report remains schema version 1. Legacy three-provider reports retain their original version, findings, and coverage when opened after the update. New snapshots include the site-cookie adapter's coverage. No permissions or observation side effects are added. The original provider contracts and release gates below remain applicable.

# Product outcome

The primary user question is: “Am I assigned to an experiment on this page, and which variant did I get?” A useful result includes the experiment and variant identifiers, names when available, the time of observation, and whether the available evidence indicates active assignment, holdback, or only a stored association.

The longer-term question is: “Have equivalent offers been observed at different prices, and which experiment assignments accompanied those observations?” The product must distinguish a price difference from a demonstrated cause.

The extension reports client-visible evidence. It cannot establish that an inaccessible server-side experiment does not exist, independently authenticate a website’s runtime state, or prove that a person actually saw a particular treatment.

# Release scope

| Capability | Initial release | Later release |
| --- | --- | --- |
| Inspect a page | Automatic bounded top-level checks for the badge; open the popup for a detailed snapshot | Continuous event observation if separately designed |
| Provider adapters | Optimizely Web runtime state, AB Tasty runtime state, and VWO/Wingify stored assignment evidence | Adobe Target, Dynamic Yield, Kameleoon, SDK platforms, and explicit site-specific adapters |
| Findings | Platform, campaign kind, assignment, activity, exclusion or holdback, historical evidence, and coverage limitations | Changes across visits and directly observed application events |
| Evidence sources | Public runtime snapshots, existing vendor event records, and bounded recognized cookie or storage signals | Additional sources when they justify added permissions |
| Reports | Inspect, refresh, explicitly save locally, and export normalized JSON | Compare selected observations |
| Prices | Data model leaves room for a separate price observation | Capture and compare equivalent offers |
| AI | No dependency in the initial release | Optional analysis of sanitized unknown signatures |

Compatibility is declared per provider, product, runtime version or shape, and evidence capability. Optimizely Personalization and Performance Edge, server-side SDKs, arbitrary custom implementations, cross-origin frames, and incognito operation remain outside the initial compatibility claim. Each additional product requires a separately tested adapter. Recognizing a vendor must never imply support for every product it offers.

The initial extension will not change assignments, override variants, clear cookies, trigger purchases, or attempt to move the user into another test group. It will not require an account or a backend service.

# User experience

1. Loading or navigating a website triggers automatic inspection for that tab and document. A red count appears when supported evidence is found, before the user opens the extension. Opening the popup starts a fresh detailed inspection.

2. The popup shows a brief inspection state, then the observation time and a summary of current findings.

3. Each finding has a row with its provider, campaign or experiment name or ID, variant name or ID, participation status, and evidence source. Show platform-only detections separately from assignments. Keep current and historical evidence distinct, and label feature flags, personalizations, and unclassified campaigns separately from confirmed experiment records.

4. Expanding a row shows the specific normalized fields supporting the result and any limitations. It never opens a raw cookie dump.

5. Refresh creates a new observation. Reopening the popup also starts a new scan. The result is always labeled as a snapshot.

6. Save report stores the normalized observation locally. Export JSON downloads the selected normalized report. Delete saved reports removes the retained copies.

Example wording with fictional identifiers: “Optimizely reports an active assignment to experiment 12345, variant 67890. Holdback: no. Observed at 12:54 PM.” When names are absent, display “Name unavailable” beside the ID.

If a provider returns no current assignments, state that result only for that provider and the inspected sources. The aggregate empty state is “No supported experiment evidence found in this scan.” Show which adapters ran, which sources were unavailable, and any readiness uncertainty. A scan failure must have its own error state rather than appearing as an empty successful scan.

Do not label a variant cheaper, better, original, or control from a generic numeric position. A control label requires explicit provider metadata or a documented, version-tested provider rule; the original value differs between providers.

# Evidence and status rules

Keep platform presence, assignment, current activity, eligibility or exclusion, holdback, reported application, and reported exposure as independent fields. A holdback can coexist with an assigned variant, so preserve both. Keep traffic exclusion, holdback, and assignment to a control variation distinct. Each adapter maps its documented semantics into this contract; missing Optimizely-specific fields on another provider must not be treated as false.

| Displayed status | Required evidence | Interpretation |
| --- | --- | --- |
| Active participation reported | A current provider record explicitly establishes participation under that adapter’s documented rules, with no contradictory exclusion evidence | The provider reports current participation; rendering and exposure remain separate |
| Assignment reported | A recognized runtime record links this session to a campaign or experiment and variant | Preserve the assignment even when activity, exclusion, or experiment kind is unknown |
| Exclusion or holdback reported | Explicit provider exclusion or holdback evidence with its source and scope | Preserve any assigned variant; a stored exclusion remains a historical record |
| Assignment with conflicting status | Recognized evidence conflicts within the same relevant context | Show the identifiers and conflicting fields without selecting a stronger conclusion |
| Stored or historical assignment | A recognized persisted record or historical runtime mapping | Association exists; current participation is unverified |
| Platform signal found | A recognized script, global, or storage signature without a usable assignment | Platform presence is suggested; assignment is unknown |
| Configuration only | Feature or campaign definitions without visitor-specific assignment evidence | Available rules are not evidence that this visitor entered a test |
| No supported evidence found | Collection completed without a supported experiment signal | Coverage is limited to the inspected sources |
| Inspection unavailable or partial | Injection failed, a source could not be read, data exceeded limits, or collection was incomplete | Explain missing coverage and retain valid partial findings |

A missing boolean stays unknown. It must never default to false. An adapter may establish participation through an explicit provider status whose documented meaning includes enrollment, while retaining unavailable holdback fields as unknown. Conflicting current fields produce an unresolved result. Current runtime findings take precedence for the current view, while conflicting historical evidence remains separately inspectable.

Every normalized conclusion must reference at least one evidence record. AI output cannot satisfy the evidence requirement for an assignment. Multiple simultaneous experiments and multiple providers remain separate records. A flag evaluation, personalization decision, or downloaded configuration is not an experiment unless the provider evidence establishes that classification.

“Active participation reported” describes a website runtime report. A vendor’s stored execution event may support “Application reported,” but does not establish that the change remains present or visible. Viewport visibility and analytics exposure are separate concepts. The inspector reads snapshots and existing event records; it does not reconstruct events missed before a scan.

# Provider detection

Each adapter declares independent capabilities for platform recognition, current assignment, stored assignment, exclusion or holdback, and reported application or exposure. Run every relevant adapter; do not stop after the first provider is found. Use passive existing-state reads only in this release.

## Optimizely Web

The Optimizely adapter uses feature-checked access to `window.optimizely.get("state")` and `getExperimentStates()`. The documented state includes IDs, nullable names and variation records, activity, and experiment holdback. Active experiment IDs can include held-back visitors, while `getVariationMap()` can include historical assignments. These distinctions govern this adapter’s normalization. [Optimizely State API](https://docs.optimizely.com/web-experimentation/api/Ajgv-state)

The collection sequence is:

1. Capture the target tab and document context and allocate a unique scan ID.

2. Check the shape of the exposed runtime. A global alone is insufficient to establish API readiness.

3. Read a bounded runtime snapshot. Copy only supported primitive fields into a plain result. Exclude audience attributes and visitor or bucketing identifiers.

4. If the runtime is missing or not ready, permit at most two short retries within the overall scan deadline. A still-empty response remains a time-bounded observation, with readiness uncertainty preserved.

5. Normalize current records and any explicitly supported historical mapping separately. If campaign information is used, match it to the same experiment and preserve its holdback independently.

6. Examine recognized cookie names and allowlisted local-storage entries for supporting signals. Parse assignment fields only for a format covered by the adapter’s fixtures; otherwise return a platform signal without inferring membership.

7. Validate the context again before accepting the result. Discard or mark observations collected across a document or route transition.

Optimizely warns that cookie and local-storage formats can change and recommends its JavaScript API. Storage parsing is therefore a secondary compatibility feature, with a versioned adapter and an explicit supported-format list. [Optimizely storage guidance](https://docs.optimizely.com/web-experimentation/docs/cookies-and-localstorage-in-snippets)

Detection must never invoke APIs that activate experiments, make a new decision, force a variation, record a conversion, or change visitor state. Reading the site’s existing state is the contract. Redirect evidence, if supported later, must preserve its previous-page provenance.

## AB Tasty

Use feature-checked `ABTasty.getTestsOnPage()` for matching live campaigns on the current page, and inspect the allowlisted fields of `ABTasty.results` for explicit accepted, pending, or rejected status. The latter includes campaigns elsewhere on the site, so listing a campaign there does not establish current participation. Preserve campaign type; personalization campaigns must not be counted as A/B experiments. [AB Tasty runtime inspection](https://docs.abtasty.com/help-center/troubleshooting/troubleshooting-checking-if-a-page-is-assigned-to-a-campaign)

Read an existing `ABTasty.eventState.executedCampaign` only when its status is `complete`. Retain campaign and variation IDs from its detail records as provider-reported execution evidence. Preserve unknown event time and route scope; do not equate the scan timestamp with the execution timestamp or assume a change survives an SPA transition. Do not dispatch targeting, consent, or tracking commands. [AB Tasty event state](https://docs.abtasty.com/client-side/tag/tag-javascript-events)

## VWO and Wingify

The initial capability is stored assignment evidence. Parse only fixture-tested campaign and variation fields from recognized `_vis_opt_exp_{ID}_combi` and `_wingify_exp_{ID}_combi` cookies accessible to page JavaScript. Preserve recognized exclusion and pending-redirect signals separately. A persisted assignment does not establish current-page activity, application, or exposure. These cookie families also serve rollout and personalization products, so keep campaign kind unknown unless additional evidence identifies it. [Assignment cookie reader](https://developers.wingify.com/v3/docs/fme-web-testing-pre-segmentation) · [Cookie semantics](https://help.wingify.com/hc/en-us/articles/58793798517785-Cookies-Stored-by-Wingify)

Treat VWO and Wingify as provider aliases and deduplicate matching evidence without concealing conflicting values. The documented `onVariationApplied` callback can replay earlier events, but callback lifetime, teardown, and consent delays require a separate observation design. Initial snapshots do not register that callback. [Variation Applied callback](https://developers.wingify.com/reference/variation-applied)

## Additional provider adapters

| Adapter group | Planned scope | Evidence requirement |
| --- | --- | --- |
| Adobe Target, Dynamic Yield, Kameleoon | Add browser product adapters after the initial three | Separate provider detection, assignment, and rendering or activation evidence; validate a passive read path for each product |
| Statsig, GrowthBook, LaunchDarkly, Split or Harness FME | Add supported browser SDK integrations | Distinguish flag evaluations from explicit experiment membership; document instance access and event timing |
| Custom systems and server or edge decisions | Add explicit site-specific adapters when the browser exposes a stable assignment format | Retain the source and scope; report inaccessible decisions as unknown |

These integrations require different evidence rules. Adobe Target distinguishes request success from rendering success; Dynamic Yield selection calls can report impressions; Kameleoon distinguishes experiment triggering from activation. A new adapter must read existing evidence without generating a decision or impression. [Adobe events](https://experienceleague.adobe.com/en/docs/target-dev/developer/client-side/functions-overview/atjs-custom-events) · [Dynamic Yield engagement](https://dy.dev/docs/engagement) · [Kameleoon events](https://docs.kameleoon.com/developer-docs/apis/activation-api-js/api-reference/activation-api-events)

SDK support also needs explicit experiment evidence. Statsig has distinct gate and experiment evaluation events; GrowthBook supplies experiment results through a tracking callback; LaunchDarkly can identify experiment allocation in evaluation reasons. SDK presence or a flag value alone is insufficient. Preserve inaccessible SDK instances and missing earlier events as coverage gaps. [Statsig SDK](https://docs.statsig.com/client/javascript-sdk) · [GrowthBook SDK](https://docs.growthbook.io/lib/js) · [LaunchDarkly evaluation reasons](https://launchdarkly.com/docs/sdk/concepts/evaluation-reasons)

# Extension architecture

Use TypeScript throughout, Chrome Manifest V3, and a small React popup. Keep collection, validation, interpretation, and presentation in separate modules so each platform adapter can be tested without the UI.

```mermaid
flowchart TD
  Events["Browser tab events"] --> Automatic["Bounded automatic checks"]
  Automatic --> Coordinator["Scan coordinator"]
  UI["Popup"] --> Coordinator["Scan coordinator"]
  Coordinator --> Runtime["Page runtime collector"]
  Runtime --> Validator["Validate and redact"]
  Validator --> Reducer["Interpret evidence"]
  Reducer --> UI
  Reducer --> Badge["Tab badge"]
  UI --> Reports["Explicitly saved local reports"]
```

The scan coordinator runs in the extension context and fixes the target tab at the start of the request. A bundled MAIN-world function reads exposed vendor globals and supported page signals, returning bounded plain-data objects through `chrome.scripting.executeScript()` results. A separate trusted validator reconstructs the permitted fields. Chrome supplies frame and document identifiers with injection results. [Chrome scripting API](https://developer.chrome.com/docs/extensions/reference/api/scripting)

Avoid a page-wide message bridge in the initial implementation. Page-originated data must never become an extension command, an arbitrary network destination, or executable code.

The deterministic reducer owns the evidence-to-status rules, while versioned adapters interpret provider-specific semantics. The adapter registry declares platform aliases, product, adapter version, supported runtime shapes, capabilities, allowed storage signatures, parsing limits, and normalization behavior. The coordinator runs applicable adapters independently within the shared scan budget. Expose each adapter’s supported capabilities and unavailable sources in the report. One adapter’s error must not erase another adapter’s valid result or terminate collection for all providers.

Extension service workers can terminate between events. Store settings and deliberately saved reports through extension storage, and treat interrupted scans as incomplete. A worker restart must not manufacture a fresh observation or depend on an in-memory singleton surviving. [Chrome service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)

No backend, remote database, login flow, or model call is required for the first release.

# Permissions and collection boundaries

| Permission | Purpose |
| --- | --- |
| `activeTab` | Temporary access after the user invokes the extension |
| `scripting` | Run the packaged collectors in the selected tab |
| `storage` | Store preferences and explicitly saved normalized reports |
| HTTP(S) host access | Run automatic checks on permitted web pages before a toolbar click |

The manifest has exactly `http://*/*` and `https://*/*` host access. It requests no `cookies`, `history`, `webRequest`, `webNavigation`, `tabs`, or `debugger` permission. The automatic badge was requested by the user and needs site access beyond temporary `activeTab` access. Chrome can restrict host access to selected sites. [Chrome permissions](https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions)

Chrome’s `activeTab` access remains a manual fallback where applicable. Automatic checks require the matching host grant. Restricted browser pages and the Chrome Web Store remain unavailable; no scan should attempt to bypass Chrome's restrictions. [Chrome activeTab permission](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab)

Inspect only the top-level document in the initial release. The coverage field must say so. Page-JavaScript-accessible cookies and the page’s permitted local storage are the only storage sources; hidden or inaccessible storage must not be presented as inspected.

Page completion, SPA route changes, and tab activation trigger automatic checks with a finite retry burst. Manual refresh remains available. Do not imply continuous event tracking. Cancel superseded scans and discard late responses whose scan or document identity no longer matches.

# Normalized data contract

Use a versioned report format. IDs are strings and names are nullable. Never use display names as identity keys. Classify findings as `experiment`, `feature_flag`, `personalization`, or `unknown`; provider detection alone cannot determine kind.

| Record | Required contents |
| --- | --- |
| Scan | Schema version, scan ID, extension version, start and finish timestamps, origin, completion status |
| Transient context | Tab ID, frame ID, document ID, and route information needed to prevent mixed-page results |
| Coverage | Inspected frame scope, attempted adapters and versions, declared capabilities, readiness, distinct unsupported/unavailable/error outcomes, omitted or truncated sources |
| Platform | Canonical provider, observed alias, product when known, and presence evidence |
| Finding | Kind, provider, product, project ID when available, native campaign or experiment ID, nullable name, nullable variant ID and name |
| Participation | Assignment, activity, eligibility or exclusion, holdback separately, each field’s scope, raw provider status, and unresolved fields |
| Application and exposure | Provider-reported application and exposure separately; unknown when unsupported; no inferred viewport visibility |
| Evidence | Evidence ID, source kind, adapter version, observation time, event time when known, document or route scope when known, allowlisted values, and interpretation limits |
| Conclusion | Display status and references to the evidence records supporting it |

Namespace finding identities by origin, canonical provider, product, and account/project or SDK instance when available. Scope variant IDs to their campaign or experiment. Different providers or projects may reuse the same experiment ID. Provider aliases may be merged only under tested rules. Where a project namespace is missing, preserve document scope and avoid merging unrelated observations across visits.

The exported format excludes browser-internal tab and document identifiers, full URLs, query strings, fragments, raw cookie strings, visitor IDs, authentication values, and arbitrary storage content. Persist the origin by default. An optional page label must be explicitly supplied or reviewed by the user.

Keep only transient scan state unless the user saves a report. Saved reports remain local until the user deletes them. A schema migration must preserve evidence provenance; it cannot silently reinterpret old findings as current.

# Privacy and input handling

The extension sends no scan data to a server and has no browsing telemetry. Automatic scan state and reports remain transient; the badge stores only the displayed count in Chrome's action state. It has no browsing-history collection or cloud sync. Local reports are retained only when the user explicitly saves them.

Raw cookie and storage values, when needed for a supported parser, remain transient inside the collector. Return only the permitted normalized fields. Exclude raw values from logs, exception messages, reports, and exports. Restrict access to saved extension data to the extension’s trusted contexts.

Treat experiment names, keys, IDs, and runtime objects as untrusted input. Enforce schema, string-length, record-count, nesting, and payload limits. Render names as text. Reject unexpected fields and handle malformed data without crashing the popup.

A website can interfere with code in its MAIN execution world. The trust boundary therefore ends at “reported by the page runtime”; the extension is not an independent audit of a hostile site. Do not place credentials, model keys, or privileged operations in that world. [Chrome execution-world guidance](https://developer.chrome.com/docs/extensions/reference/manifest/content-scripts)

All executable detector code ships in the extension package. New adapters arrive through an extension release. Remote model output or downloaded content must never be executed as a detector. Chrome’s Manifest V3 guidance requires packaged executable code. [Chrome remote code guidance](https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code)

# Performance targets

These are proposed acceptance targets to measure during implementation:

- Show a terminal result or explicit partial result within three seconds on a responsive supported page.

- Target a median normal scan below 500 milliseconds when the runtime is already available.

- Limit collection to 100 findings across all providers and a 128 KiB normalized payload. Give each relevant adapter a bounded share of collection capacity so one provider cannot consume the whole budget. Report per-adapter and aggregate truncation.

- Bound names and other display strings to 256 characters, preserving a truncation marker.

- Stop each scan after its deadline. Popup closure cancels an incomplete manual scan. Automatic checks have only a finite burst of delayed rechecks; navigation or tab closure cancels superseded work. There must be no endless polling after that burst ends.

- Perform no full-page DOM serialization, unrestricted storage traversal, or recursive global-object scan.

A timeout bounds the extension’s wait; it cannot forcibly interrupt arbitrary synchronous code executed by the website’s runtime. Performance checks must measure the extension’s own parsing and rendering separately from vendor calls.

# Acceptance criteria

| Scenario | Required behavior |
| --- | --- |
| Supported evidence before toolbar invocation | Update the red badge automatically without opening the popup |
| Runtime loads after the first automatic check | Detect it during the finite retry burst; preserve document identity checks |
| Manual inspection overlaps an automatic check | Manual inspection supersedes the pending burst; stale writes cannot replace its result |
| Known active assignment | Return the correct experiment and variant with timestamped runtime evidence |
| Active ID with holdback | Preserve the assigned ID and show holdback, without implying delivered treatment |
| Explicit control variation | Preserve the control assignment and distinguish it from holdback |
| Missing activity or holdback field | Preserve unknown values; use only that provider’s documented participation semantics |
| Historical mapping only | Show historical association without current participation |
| Runtime loaded before visitor decisions | Preserve readiness uncertainty and use bounded retries |
| No active entries in a readable snapshot | State exactly that no active supported entries were reported at that time |
| Vendor signature only | Report a platform signal with unknown assignment |
| Unsupported product or platform | Make the adapter coverage limit explicit without asserting that no experiments exist |
| Two or more experiments | Display separate records without selecting a single overall group |
| Multiple providers on one page | Run all applicable adapters and preserve independent findings |
| Identical IDs across providers | Keep records separate through namespaced identity |
| VWO or Wingify stored assignment | Report stored association and explicit stored exclusion; keep current activity and experiment kind unknown unless corroborated |
| AB Tasty website-wide campaign list | Do not count rejected, pending, or other-page campaigns as current assignments |
| Existing execution event with unknown time or route | Report provider execution evidence without claiming current rendering |
| Feature flag or personalization only | Label the correct kind and do not increase the confirmed experiment count |
| Configuration without assignment | Show configuration evidence without claiming membership |
| One adapter fails | Preserve successful findings from the other adapters |
| Missing names | Display IDs and “Name unavailable” |
| Source errors or blocked storage | Preserve valid partial findings and show the specific limitation |
| Navigation or SPA transition during collection | Discard or flag mixed-context observations |
| Restricted page | Show inspection unavailable with a useful explanation |
| Malformed, hostile, or excessive data | Remain responsive, render text safely, and avoid leaking raw data |
| Worker termination or closed popup | Do not resume a stale scan as if it were current |
| Export and deletion | Export only normalized permitted fields and delete the selected saved data |
| Observation side effects | No assignment writes, unused flag evaluations, forced variants, activation commands, consent changes, exposure logs, or conversion events |
| Network capture | No extension-originated scan-data transmission |

Use deterministic fixtures with known expected outputs for each initial adapter and for pages containing multiple providers. Include stale or conflicting records, missing globals, unknown campaign kinds, and identity collisions. Verify the declared modes against controlled live configurations: Optimizely Web assignments and holdback, AB Tasty accepted and excluded campaigns, and VWO/Wingify persisted assignment and exclusion evidence. Record supported runtime and cookie-format coverage. Verify that each supported getter is observational and that repeated scans create no assignments or tracking events. All three declared adapter modes must pass before release; a provider name or documentation review alone is not implementation validation.

Before release, exercise the packaged extension in Chrome, including permission revocation, delayed initialization, and navigation races. The acceptance cases above are a build gate; they are not claims that an implementation has already passed.

# Price comparison phase

Add price capture only after the assignment inspector is reliable. A price observation must include the price, currency, billing period if relevant, product or offer identity, quantity, selected options, observation time, and the complete observed assignment set with its coverage limitations.

Store monetary values exactly, such as decimal strings or integer minor units with currency metadata. Identify the source element and whether the captured amount is a subtotal, recurring charge, promotional amount, or final total. Missing taxes, shipping, and fees must remain explicit.

Capture price and assignments in the same short observation window, verify page context before and after, and retry or flag changes. This reduces accidental mismatches; it does not make asynchronous page state transactionally atomic.

Compare offers only after matching product, options, quantity, billing period, currency, included services, discounts, taxes, shipping, availability, relevant account status, region, and a suitable time window. Unknown conditions make comparability uncertain. Collect only the context needed for the selected comparison.

The comparison can say “A lower price was observed for an otherwise comparable offer” when the evidence supports that statement. It must show the observations, their conditions, and their assignment sets. If several assignments differ, do not attribute the difference to one experiment. Even one visible difference does not rule out an unobserved cause.

Define the user’s “wrong variant” concern operationally as a higher total price for an equivalent offer. Establishing that a specific variant caused the increase requires controlled evidence beyond a browser snapshot. The feature must not claim that an alternative offer is currently available to the user unless that has also been verified.

Start with manually selected observations and local comparisons. A shared comparison service, automated alternate-session collection, and broad price monitoring require separate product decisions.

# Optional AI assistance

The earlier idea of an LLM fallback is retained as a later diagnostic feature. Deterministic detection remains responsible for assignment claims.

The user explicitly requests analysis of an unknown signature and previews the sanitized fields to be sent. Use a strict allowlist of source types, known constant key labels, primitive data shapes, and approved context. Unknown keys can contain personal information, so automatic redaction alone is insufficient.

The model may suggest a likely vendor or explain a pattern as an unverified hypothesis. It must not invent an experiment ID, variant, participation state, or price conclusion. No model response may execute code or expand permissions. A reviewed, fixture-tested adapter update is needed before a newly understood pattern can produce a supported assignment result.

If remote inference is introduced, add a small authenticated service for model credentials and request limits. Core inspection must continue to work without that service.

# Delivery milestones

| Milestone | Deliverable | Exit condition |
| --- | --- | --- |
| Detection contract | Provider-neutral report schema, capability registry, evidence reducer, and multi-provider fixtures | Assignment, historical, unknown, conflicting, and holdback cases classify correctly without mixing provider identities |
| Initial adapters | Optimizely Web runtime, AB Tasty runtime, and VWO/Wingify stored evidence adapters | All three declared modes pass fixtures and controlled live verification |
| Working inspector | Packaged MV3 extension, provider-aware popup, refresh, local saves, and export | User invocation produces explainable reports, including multiple providers on one page |
| Release preparation | Navigation handling, input limits, privacy checks, compatibility notes, and test results | Acceptance matrix passes within each adapter’s declared scope |
| Broader coverage | Additional browser, SDK, and site-specific adapters | Each added capability meets the same evidence and observation-side-effect rules |
| Price observations | Separate price schema and capture flow | Price and observed assignments retain comparable context and provenance |
| Price comparisons | Local comparison view for selected observations | Differences are explained without unsupported causal or availability claims |

The first release is complete when the three initial adapter modes are validated and a user can inspect a supported page, distinguish platform detection from assignment evidence, see findings from multiple providers, recognize exclusion and uncertainty, and save or export the result without changing the website’s experiment state.

