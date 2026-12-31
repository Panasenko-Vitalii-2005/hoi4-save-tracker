import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RecentAnalysis } from "@/types";
import { useAppTranslation } from "@/i18n";
import type { AnalysisComparisonDto } from "@/types/analysis-comparison";
import { analyzerUnavailableMessage } from "@/lib/analysis-error";
import { AnalysisComparisonResults } from "./AnalysisComparisonResults";
import { ComparisonReport } from "@/components/reports/ComparisonReport";
import { apiFetch } from "@/lib/api-client";
import { trackCampaignReview } from "@/lib/product-telemetry";

function compareGameDates(
  baseDate: string,
  targetDate: string,
): "after" | "same" | "before" | "unknown" {
  const parse = (value: string) => {
    const match = /^(\d+)\.(\d{1,2})\.(\d{1,2})$/.exec(value);
    if (!match) return null;
    const parts = match.slice(1).map(Number);
    return parts[0] > 0 &&
      parts[1] >= 1 &&
      parts[1] <= 12 &&
      parts[2] >= 1 &&
      parts[2] <= 31
      ? parts
      : null;
  };
  const base = parse(baseDate);
  const target = parse(targetDate);
  if (!base || !target) return "unknown";
  for (let index = 0; index < base.length; index++) {
    if (target[index] > base[index]) return "after";
    if (target[index] < base[index]) return "before";
  }
  return "same";
}

