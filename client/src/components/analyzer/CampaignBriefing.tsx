import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { appLocale, useAppTranslation } from "@/i18n";
import type { AnalyzeResult } from "@/types";
import { resolvePreferredCountryTag } from "@/lib/utils";
import { formatBriefingCountryLabel } from "@/lib/campaign-briefing/catalog-names";
import { briefingCountryTags, extractBriefingSnapshot } from "@/lib/campaign-briefing/extract";
import { formatCampaignBriefing } from "@/lib/campaign-briefing/markdown";
import { BRIEFING_SECTIONS, type BriefingMode, type BriefingOptions, type BriefingTranslate } from "@/lib/campaign-briefing/model";
import { collectWorldBriefing, WORLD_RANK_LIMITS, WORLD_SECTIONS, type WorldRankLimit } from "@/lib/campaign-briefing/world";
import { formatWorldBriefing, worldSectionLabel } from "@/lib/campaign-briefing/world-markdown";
import "./CampaignBriefing.css";

export function CampaignBriefing({
  result,
  preferredCountryTag,
}: {
  result: AnalyzeResult;
  preferredCountryTag?: string | null;
}) {
  const { t } = useAppTranslation();
  const tags = useMemo(() => briefingCountryTags(result), [result]);
  const [scope, setScope] = useState<"country" | "world">("country");
  const [worldOpened, setWorldOpened] = useState(false);
  return (
    <>
      <label className="compact-field campaign-briefing-scope">
        <span>{t("worldBriefing.scope")}</span>
        <select value={scope} onChange={({ target }) => {
          const next = target.value === "world" ? "world" : "country";
          if (next === "world") setWorldOpened(true);
          setScope(next);
        }}>
          <option value="country">{t("briefing.country")}</option>
          <option value="world">{t("worldBriefing.world")}</option>
        </select>
      </label>
      <div hidden={scope !== "country"}>
        <BriefingEditor
          tags={tags}
          preferredCountryTag={preferredCountryTag ?? result.by_country[0]?.tag}
          sectionIds={BRIEFING_SECTIONS}
          sectionLabel={(id) => `briefing.sections.${id}`}
          build={(tag, options, translate, locale) => {
            const snapshot = extractBriefingSnapshot(result, tag);
            return snapshot ? formatCampaignBriefing(snapshot, options, translate, locale) : null;
          }}
        />
      </div>
      {worldOpened && <div hidden={scope !== "world"}><WorldBriefingEditor result={result} /></div>}
    </>
  );
}

function WorldBriefingEditor({ result }: { result: AnalyzeResult }) {
  const { t } = useAppTranslation();
  const [limit, setLimit] = useState<WorldRankLimit>(5);
  const world = useMemo(() => collectWorldBriefing(result), [result]);
  return (
    <BriefingForm
      sectionIds={WORLD_SECTIONS}
      sectionLabel={worldSectionLabel}
      build={(options, translate, locale) => formatWorldBriefing(world, { ...options, limit }, translate, locale)}
      controls={(clearFeedback) => (
        <label className="compact-field">
          <span>{t("worldBriefing.rankLimit")}</span>
          <select value={limit} onChange={({ target }) => {
            const value = WORLD_RANK_LIMITS.find((option) => String(option) === target.value);
            if (value !== undefined) setLimit(value);
            clearFeedback();
          }}>
            {WORLD_RANK_LIMITS.map((value) => (
              <option key={value} value={value}>{t("worldBriefing.top", { count: value })}</option>
            ))}
          </select>
        </label>
      )}
    />
  );
}

type BriefingOutput<Section extends string> = { markdown: string; unavailableSections: readonly Section[] } | null;

export function BriefingEditor<Section extends string>({
  tags, preferredCountryTag, sectionIds, sectionLabel, build,
  noCountries = "briefing.noCountries",
}: {
  tags: readonly string[];
  preferredCountryTag?: string | null;
  sectionIds: readonly Section[];
  sectionLabel: (id: Section) => string;
  noCountries?: string;
  build: (tag: string, options: BriefingOptions<Section>, t: BriefingTranslate, locale: string) =>
    BriefingOutput<Section>;
}) {
  const { t, i18n } = useAppTranslation();
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const tag = resolvePreferredCountryTag(tags, selectedTag ?? preferredCountryTag);
  if (!tag) return <div className="panel campaign-briefing"><p>{t(noCountries)}</p></div>;

  return (
    <BriefingForm
      sectionIds={sectionIds}
      sectionLabel={sectionLabel}
      build={(options, translate, locale) => build(tag, options, translate, locale)}
      controls={(clearFeedback) => (
        <label className="compact-field">
          <span>{t("briefing.country")}</span>
          <select value={tag} onChange={({ target }) => {
            setSelectedTag(target.value);
            clearFeedback();
          }}>
            {tags.map((countryTag) => (
              <option key={countryTag} value={countryTag}>{formatBriefingCountryLabel(countryTag, appLocale(i18n.language))}</option>
            ))}
          </select>
        </label>
      )}
    />
  );
}

function BriefingForm<Section extends string>({ sectionIds, sectionLabel, build, controls }: {
  sectionIds: readonly Section[];
  sectionLabel: (id: Section) => string;
  build: (options: BriefingOptions<Section>, t: BriefingTranslate, locale: string) => BriefingOutput<Section>;
  controls: (clearFeedback: () => void) => ReactNode;
}) {
  const { t, i18n } = useAppTranslation();
  const locale = appLocale(i18n.language);
  const previewId = useId();
  const preview = useRef<HTMLTextAreaElement>(null);
  const [mode, setMode] = useState<BriefingMode>("compact");
  const [sections, setSections] = useState<readonly Section[]>(sectionIds);
  const [feedback, setFeedback] = useState<{ markdown: string; message: "copied" | "copyFailed" } | null>(null);
  const briefing = useMemo(() => build({ mode, sections }, t, locale), [build, locale, mode, sections, t]);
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

  return (
    <div className="panel campaign-briefing">
      <div className="campaign-briefing-controls">
        {controls(() => setFeedback(null))}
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
