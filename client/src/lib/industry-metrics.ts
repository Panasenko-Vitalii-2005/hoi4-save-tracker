import type { CountryTotals } from "@/types";

type IndustryRow = Partial<CountryTotals> | null | undefined;
export type IndustryMetric = "effectiveMilitaryFactories" | "effectiveCivilianFactories" | "effectiveDockyards";

export function isFactoryEstimateMetric(metric: string): boolean {
  return metric === "militaryFactories" || metric === "civilianFactories";
}

function count(value: number | null | undefined): number | null {
  return value != null && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function industryMetricValue(row: IndustryRow, key: IndustryMetric): number | null {
  if (key !== "effectiveDockyards") {
    const value = row?.[key];
    if (value === 0 && row?.industryEstimatesAvailable === undefined &&
      ![row?.militaryFactories, row?.civilianFactories, row?.dockyards].some(
        (physical) => (physical ?? 0) > 0,
      )) return null;
    return row?.industryEstimatesAvailable !== false && typeof value === "number" &&
      Number.isFinite(value) ? value : null;
  }
  const saved = row?.dockyardAssignments;
  const production = count(saved ? saved.production : row?.shipProductionDockyards);
  const repair = count(saved ? saved.repair : row?.repairDockyards);
  if (production === null || repair === null) return null;
  const total = production + repair;
  // Legacy zeroes could be placeholders. The old aggregate also fell back to buildings.
  return saved || total > 0 ? count(total) : null;
}

export function estimatedFactoryTotal(row: IndustryRow): number | null {
  const military = industryMetricValue(row, "effectiveMilitaryFactories");
  const civilian = industryMetricValue(row, "effectiveCivilianFactories");
  return military === null || civilian === null ? null : military + civilian;
}
