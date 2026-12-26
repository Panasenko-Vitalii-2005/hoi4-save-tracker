import { useEffect, useId, useMemo, useState } from "react";
import type { KeyboardEvent } from "react";
import type { CampaignSnapshotNavigation, CampaignTrend } from "@/types/campaign-trends";
import type {
  CampaignIntelligenceDto,
  Evidence,
  Insight,
  MetricKey,
} from "@/types/campaign-intelligence";
import { apiFetch } from "@/lib/api-client";
import { trackCampaignReview } from "@/lib/product-telemetry";
import {
  countryFullName,
  formatEquipmentDefinition,
  formatHoi4Date,
} from "@/lib/utils";
import { rawEconomyValue } from "@/lib/economy-display";
import { useAppTranslation } from "@/i18n";
import {
  defaultIntelligenceWindow,
  intelligenceDay,
  isCampaignIntelligenceDto,
  METRIC_LABELS,
  supportedInsight,
} from "@/lib/campaign-intelligence";
import "./CampaignIntelligence.css";
import {
  generalLimits,
  groupCoverage,
  signedDelta,
  metricIdentity,
} from "@/lib/intelligence-presentation";
import { CampaignTimeline } from "./CampaignTimeline";

type NavigateToAnalyzer = (destination: CampaignSnapshotNavigation) => void;

function Snapshot({
  hash,
  campaign,
  onNavigateToAnalyzer,
}: {
  hash: string;
  campaign: CampaignTrend;
  onNavigateToAnalyzer?: NavigateToAnalyzer;
}) {
  const { t } = useAppTranslation();
  const snapshot = campaign.snapshots.find((s) => s.hash === hash);
  return (
    <span className="intelligence-snapshot">
      {snapshot && intelligenceDay(snapshot.gameDate) !== null
        ? formatHoi4Date(`${snapshot.gameDate}.0`)
        : t("common.unknown")}
      {" · "}
      <code title={hash}>{hash.slice(0, 8)}</code>
      {onNavigateToAnalyzer && (
        snapshot && /^[a-f0-9]{64}$/.test(hash) ? (
          <button
            type="button"
            className="button button-secondary intelligence-snapshot-action"
            aria-label={`${t("history.open")} ${snapshot.fileName} · ${hash.slice(0, 8)}`}
            onClick={() => onNavigateToAnalyzer({
              target: "snapshot",
              hash,
              fileName: snapshot.fileName,
            })}
          >
            {t("history.open")}
          </button>
        ) : (
          <> · {t("intelligence.sourceUnavailable")}</>
        )
      )}
    </span>
  );
}

function Metric({ metric }: { metric: MetricKey }) {
  const { t } = useAppTranslation();
  return (
    <span>
      {t(METRIC_LABELS[metric.id])}
      {metric.resource && <> · {t(`economy.resources.${metric.resource}`)}</>}
      {metric.equipmentDefinition && (
        <>
          {" · "}
          {formatEquipmentDefinition(metric.equipmentDefinition)}
          <code className="intelligence-definition">
            {metric.equipmentDefinition}
          </code>
        </>
      )}
    </span>
  );
}

function Qualifiers({
  codes,
  technical = false,
}: {
  codes: string[];
  technical?: boolean;
}) {
  const { t, i18n } = useAppTranslation();
  return (
    <ul>
      {(technical ? codes : [...new Set(codes)]).map((code, index) => (
        <li key={`${code}-${index}`}>
          {i18n.exists(`intelligence.quality.${code}`)
            ? t(`intelligence.quality.${code}`)
            : t("intelligence.unknownQualifier")}
          {technical && <code className="intelligence-definition">{code}</code>}
        </li>
      ))}
    </ul>
  );
}

