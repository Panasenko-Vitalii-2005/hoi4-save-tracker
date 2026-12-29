import type { CountryStats } from "@/types";
import { getCountryDisplayName } from "./countryNames";
import { industryMetricValue } from "./industry-metrics";

export const COUNTRY_COMPARISON_LIMIT = 8;
export const COUNTRY_COMPARISON_METRICS = [
  "manpowerInField",
  "divisions",
  "effectiveMilitaryFactories",
  "effectiveCivilianFactories",
  "effectiveDockyards",
] as const satisfies readonly (keyof CountryStats)[];

export type CountryComparisonMetric = (typeof COUNTRY_COMPARISON_METRICS)[number];
export type CountryComparisonSort = "name-asc" | "name-desc" | "value-asc" | "value-desc";

export interface CountryComparisonPreferences {
  selected: string[];
  metric: CountryComparisonMetric;
  sort: CountryComparisonSort;
  search: string;
  helpOpen: boolean;
}

export function defaultComparisonPreferences(countries: readonly CountryStats[]): CountryComparisonPreferences {
  return { selected: defaultComparisonSelection(countries), metric: "manpowerInField", sort: "value-desc", search: "", helpOpen: false };
}

export function comparisonMetricValue(
  country: Partial<CountryStats> | null | undefined,
  metric: CountryComparisonMetric,
): number | null {
  if (metric !== "manpowerInField" && metric !== "divisions") {
    return industryMetricValue(country, metric);
  }
  const value = country?.[metric];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function comparisonCountryLookup(countries: readonly CountryStats[]) {
  const lookup = new Map<string, CountryStats>();
  for (const country of countries) {
    if (typeof country?.tag === "string" && country.tag && !lookup.has(country.tag)) {
      lookup.set(country.tag, country);
    }
  }
  return lookup;
}

const compareTags = (left: CountryStats, right: CountryStats) =>
  left.tag < right.tag ? -1 : left.tag > right.tag ? 1 : 0;

export function sortComparisonCountries(
  countries: readonly CountryStats[],
  metric: CountryComparisonMetric,
  sort: CountryComparisonSort,
): CountryStats[] {
  return [...countries].sort((left, right) => {
    if (sort === "name-asc" || sort === "name-desc") {
      const byName = getCountryDisplayName(left.tag).localeCompare(getCountryDisplayName(right.tag));
      return (sort === "name-desc" ? -byName : byName) || compareTags(left, right);
    }
    const a = comparisonMetricValue(left, metric);
    const b = comparisonMetricValue(right, metric);
    if (a === null) return b === null ? compareTags(left, right) : 1;
    if (b === null) return -1;
    return (sort === "value-desc" ? b - a : a - b) || compareTags(left, right);
  });
}

export function defaultComparisonSelection(countries: readonly CountryStats[]): string[] {
  return sortComparisonCountries(
    [...comparisonCountryLookup(countries).values()],
    "manpowerInField",
    "value-desc",
  ).slice(0, 4).map(({ tag }) => tag);
}

export function countryComparisonRows(
  lookup: ReadonlyMap<string, CountryStats>,
  selectedTags: readonly string[],
  metric: CountryComparisonMetric,
  sort: CountryComparisonSort,
) {
  const countries = [...new Set(selectedTags)].slice(0, COUNTRY_COMPARISON_LIMIT)
    .flatMap((tag) => lookup.has(tag) ? [lookup.get(tag)!] : []);
  return sortComparisonCountries(countries, metric, sort).map((country) => ({
    tag: country.tag,
    values: Object.fromEntries(COUNTRY_COMPARISON_METRICS.map((key) => [
      key, comparisonMetricValue(country, key),
    ])) as Record<CountryComparisonMetric, number | null>,
  }));
}
