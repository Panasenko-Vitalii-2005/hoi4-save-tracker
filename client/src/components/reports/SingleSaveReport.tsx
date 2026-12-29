import { useMemo } from "react";
import type { AnalyzeResult } from "@/types";
import {
  buildSingleSaveExport,
  prettyJson,
  singleSaveCsv,
  singleSaveExportFilename,
  type SingleSaveExportContext,
} from "@/lib/data-export";
import { useAppTranslation } from "@/i18n";
import { industryMetricValue } from "@/lib/industry-metrics";
import { countryFullName } from "@/lib/utils";
import { ReportMetric, ReportShell } from "./ReportShell";
import {
  formatReportDate,
  formatReportNumber,
} from "./report-utils";

export interface SingleSaveReportContext extends SingleSaveExportContext {
  playerCountryTag?: string | null;
}

export function SingleSaveReport({
  result,
  context,
  onBack,
}: {
  result: AnalyzeResult;
  context: SingleSaveReportContext;
  onBack: () => void;
}) {
  const { t } = useAppTranslation();
  const playerCountry = useMemo(
    () =>
      context.playerCountryTag
        ? result.by_country.find(
            ({ tag }) => tag === context.playerCountryTag,
          ) ?? null
        : null,
    [context.playerCountryTag, result.by_country],
  );
  const majorCountries = useMemo(
    () =>
      [...result.by_country]
        .sort(
          (left, right) =>
            right.manpowerInField - left.manpowerInField ||
            countryFullName(left.tag).localeCompare(countryFullName(right.tag)),
        )
        .slice(0, 10),
    [result.by_country],
  );
  const reportName = playerCountry
    ? t("report.single.countryTitle", { country: countryFullName(playerCountry.tag) })
    : t("report.single.title");
  const countryLabel = playerCountry
    ? `${countryFullName(playerCountry.tag)} (${playerCountry.tag})`
    : null;

  return (
    <ReportShell
      eyebrow={t("report.single.eyebrow")}
      title={reportName}
      subtitle={formatReportDate(result.game_date)}
      metadata={
        <>
          {context.fileName && <span>{context.fileName}</span>}
          {countryLabel && <span>{t("report.single.playerCountryMetadata", { country: countryLabel })}</span>}
        </>
      }
      onBack={onBack}
      createCsv={() => ({
        content: singleSaveCsv(result, context),
        filename: singleSaveExportFilename(result.game_date, "csv"),
      })}
      createJson={() => ({
        content: prettyJson(buildSingleSaveExport(result, context)),
        filename: singleSaveExportFilename(result.game_date, "json"),
      })}
    >
      <section className="report-section report-introduction">
        <h2>{t("report.single.summary")}</h2>
        <p>
          {t("report.single.summaryText", {
            countries: formatReportNumber(result.active_countries),
            divisions: formatReportNumber(result.totals.divisions),
            manpower: formatReportNumber(result.totals.manpowerInField, true), date: result.game_date,
          })}
        </p>
      </section>

      <section className="report-section" aria-labelledby="world-overview-title">
        <div className="report-section-heading">
          <div>
            <span className="eyebrow">{t("report.single.globalSnapshot")}</span>
            <h2 id="world-overview-title">{t("report.single.worldOverview")}</h2>
          </div>
        </div>
        <div className="report-metric-grid">
          <ReportMetric
            label={t("report.single.activeCountries")}
            value={formatReportNumber(result.active_countries)}
          />
          <ReportMetric
            label={t("report.single.divisions")}
            value={formatReportNumber(result.totals.divisions)}
          />
          <ReportMetric
            label={t("report.single.manpowerInField")}
            value={formatReportNumber(result.totals.manpowerInField, true)}
            exact={formatReportNumber(result.totals.manpowerInField)}
          />
          <ReportMetric
            label={t("report.single.aircraft")}
            value={formatReportNumber(result.totals.aircraft, true)}
            exact={formatReportNumber(result.totals.aircraft)}
          />
          <ReportMetric
            label={t("report.single.ships")}
            value={formatReportNumber(result.totals.ships)}
          />
          <ReportMetric
            label={t("report.single.navalLosses")}
            value={formatReportNumber(result.navalLosses?.length ?? 0)}
          />
        </div>
      </section>

      <section className="report-section" aria-labelledby="industry-title">
        <div className="report-section-heading">
          <div>
            <span className="eyebrow">
              {t(playerCountry ? "report.single.playerCountry" : "report.single.globalTotals")}
            </span>
            <h2 id="industry-title">{t("report.single.industry")}</h2>
          </div>
          <p>{countryLabel ?? t("report.single.playerUnavailable")}</p>
        </div>
        <div className="report-metric-grid report-metric-grid-compact">
          <ReportMetric
            label={t("report.single.militaryFactories")}
            value={formatReportNumber(
              industryMetricValue(playerCountry ?? result.totals, "effectiveMilitaryFactories"),
            )}
          />
          <ReportMetric
            label={t("report.single.civilianFactories")}
            value={formatReportNumber(
              industryMetricValue(playerCountry ?? result.totals, "effectiveCivilianFactories"),
            )}
          />
          <ReportMetric
            label={t("report.single.dockyards")}
            value={formatReportNumber(
              industryMetricValue(playerCountry ?? result.totals, "effectiveDockyards"),
            )}
          />
        </div>
        {!playerCountry && (
          <p className="report-note">
            {t("report.single.worldTotalsNote")}
          </p>
        )}
      </section>

      {playerCountry && (
        <section
          className="report-section"
          aria-labelledby="player-military-title"
        >
          <div className="report-section-heading">
            <div>
              <span className="eyebrow">{t("report.single.currentForces")}</span>
              <h2 id="player-military-title">{countryFullName(playerCountry.tag)}</h2>
            </div>
          </div>
          <div className="report-metric-grid">
            <ReportMetric
              label={t("report.single.divisions")}
              value={formatReportNumber(playerCountry.divisions)}
            />
            <ReportMetric
              label={t("report.single.manpowerInField")}
              value={formatReportNumber(playerCountry.manpowerInField, true)}
              exact={formatReportNumber(playerCountry.manpowerInField)}
            />
            <ReportMetric
              label={t("report.single.aircraft")}
              value={formatReportNumber(playerCountry.aircraft)}
            />
            <ReportMetric
              label={t("report.single.ships")}
              value={formatReportNumber(playerCountry.ships)}
            />
            <ReportMetric
              label={t("report.single.casualties")}
              value={formatReportNumber(
                playerCountry.calculatedWarCasualtiesTotal,
                true,
              )}
              exact={formatReportNumber(
                playerCountry.calculatedWarCasualtiesTotal,
              )}
            />
          </div>
        </section>
      )}

      <section className="report-section" aria-labelledby="major-countries-title">
        <div className="report-section-heading">
          <div>
            <span className="eyebrow">{t("report.single.ranking")}</span>
            <h2 id="major-countries-title">{t("report.single.majorCountries")}</h2>
          </div>
          <p>{t("report.single.topCountries", { count: majorCountries.length })}</p>
        </div>
        <div className="report-table-wrap" role="region" tabIndex={0}>
          <table className="report-table">
            <thead>
              <tr>
                <th scope="col">{t("report.single.country")}</th>
                <th scope="col" className="num">{t("report.single.manpower")}</th>
                <th scope="col" className="num">{t("report.single.divisions")}</th>
                <th scope="col" className="num">{t("report.single.aircraft")}</th>
                <th scope="col" className="num">{t("report.single.ships")}</th>
                <th scope="col" className="num">{t("report.single.mil")}</th>
                <th scope="col" className="num">{t("report.single.civ")}</th>
                <th scope="col" className="num">{t("report.single.dockyards")}</th>
              </tr>
            </thead>
            <tbody>
              {majorCountries.map((country) => (
                <tr key={country.tag}>
                  <th scope="row">
                    {countryFullName(country.tag)} <small>{country.tag}</small>
                  </th>
                  <td className="num">
                    {formatReportNumber(country.manpowerInField)}
                  </td>
                  <td className="num">{formatReportNumber(country.divisions)}</td>
                  <td className="num">{formatReportNumber(country.aircraft)}</td>
                  <td className="num">{formatReportNumber(country.ships)}</td>
                  <td className="num">
                    {formatReportNumber(industryMetricValue(country, "effectiveMilitaryFactories"))}
                  </td>
                  <td className="num">
                    {formatReportNumber(industryMetricValue(country, "effectiveCivilianFactories"))}
                  </td>
                  <td className="num">
                    {formatReportNumber(country.effectiveDockyards)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </ReportShell>
  );
}