export function AnalysisComparison({
  items,
  busy,
  onUnavailable,
  optionsLoading = false,
  optionsUnavailable = false,
  onRetryOptions,
  onAnalyzeSave,
  initialPair,
}: {
  items: RecentAnalysis[];
  busy: boolean;
  onUnavailable: () => void;
  optionsLoading?: boolean;
  optionsUnavailable?: boolean;
  onRetryOptions?: () => void;
  onAnalyzeSave?: () => void;
  initialPair?: { baseHash: string; targetHash: string };
}) {
  const { t } = useAppTranslation();
  const [baseHash, setBaseHash] = useState(initialPair?.baseHash ?? "");
  const [targetHash, setTargetHash] = useState(initialPair?.targetHash ?? "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<
    { message: string } | { key: "compare.selectedUnavailable" } | null
  >(null);
  const errorMessage = error && ("key" in error ? t(error.key) : error.message);
  const [errorRetryable, setErrorRetryable] = useState(false);
  const [completed, setCompleted] = useState<{
    data: AnalysisComparisonDto;
    baseName: string;
    targetName: string;
  } | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const available = useMemo(
    () => items.filter((item) => item.hasPersistedResult === true),
    [items],
  );

  const base = available.find((item) => item.hash === baseHash);
  const target = available.find((item) => item.hash === targetHash);
  const selectedChronology =
    base && target ? compareGameDates(base.gameDate, target.gameDate) : null;
  const completedMatchesSelection =
    completed?.data.baseHash === baseHash &&
    completed?.data.targetHash === targetHash;
  useEffect(() => {
    const data = completed?.data;
    if (
      !data ||
      !Object.values(data.summary).some(
        ({ before, after }) =>
          typeof before === "number" &&
          Number.isFinite(before) &&
          typeof after === "number" &&
          Number.isFinite(after),
      ) ||
      loading ||
      error ||
      busy ||
      optionsLoading ||
      optionsUnavailable ||
      !available.some((item) => item.hash === data.baseHash) ||
      !available.some((item) => item.hash === data.targetHash) ||
      data.context.sameAnalysis ||
      data.context.campaignCompatibility !== "same" ||
      data.context.gameVersionCompatibility === "different" ||
      data.context.chronology !== "target_after_base"
    )
      return;
    void trackCampaignReview("compare", data.baseHash, data.targetHash);
  }, [
    completed,
    loading,
    error,
    busy,
    optionsLoading,
    optionsUnavailable,
    available,
  ]);
  const cancel = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    setLoading(false);
  }, []);

  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [],
  );
  useEffect(() => {
    if (optionsLoading || optionsUnavailable) return;
    if ((baseHash && !base) || (targetHash && !target)) {
      cancel();
      if (!base) setBaseHash("");
      if (!target) setTargetHash("");
      setError({ key: "compare.selectedUnavailable" });
      setErrorRetryable(false);
    }
  }, [baseHash, targetHash, base, target, cancel, optionsLoading, optionsUnavailable]);

  const select = (side: "base" | "target", hash: string) => {
    cancel();
    setError(null);
    setErrorRetryable(false);
    if (side === "base") setBaseHash(hash);
    else setTargetHash(hash);
  };
  const compare = async () => {
    if (pending.current || busy || !base || !target) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError(null);
    setErrorRetryable(false);
    let reachedService = false;
    try {
      const query = new URLSearchParams({
        base: base.hash,
        target: target.hash,
      });
      const response = await apiFetch(`/api/analyze/compare?${query}`, {
        signal: controller.signal,
      });
      reachedService = true;
      if (pending.current !== controller) return;
      if (response.status === 404 || response.status === 410) {
        setError({ message: "One or both saved results are no longer available. Refreshing recent analyses…" });
        setErrorRetryable(false);
        onUnavailable();
        return;
      }
      if (!response.ok) throw new Error("Comparison unavailable");
      const data = (await response.json()) as AnalysisComparisonDto;
      if (pending.current !== controller) return;
      if (
        data.baseHash !== base.hash ||
        data.targetHash !== target.hash ||
        !Array.isArray(data.countries) ||
        !Array.isArray(data.equipmentProduction) ||
        !data.summary ||
        !data.context
      )
        throw new Error("Invalid comparison response");
      setCompleted({
        data,
        baseName: base.fileName,
        targetName: target.fileName,
      });
      setReportOpen(false);
    } catch {
      if (pending.current === controller) {
        setError({
          message: reachedService
            ? "Could not compare saved analyses. The saved results are unchanged. Try again."
            : analyzerUnavailableMessage(),
        });
        setErrorRetryable(true);
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setLoading(false);
      }
    }
  };

  if (available.length < 2 || (initialPair && (optionsLoading || optionsUnavailable))) {
    if (optionsUnavailable) {
      return (
        <section
          className="panel analysis-comparison-controls analysis-comparison-empty"
          aria-label={t("compare.label")}
        >
          <div>
            <span className="eyebrow">{t("compare.eyebrow")}</span>
            <h2>{t("compare.unavailable")}</h2>
            <p>{t("compare.unavailableBody")}</p>
          </div>
          {onRetryOptions && (
            <button
              className="button button-secondary"
              onClick={onRetryOptions}
            >
              {t("common.retry")}
            </button>
          )}
        </section>
      );
    }
    if (optionsLoading) {
      return (
        <section
          className="panel analysis-comparison-controls analysis-comparison-empty"
          aria-label={t("compare.label")}
          aria-busy="true"
        >
          <div>
            <span className="eyebrow">{t("compare.eyebrow")}</span>
            <h2>{t("compare.loadingOptions")}</h2>
            <p>{t("compare.reading")}</p>
          </div>
        </section>
      );
    }
    const noneAvailable = available.length === 0;
    return (
      <section
        className="panel analysis-comparison-controls analysis-comparison-empty"
        aria-label={t("compare.label")}
      >
        <div>
          <span className="eyebrow">{t("compare.eyebrow")}</span>
          <h2>{t("compare.title")}</h2>
          <p>
            {noneAvailable
              ? t("compare.needTwo")
              : t("compare.needOneMore")}
          </p>
        </div>
        {errorMessage && <p className="recovery-notice" role="alert">{errorMessage}</p>}
        {onAnalyzeSave && (
          <button className="button button-primary" onClick={onAnalyzeSave}>
            {noneAvailable ? t("analysis.analyzeSave") : t("compare.analyzeAnother")}
          </button>
        )}
      </section>
    );
  }

  if (
    completed &&
    reportOpen &&
    available.some(({ hash }) => hash === completed.data.baseHash) &&
    available.some(({ hash }) => hash === completed.data.targetHash)
  )
    return (
      <ComparisonReport
        data={completed.data}
        baseName={completed.baseName}
        targetName={completed.targetName}
        selectedCountryTag={
          completed.data.countries.find(({ hasChanges }) => hasChanges)?.tag ??
          completed.data.countries[0]?.tag ??
          null
        }
        onBack={() => setReportOpen(false)}
      />
    );

  return (
    <>
      <section
        className="panel analysis-comparison-controls"
        aria-label={t("compare.label")}
        aria-busy={loading}
      >
        <div className="comparison-control-layout">
          <div className="comparison-control-copy">
            <span className="eyebrow">{t("compare.eyebrow")}</span>
            <h2>{t("compare.title")}</h2>
            <p className="comparison-subtitle">
              {t("compare.subtitle")}
              <span>{t("compare.semantics")}</span>
            </p>
          </div>
          <div className="comparison-picker-region">
            <div className="comparison-save-picker">
              {(["base", "target"] as const).map((side) => {
                const selected = side === "base" ? base : target;
                return (
                  <label
                    className="comparison-save-card"
                    key={side}
                    htmlFor={`compare-${side}`}
                  >
                    <span className="comparison-save-role">
                      {side === "base" ? t("compare.base") : t("compare.target")}
                    </span>
                    <select
                      id={`compare-${side}`}
                      value={selected?.hash ?? ""}
                      onChange={(e) => select(side, e.target.value)}
                    >
                      <option value="">{t("compare.select")}</option>
                      {available.map((item) => (
                        <option key={item.hash} value={item.hash}>
                          {item.fileName}
                        </option>
                      ))}
                    </select>
                    <span className="comparison-save-date">
                      {selected?.gameDate || t("compare.noSave")}
                    </span>
                  </label>
                );
              })}
              <button
                className="button button-secondary comparison-swap"
                aria-label={t("compare.swapAria")}
                title={t("compare.swapAria")}
                disabled={!base || !target}
                onClick={() => {
                  cancel();
                  setError(null);
                  setErrorRetryable(false);
                  setBaseHash(targetHash);
                  setTargetHash(baseHash);
                }}
              >
                <span aria-hidden="true">⇄</span>
                <span className="comparison-swap-label">{t("compare.swap")}</span>
              </button>
            </div>
            <div className="comparison-actions">
              <button
                className="button button-primary"
                disabled={!base || !target || busy || loading}
                onClick={() => void compare()}
              >
                {loading ? t("compare.comparing") : t("compare.action")}
              </button>
            </div>
          </div>
        </div>
        <p className="micro-copy" role="status" aria-live="polite">
          {loading ? t("compare.loading") : ""}
        </p>
        {errorMessage && (
          <div className="recovery-notice" role="alert">
            <span>{errorMessage}</span>
            {errorRetryable && (
              <button
                className="button button-secondary"
                onClick={() => void compare()}
                disabled={loading || busy || !base || !target}
              >
                {t("common.retry")}
              </button>
            )}
          </div>
        )}
        {base && target && !completedMatchesSelection && (
          <div
            className="comparison-context comparison-selection-context"
            aria-label="Selected comparison context"
          >
            {base.hash === target.hash ? (
              <p className="comparison-context-note">
                Base and Target are the same saved analysis.
              </p>
            ) : selectedChronology === "same" ? (
              <p className="comparison-context-note">
                Base and Target have the same game date.
              </p>
            ) : null}
            {selectedChronology === "before" && (
              <p className="comparison-context-warning" role="status">
                Target save is earlier than Base save. Changes are still
                calculated as Target − Base.
              </p>
            )}
          </div>
        )}
        {completed &&
          !completedMatchesSelection && (
            <p className="micro-copy">
              Showing the last completed comparison below. Press Compare to
              update it.
            </p>
          )}
      </section>
      {completed && (
        <AnalysisComparisonResults
          {...completed}
          showContext={completedMatchesSelection}
          briefingAvailable={completedMatchesSelection && !!base && !!target && !loading}
          onViewReport={() => setReportOpen(true)}
        />
      )}
    </>
  );
}
