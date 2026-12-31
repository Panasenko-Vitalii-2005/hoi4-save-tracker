import type { AnalyzeResult } from "@/types";
import type { AnalysisComparisonDto } from "@/types/analysis-comparison";
import { ECONOMY_RESOURCES } from "@/types/economy";
import { getKnownEquipmentDefinitionName } from "@/lib/equipmentNames";
import { relativeChangePercent } from "@/lib/snapshot-change";
import { parseHoi4Date } from "@/lib/utils";
import { briefingCountryTags, extractBriefingSnapshot } from "./extract";
import type { BriefingMode, BriefingSnapshot } from "./model";
import { BRIEFING_EQUIPMENT_NAMES_RU } from "./equipment-names-ru";

export const COMPARATIVE_SECTIONS = ["industry", "military", "manpower", "resources", "stockpile"] as const;
export type ComparativeSection = (typeof COMPARATIVE_SECTIONS)[number];
export type BriefingComparisonContext = Pick<AnalysisComparisonDto, "context" | "equipmentProduction">;

function briefingDate(value: string) {
  const parts = parseHoi4Date(`${value}.0`);
  if (!parts) return null;
  const { year, month, day } = parts;
  return {
    label: `${year}.${month}.${day}`,
    timestamp: new Date(0).setUTCFullYear(year, month - 1, day),
  };
}

/** Keep the briefing projection in memory after the saved result has been read. */
export function projectBriefingAnalysis(result: AnalyzeResult) {
  const countries = new Map<string, BriefingSnapshot>();
  for (const tag of briefingCountryTags(result)) {
    const snapshot = extractBriefingSnapshot(result, tag);
    if (snapshot) countries.set(tag, snapshot);
  }
  return {
    date: briefingDate(result.game_date),
    industryAccountingVersion: result.industryAccountingVersion,
    countries,
  };
}

export type BriefingAnalysis = ReturnType<typeof projectBriefingAnalysis>;

export function compareBriefingDates(base: BriefingAnalysis, target: BriefingAnalysis) {
  const signedDays = base.date && target.date
    ? (target.date.timestamp - base.date.timestamp) / 86_400_000 : null;
  return {
    before: base.date?.label ?? null,
    after: target.date?.label ?? null,
    days: signedDays === null ? null : Math.abs(signedDays),
    reversed: signedDays !== null && signedDays < 0,
  };
}

function finite(value: number | null | undefined) {
  return value != null && Number.isFinite(value) ? value : null;
}

export function compareBriefingValues(
  base: number | null | undefined,
  target: number | null | undefined,
  kind: "quantity" | "balance" | "staffing" | "incompatible" = "quantity",
) {
  const before = finite(base);
  const after = finite(target);
  const delta = before !== null && after !== null && kind !== "incompatible" ? finite(after - before) : null;
  return {
    before,
    after,
    delta,
    percentage: kind === "quantity" && before !== null && after !== null && delta !== null
      ? relativeChangePercent(before, after, delta) : null,
    kind,
  };
}

export type ComparativeMetric = ReturnType<typeof compareBriefingValues> & { label: string; labelRu?: string };
type MetricGroup = { heading?: string; rows: ComparativeMetric[] };

function ownedTotal(industry: BriefingSnapshot["industry"] | undefined) {
  const { civilian, military, dockyards } = industry ?? {};
  return civilian != null && military != null && dockyards != null ? civilian + military + dockyards : null;
}

function staffing(manpower: BriefingSnapshot["manpower"] | undefined) {
  const { current, required } = manpower?.divisions ?? {};
  return current != null && required != null && required > 0 ? (current / required) * 100 : null;
}

function stockpileMagnitude(row: ComparativeMetric): number {
  return Math.max(Math.abs(row.before ?? 0), Math.abs(row.after ?? 0), Math.abs(row.delta ?? 0));
}

