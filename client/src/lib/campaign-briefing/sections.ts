import type {
  BriefingMode, BriefingSectionId, BriefingSnapshot, BriefingTranslate,
} from "./model";
import { briefingCountryName, localizeBriefingName } from "./catalog-names";

export type FactValue = string | number | { numerator: number; denominator: number };
type FactValues = Array<{ label?: string; value: FactValue }>;
type Fact = { label: string; values: FactValues };
type Group = { heading?: string; facts: Fact[]; notes?: string[] };

function fact(label: string, value: FactValue | null): Fact[] {
  return value === null ? [] : [{ label, values: [{ value }] }];
}

function stockpileGroup(
  { entries, otherDefinitions, unresolvedEntries }: BriefingSnapshot["stockpile"],
  mode: BriefingMode,
  t: BriefingTranslate,
  locale: string,
): Group {
  const visible = mode === "compact" ? entries.slice(0, 5) : entries;
  const notes = [];
  if (visible.length < entries.length) {
    notes.push(t("briefing.moreStockpile", { count: entries.length - visible.length }));
  }
  if (otherDefinitions) notes.push(t("briefing.otherStockpile", { count: otherDefinitions }));
  if (unresolvedEntries) notes.push(t("briefing.unresolvedStockpile", { count: unresolvedEntries }));
  return {
    heading: t("briefing.stockpileHeading"),
    facts: visible.flatMap(({ name, nameRu, amount }) => fact(localizeBriefingName(name, nameRu, locale), amount)),
    notes,
  };
}

export function buildBriefingSections(
  snapshot: BriefingSnapshot,
  mode: BriefingMode,
  t: BriefingTranslate,
  locale: string,
): Record<BriefingSectionId, Group[]> {
  const detailed = mode === "detailed";
  const { countryTag, industry, military, manpower } = snapshot;
  const { current, required, missing } = manpower.divisions;
  const { civilian, military: militaryFactories, dockyards } = industry;
  const ownedTotal = civilian !== null && militaryFactories !== null && dockyards !== null
    ? civilian + militaryFactories + dockyards : null;
  const capacity = [
    ...fact(t("briefing.effectiveCivilian"), industry.effectiveCivilian),
    ...fact(t("briefing.effectiveMilitary"), industry.effectiveMilitary),
    ...fact(t("briefing.assignedDockyards"), industry.assignedDockyards),
  ];
  const physical = [
    ...fact(t("briefing.ownedTotal"), ownedTotal),
    ...fact(t("briefing.ownedCivilian"), civilian),
    ...fact(t("briefing.ownedMilitary"), militaryFactories),
    ...fact(t("briefing.ownedDockyards"), dockyards),
  ];
  const resourceFacts = snapshot.resources.flatMap((resource) => {
    const values: FactValues = [];
    if (resource.balance !== null) {
      values.push({ value: resource.balance, label: t("briefing.balance") });
    }
    if (detailed) {
      for (const key of ["available", "projects", "production"] as const) {
        const value = resource[key];
        if (value !== null) values.push({ value, label: t(`briefing.${key}`) });
      }
    }
    return values.length ? [{ label: t(`economy.resources.${resource.resource}`), values }] : [];
  });

  return {
    context: [{ facts: [
      ...fact(t("briefing.country"), briefingCountryName(countryTag, locale)),
      ...fact(t("briefing.tag"), countryTag),
      ...fact(t("briefing.date"), snapshot.date),
      ...fact(t("briefing.version"), snapshot.gameVersion),
    ] }],
    industry: [
      { facts: capacity, notes: industry.legacyEstimates &&
          (industry.effectiveMilitary !== null || industry.effectiveCivilian !== null)
        ? [t("industry.legacyEstimates")] : [] },
      { facts: detailed || !capacity.length ? physical : [] },
      ...(detailed ? [{ facts: [
        ...fact(t("briefing.shipProduction"), industry.shipProduction),
        ...fact(t("briefing.shipRepair"), industry.shipRepair),
      ] }] : []),
    ],
    military: [{ facts: [
      ...fact(t("briefing.divisions"), military.divisions),
      ...fact(t("briefing.aircraft"), military.aircraft),
      ...fact(t("briefing.ships"), military.ships),
    ] }],
    manpower: [{ facts: [
      ...fact(t("briefing.landDeployed"), current),
      ...fact(t("briefing.landContributors"), manpower.recordedByContributor),
      ...(detailed ? [
        ...fact(t("briefing.landRequired"), required),
        ...fact(t("briefing.landMissing"), missing),
        ...fact(t("briefing.landStaffing"), current !== null && required !== null && required > 0
          ? { numerator: current, denominator: required }
          : null),
      ] : []),
    ] }],
    political: [{ facts: fact(t("briefing.ideology"), snapshot.ideology
      ? t(`briefing.ideologies.${snapshot.ideology}`)
      : null) }],
    resources: [
      { heading: t("briefing.ledgerHeading"), facts: resourceFacts },
      stockpileGroup(snapshot.stockpile, mode, t, locale),
    ],
    international: [],
  };
}
