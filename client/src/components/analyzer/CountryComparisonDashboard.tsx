import { lazy, Suspense, useId, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import type { CountryStats } from "@/types";
import { useAppTranslation } from "@/i18n";
import { usePlotTheme } from "@/hooks/usePlotTheme";
import { formatCountryDisplayName } from "@/lib/countryNames";
import { formatReportNumber } from "@/components/reports/report-utils";
import {
  COUNTRY_COMPARISON_LIMIT,
  COUNTRY_COMPARISON_METRICS,
  comparisonCountryLookup,
  countryComparisonRows,
  defaultComparisonPreferences,
  type CountryComparisonPreferences,
  type CountryComparisonMetric,
  type CountryComparisonSort,
} from "@/lib/country-comparison";
import { CountryDisplay } from "./CountryDisplay";
import "./CountryComparisonDashboard.css";

const Plot = lazy(() => import("react-plotly.js"));

export function CountryComparisonDashboard({
  countries,
  active = true,
  preferences,
  onPreferencesChange,
}: {
  countries: readonly CountryStats[];
  active?: boolean;
  preferences?: CountryComparisonPreferences;
  onPreferencesChange?: Dispatch<SetStateAction<CountryComparisonPreferences>>;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const theme = usePlotTheme();
  const lookup = useMemo(() => comparisonCountryLookup(countries), [countries]);
  const [localPreferences, setLocalPreferences] = useState(() => defaultComparisonPreferences(countries));
  const { selected, metric, sort, search, helpOpen } = preferences ?? localPreferences;
  const setPreferences = onPreferencesChange ?? setLocalPreferences;
  const updatePreferences = (patch: Partial<CountryComparisonPreferences>) =>
    setPreferences((current) => ({ ...current, ...patch }));
  const selectedTags = useMemo(() => selected.filter((tag) => lookup.has(tag)), [lookup, selected]);
  const choices = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return [...lookup.keys()].filter((tag) =>
      formatCountryDisplayName(tag).toLocaleLowerCase().includes(query),
    ).sort();
  }, [lookup, search]);
  const rows = useMemo(() => countryComparisonRows(lookup, selectedTags, metric, sort),
    [lookup, selectedTags, metric, sort]);
  const chartRows = rows.filter((row) => row.values[metric] !== null);
  const chartLabels = chartRows.map(({ tag }) => formatCountryDisplayName(tag));
  const atLimit = selectedTags.length >= COUNTRY_COMPARISON_LIMIT;
  const remove = (tag: string) => setPreferences((current) => ({ ...current, selected: current.selected.filter((value) => value !== tag) }));

  // Analyzer-owned preferences survive report unmounts; standalone usage keeps local state.
  // Do not mount Plotly while the comparison is inactive or its container is hidden.
  if (!active) return null;
  if (!lookup.size) return <section className="panel country-comparison" role="status">{t("countryComparison.noCountries")}</section>;

  return (
    <div className="country-comparison">
      <section className="panel country-comparison-selection" aria-label={t("countryComparison.selector")}>
        <fieldset>
          <legend>{t("countryComparison.selector")}</legend>
          <label className="compact-field" htmlFor={`${id}-search`}>
            {t("countryComparison.search")}
            <input id={`${id}-search`} type="search" value={search}
              onChange={(event) => updatePreferences({ search: event.target.value })} />
          </label>
          <p className="micro-copy" role="status" aria-live="polite">
            {t(atLimit ? "countryComparison.limitReached" : "countryComparison.selectionCount", {
              count: selectedTags.length, max: COUNTRY_COMPARISON_LIMIT,
            })}
          </p>
          <div className="country-comparison-options">
            {choices.map((tag) => (
              <label key={tag}>
                <input type="checkbox" checked={selectedTags.includes(tag)}
                  disabled={atLimit && !selectedTags.includes(tag)}
                  aria-label={t("countryComparison.selectCountry", { country: formatCountryDisplayName(tag) })}
                  onChange={(event) => {
                    if (!event.target.checked) return remove(tag);
                    setPreferences((current) => current.selected.includes(tag) || current.selected.length >= COUNTRY_COMPARISON_LIMIT
                      ? current : { ...current, selected: [...current.selected, tag] });
                  }} />
                <CountryDisplay tag={tag} />
              </label>
            ))}
            {!choices.length && <p role="status">{t("countryComparison.noMatches")}</p>}
          </div>
        </fieldset>
        <ul className="country-comparison-selected" aria-label={t("countryComparison.selectedCountries")}>
          {selectedTags.map((tag) => (
            <li key={tag}>
              <CountryDisplay tag={tag} />
              <button type="button" className="button button-secondary"
                aria-label={t("countryComparison.removeCountry", { country: formatCountryDisplayName(tag) })}
                onClick={() => remove(tag)}>{t("countryComparison.remove")}</button>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel country-comparison-results" aria-label={t("countryComparison.matrix")}>
        <div className="country-comparison-controls">
          <label className="compact-field" htmlFor={`${id}-metric`}>
            {t("countryComparison.chartMetric")}
            <select id={`${id}-metric`} value={metric}
              onChange={(event) => updatePreferences({ metric: event.target.value as CountryComparisonMetric })}>
              {COUNTRY_COMPARISON_METRICS.map((key) => <option key={key} value={key}>{t(`countryComparison.metrics.${key}`)}</option>)}
            </select>
          </label>
          <label className="compact-field" htmlFor={`${id}-sort`}>
            {t("countryComparison.sort")}
            <select id={`${id}-sort`} value={sort}
              onChange={(event) => updatePreferences({ sort: event.target.value as CountryComparisonSort })}>
              {(["name-asc", "name-desc", "value-asc", "value-desc"] as const).map((key) => (
                <option key={key} value={key}>{t(`countryComparison.sortModes.${key}`)}</option>
              ))}
            </select>
          </label>
        </div>
        {!rows.length ? <p role="status">{t("countryComparison.noSelection")}</p> : (
          <>
            <div className="table-wrap country-comparison-scroll" role="region" tabIndex={0}
              aria-label={t("countryComparison.matrix")}>
              <table className="recent-table country-comparison-matrix">
                <caption>{t("countryComparison.matrix")}</caption>
                <thead><tr><th scope="col">{t("countryComparison.metric")}</th>
                  {rows.map(({ tag }) => <th key={tag} scope="col" data-country={tag}><CountryDisplay tag={tag} /></th>)}
                </tr></thead>
                <tbody>{COUNTRY_COMPARISON_METRICS.map((key) => (
                  <tr key={key} data-metric={key}>
                    <th scope="row" title={t(`countryComparison.explanations.${key}`)}>{t(`countryComparison.metrics.${key}`)}</th>
                    {rows.map((row) => <td key={row.tag} data-country={row.tag}>
                      {row.values[key] === null ? t("countryComparison.unavailable") : formatReportNumber(row.values[key])}
                    </td>)}
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <details className="country-comparison-help" open={helpOpen}
              onToggle={(event) => {
                const open = event.currentTarget.open;
                setPreferences((current) => current.helpOpen === open ? current : { ...current, helpOpen: open });
              }}>
              <summary>{t("countryComparison.metricHelp")}</summary>
              <dl>{COUNTRY_COMPARISON_METRICS.map((key) => <div key={key}>
                <dt>{t(`countryComparison.metrics.${key}`)}</dt><dd>{t(`countryComparison.explanations.${key}`)}</dd>
              </div>)}</dl>
            </details>
            <h3>{t("countryComparison.chartTitle", { metric: t(`countryComparison.metrics.${metric}`) })}</h3>
            <p className="micro-copy">{t("countryComparison.chartDescription")}</p>
            {!chartRows.length ? <p role="status">{t("countryComparison.noChartData")}</p> : (
              <div className="country-comparison-chart" role="img"
                aria-label={t("countryComparison.chartAria", { metric: t(`countryComparison.metrics.${metric}`), count: chartRows.length })}>
                <Suspense fallback={<div className="country-comparison-chart-loading" role="status">{t("countryComparison.chartLoading")}</div>}>
                  <Plot data={[{
                    type: "bar", orientation: "h",
                    x: chartRows.map((row) => row.values[metric]!), y: chartLabels,
                    customdata: chartRows.map((row) => formatReportNumber(row.values[metric])),
                    marker: { color: "#2aa198" },
                    hovertemplate: "%{y}<br>%{customdata}<extra></extra>",
                  }]} layout={{
                    ...theme, autosize: true, height: Math.max(280, chartRows.length * 44 + 80),
                    margin: { l: 16, r: 28, t: 16, b: 64 },
                    xaxis: { title: { text: t(`countryComparison.metrics.${metric}`) }, rangemode: "tozero", separatethousands: true },
                    yaxis: { automargin: true, autorange: "reversed", categoryorder: "array", categoryarray: chartLabels },
                  }} config={{ responsive: true, displaylogo: false }} useResizeHandler
                    style={{ width: "100%", minWidth: 0 }} />
                </Suspense>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
