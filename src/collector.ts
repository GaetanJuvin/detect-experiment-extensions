import type { CollectorSnapshot, Evidence, Finding, FindingKind, ProviderCoverage, ProviderId, TriState } from './shared/types';

/** This function is serialized into the page. Keep every runtime dependency inside it. */
export function collectPageSnapshot(): CollectorSnapshot {
  const MAX_FINDINGS = 100;
  const MAX_BYTES = 128 * 1024;
  const MAX_TEXT = 256;
  const MAX_SOURCE_RECORDS = 160;
  const startedAt = new Date().toISOString();
  const page = window as unknown as Record<string, unknown>;
  const startUrl = window.location.href;
  if (startUrl.length > 16384) throw new Error('The page address exceeds the supported context limit.');
  const hostname = new URL(startUrl).hostname;
  const isLegalZoom = hostname === 'legalzoom.com' || hostname.endsWith('.legalzoom.com');
  const providerByteBudget = (isLegalZoom ? 24 : 32) * 1024;
  const snapshot: CollectorSnapshot = {
    version: 1,
    startedAt,
    finishedAt: startedAt,
    origin: window.location.origin,
    context: { url: startUrl, timeOrigin: performance.timeOrigin },
    providers: [],
    findings: [],
    warnings: [],
    truncated: false,
  };
  let evidenceSequence = 0;
  let findingSequence = 0;
  const providerBytes: Record<ProviderId, number> = { optimizely: 0, abtasty: 0, vwo: 0, legalzoom: 0 };
  const limits: Record<ProviderId, number> = isLegalZoom
    ? { optimizely: 25, abtasty: 25, vwo: 25, legalzoom: 25 }
    : { optimizely: 34, abtasty: 33, vwo: 33, legalzoom: 0 };
  const labels: Record<ProviderId, string> = { optimizely: 'Optimizely Web', abtasty: 'AB Tasty', vwo: 'VWO / Wingify', legalzoom: 'LegalZoom site cookies' };
  const coverage = (provider: ProviderId, capabilities: string[]): ProviderCoverage => ({
    provider, label: labels[provider], detected: false, availability: 'not_detected', capabilities,
    limitations: [], errors: [], count: 0,
  });
  const optCoverage = coverage('optimizely', ['Platform recognition', 'Current runtime assignments', 'Experiment holdback', 'Historical variation map']);
  const abCoverage = coverage('abtasty', ['Platform recognition', 'Current campaign status', 'Existing execution records']);
  const vwoCoverage = coverage('vwo', ['Platform recognition', 'Stored assignment', 'Stored exclusion and pending choices']);
  const legalZoomCoverage = coverage('legalzoom', ['Site-specific stored assignments', 'Stored variant labels']);
  snapshot.providers = [optCoverage, abCoverage, vwoCoverage, legalZoomCoverage];

  function record(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
  function text(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const rawTruncated = value.length > MAX_TEXT * 4;
    const clean = value.slice(0, MAX_TEXT * 4).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
      .replace(/(?:https?|ftp|file|chrome-extension):\/\/[^\s<>]+/gi, '[URL removed]')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email removed]')
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[identifier removed]')
      .trim();
    if (!clean) return null;
    return clean.length > MAX_TEXT ? clean.slice(0, MAX_TEXT - 1) + '…' : rawTruncated ? clean.slice(0, MAX_TEXT - 1) + '…' : clean;
  }
  function id(value: unknown): string | null {
    if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
    return typeof value === 'string' && value.length <= 64 && /^\d{1,64}$/.test(value) ? value : null;
  }
  function tri(value: unknown): TriState {
    return value === true ? 'yes' : value === false ? 'no' : 'unknown';
  }
  function note(list: string[], message: string): void {
    if (list.length < 8 && !list.includes(message)) list.push(message);
  }
  function problem(cov: ProviderCoverage, message: string): void {
    note(cov.errors, message);
    cov.availability = cov.count > 0 || cov.availability === 'ready' ? 'partial' : 'error';
  }
  function truncate(cov: ProviderCoverage): void {
    snapshot.truncated = true;
    note(cov.limitations, 'This adapter reached its bounded record or payload budget; additional evidence was omitted.');
    if (cov.availability !== 'error') cov.availability = 'partial';
  }
  function evidence(provider: ProviderId, source: Evidence['source'], summary: string, fields: Evidence['fields'], limitations: string[] = []): Evidence {
    return { id: provider + ':e:' + (++evidenceSequence), source, observedAt: startedAt, summary, fields: { adapterVersion: provider === 'legalzoom' ? '0.2.1' : '0.2.0', ...fields }, limitations };
  }
  function base(provider: ProviderId, campaignId: string, scope: 'current' | 'historical' | 'stored'): Finding {
    return {
      id: provider + ':document:' + campaignId + ':' + scope + ':' + (++findingSequence),
      provider, product: labels[provider], projectId: null, kind: 'unknown', campaignId,
      name: null, variantId: null, variantName: null, status: 'unresolved', activity: 'unknown',
      exclusion: 'unknown', holdback: 'unknown', application: 'unknown', exposure: 'unknown',
      providerStatus: null, evidence: [], limitations: [],
    };
  }
  function size(value: unknown): number {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  }
  function add(cov: ProviderCoverage, finding: Finding): boolean {
    const bytes = size(finding);
    if (cov.count >= limits[cov.provider] || snapshot.findings.length >= MAX_FINDINGS || providerBytes[cov.provider] + bytes > providerByteBudget) {
      truncate(cov);
      return false;
    }
    snapshot.findings.push(finding);
    providerBytes[cov.provider] += bytes;
    cov.count++;
    return true;
  }
  function walkMap(value: unknown, cov: ProviderCoverage, visit: (key: string, item: unknown) => void): boolean {
    if (!record(value)) {
      problem(cov, 'A supported snapshot source returned an unrecognized object shape.');
      return false;
    }
    let count = 0;
    for (const key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      if (count++ >= MAX_SOURCE_RECORDS) { truncate(cov); break; }
      visit(key, value[key]);
    }
    return true;
  }
  function method(value: unknown, key: string): ((...args: unknown[]) => unknown) | null {
    if (!record(value) && typeof value !== 'function') return null;
    const fn = (value as Record<string, unknown>)[key];
    return typeof fn === 'function' ? fn as (...args: unknown[]) => unknown : null;
  }
  function signature(cov: ProviderCoverage): void {
    cov.detected = true;
    if (cov.availability === 'not_detected') cov.availability = 'not_ready';
  }
  try {
    const scripts = document.scripts;
    for (let i = 0; i < Math.min(scripts.length, 256); i++) {
      const src = scripts[i]?.src;
      if (!src || src.length > 8192) continue;
      let host: string;
      try { host = new URL(src, startUrl).hostname.toLowerCase(); } catch { continue; }
      const domain = (name: string) => host === name || host.endsWith('.' + name);
      if (domain('optimizely.com')) signature(optCoverage);
      if (domain('abtasty.com')) signature(abCoverage);
      if (domain('visualwebsiteoptimizer.com') || domain('vwo.com') || domain('wingify.com') || domain('wingify.net')) signature(vwoCoverage);
    }
    if (scripts.length > 256) note(snapshot.warnings, 'Script signature inspection was limited to the first 256 scripts.');
  } catch {
    note(snapshot.warnings, 'Script signatures could not be read; runtime and cookie adapters were still attempted.');
  }

  // Optimizely Web: the documented experiment state excludes Personalization campaigns.
  try {
    const optimizely = page.optimizely;
    if (optimizely !== undefined && optimizely !== null) signature(optCoverage);
    const get = method(optimizely, 'get');
    if (get) {
      const state = get.call(optimizely, 'state');
      if (record(state)) {
        let readSucceeded = false;
        const currentVariants = new Map<string, string>();
        const currentFindings = new Map<string, Finding>();
        const getStates = method(state, 'getExperimentStates');
        if (getStates) {
          try {
            const states = getStates.call(state);
            readSucceeded = walkMap(states, optCoverage, (key, raw) => {
              if (!record(raw)) return;
              const campaignId = id(raw.id) ?? id(key);
              if (!campaignId) return;
              const variation = record(raw.variation) ? raw.variation : null;
              const variantId = variation ? id(variation.id) : null;
              const holdback = tri(raw.isInExperimentHoldback);
              if (!variantId && holdback !== 'yes') return;
              const finding = base('optimizely', campaignId, 'current');
              finding.kind = 'experiment';
              finding.name = text(raw.experimentName);
              finding.variantId = variantId;
              finding.variantName = variation ? text(variation.name) : null;
              finding.activity = raw.isActive === true ? 'active' : raw.isActive === false ? 'inactive' : 'unknown';
              finding.holdback = holdback;
              finding.status = holdback === 'yes' ? 'excluded' : finding.activity === 'active' && holdback === 'no' && variantId ? 'active' : variantId ? 'assigned' : 'unresolved';
              finding.providerStatus = holdback === 'yes' ? 'experiment_holdback' : finding.activity === 'active' ? 'active_state' : finding.activity === 'inactive' ? 'inactive_state' : 'activity_unknown';
              finding.evidence.push(evidence('optimizely', 'runtime', 'Optimizely experiment state snapshot.', {
                api: 'getExperimentStates', scope: 'current', campaignId, variantId,
                isActive: typeof raw.isActive === 'boolean' ? raw.isActive : null,
                isInExperimentHoldback: typeof raw.isInExperimentHoldback === 'boolean' ? raw.isInExperimentHoldback : null,
                assignment: variantId ? 'yes' : 'unknown',
              }));
              finding.limitations.push('Runtime assignment does not establish rendering, analytics exposure, or viewport visibility.');
              if (holdback === 'unknown') finding.limitations.push('Experiment holdback was not reported by this runtime shape.');
              if (add(optCoverage, finding)) {
                currentFindings.set(campaignId, finding);
                if (variantId) currentVariants.set(campaignId, variantId);
              }
            }) || readSucceeded;
          } catch { problem(optCoverage, 'Optimizely experiment states could not be read.'); }
        } else note(optCoverage.limitations, 'The current experiment-state getter is unavailable.');
        const getCampaigns = method(state, 'getCampaignStates');
        if (getCampaigns) {
          try {
            const campaigns = getCampaigns.call(state);
            walkMap(campaigns, optCoverage, (key, raw) => {
              if (!record(raw) || !record(raw.experiment)) return;
              const experimentId = id(raw.experiment.id);
              const relatedCampaignId = id(raw.id) ?? id(key);
              const finding = experimentId ? currentFindings.get(experimentId) : undefined;
              if (!finding || !relatedCampaignId || finding.evidence.length >= 4) return;
              const before = size(finding);
              const campaignHoldback = tri(raw.isInCampaignHoldback);
              const campaignVariation = record(raw.variation) ? id(raw.variation.id) : null;
              finding.evidence.push(evidence('optimizely', 'runtime', 'Relevant Optimizely campaign holdback snapshot.', {
                api: 'getCampaignStates', scope: 'current', campaignId: finding.campaignId,
                relatedCampaignId, variantId: campaignVariation,
                isInCampaignHoldback: typeof raw.isInCampaignHoldback === 'boolean' ? raw.isInCampaignHoldback : null,
              }));
              if (campaignHoldback === 'yes') {
                finding.holdback = 'yes'; finding.status = 'excluded';
                finding.providerStatus = 'campaign_holdback';
                note(finding.limitations, 'An explicit campaign holdback is preserved separately from the experiment holdback in source evidence.');
              } else if (campaignHoldback === 'unknown') {
                note(finding.limitations, 'The relevant campaign holdback field is unavailable; it has not been treated as false.');
              }
              if (campaignVariation !== null && finding.variantId !== null && campaignVariation !== finding.variantId) {
                finding.status = 'conflicting';
                finding.variantId = null; finding.variantName = null;
                finding.activity = 'unknown';
                finding.providerStatus = 'conflicting';
                note(finding.limitations, 'Experiment and campaign snapshots report different variants; neither is selected.');
              }
              providerBytes.optimizely += size(finding) - before;
            });
          } catch { problem(optCoverage, 'Optimizely campaign holdback states could not be read.'); }
        } else note(optCoverage.limitations, 'Campaign holdback coverage is unavailable; experiment-level holdback is reported independently.');
        const getHistory = method(state, 'getVariationMap');
        if (getHistory) {
          try {
            const history = getHistory.call(state);
            readSucceeded = walkMap(history, optCoverage, (key, raw) => {
              if (!record(raw)) return;
              const campaignId = id(key);
              const variantId = id(raw.id);
              if (!campaignId || !variantId || currentVariants.get(campaignId) === variantId) return;
              const finding = base('optimizely', campaignId, 'historical');
              finding.kind = 'experiment';
              finding.variantId = variantId;
              finding.variantName = text(raw.name);
              finding.status = 'historical';
              finding.providerStatus = 'historical_variation_map';
              finding.evidence.push(evidence('optimizely', 'runtime', 'Optimizely historical variation mapping.', {
                api: 'getVariationMap', scope: 'historical', campaignId, variantId, assignment: 'yes',
              }));
              finding.limitations.push('This mapping can include prior visits and held-back assignments; current participation is unknown.');
              if (currentVariants.has(campaignId)) finding.limitations.push('This historical variant differs from the current runtime record; both observations are preserved.');
              add(optCoverage, finding);
            }) || readSucceeded;
          } catch { problem(optCoverage, 'Optimizely historical variation mapping could not be read.'); }
        } else note(optCoverage.limitations, 'The historical variation getter is unavailable.');
        if (readSucceeded) optCoverage.availability = optCoverage.errors.length || optCoverage.limitations.some(x => x.includes('budget')) ? 'partial' : 'ready';
      }
    }
    if (optCoverage.detected && optCoverage.availability === 'not_ready') note(optCoverage.limitations, 'A platform signal exists, but a compatible Optimizely Web state API is not ready.');
  } catch { signature(optCoverage); problem(optCoverage, 'The Optimizely runtime could not be inspected safely.'); }

  // AB Tasty: public campaign maps use variationID; recorded events use variationId.
  try {
    const abtasty = page.ABTasty;
    if (abtasty !== undefined && abtasty !== null) signature(abCoverage);
    if (record(abtasty)) {
      let readSucceeded = false;
      const current = new Map<string, Finding>();
      let onPageSnapshot: Record<string, unknown> | null = null;
      const accepted = new Set(['accepted', 'accepted_by_redirection']);
      const waiting = new Set(['pending', 'currently_checking', 'other_subsegment_is_checking', 'target_by_event_pending', 'waiting_code_resolution']);
      const rejected = new Set(['rejected', 'audience_rejected', 'target_pages_rejected', 'qa_parameters_rejected', 'trigger_rejected', 'segment_rejected', 'traffic_rejected', 'one_visitor_one_test', 'another_subsegment_already_started', 'notPrioritizedYet', 'campaign_type_rejected_by_consent', 'geolocation_rejected_by_consent', 'screenshot_mode_rejected']);
      const notApplied = new Set(['master_campaign_not_checked', 'timeout', 'deferred_loading_failed']);
      function abKind(type: unknown, subtype: unknown, additional: unknown): FindingKind {
        if (subtype === 'patch' || additional === 'patch') return 'unknown';
        const typeText = typeof type === 'string' ? type : '';
        const subtypeText = typeof subtype === 'string' ? subtype : '';
        if (typeText === 'subsegment' || typeText === 'mastersegment' || ['sp', 'mpp', 'mep'].includes(subtypeText) || ['sp', 'mpp', 'mep'].includes(typeText)) return 'personalization';
        return ['ab', 'multipage', 'multipages', 'multivariate', 'mpt', 'mvt'].includes(typeText) ? 'experiment' : 'unknown';
      }
      function knownType(value: unknown): string | null {
        return typeof value === 'string' && ['ab', 'multipage', 'multipages', 'multivariate', 'mastersegment', 'subsegment', 'patch', 'mpt', 'mvt', 'sp', 'mpp', 'mep', 'aa', 'redirection'].includes(value) ? value : null;
      }
      function abEntry(key: string, raw: unknown, api: string): void {
        if (!record(raw)) return;
        const campaignId = id(key);
        if (!campaignId) return;
        const rawStatus = typeof raw.status === 'string' && raw.status.length < 80 ? raw.status : '';
        const providerStatus = accepted.has(rawStatus) || waiting.has(rawStatus) || rejected.has(rawStatus) || notApplied.has(rawStatus) ? rawStatus : 'unrecognized';
        const variantId = id(raw.variationID);
        const finding = base('abtasty', campaignId, 'current');
        finding.name = text(raw.name);
        finding.variantId = variantId;
        finding.variantName = text(raw.variationName);
        finding.kind = abKind(raw.type, raw.sub_type, raw.additionalType);
        finding.providerStatus = providerStatus;
        if (accepted.has(providerStatus)) {
          finding.activity = 'active'; finding.exclusion = 'no';
          finding.application = providerStatus === 'accepted' ? 'yes' : 'no';
          finding.status = variantId !== null ? 'active' : 'unresolved';
        } else if (rejected.has(providerStatus)) {
          finding.activity = 'inactive'; finding.exclusion = 'yes'; finding.application = 'no'; finding.status = 'excluded';
        } else if (notApplied.has(providerStatus)) {
          finding.activity = 'inactive'; finding.application = 'no';
        }
        finding.evidence.push(evidence('abtasty', 'runtime', 'AB Tasty public campaign status snapshot.', {
          api, scope: 'current', campaignId, variantId, providerStatus,
          type: knownType(raw.type), subType: knownType(raw.sub_type), additionalType: knownType(raw.additionalType),
          assignment: accepted.has(providerStatus) && variantId !== null ? 'yes' : 'unknown',
        }));
        if (api === 'results' && accepted.has(providerStatus)) {
          if (onPageSnapshot && !Object.prototype.hasOwnProperty.call(onPageSnapshot, campaignId)) {
            finding.status = 'unresolved'; finding.activity = 'unknown'; finding.exclusion = 'unknown'; finding.application = 'unknown';
            finding.evidence.push(evidence('abtasty', 'runtime', 'The campaign is absent from the successfully read current-page map.', {
              api: 'getTestsOnPage', scope: 'current', campaignId, variantId: null, assignment: 'no', providerStatus: 'absent_from_current_page',
            }));
            finding.limitations.push('Accepted website-wide status disagrees with the current-page map; current participation is unresolved.');
          } else if (!onPageSnapshot) {
            finding.limitations.push('Current activity relies on the provider results status; the current-page map was unavailable.');
          }
        }
        if (!accepted.has(providerStatus)) finding.limitations.push('A website-wide campaign record does not establish current assignment; the explicit status is retained.');
        if (providerStatus === 'accepted_by_redirection') finding.limitations.push('AB Tasty reports a redirected campaign; its variation modifications are not applied on this page.');
        if (finding.kind === 'unknown') finding.limitations.push('Campaign kind is unclassified; patch campaigns are not counted as experiments.');
        finding.limitations.push('A provider application report does not prove viewport visibility or analytics exposure.');
        const existing = current.get(campaignId);
        if (!existing) {
          if (add(abCoverage, finding)) current.set(campaignId, finding);
          return;
        }
        const before = size(existing);
        if (existing.evidence.length < 4) existing.evidence.push(...finding.evidence);
        if (existing.variantId !== finding.variantId || existing.providerStatus !== finding.providerStatus || existing.kind !== finding.kind) {
          existing.status = 'conflicting';
          existing.activity = 'unknown'; existing.exclusion = 'unknown'; existing.application = 'unknown';
          if (existing.variantId !== finding.variantId) { existing.variantId = null; existing.variantName = null; }
          if (existing.kind !== finding.kind) existing.kind = 'unknown';
          existing.providerStatus = 'conflicting';
          note(existing.limitations, 'Current AB Tasty snapshot sources disagree; their evidence is retained without selecting a stronger conclusion.');
        }
        providerBytes.abtasty += size(existing) - before;
      }
      const getOnPage = method(abtasty, 'getTestsOnPage');
      if (getOnPage) {
        try {
          const rawOnPage = getOnPage.call(abtasty);
          if (record(rawOnPage)) onPageSnapshot = rawOnPage;
          readSucceeded = walkMap(rawOnPage, abCoverage, (key, value) => abEntry(key, value, 'getTestsOnPage'));
        }
        catch { problem(abCoverage, 'AB Tasty current-page campaigns could not be read.'); }
      } else note(abCoverage.limitations, 'The AB Tasty current-page getter is unavailable.');
      try {
        if (abtasty.results !== undefined) readSucceeded = walkMap(abtasty.results, abCoverage, (key, value) => abEntry(key, value, 'results')) || readSucceeded;
        else note(abCoverage.limitations, 'AB Tasty website-wide results are unavailable.');
      } catch { problem(abCoverage, 'AB Tasty website-wide campaign status could not be read.'); }
      try {
        const events = record(abtasty.eventState) ? abtasty.eventState : null;
        const executed = events && record(events.executedCampaign) ? events.executedCampaign : null;
        if (executed && executed.status === 'complete') {
          if (!Array.isArray(executed.detail)) problem(abCoverage, 'AB Tasty execution history has an unrecognized shape.');
          else {
            readSucceeded = true;
            const seen = new Set<string>();
            for (const raw of executed.detail.slice(0, MAX_SOURCE_RECORDS)) {
              if (!record(raw)) continue;
              const campaignId = id(raw.campaignId), variantId = id(raw.variationId);
              if (!campaignId || variantId === null || typeof raw.status !== 'string' || !accepted.has(raw.status)) continue;
              const key = campaignId + ':' + variantId + ':' + raw.status;
              if (seen.has(key)) continue;
              seen.add(key);
              const finding = base('abtasty', campaignId, 'historical');
              finding.kind = current.get(campaignId)?.kind ?? abKind(raw.type, null, null);
              finding.variantId = variantId;
              finding.status = 'historical';
              finding.providerStatus = raw.status;
              finding.application = raw.status === 'accepted' ? 'yes' : 'no';
              finding.evidence.push(evidence('abtasty', 'event-state', 'An AB Tasty execution record already present at scan time.', {
                api: 'eventState.executedCampaign', scope: 'historical', campaignId, variantId, providerStatus: raw.status,
                type: knownType(raw.type), executionTime: null, routeScope: 'unknown', assignment: 'yes',
              }, ['Execution time and route were not supplied; the observation time is only the scan time.']));
              finding.limitations.push('Historical execution does not prove that a modification remains present or that this is the current route.');
              add(abCoverage, finding);
            }
            if (executed.detail.length > MAX_SOURCE_RECORDS) truncate(abCoverage);
          }
        }
      } catch { problem(abCoverage, 'AB Tasty existing execution history could not be read.'); }
      if (readSucceeded) abCoverage.availability = abCoverage.errors.length || abCoverage.limitations.some(x => x.includes('budget')) ? 'partial' : 'ready';
    }
    if (abCoverage.detected && abCoverage.availability === 'not_ready') note(abCoverage.limitations, 'A platform signal exists, but a compatible AB Tasty campaign snapshot is not ready.');
  } catch { signature(abCoverage); problem(abCoverage, 'The AB Tasty runtime could not be inspected safely.'); }

  // Cookie values never leave this function. Only recognized numeric fields are copied.
  try {
    if (page.VWO !== undefined || page.Wingify !== undefined || page._vwo_code !== undefined) signature(vwoCoverage);
  } catch { problem(vwoCoverage, 'VWO global signatures could not be inspected.'); }
  try {
    let cookies = document.cookie;
    if (typeof cookies !== 'string') throw new Error('Unavailable');
    if (cookies.length > 65536) {
      const bounded = cookies.slice(0, 65536);
      cookies = bounded.slice(0, Math.max(0, bounded.lastIndexOf(';')));
      truncate(vwoCoverage);
    }
    const grouped = new Map<string, { finding: Finding; variants: Set<string>; excluded: boolean; pending: boolean; count: number }>();
    let cookieCount = 0;
    for (const entry of cookies.split(';')) {
      if (++cookieCount > 512) { truncate(vwoCoverage); break; }
      const separator = entry.indexOf('=');
      if (separator < 0) continue;
      const name = entry.slice(0, separator).trim();
      if (/^_(?:vwo|wingify)_(?:uuid(?:_v2)?|ds|sn|consent)$/.test(name)) signature(vwoCoverage);
      const match = /^_(vis_opt|wingify)_exp_(\d{1,64})_(combi|exclude|split|combi_choose)$/.exec(name);
      if (!match) continue;
      signature(vwoCoverage);
      let value: string;
      try { value = decodeURIComponent(entry.slice(separator + 1).trim()); }
      catch { problem(vwoCoverage, 'A recognized assignment cookie had malformed encoding; its value was omitted.'); continue; }
      const kind = match[3];
      if (value.length > 64 || !/^[1-9]\d{0,63}$/.test(value) || (kind === 'exclude' && value !== '1') || (kind === 'split' && value === '1')) {
        problem(vwoCoverage, 'A recognized cookie value was outside the supported simple numeric format; it was omitted.');
        continue;
      }
      const campaignId = match[2];
      let group = grouped.get(campaignId);
      if (!group) {
        if (grouped.size >= limits.vwo) { truncate(vwoCoverage); continue; }
        const finding = base('vwo', campaignId, 'stored');
        finding.status = 'stored';
        finding.providerStatus = 'stored_evidence';
        finding.limitations.push('Persisted cookies do not establish current activity, delivery, or exposure.');
        finding.limitations.push('These cookie families can serve experiments, rollouts, or personalizations; campaign kind is unknown.');
        group = { finding, variants: new Set<string>(), excluded: false, pending: false, count: 0 };
        grouped.set(campaignId, group);
      }
      if (group.count++ >= 8) { truncate(vwoCoverage); continue; }
      const pending = kind === 'split' || kind === 'combi_choose';
      if (kind === 'exclude') group.excluded = true;
      else group.variants.add(value);
      group.pending ||= pending;
      group.finding.evidence.push(evidence('vwo', 'cookie', kind === 'exclude' ? 'Stored VWO/Wingify exclusion flag.' : pending ? 'Stored VWO/Wingify pending variation choice.' : 'Stored VWO/Wingify variation assignment.', {
        scope: 'stored', campaignId, variantId: kind === 'exclude' ? null : value,
        cookieFamily: match[1] === 'vis_opt' ? 'vwo_legacy' : 'wingify', cookieKind: kind,
        assignment: kind === 'exclude' ? 'unknown' : 'yes', exclusion: kind === 'exclude' ? 'yes' : 'unknown',
      }));
    }
    for (const group of grouped.values()) {
      const variants = [...group.variants];
      group.finding.variantId = variants.length === 1 ? variants[0] : null;
      group.finding.exclusion = group.excluded ? 'yes' : 'unknown';
      if (variants.length > 1 || (variants.length && group.excluded)) {
        group.finding.status = 'conflicting';
        group.finding.providerStatus = 'conflicting_stored_evidence';
        group.finding.limitations.push('Stored signals disagree or combine assignment with exclusion; no current conclusion is selected.');
      } else if (group.excluded) group.finding.providerStatus = 'stored_exclusion';
      else if (group.pending) group.finding.providerStatus = 'stored_pending_choice';
      if (group.pending) group.finding.limitations.push('A split or temporary-choice cookie can precede application; it is not evidence of delivered treatment.');
      add(vwoCoverage, group.finding);
    }
    if (vwoCoverage.detected) vwoCoverage.availability = vwoCoverage.errors.length || vwoCoverage.limitations.some(x => x.includes('budget')) ? 'partial' : 'ready';
  } catch {
    problem(vwoCoverage, 'Page-accessible cookies could not be read; stored assignment coverage is unavailable.');
  }
  note(vwoCoverage.limitations, 'Only page-accessible, allowlisted cookies in the supported numeric formats were inspected.');

  // Site-specific convention observed on LegalZoom. A cookie label is not a
  // vendor identity, runtime assignment, numeric variation ID, or exposure event.
  if (isLegalZoom) {
    try {
      let cookies = document.cookie;
      if (typeof cookies !== 'string') throw new Error('Unavailable');
      if (cookies.length > 65536) {
        const bounded = cookies.slice(0, 65536);
        cookies = bounded.slice(0, Math.max(0, bounded.lastIndexOf(';')));
        truncate(legalZoomCoverage);
      }
      const grouped = new Map<string, { finding: Finding; variants: Set<string> }>();
      let cookieCount = 0;
      for (const entry of cookies.split(';')) {
        if (++cookieCount > 512) { truncate(legalZoomCoverage); break; }
        const separator = entry.indexOf('=');
        if (separator < 0) continue;
        const name = entry.slice(0, separator).trim();
        if (!name.startsWith('test_segment_exp-') && !name.startsWith('test_segment_experiment-')) continue;
        signature(legalZoomCoverage);
        const campaignId = name.slice('test_segment_'.length);
        if (campaignId.length > 128 || !/^(?:exp|experiment)-[A-Za-z0-9][A-Za-z0-9_-]*$/.test(campaignId)
          || /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(campaignId)) {
          problem(legalZoomCoverage, 'A recognized site cookie had an unsupported campaign key; its contents were omitted.');
          continue;
        }
        const encodedValue = entry.slice(separator + 1).trim();
        if (encodedValue.length > 64) {
          problem(legalZoomCoverage, 'A recognized site cookie exceeded the supported variant-label limit; its value was omitted.');
          continue;
        }
        let variantName: string;
        try { variantName = decodeURIComponent(encodedValue); }
        catch {
          problem(legalZoomCoverage, 'A recognized site cookie had malformed encoding; its value was omitted.');
          continue;
        }
        if (!/^(?:Control|Variation (?:0|[1-9][0-9]{0,8}))$/.test(variantName)) {
          problem(legalZoomCoverage, 'A recognized site cookie had an unsupported variant label; its value was omitted.');
          continue;
        }
        let group = grouped.get(campaignId);
        if (!group) {
          if (grouped.size >= limits.legalzoom) { truncate(legalZoomCoverage); continue; }
          const finding = base('legalzoom', campaignId, 'stored');
          finding.name = campaignId;
          finding.status = 'stored';
          finding.providerStatus = 'stored_evidence';
          finding.limitations.push('The cookie convention does not identify the underlying vendor or establish current-page participation.');
          finding.limitations.push('Only a stored label is available; campaign kind, numeric variation ID, application, and exposure are unknown.');
          group = { finding, variants: new Set<string>() };
          grouped.set(campaignId, group);
        }
        if (group.variants.has(variantName)) continue;
        if (group.finding.evidence.length >= 8) { truncate(legalZoomCoverage); continue; }
        group.variants.add(variantName);
        group.finding.evidence.push(evidence('legalzoom', 'cookie', 'A stored variant label from the LegalZoom site-cookie convention.', {
          scope: 'stored', campaignId, variantId: null, variantName,
          cookieFamily: 'legalzoom_test_segment', assignment: 'yes',
        }, ['The cookie name supplies the campaign key; the decoded value supplies only a variant label.']));
      }
      for (const group of grouped.values()) {
        const variants = [...group.variants];
        group.finding.variantName = variants.length === 1 ? variants[0] : null;
        if (variants.length > 1) {
          group.finding.status = 'conflicting';
          group.finding.providerStatus = 'conflicting_stored_evidence';
          group.finding.limitations.push('Cookies with the same campaign key contain different labels; no variant is selected. Cookie path and domain provenance are unavailable.');
        }
        add(legalZoomCoverage, group.finding);
      }
      if (legalZoomCoverage.detected) legalZoomCoverage.availability = legalZoomCoverage.errors.length || legalZoomCoverage.limitations.some(x => x.includes('budget')) ? 'partial' : 'ready';
    } catch {
      problem(legalZoomCoverage, 'Page-accessible cookies could not be read; LegalZoom stored assignment coverage is unavailable.');
    }
  }
  note(legalZoomCoverage.limitations, 'This site-specific adapter is limited to legalzoom.com and its subdomains. It does not identify an experimentation vendor.');
  note(legalZoomCoverage.limitations, 'Only test_segment_exp-* and test_segment_experiment-* cookies with Control or Variation integer labels are supported.');
  for (const cov of snapshot.providers) {
    note(cov.limitations, 'Snapshot of the top-level document only; server-side and inaccessible decisions are outside coverage.');
    let bytes = snapshot.findings.filter(item => item.provider === cov.provider).reduce((total, item) => total + size(item), 0);
    while (bytes > providerByteBudget) {
      let index = snapshot.findings.length - 1;
      while (index >= 0 && snapshot.findings[index].provider !== cov.provider) index--;
      if (index < 0) break;
      const [removed] = snapshot.findings.splice(index, 1);
      bytes -= size(removed);
      cov.count--;
      truncate(cov);
    }
  }
  if (window.location.href !== startUrl || performance.timeOrigin !== snapshot.context.timeOrigin) {
    throw new Error('The document or route changed during collection.');
  }
  snapshot.finishedAt = new Date().toISOString();
  while (size(snapshot) > MAX_BYTES && snapshot.findings.length) {
    const removed = snapshot.findings.pop();
    if (removed) {
      const cov = snapshot.providers.find(value => value.provider === removed.provider)!;
      cov.count--;
      truncate(cov);
    }
  }
  if (size(snapshot) > MAX_BYTES) throw new Error('The normalized snapshot exceeded the payload limit.');
  return snapshot;
}
