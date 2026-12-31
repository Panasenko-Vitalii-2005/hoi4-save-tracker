import { useId, useMemo, useRef, useState } from "react";
import { appLocale, useAppTranslation } from "@/i18n";
import type { AnalyzeResult } from "@/types";
import { formatCountryDisplayName, resolvePreferredCountryTag } from "@/lib/utils";
import { briefingCountryTags, extractBriefingSnapshot } from "@/lib/campaign-briefing/extract";
import { formatCampaignBriefing } from "@/lib/campaign-briefing/markdown";
import { BRIEFING_SECTIONS, type BriefingMode, type BriefingOptions, type BriefingTranslate } from "@/lib/campaign-briefing/model";
import "./CampaignBriefing.css";

export function CampaignBriefing({
  result,
  preferredCountryTag,
}: {
  result: AnalyzeResult;
  preferredCountryTag?: string | null;
}) {
  const tags = useMemo(() => briefingCountryTags(result), [result]);
  return (
    <BriefingEditor
      tags={tags}
      preferredCountryTag={preferredCountryTag ?? result.by_country[0]?.tag}
      sectionIds={BRIEFING_SECTIONS}
      sectionLabel={(id) => `briefing.sections.${id}`}
      build={(tag, options, t, locale) => {
        const snapshot = extractBriefingSnapshot(result, tag);
        return snapshot ? formatCampaignBriefing(snapshot, options, t, locale) : null;
      }}
    />
  );
}

export function BriefingEditor<Section extends string>({
  tags, preferredCountryTag, sectionIds, sectionLabel, build,
  countryLabel = formatCountryDisplayName,
  noCountries = "briefing.noCountries",
}: {
  tags: readonly string[];
  preferredCountryTag?: string | null;
  sectionIds: readonly Section[];
  sectionLabel: (id: Section) => string;
  countryLabel?: (tag: string) => string;
  noCountries?: string;
  build: (tag: string, options: BriefingOptions<Section>, t: BriefingTranslate, locale: string) =>
    { markdown: string; unavailableSections: readonly Section[] } | null;
}) {
  const { t, i18n } = useAppTranslation();
  const locale = appLocale(i18n.language);
  const previewId = useId();
  const preview = useRef<HTMLTextAreaElement>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [mode, setMode] = useState<BriefingMode>("compact");
  const [sections, setSections] = useState<readonly Section[]>(sectionIds);
  const [feedback, setFeedback] = useState<{ markdown: string; message: "copied" | "copyFailed" } | null>(null);
  const tag = resolvePreferredCountryTag(tags, selectedTag ?? preferredCountryTag);
  const briefing = useMemo(() => tag ? build(tag, { mode, sections }, t, locale) : null,
    [build, locale, mode, sections, tag, t]);
  const markdown = briefing?.markdown ?? "";

  async function copyBriefing() {
    if (!markdown) return;
    try {
      await navigator.clipboard.writeText(markdown);
      setFeedback({ markdown, message: "copied" });
    } catch {
      if (preview.current?.value === markdown) {
        preview.current.focus();
        preview.current.select();
      }
      setFeedback({ markdown, message: "copyFailed" });
    }
  }

  if (!tag) return <div className="panel campaign-briefing"><p>{t(noCountries)}</p></div>;

  return (
    <div className="panel campaign-briefing">
      <div className="campaign-briefing-controls">
        <label className="compact-field">
          <span>{t("briefing.country")}</span>
          <select value={tag} onChange={(event) => {
            setSelectedTag(event.target.value);
            setFeedback(null);
          }}>
            {tags.map((countryTag) => (
              <option key={countryTag} value={countryTag}>{countryLabel(countryTag)}</option>
            ))}
          </select>
        </label>
        <label className="compact-field">
          <span>{t("briefing.mode")}</span>
          <select value={mode} onChange={(event) => {
            setMode(event.target.value === "detailed" ? "detailed" : "compact");
            setFeedback(null);
          }}>
            <option value="compact">{t("briefing.compact")}</option>
            <option value="detailed">{t("briefing.detailed")}</option>
          </select>
        </label>
        <fieldset className="campaign-briefing-sections">
          <legend>{t("briefing.sectionPicker")}</legend>
          {sectionIds.map((id) => (
            <label key={id}>
              <input type="checkbox" checked={sections.includes(id)} onChange={({ target }) => {
                const checked = target.checked;
                setSections((previous) => checked ? [...previous, id] : previous.filter((item) => item !== id));
                setFeedback(null);
              }} />
              {t(sectionLabel(id))}
            </label>
          ))}
        </fieldset>
      </div>
      <div className="campaign-briefing-result">
        <div className="panel-head campaign-briefing-preview-head">
          {markdown && <label htmlFor={previewId}>{t("briefing.preview")}</label>}
          <button type="button" className="button button-primary" disabled={!markdown} onClick={() => void copyBriefing()}>
            {t("briefing.copy")}
          </button>
        </div>
        {markdown ? (
          <textarea id={previewId} ref={preview} value={markdown} readOnly spellCheck={false} rows={16} />
        ) : (
          <p className="micro-copy" role="status">{t(sections.length ? "briefing.noData" : "briefing.selectSections")}</p>
        )}
        {markdown && !!briefing?.unavailableSections.length && (
          <p className="micro-copy">
            {t("briefing.unavailable")} — {briefing.unavailableSections.map((id) => t(sectionLabel(id))).join(", ")}
          </p>
        )}
        <div role="status" aria-atomic="true" className="micro-copy">
          {feedback?.markdown === markdown && t(`briefing.${feedback.message}`)}
        </div>
      </div>
    </div>
  );
}
