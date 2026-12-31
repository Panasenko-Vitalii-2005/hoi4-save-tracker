import { formatBriefingCountryLabel, localizeBriefingName } from "./catalog-names";
import { count } from "./extract";
import { briefingValueFormatter } from "./markdown";
import type { BriefingTranslate } from "./model";
import { WORLD_EQUIPMENT_LIMIT, WORLD_SECTIONS, type CountryValue, type WorldBriefing, type WorldOptions } from "./world";

export function worldSectionLabel(id: string) {
  return `worldBriefing.sections.${id}`;
}

export function formatWorldBriefing(
  world: WorldBriefing, { mode, sections, limit }: WorldOptions, t: BriefingTranslate, locale: string,
) {
  const format = briefingValueFormatter(locale);
  const detailed = mode === "detailed";
  const label = (key: string) => t(`worldBriefing.${key}`);
  const unavailable = label("unavailable");
  const { countryCount, industry, land, equipment } = world;
  const overview = sections.includes("overview");

  function coverage(known: number, total: number, basis: "countries" | "divisions") {
    return detailed || known < total
      ? ` (${label(`${basis}Coverage`)} ${format(known)} / ${format(total)})` : "";
  }

  function fact(name: string, value: number | string | null, annotation = "") {
    return `- ${name} — ${value === null ? unavailable : format(value)}${annotation}`;
  }

  function ranked(values: readonly CountryValue[]) {
    return values.slice(0, limit).map(({ tag, value }) =>
      `${formatBriefingCountryLabel(tag, locale)} ${format(value)}`,
    ).join(" · ");
  }

  const industryTotals = (["assignedDockyards", "ownedCivilian", "ownedMilitary", "ownedDockyards"] as const)
    .map((key) => fact(t(`briefing.${key}`), industry[key].sum, coverage(industry[key].known, countryCount, "countries")));

  const personnel = ({ sum, known }: { sum: number; known: number }, key: string) =>
    fact(label(key), known ? count(sum, true) : null, coverage(known, land.divisions, "divisions"));
  const landTotals = [
    fact(t("briefing.divisions"), land.coveredCountries ? land.divisions : null, coverage(land.coveredCountries, countryCount, "countries")),
    personnel(land.currentManpower, "landCurrent"),
  ];

  function recordedForce(key: "air" | "navy") {
    const { sum, known, unattributed } = world[key];
    const total = sum === null && unattributed === null ? null : count((sum ?? 0) + (unattributed ?? 0), true);
    return fact(t(key === "air" ? "briefing.aircraft" : "briefing.ships"), total,
      coverage(known, countryCount, "countries") + (unattributed === null ? "" : ` (${label("unattributed")} ${format(unattributed)})`));
  }

  const { current, required, known: paired } = land.paired;
  const staffing = count(current, true) !== null && count(required) !== null
    ? format({ numerator: current, denominator: required }) : null;
  const ideologyCount = world.politics.reduce((sum, row) => sum + row.countries, 0);

  function ranking(name: string, series: { known: number; ranked: readonly CountryValue[] }) {
    return fact(name, ranked(series.ranked) || null, coverage(series.known, countryCount, "countries"));
  }

  function balances({ known, zero }: { known: number; zero: number }) {
    return coverage(known, countryCount, "countries") + (zero ? ` (${label("recordedZeros")} ${format(zero)})` : "");
  }

  const lines = {
    context: [fact(t("briefing.date"), world.date), fact(t("briefing.version"), world.gameVersion)],
    overview: [
      fact(label("recordedCountries"), countryCount),
      `- ${label("recordedCountriesNote")}`,
      ...(sections.includes("industry") ? industryTotals : []),
      ...(sections.includes("land") ? landTotals : []),
      ...(sections.includes("air") ? [recordedForce("air")] : []),
      ...(sections.includes("navy") ? [recordedForce("navy")] : []),
    ],
    industry: [
      ...(!overview ? industryTotals : []),
      ...(["effectiveCivilian", "effectiveMilitary", "assignedDockyards"] as const)
        .map((key) => ranking(t(`briefing.${key}`), industry[key])),
      ...(detailed ? (["ownedCivilian", "ownedMilitary", "ownedDockyards"] as const)
        .map((key) => ranking(t(`briefing.${key}`), industry[key])) : []),
      `- ${label("factoryTotalNote")}`,
      ...(world.factoryBasis === "legacy" && (industry.effectiveCivilian.known || industry.effectiveMilitary.known)
        ? [`- ${t("industry.legacyEstimates")}`] : []),
      ...(world.factoryBasis === "unsupported" ? [`- ${label("factoryBasisUnknown")}`] : []),
    ],
    land: [
      ...(!overview ? landTotals : []),
      personnel(land.requiredManpower, "landRequired"),
      personnel(land.missingManpower, "landMissing"),
      fact(label("landStaffing"), staffing, coverage(paired, land.divisions, "divisions") +
        (detailed && staffing !== null ? ` (${format(current)} ÷ ${format(required)})` : "")),
      ranking(label("rankDivisions"), land.divisionsByCountry),
      ...(detailed ? [ranking(label("rankCurrent"), land.currentByCountry), ranking(label("rankMissing"), land.missingByCountry)] : []),
      `- ${label("landNote")}`,
      ...(land.coveredCountries < countryCount ? [`- ${label("landCoverageNote")}`] : []),
      ...(land.duplicates ? [fact(label("divisionDuplicates"), land.duplicates), `- ${label("divisionDuplicateNote")}`] : []),
      ...(land.ambiguousCountries ? [fact(label("divisionAmbiguousCountries"), land.ambiguousCountries)] : []),
    ],
    air: [
      ...(!overview ? [recordedForce("air")] : []),
      ranking(label("rankAircraft"), world.air),
      `- ${label("forceCoverageNote")}`,
    ],
    navy: [
      ...(!overview ? [recordedForce("navy")] : []),
      ranking(label("rankShips"), world.navy),
      `- ${label("forceCoverageNote")}`,
    ],
    political: [
      fact(label("ideologyRecorded"), ideologyCount, coverage(ideologyCount, countryCount, "countries")),
      ...world.politics.filter(() => ideologyCount > 0).map(({ ideology, countries }) =>
        fact(t(`briefing.ideologies.${ideology}`), countries)),
      fact(label("ideologyUnknown"), countryCount - ideologyCount),
    ],
    resources: [
      `- ${label("resourceNote")}`,
      ...world.resources.flatMap((resource) => {
        const name = t(`economy.resources.${resource.resource}`);
        const annotation = balances(resource);
        if (!resource.known) return [fact(name, null, annotation)];
        const entries = [
          resource.positive.length ? `${label("positive")} — ${ranked(resource.positive)}` : "",
          resource.negative.length ? `${label("negative")} — ${ranked(resource.negative)}` : "",
        ].filter(Boolean).join(" | ");
        return [fact(name, entries || label("onlyZeros"), annotation)];
      }),
    ],
    equipment: [
      fact(label("stockpileCoverage"), equipment.coveredCountries, coverage(equipment.coveredCountries, countryCount, "countries")),
      `- ${label("equipmentNote")}`,
      ...(equipment.zero ? [fact(label("stockpileZeros"), equipment.zero)] : []),
      ...(equipment.unknown ? [fact(label("stockpileUnknown"), equipment.unknown)] : []),
      ...(equipment.unresolved ? [fact(label("stockpileUnresolved"), equipment.unresolved)] : []),
      ...(["positive", "negative"] as const).flatMap((sign) => {
        const { types, typeCount } = equipment[sign];
        const typeLimit = WORLD_EQUIPMENT_LIMIT[mode];
        return [
          "", `### ${label(sign === "positive" ? "equipmentPositive" : "equipmentNegative")}`, "",
          ...types.slice(0, typeLimit).map((type) =>
            fact(localizeBriefingName(type.names.name, type.names.nameRu, locale), ranked(type.ranked), balances(type))),
          ...(!typeCount ? [`- ${label("noSignedEquipment")}`] : []),
          ...(typeCount > typeLimit ? [fact(label("omittedTypes"), typeCount - typeLimit)] : []),
        ];
      }),
    ],
    international: [`- ${label("internationalNote")}`],
  };

  const blocks = WORLD_SECTIONS.filter((id) => sections.includes(id)).map((id) =>
    [`## ${t(worldSectionLabel(id))}`, "", ...lines[id]].join("\n"),
  );
  return {
    markdown: blocks.length ? [`# ${label("title")}`, ...blocks].join("\n\n") : "",
    unavailableSections: [],
  };
}