function EvidenceRecord({
  entry,
  campaign,
  onNavigateToAnalyzer,
}: {
  entry: Evidence;
  campaign: CampaignTrend;
  onNavigateToAnalyzer?: NavigateToAnalyzer;
}) {
  const { t, i18n } = useAppTranslation();
  const operationKey = `intelligence.operations.${entry.operation}`;
  return (
    <li className="intelligence-evidence-record">
      <code className="intelligence-definition">
        {entry.id} · {entry.layer}
      </code>
      <strong>
        {entry.metric ? (
          <Metric metric={entry.metric} />
        ) : (
          t("intelligence.coOccurrence")
        )}
      </strong>
      {entry.metric && (
        <code className="intelligence-definition">
          {metricIdentity(entry.metric)}
        </code>
      )}
      <div>
        {i18n.exists(operationKey)
          ? t(operationKey)
          : t("intelligence.recordedEvidence")}
      </div>
      <div className="intelligence-raw">
        {t("intelligence.rawValues")}:{" "}
        {entry.rawValues.map(rawEconomyValue).join(" → ")}
      </div>
      {entry.missingReason && (
        <div>{t(`intelligence.quality.metric_${entry.missingReason}`)}</div>
      )}
      <Qualifiers codes={entry.qualifiers} technical />
      <ul className="intelligence-sources">
        {entry.sources.map((source, index) => (
          <li key={`${source.snapshotHash}-${source.resultPath}-${index}`}>
            <Snapshot
              hash={source.snapshotHash}
              campaign={campaign}
              onNavigateToAnalyzer={onNavigateToAnalyzer}
            />
            <span> · {t(`intelligence.basis.${source.basis}`)}</span>
            <details>
              <summary>{t("intelligence.sourceDetails")}</summary>
              <code>{source.snapshotHash}</code>
              <code>{source.resultPath}</code>
            </details>
          </li>
        ))}
      </ul>
    </li>
  );
}

