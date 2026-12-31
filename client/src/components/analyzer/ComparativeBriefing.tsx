import { useEffect, useMemo, useState } from "react";
import { appLocale, useAppTranslation } from "@/i18n";
import { isAnalyzeResult } from "@/lib/analyze-result";
import { apiFetch } from "@/lib/api-client";
import {
  COMPARATIVE_SECTIONS,
  projectBriefingAnalysis,
  type BriefingAnalysis,
} from "@/lib/campaign-briefing/comparative";
import {
  comparativeCountryLabel,
  comparativeSectionLabel,
  formatComparativeBriefing,
} from "@/lib/campaign-briefing/comparative-markdown";
import type { AnalysisComparisonDto } from "@/types/analysis-comparison";
import { BriefingEditor } from "./CampaignBriefing";

async function loadAnalysis(hash: string, signal: AbortSignal) {
  const response = await apiFetch(`/api/analyze/recent/${encodeURIComponent(hash)}/result`, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Saved result unavailable");
  const result: unknown = await response.json();
  if (!isAnalyzeResult(result)) throw new Error("Invalid saved result");
  return projectBriefingAnalysis(result);
}

export function ComparativeBriefing({ data, preferredCountryTag }: {
  data: AnalysisComparisonDto;
  preferredCountryTag: string | null;
}) {
  const { t } = useAppTranslation();
  const [activated, setActivated] = useState(false);
  return (
    <details className="comparative-briefing" onToggle={(event) => {
      if (event.currentTarget.open) setActivated(true);
    }}>
      <summary>{t("comparativeBriefing.title")}</summary>
      {activated && <ComparativeBriefingContent data={data} preferredCountryTag={preferredCountryTag} />}
    </details>
  );
}

function ComparativeBriefingContent({ data, preferredCountryTag }: {
  data: AnalysisComparisonDto;
  preferredCountryTag: string | null;
}) {
  const { t, i18n } = useAppTranslation();
  const locale = appLocale(i18n.language);
  const { baseHash, targetHash } = data;
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    base: BriefingAnalysis;
    target: BriefingAnalysis;
  } | "error" | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const base = loadAnalysis(baseHash, signal);
    const target = baseHash === targetHash ? base : loadAnalysis(targetHash, signal);
    void Promise.all([base, target]).then(([before, after]) => {
      if (!signal.aborted) setLoaded({ base: before, target: after });
    }).catch(() => {
      if (!signal.aborted) {
        setLoaded("error");
        controller.abort();
      }
    });
    return () => controller.abort();
  }, [attempt, baseHash, targetHash]);

  const tags = useMemo(() => loaded && loaded !== "error"
    ? [...new Set([...loaded.base.countries.keys(), ...loaded.target.countries.keys()])].sort()
    : [], [loaded]);

  if (!loaded) return <p className="micro-copy" role="status">{t("comparativeBriefing.loading")}</p>;
  if (loaded === "error") {
    return (
      <div className="recovery-notice" role="alert">
        <span>{t("comparativeBriefing.loadFailed")}</span>
        <button type="button" className="button button-secondary" onClick={() => {
          setLoaded(null);
          setAttempt((count) => count + 1);
        }}>{t("common.retry")}</button>
      </div>
    );
  }

  return (
    <BriefingEditor
      tags={tags}
      preferredCountryTag={preferredCountryTag}
      countryLabel={(tag) => comparativeCountryLabel(tag, locale)}
      noCountries="comparativeBriefing.noCountries"
      sectionIds={COMPARATIVE_SECTIONS}
      sectionLabel={comparativeSectionLabel}
      build={(tag, options, translate, language) =>
        formatComparativeBriefing(data, loaded.base, loaded.target, tag, options, translate, language)}
    />
  );
}
