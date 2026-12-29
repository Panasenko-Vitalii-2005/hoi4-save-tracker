import type { CountryTotals } from './hoi4-parser';

type IndustryRow = Partial<CountryTotals> | null | undefined;
export type IndustryMetric =
  | 'effectiveMilitaryFactories'
  | 'effectiveCivilianFactories'
  | 'effectiveDockyards';

function count(value: number | null | undefined): number | null {
  return value != null && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

/** Projection mirrored by the client for results already on screen. */
export function industryMetricValue(
  row: IndustryRow,
  key: IndustryMetric,
): number | null {
  if (key !== 'effectiveDockyards') {
    const value = row?.[key];
    if (
      value === 0 &&
      row?.industryEstimatesAvailable === undefined &&
      ![row?.militaryFactories, row?.civilianFactories, row?.dockyards].some(
        (physical) => (physical ?? 0) > 0,
      )
    )
      return null;
    return row?.industryEstimatesAvailable !== false &&
      typeof value === 'number' &&
      Number.isFinite(value)
      ? value
      : null;
  }
  const saved = row?.dockyardAssignments;
  const production = count(
    saved ? saved.production : row?.shipProductionDockyards,
  );
  const repair = count(saved ? saved.repair : row?.repairDockyards);
  if (production === null || repair === null) return null;
  const total = production + repair;
  // Legacy zeroes could be placeholders. The old aggregate also fell back to buildings.
  return saved || total > 0 ? count(total) : null;
}
