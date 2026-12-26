import type { AnalysisComparisonDto, NumericDiff } from "@/types/analysis-comparison";

// Selection heuristics, not strategic valuations or minimum change cutoffs.
// Aircraft exist only in the global summary. Other metrics use country rows,
// avoiding duplicate world/country cards for the same underlying changes.
export const HIGHLIGHT_METRICS = [
  { id: "manpowerInField", scale: 10_000 },
  { id: "divisions", scale: 5 },
  { id: "aircraft", scale: 100 },
  { id: "ships", scale: 5 },
  { id: "effectiveMilitaryFactories", scale: 5 },
  { id: "effectiveCivilianFactories", scale: 5 },
  { id: "effectiveDockyards", scale: 3 },
] as const;
export type HighlightMetric = (typeof HIGHLIGHT_METRICS)[number]["id"];
export const HIGHLIGHT_LIMIT = 5;

export interface ChangeHighlight {
  id: string;
  metric: HighlightMetric;
  labelKey: string;
  countryTag: string | null;
  before: number;
  after: number;
  delta: number;
  percentage: number | null;
  direction: "increase" | "decrease";
  transition: "from_zero" | "to_zero" | null;
  ranking: { scale: number; absolute: number; relative: number; score: number };
}
export interface ChangeHighlightsResult {
  state: "ready" | "same_analysis" | "no_changes" | "unavailable";
  candidates: ChangeHighlight[];
  highlights: ChangeHighlight[];
  comparableCount: number;
  excludedCount: number;
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

type CountryHighlightMetric = Exclude<HighlightMetric, "aircraft">;
type HighlightCountryDiff = {
  tag: string;
  diff: (metric: CountryHighlightMetric) => NumericDiff | undefined;
};
type SelectedHighlightsResult = ChangeHighlightsResult & {
  state: Exclude<ChangeHighlightsResult["state"], "same_analysis">;
};

/** Shared selection for already-established, directional snapshot differences. */
export function selectChangeHighlights(
  aircraft: NumericDiff | undefined,
  countries: readonly HighlightCountryDiff[],
): SelectedHighlightsResult {
  const result = { candidates: [] as ChangeHighlight[], comparableCount: 0, excludedCount: 0 };
  const add = (metric: HighlightMetric, scale: number, countryTag: string | null, diff: NumericDiff | undefined) => {
    if (!diff || !finite(diff.before) || !finite(diff.after) || !finite(diff.delta) ||
      diff.before < 0 || diff.after < 0 || diff.delta !== diff.after - diff.before) {
      result.excludedCount++;
      return;
    }
    result.comparableCount++;
    if (diff.delta === 0) return;
    const magnitude = Math.abs(diff.delta);
    const absolute = Math.min(magnitude / scale, 10);
    // Floor the baseline at the metric scale and cap the relative bonus at 1.
    const relative = Math.min(magnitude / Math.max(diff.before, scale), 1);
    const percentage = diff.before > 0 ? (diff.delta / diff.before) * 100 : null;
    result.candidates.push({
      id: JSON.stringify([metric, countryTag]), metric,
      labelKey: `changeHighlights.metrics.${metric}`,
      countryTag, before: diff.before, after: diff.after, delta: diff.delta,
      percentage: finite(percentage) ? percentage : null,
      direction: diff.delta > 0 ? "increase" : "decrease",
      transition: diff.before === 0 ? "from_zero" : diff.after === 0 ? "to_zero" : null,
      ranking: { scale, absolute, relative, score: absolute + relative },
    });
  };
  for (const { id, scale } of HIGHLIGHT_METRICS) {
    if (id === "aircraft") add(id, scale, null, aircraft);
    else for (const country of countries) add(id, scale, country.tag, country.diff(id));
  }
  const metricOrder = (metric: HighlightMetric) => HIGHLIGHT_METRICS.findIndex(({ id }) => id === metric);
  result.candidates.sort((a, b) => b.ranking.score - a.ranking.score ||
    metricOrder(a.metric) - metricOrder(b.metric) ||
    // Raw magnitudes break ties only within the SAME metric.
    Math.abs(b.delta) - Math.abs(a.delta) ||
    ((a.countryTag ?? "") < (b.countryTag ?? "") ? -1 : (a.countryTag ?? "") > (b.countryTag ?? "") ? 1 : 0));
  const selected = new Set<HighlightMetric>();
  const highlights = result.candidates.filter(({ metric }) => {
    if (selected.has(metric)) return false;
    selected.add(metric);
    return true;
  }).slice(0, HIGHLIGHT_LIMIT);
  return {
    state: highlights.length ? "ready" : result.comparableCount ? "no_changes" : "unavailable",
    highlights,
    ...result,
  };
}

/** Derives presentation candidates from the completed Compare DTO; never repairs
 * missing or contradictory deltas by running an independent comparison. */
export function buildChangeHighlights(data: AnalysisComparisonDto): ChangeHighlightsResult {
  if (data.context.sameAnalysis || data.baseHash === data.targetHash) {
    return { state: "same_analysis", candidates: [], highlights: [], comparableCount: 0, excludedCount: 0 };
  }
  return selectChangeHighlights(
    data.summary.aircraft,
    data.countries.map((country) => ({
      tag: country.tag,
      // Presence is authoritative, even if a malformed row contains zeroes.
      diff: (metric) => country.status === "unchanged" ? country[metric] : undefined,
    })),
  );
}
