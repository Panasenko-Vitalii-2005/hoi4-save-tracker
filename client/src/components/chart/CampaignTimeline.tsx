import { Fragment, useId, useMemo } from "react";
import {
  formatReportDate,
  formatReportDelta,
  formatReportNumber,
} from "@/components/reports/report-utils";
import { useAppTranslation } from "@/i18n";
import { buildCampaignTimeline } from "@/lib/campaign-timeline";
import type { CampaignTimelineInterval, TimelineChange } from "@/lib/campaign-timeline";
import { formatCountryDisplayName } from "@/lib/utils";
import type { CampaignSnapshotNavigation, CampaignTrend } from "@/types/campaign-trends";

type NavigateToAnalyzer = (destination: CampaignSnapshotNavigation) => void;

function ChangeEntry({ change }: { change: TimelineChange }) {
  const { t } = useAppTranslation();
  return (
    <li className="intelligence-timeline-change">
      <h4>{t(change.labelKey)}</h4>
      <p>
        {change.countryTag === null
          ? t("changeHighlights.world")
          : formatCountryDisplayName(change.countryTag)}
        {" · "}
        {t(`intelligence.timeline.categories.${change.category}`)}
      </p>
      <dl>
        <div>
          <dt>{t("intelligence.timeline.before")}</dt>
          <dd>{formatReportNumber(change.before)}</dd>
        </div>
        <div>
          <dt>{t("intelligence.timeline.after")}</dt>
          <dd>{formatReportNumber(change.after)}</dd>
        </div>
        <div>
          <dt>{t("intelligence.delta")}</dt>
          <dd>{formatReportDelta(change.delta)}</dd>
        </div>
      </dl>
    </li>
  );
}

function IntervalEntry({
  interval,
  onNavigateToAnalyzer,
}: {
  interval: CampaignTimelineInterval;
  onNavigateToAnalyzer?: NavigateToAnalyzer;
}) {
  const { t } = useAppTranslation();
  const headingId = useId();
  const [baseHash] = interval.before.snapshotHashes;
  const [targetHash] = interval.after.snapshotHashes;
  const canCompare = interval.state !== "ambiguous_date" &&
    /^[a-f0-9]{64}$/.test(baseHash) && /^[a-f0-9]{64}$/.test(targetHash);

  return (
    <li className="intelligence-timeline-interval">
      <div className="intelligence-timeline-interval-header">
        <h3 id={headingId}>
          {t("intelligence.timeline.interval", {
            from: formatReportDate(interval.before.gameDate),
            to: formatReportDate(interval.after.gameDate),
          })}
        </h3>
        {onNavigateToAnalyzer && interval.state !== "ambiguous_date" && (
          canCompare ? (
            <button
              type="button"
              className="button button-secondary"
              aria-describedby={headingId}
              onClick={() => onNavigateToAnalyzer({ target: "comparison", baseHash, targetHash })}
            >
              {t("intelligence.openComparison")}
            </button>
          ) : (
            <span className="micro-copy">{t("intelligence.sourceUnavailable")}</span>
          )
        )}
      </div>
      {interval.state === "ready" ? (
        <ul className="intelligence-timeline-changes" role="list">
          {interval.changes.map((change) => <ChangeEntry key={change.id} change={change} />)}
        </ul>
      ) : (
        <p>{t(`intelligence.timeline.intervals.${interval.state}`)}</p>
      )}
      {(interval.state === "ready" || interval.state === "no_changes") && interval.excludedCount > 0 && (
        <p className="micro-copy">{t("intelligence.timeline.partial")}</p>
      )}
    </li>
  );
}

export function CampaignTimeline({
  campaign,
  onNavigateToAnalyzer,
}: {
  campaign: CampaignTrend;
  onNavigateToAnalyzer?: NavigateToAnalyzer;
}) {
  const { t } = useAppTranslation();
  const { days, intervals, issues, state } = useMemo(() => buildCampaignTimeline([campaign]), [campaign]);
  const fileNames = useMemo(
    () => new Map(campaign.snapshots.map(({ hash, fileName }) => [hash, fileName])),
    [campaign],
  );
  const snapshotIssues = issues.flatMap(
    (issue) => "snapshotHash" in issue && issue.code !== "duplicate_snapshot" ? [issue] : [],
  );

  return (
    <>
      {state === "ready" ? (
        <p className="intelligence-note">{t("intelligence.timeline.description")}</p>
      ) : (
        <p role="status">
          {t(campaign.snapshots.length === 0 && state === "insufficient_snapshots"
            ? "intelligence.timeline.empty"
            : `intelligence.timeline.states.${state}`)}
        </p>
      )}
      {days.length > 0 && (
        <ol className="intelligence-timeline" role="list" aria-label={t("intelligence.timeline.sequence")}>
          {days.map((day, index) => (
            <Fragment key={day.gameDate}>
              <li className="intelligence-timeline-day">
                <h3>{formatReportDate(day.gameDate)}</h3>
                <ul>
                  {day.snapshotHashes.map((hash) => (
                    <li key={hash}>
                      {fileNames.get(hash)} <code title={hash}>{hash.slice(0, 8)}</code>
                    </li>
                  ))}
                </ul>
                {day.snapshotHashes.length > 1 && (
                  <p className="micro-copy">{t("intelligence.timeline.sameDay")}</p>
                )}
              </li>
              {intervals[index] && (
                <IntervalEntry
                  interval={intervals[index]}
                  onNavigateToAnalyzer={onNavigateToAnalyzer}
                />
              )}
            </Fragment>
          ))}
        </ol>
      )}
      {snapshotIssues.length > 0 && (
        <ul className="intelligence-timeline-issues">
          {snapshotIssues.map(({ code, snapshotHash }) => (
            <li key={`${code}-${snapshotHash}`}>
              {t(`intelligence.timeline.issues.${code}`, {
                snapshot: fileNames.get(snapshotHash) || snapshotHash.slice(0, 8),
              })}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
