import { BRIEFING_SECTIONS, type BriefingOptions, type BriefingSectionId, type BriefingSnapshot, type BriefingTranslate } from "./model";
import { buildBriefingSections, type FactValue } from "./sections";

export function briefingValueFormatter(locale: string): (value: FactValue) => string {
  const ordinary = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const small = new Intl.NumberFormat(locale, { maximumSignificantDigits: 2 });
  const tiny = new Intl.NumberFormat(locale, { notation: "scientific", maximumSignificantDigits: 2 });
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 });

  return (value) => {
    if (typeof value === "string") return value;
    if (typeof value === "number") {
      if (value === 0) return ordinary.format(0);
      const magnitude = Math.abs(value);
      const format = magnitude < 1e-6 ? tiny : magnitude < 0.01 ? small : ordinary;
      const parts = format.formatToParts(value);
      const displayed = Number(parts.map(({ type, value: part }) => {
        switch (type) {
          case "group": return "";
          case "decimal": return ".";
          case "exponentSeparator": return "e";
          case "minusSign":
          case "exponentMinusSign": return "-";
          default: return part;
        }
      }).join(""));
      // Ignore representation noise when rounding the displayed value makes no meaningful change.
      const rounded = Math.abs(value - displayed) > Number.EPSILON * magnitude;
      return `${rounded ? "≈" : ""}${parts.map(({ value: part }) => part).join("")}`;
    }
    const { numerator, denominator } = value;
    const rounded = (BigInt(numerator) * 10_000n) % BigInt(denominator) !== 0n;
    return `${rounded ? "≈" : ""}${percent.format(numerator / denominator)}`;
  };
}

export function formatCampaignBriefing(
  snapshot: BriefingSnapshot,
  { mode, sections: selected }: BriefingOptions,
  t: BriefingTranslate,
  locale: string,
) {
  const sections = buildBriefingSections(snapshot, mode, t, locale);
  const unavailableSections: BriefingSectionId[] = [];
  const blocks = [];
  const formatValue = briefingValueFormatter(locale);

  for (const id of BRIEFING_SECTIONS) {
    if (!selected.includes(id)) continue;
    const groups = sections[id].filter(({ facts, notes }) => facts.length || notes?.length);
    if (!groups.length) {
      unavailableSections.push(id);
      continue;
    }

    blocks.push([
      `## ${t(`briefing.sections.${id}`)}`,
      ...groups.map(({ heading, facts, notes }) => [
        ...(heading ? [`### ${heading}`, ""] : []),
        ...facts.map(({ label, values }) => {
          const parts = values.map(({ label: qualifier, value }) =>
            qualifier ? `${qualifier} ${formatValue(value)}` : formatValue(value),
          );
          return `- ${label} — ${parts.join(" · ")}`;
        }),
        ...(notes ?? []).map((note) => `- ${note}`),
      ].join("\n")),
    ].join("\n\n"));
  }

  return {
    markdown: blocks.length ? [`# ${t("briefing.title")}`, ...blocks].join("\n\n") : "",
    unavailableSections,
  };
}