export function IntelligenceCard({
  insight,
  data,
  campaign,
  onNavigateToAnalyzer,
}: {
  insight: Insight;
  data: CampaignIntelligenceDto;
  campaign: CampaignTrend;
  onNavigateToAnalyzer?: NavigateToAnalyzer;
}) {
  const { t } = useAppTranslation();
  const [expanded, setExpanded] = useState(false);
  const [technical, setTechnical] = useState(false);
  const evidenceId = useId();
  const technicalId = useId();
  const supported = supportedInsight(insight);
  const signals = supported
    ? insight.signalIds.flatMap((id) =>
        data.signals.filter((signal) => signal.id === id),
      )
    : [];
  const rootEvidenceIds = [
    ...insight.evidenceIds,
    ...signals.flatMap((signal) => signal.evidenceIds),
  ];
  const evidenceIds = new Set(rootEvidenceIds);
  // Include input facts, retaining backend order rather than inventing a presentation ranking.
  const byId = new Map(data.evidence.map((entry) => [entry.id, entry]));
  const visit = (id: string) => {
    for (const input of byId.get(id)?.inputEvidenceIds ?? []) {
      if (!evidenceIds.has(input)) {
        evidenceIds.add(input);
        visit(input);
      }
    }
  };
  rootEvidenceIds.forEach(visit);
  const evidence = data.evidence.filter((entry) => evidenceIds.has(entry.id));
  const params = {
    ...insight.messageParams,
    ...(typeof insight.messageParams.resource === "string"
      ? { resource: t(`economy.resources.${insight.messageParams.resource}`) }
      : {}),
    ...(typeof insight.messageParams.equipmentDefinition === "string"
      ? {
          equipment: formatEquipmentDefinition(
            insight.messageParams.equipmentDefinition,
          ),
        }
      : {}),
  };
  return (
    <article className="intelligence-card" data-catalog-id={insight.catalogId}>
      <span className={`intelligence-severity ${insight.severity}`}>
        {t(`intelligence.severity.${insight.severity}`)}
      </span>
      <h3>
        {supported
          ? t(`intelligence.titles.${insight.catalogId}`)
          : t("intelligence.unsupportedTitle")}
      </h3>
      <p>
        {supported
          ? t(insight.messageKey, params)
          : t("intelligence.unsupportedBody")}
      </p>
      <dl className="intelligence-facts">
        {signals.slice(0, 3).map((signal) => (
          <div key={signal.id}>
            <dt>
              <Metric metric={signal.metric} />
            </dt>
            <dd>
              <span>
                {rawEconomyValue(signal.summary.startValue)} →{" "}
                {rawEconomyValue(signal.summary.endValue)}
              </span>
              <span>
                {t("intelligence.delta")}: {signedDelta(signal.summary.delta)}
              </span>
            </dd>
          </div>
        ))}
      </dl>
      {signals
        .filter((signal) => signal.crossingBracket)
        .map((signal) => (
          <p key={signal.id} className="intelligence-crossing">
            {t(
              signal.type === "positive_to_negative"
                ? "intelligence.crossedBelow"
                : "intelligence.recoveredBetween",
            )}{" "}
            <Snapshot
              hash={signal.crossingBracket!.beforeHash}
              campaign={campaign}
              onNavigateToAnalyzer={onNavigateToAnalyzer}
            />
            {" → "}
            <Snapshot
              hash={signal.crossingBracket!.afterHash}
              campaign={campaign}
              onNavigateToAnalyzer={onNavigateToAnalyzer}
            />
          </p>
        ))}
      <button
        type="button"
        className="button button-secondary"
        aria-expanded={expanded}
        aria-controls={evidenceId}
        onClick={() => {
          setExpanded((value) => !value);
          setTechnical(false);
        }}
      >
        {t(
          expanded ? "intelligence.hideEvidence" : "intelligence.showEvidence",
        )}
      </button>
      {expanded && (
        <div id={evidenceId} className="intelligence-evidence">
          <h4>{t("intelligence.evidenceSummary")}</h4>
          <dl className="intelligence-facts intelligence-summary">
            {signals.map((signal) => (
              <div key={signal.id}>
                <dt>
                  <Metric metric={signal.metric} />
                </dt>
                <dd>
                  <span>
                    <Snapshot
                      hash={data.window.baseHash}
                      campaign={campaign}
                      onNavigateToAnalyzer={onNavigateToAnalyzer}
                    />{" "}
                    · {rawEconomyValue(signal.summary.startValue)}
                  </span>
                  <span>
                    <Snapshot
                      hash={data.window.targetHash}
                      campaign={campaign}
                      onNavigateToAnalyzer={onNavigateToAnalyzer}
                    />{" "}
                    · {rawEconomyValue(signal.summary.endValue)}
                  </span>
                  <span>
                    {t("intelligence.delta")}:{" "}
                    {signedDelta(signal.summary.delta)}
                  </span>
                </dd>
              </div>
            ))}
          </dl>
          {supported && (
            <p>
              {insight.catalogId === "INDUSTRY_ALLOCATION_EXPANSION"
                ? t("intelligence.bothIncreased")
                : t(insight.messageKey, params)}
            </p>
          )}
          <p>
            {t("intelligence.qualityLabel")}:{" "}
            {t(`intelligence.confidence.${insight.confidence.level}`)}
          </p>
          <button
            type="button"
            className="button button-secondary"
            aria-expanded={technical}
            aria-controls={technicalId}
            onClick={() => setTechnical((value) => !value)}
          >
            {t(
              technical
                ? "intelligence.hideTechnical"
                : "intelligence.showTechnical",
            )}
          </button>
          {technical && (
            <div id={technicalId} className="intelligence-technical">
              <h4>{t("intelligence.technicalEvidence")}</h4>
              <Qualifiers
                codes={[...insight.qualifiers, ...insight.confidence.reasons]}
                technical
              />
              <ol>
                {evidence.map((entry) => (
                  <EvidenceRecord
                    key={entry.id}
                    entry={entry}
                    campaign={campaign}
                    onNavigateToAnalyzer={onNavigateToAnalyzer}
                  />
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </article>
  );
}

export function IntelligenceCoverage({
  data,
  campaign,
}: {
  data: CampaignIntelligenceDto;
  campaign: CampaignTrend;
}) {
  const { t } = useAppTranslation();
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const groups = groupCoverage(data.coverageIssues);
  const limits = generalLimits(data);
  if (!limits.length && !data.coverageIssues.length) return null;
  return (
    <section className="intelligence-coverage">
      <h3>{t("intelligence.coverage")}</h3>
      {!!limits.length && (
        <div className="intelligence-general">
          <h4>{t("intelligence.generalLimits")}</h4>
          <Qualifiers codes={limits} />
        </div>
      )}
      {!!groups.length && (
        <>
          <h4>{t("intelligence.metricCoverage")}</h4>
          <div className="intelligence-coverage-groups">
            {groups.map((group) => (
              <div
                key={`${group.domain}:${group.reason}`}
                className="intelligence-coverage-group"
              >
                <strong>{t(`intelligence.domains.${group.domain}`)}</strong>
                {group.domain === "economy" &&
                group.reason === "metric_legacy" ? (
                  <p>{t("intelligence.legacyEconomy")}</p>
                ) : (
                  <Qualifiers codes={[group.reason]} />
                )}
                <p>
                  {t("intelligence.observationCount", {
                    count: group.issues.length,
                  })}
                </p>
                {!!group.definitions.size && (
                  <p>
                    {t("intelligence.definitionCount", {
                      count: group.definitions.size,
                    })}
                  </p>
                )}
                {!group.definitions.size && (
                  <p>
                    {t("intelligence.identityCount", {
                      count: group.identities.size,
                    })}
                  </p>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {!!data.coverageIssues.length && (
        <>
          <button
            type="button"
            className="button button-secondary"
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => setExpanded((value) => !value)}
          >
            {t(
              expanded
                ? "intelligence.hideAffected"
                : "intelligence.showAffected",
            )}
          </button>
          {expanded && (
            <div id={id} className="intelligence-affected">
              <ul>
                {data.coverageIssues.map((issue, index) => (
                  <li key={index}>
                    {issue.metric && <Metric metric={issue.metric} />}
                    {issue.metric && (
                      <code className="intelligence-definition">
                        {metricIdentity(issue.metric)}
                      </code>
                    )}
                    {issue.snapshotHash && (
                      <>
                        {" "}
                        ·{" "}
                        <Snapshot
                          hash={issue.snapshotHash}
                          campaign={campaign}
                        />
                      </>
                    )}
                    <Qualifiers codes={[issue.code]} technical />
                    {issue.metric && (
                      <Qualifiers
                        technical
                        codes={data.series
                          .filter(
                            (series) =>
                              metricIdentity(series.key) ===
                              metricIdentity(issue.metric!),
                          )
                          .flatMap((series) =>
                            series.observations
                              .filter(
                                (observation) =>
                                  observation.snapshotHash ===
                                  issue.snapshotHash,
                              )
                              .flatMap((observation) => observation.qualifiers),
                          )}
                      />
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}

type CampaignIntelligenceProps = {
  campaign: CampaignTrend;
  countryTag: string;
  onNavigateToAnalyzer?: NavigateToAnalyzer;
};

const intelligenceViews = ["insights", "timeline"] as const;
type IntelligenceView = (typeof intelligenceViews)[number];

export function CampaignIntelligence(props: CampaignIntelligenceProps) {
  const { campaign, countryTag, onNavigateToAnalyzer } = props;
  const { t } = useAppTranslation();
  const id = useId();
  const [view, setView] = useState<IntelligenceView>("insights");
  const tabId = (name: IntelligenceView) => `${id}-tab-${name}`;
  const panelId = (name: IntelligenceView) => `${id}-panel-${name}`;
  const handleTabKey = (event: KeyboardEvent<HTMLButtonElement>, name: IntelligenceView) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    let next: IntelligenceView;
    switch (event.key) {
      case "Home": next = "insights"; break;
      case "End": next = "timeline"; break;
      case "ArrowLeft":
      case "ArrowRight": next = name === "insights" ? "timeline" : "insights"; break;
      default: return;
    }
    event.preventDefault();
    event.currentTarget.ownerDocument.getElementById(tabId(next))?.focus();
  };

  return (
    <section className="panel campaign-intelligence" aria-labelledby={`${id}-title`}>
      <div className="campaign-section-heading">
        <div>
          <h2 id={`${id}-title`}>{t("intelligence.title")}</h2>
          <p>
            {view === "insights" && (
              <>{countryTag ? countryFullName(countryTag) : t("common.selectCountry")} · </>
            )}
            {t("intelligence.snapshotCount", { count: campaign.snapshots.length })}
          </p>
        </div>
      </div>
      <div className="tab-bar intelligence-tabs" role="tablist" aria-label={t("intelligence.viewsLabel")}>
        {intelligenceViews.map((name) => (
          <button
            key={name}
            id={tabId(name)}
            type="button"
            className={`tab-btn${view === name ? " active" : ""}`}
            role="tab"
            aria-selected={view === name}
            aria-controls={panelId(name)}
            tabIndex={view === name ? 0 : -1}
            onFocus={() => setView(name)}
            onClick={(event) => {
              event.currentTarget.focus();
              setView(name);
            }}
            onKeyDown={(event) => handleTabKey(event, name)}
          >
            {t(`intelligence.views.${name}`)}
          </button>
        ))}
      </div>
      <div
        className="intelligence-view"
        id={panelId("insights")}
        role="tabpanel"
        aria-labelledby={tabId("insights")}
        tabIndex={0}
        hidden={view !== "insights"}
      >
        <CampaignInsights {...props} visible={view === "insights"} />
      </div>
      <div
        className="intelligence-view"
        id={panelId("timeline")}
        role="tabpanel"
        aria-labelledby={tabId("timeline")}
        tabIndex={0}
        hidden={view !== "timeline"}
      >
        {view === "timeline" && (
          <CampaignTimeline campaign={campaign} onNavigateToAnalyzer={onNavigateToAnalyzer} />
        )}
      </div>
    </section>
  );
}

function CampaignInsights({
  campaign,
  countryTag,
  onNavigateToAnalyzer,
  visible,
}: CampaignIntelligenceProps & { visible: boolean }) {
  const { t } = useAppTranslation();
  const defaults = useMemo(
    () => defaultIntelligenceWindow(campaign),
    [campaign],
  );
  const [selection, setSelection] = useState({
    campaignKey: campaign.key,
    ...defaults,
  });
  const current =
    selection.campaignKey === campaign.key
      ? selection
      : { campaignKey: campaign.key, ...defaults };
  const { baseHash, targetHash } = current;
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    data?: CampaignIntelligenceDto;
    error?: "unavailable" | "failed" | "invalid";
  } | null>(null);
  const knownCampaign =
    campaign.relationship === "known" &&
    /^campaign:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      campaign.key,
    );
  const available = (hash: string) =>
    /^[a-f0-9]{64}$/.test(hash) &&
    campaign.snapshots.some((s) => s.hash === hash);
  const hasEndpoints = available(baseHash) && available(targetHash);
  const canCompare = knownCampaign && hasEndpoints && baseHash !== targetHash;
  const ready =
    knownCampaign &&
    /^[A-Z][A-Z0-9]{2}$/.test(countryTag) &&
    campaign.snapshots.some((snapshot) =>
      snapshot.countries.some((country) => country.tag === countryTag),
    ) &&
    hasEndpoints;
  const requestKey = JSON.stringify([
    campaign.key,
    countryTag,
    baseHash,
    targetHash,
    revision,
  ]);
  const active = ready && result?.key === requestKey ? result : null;
  const data = active?.data;

  useEffect(() => {
    // Runs after the cards commit. Unknown/unsupported catalog messages and an
    // empty coverage-only section are not displayed insights for activation.
    if (!visible || !data?.window.temporalEligible || !data.insights.some(supportedInsight))
      return;
    void trackCampaignReview(
      "intelligence",
      data.window.baseHash,
      data.window.targetHash,
    );
  }, [data, visible]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    setResult(null);
    void (async () => {
      try {
        const query = new URLSearchParams({
          campaignKey: campaign.key,
          countryTag,
          baseHash,
          targetHash,
        });
        const response = await apiFetch(`/api/analyze/intelligence?${query}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setResult({
            key: requestKey,
            error:
              response.status === 404
                ? "unavailable"
                : response.status === 400
                  ? "invalid"
                  : "failed",
          });
          return;
        }
        const body: unknown = await response.json();
        if (controller.signal.aborted) return;
        if (
          !isCampaignIntelligenceDto(body) ||
          body.window.campaignKey !== campaign.key ||
          body.window.countryTag !== countryTag ||
          body.window.baseHash !== baseHash ||
          body.window.targetHash !== targetHash
        )
          throw new Error("Invalid intelligence response");
        setResult({ key: requestKey, data: body });
      } catch {
        if (!controller.signal.aborted)
          setResult({ key: requestKey, error: "failed" });
      }
    })();
    return () => controller.abort();
  }, [campaign, countryTag, baseHash, targetHash, ready, requestKey]);

  const setEndpoint = (endpoint: "baseHash" | "targetHash", hash: string) =>
    setSelection({ ...current, [endpoint]: hash });
  const incomplete = data?.summaries.some(
    (summary) => summary.startValue === null || summary.endValue === null,
  );
  return (
    <>
      <p className="intelligence-note">{t("intelligence.disclaimer")}</p>
      <div className="intelligence-window">
        {(["baseHash", "targetHash"] as const).map((endpoint) => (
          <label className="field compact-field" key={endpoint}>
            <span>
              {t(
                endpoint === "baseHash"
                  ? "intelligence.from"
                  : "intelligence.to",
              )}
            </span>
            <select
              value={current[endpoint]}
              onChange={(event) => setEndpoint(endpoint, event.target.value)}
              disabled={!knownCampaign}
            >
              <option value="">{t("intelligence.selectSnapshot")}</option>
              {campaign.snapshots.map((snapshot) => (
                <option key={snapshot.hash} value={snapshot.hash}>
                  {intelligenceDay(snapshot.gameDate) !== null
                    ? formatHoi4Date(`${snapshot.gameDate}.0`)
                    : t("common.unknown")}{" "}
                  · {snapshot.fileName} · {snapshot.hash.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      {onNavigateToAnalyzer && knownCampaign && (
        <div className="intelligence-comparison-action">
          <button
            type="button"
            className="button button-secondary"
            disabled={!canCompare}
            onClick={() => {
              if (canCompare) {
                onNavigateToAnalyzer({ target: "comparison", baseHash, targetHash });
              }
            }}
          >
            {t("intelligence.openComparison")}
          </button>
          {hasEndpoints && baseHash === targetHash && (
            <p className="micro-copy" role="status">
              {t("intelligence.chooseDistinctSnapshots")}
            </p>
          )}
        </div>
      )}
      {!knownCampaign ? (
        <p role="status">{t("intelligence.unknownCampaign")}</p>
      ) : !ready ? (
        <p role="status">
          {t(
            defaults.baseHash
              ? "intelligence.selectWindow"
              : "intelligence.insufficientHistory",
          )}
        </p>
      ) : !active ? (
        <p role="status">{t("intelligence.loading")}</p>
      ) : active.error ? (
        <div role="alert">
          <p>{t(`intelligence.errors.${active.error}`)}</p>
          <button
            className="button button-secondary"
            type="button"
            onClick={() => setRevision((value) => value + 1)}
          >
            {t("common.retry")}
          </button>
        </div>
      ) : (
        data && (
          <>
            {!data.window.temporalEligible ? (
              <div role="status" className="intelligence-suppressed">
                <strong>{t("intelligence.ineligible")}</strong>
                <Qualifiers codes={data.window.suppressionReasons} />
              </div>
            ) : !data.insights.length ? (
              <p role="status">
                {t(
                  incomplete ? "intelligence.incomplete" : "intelligence.empty",
                )}
              </p>
            ) : (
              <div className="intelligence-cards">
                {data.insights.map((insight) => (
                  <IntelligenceCard
                    key={insight.id}
                    insight={insight}
                    data={data}
                    campaign={campaign}
                    onNavigateToAnalyzer={onNavigateToAnalyzer}
                  />
                ))}
              </div>
            )}
            <IntelligenceCoverage data={data} campaign={campaign} />
            <small className="intelligence-version">
              {t("intelligence.algorithm", { version: data.algorithmVersion })}
            </small>
          </>
        )
      )}
    </>
  );
}
