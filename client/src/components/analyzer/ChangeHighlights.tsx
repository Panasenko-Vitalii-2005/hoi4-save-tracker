import { useMemo } from "react";
import { useAppTranslation, appLocale } from "@/i18n";
import type { AnalysisComparisonDto } from "@/types/analysis-comparison";
import { buildChangeHighlights, HIGHLIGHT_METRICS } from "@/lib/change-highlights";
import { formatReportNumber, formatReportDelta } from "@/components/reports/report-utils";
import { CountryDisplay } from "./CountryDisplay";
import "./ChangeHighlights.css";

export function ChangeHighlights({ data }: { data: AnalysisComparisonDto }) {
  const { t } = useAppTranslation();
  const result = useMemo(() => buildChangeHighlights(data), [data]);
  const percent = (value: number) => new Intl.NumberFormat(appLocale(), {
    style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 2,
  }).format(value / 100);
  return (
    <section className="change-highlights" aria-label={t("changeHighlights.title")}>
      <h3>{t("changeHighlights.title")}</h3>
      <p className="micro-copy">{t("changeHighlights.description")}</p>
      {(data.context.campaignCompatibility !== "same" || data.context.gameVersionCompatibility !== "same" || data.context.chronology === "unknown") && (
        <p className="micro-copy" role="note">{t("changeHighlights.limitations")}</p>
      )}
      {result.state === "ready" ? (
        <ul className="change-highlights-list">
          {result.highlights.map((highlight) => (
            <li key={highlight.id} data-metric={highlight.metric} data-country={highlight.countryTag ?? "world"}>
              <span className="change-highlights-country">
                {highlight.countryTag ? <CountryDisplay tag={highlight.countryTag} /> : t("changeHighlights.world")}
              </span>
              <h4>{t(highlight.labelKey)}</h4>
              <p className={`change-highlights-delta ${highlight.direction}`}>
                <span aria-hidden="true">{highlight.direction === "increase" ? "↑" : "↓"} </span>
                {formatReportDelta(highlight.delta)}
                {highlight.percentage !== null && <span> ({percent(highlight.percentage)})</span>}
              </p>
              <span>{t(`changeHighlights.${highlight.direction}`)}</span>
              {highlight.transition && <span>{t(`changeHighlights.${highlight.transition}`)}</span>}
              <p className="change-highlights-basis">
                {t("compare.base")}: {formatReportNumber(highlight.before)} → {t("compare.target")}: {formatReportNumber(highlight.after)}
              </p>
              <small>{t("changeHighlights.score", { value: formatReportNumber(Number(highlight.ranking.score.toFixed(2))) })}</small>
            </li>
          ))}
        </ul>
      ) : <p role="status">{t(`changeHighlights.states.${result.state}`)}</p>}
      {result.excludedCount > 0 && <p className="micro-copy">{t("changeHighlights.excluded")}</p>}
      <details className="change-highlights-method">
        <summary>{t("changeHighlights.method")}</summary>
        <p>{t("changeHighlights.policy")}</p>
        <ul>{HIGHLIGHT_METRICS.map(({ id, scale }) => (
          <li key={id}>{t(`changeHighlights.metrics.${id}`)}: {formatReportNumber(scale)}</li>
        ))}</ul>
        <p>{t("changeHighlights.scope")}</p>
      </details>
    </section>
  );
}
