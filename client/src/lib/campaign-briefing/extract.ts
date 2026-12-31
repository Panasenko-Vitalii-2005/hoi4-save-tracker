import type { AnalyzeResult, CountryDivisionSummary } from "@/types";
import { ECONOMY_RESOURCES } from "@/types/economy";
import { industryMetricValue } from "@/lib/industry-metrics";
import { briefingEquipmentNames } from "./catalog-names";
import type { BriefingSnapshot } from "./model";

const COUNTRY_TAG = /^[A-Z][A-Z0-9]{2}$/;
const VERSION = /^\d{1,6}(?:\.\d{1,6}){1,3}$/;
const GAME_DATE = /^\d{1,4}\.(?:0?[1-9]|1[0-2])\.(?:0?[1-9]|[12]\d|3[01])$/;
export const BRIEFING_IDEOLOGIES = ["communism", "democratic", "fascism", "neutrality"] as const;

export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function finite(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function count(value: number | null | undefined, allowZero = false): number | null {
  return value != null && Number.isSafeInteger(value) && value >= (allowZero ? 0 : 1)
    ? value
    : null;
}

function safeMatch(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && value === value.trim() && pattern.test(value);
}

export function briefingCountryTags(result: AnalyzeResult): string[] {
  return [...new Set([
    ...result.by_country.map(({ tag }) => tag),
    ...result.divisionSummaries.map(({ countryTag }) => countryTag),
    ...result.stockpileSummaries.map(({ countryTag }) => countryTag),
    ...(result.economy?.countrySummaries.map(({ countryTag }) => countryTag) ?? []),
    ...Object.keys(result.rulingIdeologies ?? {}),
  ].filter((tag) => safeMatch(tag, COUNTRY_TAG)))].sort(compareText);
}

export function briefingContext(result: AnalyzeResult) {
  return {
    date: safeMatch(result.game_date, GAME_DATE) ? result.game_date : null,
    gameVersion: safeMatch(result.gameVersion, VERSION) ? result.gameVersion : null,
  };
}

export function hasPhysicalIndustry(result: AnalyzeResult): boolean {
  // Legacy CountryStats uses zero for missing fields. Positive world physical
  // counts establish that states were read in results without the coverage flag.
  return result.stateIndustryAvailable ?? [
    result.totals.civilianFactories, result.totals.militaryFactories, result.totals.dockyards,
  ].some((value) => count(value) !== null);
}

function extractDivisionManpower(
  summary: CountryDivisionSummary | undefined,
): BriefingSnapshot["manpower"]["divisions"] {
  if (!summary?.divisions?.length || summary.divisionCount !== summary.divisions.length) {
    return { current: null, required: null, missing: null };
  }
  // The aggregate sums skip missing values, so show a total only with coverage.
  const allHave = (key: "currentManpower" | "requiredManpower" | "missingManpower") =>
    summary.divisions.every((division) => count(division[key], true) !== null);
  return {
    current: allHave("currentManpower") ? count(summary.currentManpowerTotal, true) : null,
    required: allHave("requiredManpower") ? count(summary.requiredManpowerTotal, true) : null,
    missing: allHave("missingManpower") ? count(summary.missingManpowerTotal, true) : null,
  };
}

export function extractBriefingSnapshot(
  result: AnalyzeResult,
  tag: string,
): BriefingSnapshot | null {
  if (!safeMatch(tag, COUNTRY_TAG)) return null;
  const stats = result.by_country.find((row) => row.tag === tag);
  const land = result.divisionSummaries.find((row) => row.countryTag === tag);
  const economy = result.economy?.stateBasis === "serialized"
    ? result.economy.countrySummaries.find((row) => row.countryTag === tag)
    : undefined;
  const stockpile = result.stockpileSummaries.find((row) => row.countryTag === tag);
  const ideology = result.rulingIdeologies?.[tag];
  if (!stats && !land && !economy && !stockpile && !ideology) return null;

  const hasStateIndustry = hasPhysicalIndustry(result);

  const entries: BriefingSnapshot["stockpile"]["entries"] = [];
  let otherDefinitions = 0;
  for (const { definition, amount } of stockpile?.definitions ?? []) {
    if (finite(amount) === null) continue;
    const names = typeof definition === "string" && briefingEquipmentNames(definition);
    if (names) entries.push({ ...names, amount });
    else otherDefinitions++;
  }
  entries.sort((left, right) =>
    Math.abs(right.amount) - Math.abs(left.amount) ||
    compareText(left.name, right.name) || right.amount - left.amount,
  );

  return {
    countryTag: tag,
    ...briefingContext(result),
    industry: {
      civilian: count(stats?.civilianFactories, hasStateIndustry),
      military: count(stats?.militaryFactories, hasStateIndustry),
      dockyards: count(stats?.dockyards, hasStateIndustry),
      effectiveCivilian: industryMetricValue(stats, "effectiveCivilianFactories"),
      effectiveMilitary: industryMetricValue(stats, "effectiveMilitaryFactories"),
      assignedDockyards: industryMetricValue(stats, "effectiveDockyards"),
      legacyEstimates: result.industryAccountingVersion !== 2,
      shipProduction: stats?.dockyardAssignments
        ? count(stats.dockyardAssignments.production, true)
        : count(stats?.shipProductionDockyards),
      shipRepair: stats?.dockyardAssignments
        ? count(stats.dockyardAssignments.repair, true)
        : count(stats?.repairDockyards),
    },
    military: {
      divisions: count(land?.divisionCount, true) ?? count(stats?.divisions),
      aircraft: count(stats?.aircraft),
      ships: count(stats?.ships),
    },
    manpower: {
      recordedByContributor: count(stats?.manpowerInField),
      divisions: extractDivisionManpower(land),
    },
    ideology: ideology && BRIEFING_IDEOLOGIES.includes(ideology) ? ideology : null,
    resources: ECONOMY_RESOURCES.flatMap((resource) => {
      const row = economy?.resources.find((item) => item.resource === resource);
      return row ? [{
        resource,
        balance: finite(row.serializedBalance),
        available: finite(row.serializedAvailableBeforeDemand),
        projects: finite(row.serializedProjectDemand),
        production: finite(row.serializedProductionDemand),
      }] : [];
    }),
    stockpile: {
      entries,
      otherDefinitions,
      unresolvedEntries: stockpile?.unresolvedVariants?.filter(({ amount }) => finite(amount) !== null).length ?? 0,
    },
  };
}