export function buildComparativeBriefing(
  comparison: BriefingComparisonContext,
  base: BriefingAnalysis,
  target: BriefingAnalysis,
  tag: string,
  mode: BriefingMode,
) {
  const before = base.countries.get(tag);
  const after = target.countries.get(tag);
  if (!before && !after) return null;
  const detailed = mode === "detailed";
  const mixedIndustry = comparison.context.industryAccountingChanged === true ||
    base.industryAccountingVersion !== target.industryAccountingVersion;
  const factoryKind = mixedIndustry ? "incompatible" : "quantity";
  const left = before?.industry;
  const right = after?.industry;
  const metric = (label: string, ...values: Parameters<typeof compareBriefingValues>): ComparativeMetric =>
    ({ label, ...compareBriefingValues(...values) });
  const available = (row: ComparativeMetric) => row.before !== null || row.after !== null;

  const estimates = [
    metric("briefing.effectiveCivilian", left?.effectiveCivilian, right?.effectiveCivilian, factoryKind),
    metric("briefing.effectiveMilitary", left?.effectiveMilitary, right?.effectiveMilitary, factoryKind),
  ].filter(available);
  const capacity = [
    ...estimates,
    metric("briefing.assignedDockyards", left?.assignedDockyards, right?.assignedDockyards),
  ].filter(available);
  const industry = [...capacity];
  if (detailed || !capacity.length || (mixedIndustry && estimates.length)) {
    industry.push(
      metric("briefing.ownedTotal", ownedTotal(left), ownedTotal(right)),
      metric("briefing.ownedCivilian", left?.civilian, right?.civilian),
      metric("briefing.ownedMilitary", left?.military, right?.military),
      metric("briefing.ownedDockyards", left?.dockyards, right?.dockyards),
    );
  }
  if (detailed) {
    industry.push(
      metric("briefing.shipProduction", left?.shipProduction, right?.shipProduction),
      metric("briefing.shipRepair", left?.shipRepair, right?.shipRepair),
    );
  }

  const manpower = [
    metric("briefing.landDeployed", before?.manpower.divisions.current, after?.manpower.divisions.current),
    metric("briefing.landContributors", before?.manpower.recordedByContributor, after?.manpower.recordedByContributor),
    metric("briefing.landStaffing", staffing(before?.manpower), staffing(after?.manpower), "staffing"),
  ];
  if (detailed) {
    manpower.push(
      metric("briefing.landRequired", before?.manpower.divisions.required, after?.manpower.divisions.required),
      metric("briefing.landMissing", before?.manpower.divisions.missing, after?.manpower.divisions.missing),
    );
  }

  const resourceGroups = ECONOMY_RESOURCES.flatMap((resource) => {
    const start = before?.resources.find((row) => row.resource === resource);
    const end = after?.resources.find((row) => row.resource === resource);
    const fields = detailed ? (["balance", "available", "projects", "production"] as const) : (["balance"] as const);
    const rows = fields.map((key) => metric(`briefing.${key}`, start?.[key], end?.[key], "balance")).filter(available);
    return rows.length ? [{ heading: `economy.resources.${resource}`, rows }] : [];
  });

  const definitions = comparison.equipmentProduction.find((country) => country.countryTag === tag)?.definitions ?? [];
  let unnamed = 0;
  const stockpile = definitions.flatMap(({ equipmentDefinition, stockpile }) => {
    if (!stockpile) return [];
    const name = getKnownEquipmentDefinitionName(equipmentDefinition);
    const { balance, presence } = stockpile;
    const row = metric(name ?? "",
      before && presence !== "target_only" ? balance.before : null,
      after && presence !== "base_only" ? balance.after : null,
      "balance",
    );
    if (!available(row)) return [];
    if (!name) {
      unnamed++;
      return [];
    }
    return [{ ...row, labelRu: BRIEFING_EQUIPMENT_NAMES_RU[equipmentDefinition.trim().toLowerCase()] }];
  }).sort((a, b) => stockpileMagnitude(b) - stockpileMagnitude(a) || a.label.localeCompare(b.label, "en"));
  const visibleStockpile = detailed ? stockpile : stockpile.slice(0, 5);

  const sections: Record<ComparativeSection, MetricGroup[]> = {
    industry: [{ rows: industry.filter(available) }],
    military: [{ rows: [
      metric("briefing.divisions", before?.military.divisions, after?.military.divisions),
      metric("briefing.aircraft", before?.military.aircraft, after?.military.aircraft),
      metric("briefing.ships", before?.military.ships, after?.military.ships),
    ].filter(available) }],
    manpower: [{ rows: manpower.filter(available) }],
    resources: detailed ? resourceGroups : [{
      rows: resourceGroups.flatMap(({ heading, rows }) => rows.map((row) => ({ ...row, label: heading }))),
    }],
    stockpile: [{ rows: visibleStockpile }],
  };
  return {
    sections,
    dates: compareBriefingDates(base, target),
    versions: { before: before?.gameVersion ?? null, after: after?.gameVersion ?? null },
    countryPresence: !before ? "target_only" : !after ? "base_only" : "both",
    mixedIndustry: mixedIndustry && estimates.length > 0,
    legacyEstimates: !mixedIndustry && estimates.length > 0 &&
      (left?.legacyEstimates === true || right?.legacyEstimates === true),
    stockpileOmitted: stockpile.length - visibleStockpile.length,
    stockpileUnnamed: unnamed,
    unresolvedBefore: before?.stockpile.unresolvedEntries ?? 0,
    unresolvedAfter: after?.stockpile.unresolvedEntries ?? 0,
  };
}
