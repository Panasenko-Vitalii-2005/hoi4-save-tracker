import type { AnalyzeResult } from "@/types";
import { ECONOMY_RESOURCES } from "@/types/economy";
import { industryMetricValue } from "@/lib/industry-metrics";
import { briefingEquipmentNames, type BriefingCatalogNames } from "./catalog-names";
import { BRIEFING_IDEOLOGIES, briefingContext, briefingCountryTags, compareText, count, finite, hasPhysicalIndustry } from "./extract";
import type { BriefingOptions } from "./model";
import { collectWorldLand } from "./world-land";

export const WORLD_SECTIONS = [
  "context", "overview", "industry", "land", "air", "navy", "political", "resources", "equipment", "international",
] as const;
export type WorldSection = (typeof WORLD_SECTIONS)[number];
export const WORLD_RANK_LIMITS = [5, 10, 20] as const;
export type WorldRankLimit = (typeof WORLD_RANK_LIMITS)[number];
export type WorldOptions = BriefingOptions<WorldSection> & { limit: WorldRankLimit };

export const WORLD_EQUIPMENT_LIMIT = { compact: 5, detailed: 12 } as const;
const MAX_RANK = Math.max(...WORLD_RANK_LIMITS);

export interface CountryValue {
  tag: string;
  value: number;
}

const descending = (left: CountryValue, right: CountryValue) =>
  right.value - left.value || compareText(left.tag, right.tag);
const ascending = (left: CountryValue, right: CountryValue) =>
  left.value - right.value || compareText(left.tag, right.tag);

function countryValues<Row extends { tag: string }>(rows: readonly Row[], measure: (row: Row) => number | null) {
  return rows.flatMap((row) => {
    const value = measure(row);
    return value === null ? [] : [{ tag: row.tag, value }];
  });
}

function countryRanking(values: CountryValue[]) {
  return { known: values.length, ranked: values.sort(descending).slice(0, MAX_RANK) };
}

function countryCount(values: CountryValue[]) {
  const sum = values.length ? count(values.reduce((total, { value }) => total + value, 0), true) : null;
  return { ...countryRanking(values), sum };
}

function signedBalances(values: readonly CountryValue[]) {
  return {
    known: values.length,
    zero: values.filter(({ value }) => value === 0).length,
    positive: values.filter(({ value }) => value > 0).sort(descending).slice(0, MAX_RANK),
    negative: values.filter(({ value }) => value < 0).sort(ascending).slice(0, MAX_RANK),
  };
}

function collectEquipment(tags: readonly string[], result: AnalyzeResult) {
  const byTag = new Map(result.stockpileSummaries.map((summary) => [summary.countryTag, summary]));
  const groups = new Map<string, { names: BriefingCatalogNames; values: CountryValue[] }>();
  let unknown = 0;
  let unresolved = 0;
  let coveredCountries = 0;
  for (const tag of tags) {
    const stockpile = byTag.get(tag);
    if (!stockpile) continue;
    coveredCountries++;
    for (const { definition, amount } of stockpile.definitions) {
      if (finite(amount) === null) continue;
      let group = groups.get(definition);
      if (!group) {
        const names = typeof definition === "string" && briefingEquipmentNames(definition);
        if (!names) {
          unknown++;
          continue;
        }
        group = { names, values: [] };
        groups.set(definition, group);
      }
      group.values.push({ tag, value: amount });
    }
    unresolved += stockpile.unresolvedVariants?.filter(({ amount }) => finite(amount) !== null).length ?? 0;
  }

  const balances = [...groups].map(([definition, { names, values }]) => ({
    definition, names, ...signedBalances(values),
  }));

  function rankTypes(sign: "positive" | "negative") {
    const ranked = balances.filter((balance) => balance[sign].length).sort((left, right) =>
      Math.abs(right[sign][0].value) - Math.abs(left[sign][0].value) || compareText(left.definition, right.definition),
    );
    return {
      typeCount: ranked.length,
      types: ranked.slice(0, WORLD_EQUIPMENT_LIMIT.detailed).map(({ names, known, zero, ...balance }) => ({
        names, known, zero, ranked: balance[sign],
      })),
    };
  }

  return {
    coveredCountries, unknown, unresolved,
    zero: balances.reduce((sum, balance) => sum + balance.zero, 0),
    positive: rankTypes("positive"),
    negative: rankTypes("negative"),
  };
}

export function collectWorldBriefing(result: AnalyzeResult) {
  const tags = briefingCountryTags(result);
  const statsByTag = new Map(result.by_country.map((row) => [row.tag, row]));
  const rows = tags.flatMap((tag) => {
    const row = statsByTag.get(tag);
    return row ? [row] : [];
  });
  const physical = hasPhysicalIndustry(result);
  const factoryBasis = result.industryAccountingVersion === 2 ? "current"
    : result.industryAccountingVersion === undefined ? "legacy" : "unsupported";
  const economy = result.economy?.stateBasis === "serialized" ? result.economy : undefined;
  const economyByTag = new Map(economy?.countrySummaries.map((summary) => [summary.countryTag, summary.resources]));
  const { countries: landCountries, ...land } = collectWorldLand(tags, new Map(result.divisionSummaries.map((row) => [row.countryTag, row])));

  return {
    ...briefingContext(result),
    countryCount: tags.length,
    factoryBasis,
    industry: {
      effectiveCivilian: countryRanking(countryValues(rows, (row) => factoryBasis === "unsupported" ? null : industryMetricValue(row, "effectiveCivilianFactories"))),
      effectiveMilitary: countryRanking(countryValues(rows, (row) => factoryBasis === "unsupported" ? null : industryMetricValue(row, "effectiveMilitaryFactories"))),
      assignedDockyards: countryCount(countryValues(rows, (row) => industryMetricValue(row, "effectiveDockyards"))),
      ownedCivilian: countryCount(countryValues(rows, (row) => count(row.civilianFactories, physical))),
      ownedMilitary: countryCount(countryValues(rows, (row) => count(row.militaryFactories, physical))),
      ownedDockyards: countryCount(countryValues(rows, (row) => count(row.dockyards, physical))),
    },
    land: {
      ...land,
      divisionsByCountry: countryRanking(countryValues(landCountries, (row) => row.divisions)),
      currentByCountry: countryRanking(countryValues(landCountries, (row) => row.currentManpower)),
      missingByCountry: countryRanking(countryValues(landCountries, (row) => row.missingManpower)),
    },
    air: { ...countryCount(countryValues(rows, (row) => count(row.aircraft))), unattributed: count(statsByTag.get("???")?.aircraft) },
    navy: { ...countryCount(countryValues(rows, (row) => count(row.ships))), unattributed: count(statsByTag.get("???")?.ships) },
    politics: BRIEFING_IDEOLOGIES.map((ideology) => ({
      ideology, countries: tags.filter((tag) => result.rulingIdeologies?.[tag] === ideology).length,
    })),
    resources: ECONOMY_RESOURCES.map((resource) => ({
      resource,
      ...signedBalances(tags.flatMap((tag) => {
        const value = finite(economyByTag.get(tag)?.find((row) => row.resource === resource)?.serializedBalance);
        return value === null ? [] : [{ tag, value }];
      })),
    })),
    equipment: collectEquipment(tags, result),
  };
}

export type WorldBriefing = ReturnType<typeof collectWorldBriefing>;
