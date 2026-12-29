import { BRIEFING_SECTIONS, type BriefingOptions, type BriefingSnapshot, type BriefingTranslate } from "./model";
import { buildBriefingSections, type FactValue } from "./sections";

function briefingValueFormatter(locale: string): (value: FactValue) => string {
  const integer = new Intl.NumberFormat(locale);
  const decimal = integer.formatToParts(1.5).find(({ type }) => type === "decimal")?.value ?? ".";
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 });

  return (value) => {
    if (typeof value === "string") return value;
    if (typeof value === "number") {
      // Preserve all serialized decimal digits, including scientific notation.
      const raw = String(value);
      if (raw.includes("e")) return raw;
      const [whole, fraction] = raw.split(".");
      return integer.format(Number(whole)) + (fraction ? decimal + fraction : "");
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
  const sections = buildBriefingSections(snapshot, mode, t);
  const unavailableSections = [];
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
