import { formatCountryDisplayName } from "@/lib/utils";
import {
  buildComparativeBriefing,
  COMPARATIVE_SECTIONS,
  type BriefingAnalysis,
  type BriefingComparisonContext,
  type ComparativeMetric,
  type ComparativeSection,
} from "./comparative";
import { briefingValueFormatter } from "./markdown";
import type { BriefingOptions, BriefingTranslate } from "./model";
import { BRIEFING_COUNTRY_NAMES_RU } from "./country-names-ru";

export function comparativeCountryLabel(tag: string, locale: string) {
  const localized = locale.startsWith("ru") && BRIEFING_COUNTRY_NAMES_RU[tag];
  return localized ? `${localized} (${tag})` : formatCountryDisplayName(tag);
}

export function comparativeSectionLabel(section: ComparativeSection) {
  return section === "stockpile" || section === "resources"
    ? `comparativeBriefing.${section}` : `briefing.sections.${section}`;
}

export function formatComparativeBriefing(
  comparison: BriefingComparisonContext,
  base: BriefingAnalysis,
  target: BriefingAnalysis,
  tag: string,
  { mode, sections }: BriefingOptions<ComparativeSection>,
  t: BriefingTranslate,
  locale: string,
) {
  const briefing = sections.length ? buildComparativeBriefing(comparison, base, target, tag, mode) : null;
  const unavailableSections: ComparativeSection[] = [];
  if (!briefing) return { markdown: "", unavailableSections };

  const format = briefingValueFormatter(locale);
  const unavailable = t("compare.unavailableValue");
  const number = (value: number | null) => value === null ? unavailable : format(value);
  const signed = (value: number) => {
    const magnitude = format(Math.abs(value));
    const sign = value === 0 ? "" : value > 0 ? "+" : "−";
    return magnitude.startsWith("≈") ? `≈${sign}${magnitude.slice(1)}` : sign + magnitude;
  };
  const percent = new Intl.NumberFormat(locale, { style: "percent" })
    .formatToParts(0).map(({ type, value }) => type === "integer" ? "" : value).join("");
  const context = [
    `## ${t("briefing.sections.context")}`,
    `- ${t("briefing.country")} — ${comparativeCountryLabel(tag, locale)}`,
    `- ${t("comparativeBriefing.baseDate")} — ${briefing.dates.before ?? unavailable}`,
    `- ${t("comparativeBriefing.targetDate")} — ${briefing.dates.after ?? unavailable}`,
    `- ${t("comparativeBriefing.duration")} — ${number(briefing.dates.days)}`,
  ];

  const { sameAnalysis, campaignCompatibility, gameVersionCompatibility } = comparison.context;
  if (sameAnalysis) context.push(`- ${t("compare.sameAnalysis")}`);
  else if (briefing.dates.days === 0) context.push(`- ${t("compare.sameDate")}`);
  else if (briefing.dates.reversed) context.push(`- ${t("compare.targetEarlier")}`);
  if (campaignCompatibility !== "same") {
    context.push(`- ${t(campaignCompatibility === "different" ? "compare.differentCampaign" : "compare.campaignUnknown")}`);
  }
  if (gameVersionCompatibility === "different") context.push(`- ${t("compare.differentVersion")}`);
  if (mode === "detailed" && (briefing.versions.before || briefing.versions.after)) {
    context.push(`- ${t("briefing.version")} — ${briefing.versions.before ?? unavailable} → ${briefing.versions.after ?? unavailable}`);
  }
  if (briefing.countryPresence !== "both") {
    context.push(`- ${t(briefing.countryPresence === "base_only"
      ? "comparativeBriefing.countryBaseOnly" : "comparativeBriefing.countryTargetOnly")}`);
  }
  context.push(`- ${t("comparativeBriefing.semantics")}`);

  const blocks = [`# ${t("comparativeBriefing.title")}`, context.join("\n")];
  const tableHeader = [
    `| ${t("compare.metric")} | ${t("compare.base")} | ${t("compare.target")} | ${t("compare.change")} | ${t("comparativeBriefing.relative")} |`,
    "| --- | ---: | ---: | ---: | ---: |",
  ];
  const table = (rows: ComparativeMetric[], label: (row: ComparativeMetric) => string) => [
    ...tableHeader,
    ...rows.map((row) => {
      const unit = row.kind === "staffing" ? percent : "";
      const before = row.before === null ? unavailable : format(row.before) + unit;
      const after = row.after === null ? unavailable : format(row.after) + unit;
      const delta = row.delta === null ? unavailable : signed(row.delta) +
        (row.kind === "staffing" ? ` ${t("comparativeBriefing.percentagePoints")}` : "");
      const relative = row.percentage === null ? unavailable : signed(row.percentage) + percent;
      return `| ${label(row)} | ${before} | ${after} | ${delta} | ${relative} |`;
    }),
  ].join("\n");

  for (const section of COMPARATIVE_SECTIONS) {
    if (!sections.includes(section)) continue;
    const groups = briefing.sections[section].filter(({ rows }) => rows.length > 0);
    const notes: string[] = [];
    if (section === "industry") {
      if (briefing.mixedIndustry) notes.push(t("industry.mixedComparison"));
      if (briefing.legacyEstimates) notes.push(t("comparativeBriefing.legacyEstimates"));
    }
    if (section === "stockpile") {
      if (groups.length) notes.push(t("comparativeBriefing.stockpileSemantics"));
      if (briefing.stockpileOmitted) notes.push(t("briefing.moreStockpile", { count: briefing.stockpileOmitted }));
      if (briefing.stockpileUnnamed) notes.push(t("briefing.otherStockpile", { count: briefing.stockpileUnnamed }));
      if (briefing.unresolvedBefore || briefing.unresolvedAfter) {
        const unresolved = [];
        if (briefing.unresolvedBefore) unresolved.push(`${t("compare.base")} ${format(briefing.unresolvedBefore)}`);
        if (briefing.unresolvedAfter) unresolved.push(`${t("compare.target")} ${format(briefing.unresolvedAfter)}`);
        notes.push(`${t("comparativeBriefing.unresolved")} — ${unresolved.join(", ")}`);
      }
    }
    if (!groups.length) unavailableSections.push(section);

    const tables = groups.flatMap(({ heading, rows }) => [
      ...(heading ? [`### ${t(heading)}`] : []),
      table(rows, (row) => section === "stockpile"
        ? (locale.startsWith("ru") ? row.labelRu ?? row.label : row.label)
        : t(row.label)),
    ]);
    if (tables.length || notes.length) {
      blocks.push([`## ${t(comparativeSectionLabel(section))}`, ...tables, ...notes].join("\n\n"));
    }
  }

  if (blocks.length === 2) return { markdown: "", unavailableSections };
  if (unavailableSections.length) {
    blocks.push(`**${t("briefing.unavailable")}** — ${unavailableSections.map((id) => t(comparativeSectionLabel(id))).join(", ")}`);
  }
  return { markdown: blocks.join("\n\n"), unavailableSections };
}
