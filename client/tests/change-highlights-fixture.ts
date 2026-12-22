import type { AnalysisComparisonDto, CountryComparison, NumericDiff } from "../src/types/analysis-comparison";

export const diff = (before: number | null, after: number | null): NumericDiff => ({
  before, after, delta: before === null || after === null ? null : after - before,
});
export const country = (tag = "GER", overrides: Partial<CountryComparison> = {}): CountryComparison => ({
  tag, status: "unchanged", hasChanges: true,
  manpowerInField: diff(100_000, 100_000), divisions: diff(50, 50),
  ships: diff(10, 10), effectiveMilitaryFactories: diff(20, 20),
  effectiveCivilianFactories: diff(40, 40), effectiveDockyards: diff(8, 8),
  calculatedWarCasualtiesTotal: diff(0, 0), ...overrides,
});
export const comparison = (countries = [country()]): AnalysisComparisonDto => ({
  baseHash: "a".repeat(64), targetHash: "b".repeat(64),
  baseGameDate: "1940.1.1", targetGameDate: "1940.2.1",
  context: { sameAnalysis: false, chronology: "target_after_base", campaignCompatibility: "same", gameVersionCompatibility: "same" },
  hasChanges: true, countries, equipmentProduction: [],
  summary: { activeCountries: diff(1, 1), manpowerInField: diff(100_000, 100_000),
    divisions: diff(50, 50), aircraft: diff(100, 100), ships: diff(10, 10), navalLossCount: diff(0, 0) },
});
export const variedComparison = () => {
  const data = comparison([
    country("GER", {manpowerInField: diff(100_000, 50_000), divisions: diff(50, 70),
      effectiveMilitaryFactories: diff(20, 50), effectiveCivilianFactories: diff(40, 25),
      ships: diff(10, 0), effectiveDockyards: diff(0, 12)}),
    country("ENG", {manpowerInField: diff(50_000, 55_000), divisions: diff(30, 35)}),
  ]);
  data.summary.activeCountries = diff(2, 2);
  data.summary.manpowerInField = diff(150_000, 105_000);
  data.summary.divisions = diff(80, 105);
  data.summary.ships = diff(20, 10);
  data.summary.aircraft = diff(100, 700);
  return data;
};
