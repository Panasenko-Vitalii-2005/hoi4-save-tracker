import type { CountryDivisionSummary } from "@/types";
import { count } from "./extract";

const PERSONNEL_METRICS = ["currentManpower", "requiredManpower", "missingManpower"] as const;

type Personnel = Record<(typeof PERSONNEL_METRICS)[number], number | null>;
type Division = Personnel & { tag: string | null };

function emptyPersonnel() {
  return { sum: 0, known: 0 };
}

function emptyLandTotals() {
  return {
    divisions: 0,
    currentManpower: emptyPersonnel(),
    requiredManpower: emptyPersonnel(),
    missingManpower: emptyPersonnel(),
    paired: { current: 0, required: 0, known: 0 },
  };
}

function addDivision(totals: ReturnType<typeof emptyLandTotals>, division: Division) {
  totals.divisions++;
  for (const metric of PERSONNEL_METRICS) {
    const value = division[metric];
    if (value !== null) {
      totals[metric].sum += value;
      totals[metric].known++;
    }
  }
  const { currentManpower, requiredManpower } = division;
  if (currentManpower !== null && requiredManpower !== null) {
    totals.paired.current += currentManpower;
    totals.paired.required += requiredManpower;
    totals.paired.known++;
  }
}

export function collectWorldLand(
  tags: readonly string[],
  summaries: ReadonlyMap<string, CountryDivisionSummary>,
) {
  const countryTotals = new Map<string, ReturnType<typeof emptyLandTotals>>();
  const referenced = new Map<string, Division>();
  const ambiguousCountries = new Set<string>();
  const world = emptyLandTotals();
  let duplicates = 0;

  function add(division: Division) {
    addDivision(world, division);
    const country = division.tag === null ? undefined : countryTotals.get(division.tag);
    if (country) addDivision(country, division);
  }

  for (const tag of tags) {
    const summary = summaries.get(tag);
    if (!summary?.divisions || summary.divisionCount !== summary.divisions.length) continue;
    countryTotals.set(tag, emptyLandTotals());
    for (const item of summary.divisions) {
      const division: Division = {
        tag,
        currentManpower: count(item.currentManpower, true),
        requiredManpower: count(item.requiredManpower, true),
        missingManpower: count(item.missingManpower, true),
      };
      const ref = item.divisionRef;
      if (!ref || !Number.isSafeInteger(ref.type) || !Number.isSafeInteger(ref.id)) {
        add(division);
        continue;
      }
      const key = `${ref.type}:${ref.id}`;
      const previous = referenced.get(key);
      if (!previous) {
        referenced.set(key, division);
        continue;
      }
      duplicates++;
      if (previous.tag !== tag) {
        ambiguousCountries.add(tag);
        if (previous.tag !== null) ambiguousCountries.add(previous.tag);
        previous.tag = null;
      }
      for (const metric of PERSONNEL_METRICS) {
        if (previous[metric] !== division[metric]) previous[metric] = null;
      }
    }
  }
  for (const division of referenced.values()) add(division);

  const countries = [...countryTotals].flatMap(([tag, totals]) => {
    if (ambiguousCountries.has(tag)) return [];
    const { divisions, currentManpower, missingManpower } = totals;
    return [{
      tag,
      divisions,
      currentManpower: currentManpower.known === divisions ? count(currentManpower.sum, true) : null,
      missingManpower: missingManpower.known === divisions ? count(missingManpower.sum, true) : null,
    }];
  });

  return { ...world, countries, coveredCountries: countryTotals.size, duplicates, ambiguousCountries: ambiguousCountries.size };
}
