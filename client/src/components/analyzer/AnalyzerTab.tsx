import React, {
  Suspense,
  useState,
  useMemo,
  useEffect,
  useLayoutEffect,
  useEffectEvent,
  useCallback,
  useId,
  useRef,
} from "react";
import type { AnalyzeResult, CountryStats, RecentAnalysis } from "@/types";
import type { CampaignSnapshotNavigation } from "@/types/campaign-trends";
import {
  apiAnalyzeUpload,
  apiFetch,
  type SaveUploadProgress as UploadMeasurement,
} from "@/lib/api-client";
import { formatFileSize } from "@/lib/snapshot-folder";
import { SaveUploadProgress } from "./SaveUploadProgress";
import { AnalysisPersistenceNotice } from "./AnalysisPersistenceNotice";
import {
  readAnalysisPersistence,
  type AnalysisPersistence,
} from "@/lib/analysis-persistence";
import { SummaryGrid } from "@/components/ui/SummaryGrid";
import {
  countryFullName,
  fmtBig,
  formatCountryDisplayName,
  resolvePreferredCountryTag,
  shortEqName,
} from "@/lib/utils";
import { usePlotTheme } from "@/hooks/usePlotTheme";
import { WarCasualtiesTab } from "./WarCasualtiesTab";
import { NavalLossesTab } from "./NavalLossesTab";
import { ProductionTab } from "./ProductionTab";
import { StockpileTab } from "./StockpileTab";
import { EconomyTab } from "./EconomyTab";
import { CampaignBriefing } from "./CampaignBriefing";
import { CountryComparisonDashboard } from "./CountryComparisonDashboard";
import { defaultComparisonPreferences } from "@/lib/country-comparison";
import { LandForcesTab } from "./LandForcesTab";
import { CountryDisplay } from "./CountryDisplay";
import { RecentAnalyses, type RecentComparisonState } from "./RecentAnalyses";
import { AnalysisComparison } from "./AnalysisComparison";
import {
  BatchAnalysisPanel,
  type BatchAnalysisPanelHandle,
} from "./BatchAnalysisPanel";
import {
  analyzerUnavailableMessage,
  analysisError,
  analysisFileReadError,
  analysisNetworkError,
  type AnalysisFailure,
} from "@/lib/analysis-error";
import { isAnalyzeResult } from "@/lib/analyze-result";
import { estimatedFactoryTotal, industryMetricValue } from "@/lib/industry-metrics";
import { ExportControls } from "@/components/ui/ExportControls";
import {
  buildSingleSaveExport,
  prettyJson,
  singleSaveCsv,
  singleSaveExportFilename,
} from "@/lib/data-export";
import {
  SingleSaveReport,
  type SingleSaveReportContext,
} from "@/components/reports/SingleSaveReport";
import { BinarySaveRecovery } from "./BinarySaveRecovery";
import {
  trackAnalysisEvent,
  type AnalysisSection,
} from "@/lib/product-telemetry";
import { useAppTranslation } from "@/i18n";
import { useAuthenticatedAccountId } from "@/components/auth/authenticated-account";

const Plot = React.lazy(() => import("react-plotly.js"));

interface SaveFile {
  name: string;
  path: string;
  size_mb: number;
  modified: string;
}
function probeUploadFile(file: File): Promise<void> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve();
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(new DOMException("File read aborted"));
    try {
      reader.readAsArrayBuffer(file.slice(0, 1));
    } catch (error) {
      reject(error);
    }
  });
}

function isSaveBrowserData(
  value: unknown,
): value is { dir: string; exists: boolean; files: SaveFile[] } {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return (
    typeof data.dir === "string" &&
    typeof data.exists === "boolean" &&
    Array.isArray(data.files) &&
    data.files.every(
      (file) =>
        !!file &&
        typeof file === "object" &&
        typeof (file as Record<string, unknown>).name === "string" &&
        typeof (file as Record<string, unknown>).path === "string" &&
        typeof (file as Record<string, unknown>).size_mb === "number" &&
        typeof (file as Record<string, unknown>).modified === "string",
    )
  );
}
function formatOverviewNumber(value: number | null | undefined): string {
  return value != null && Number.isFinite(value) ? value.toLocaleString() : "—";
}

type SortCol = "tag" | "manpowerInField" | "divisions" | "aircraft" | "ships" |
  "effectiveMilitaryFactories" | "effectiveCivilianFactories" | "effectiveDockyards";
type AnalysisView = AnalysisSection | "economy" | "country-comparison" | "campaign-briefing";

const ANALYZER_TABS = [
  ["overview", "analysis.sections.overview"],
  ["country-comparison", "countryComparison.tab"],
  ["campaign-briefing", "briefing.title"],
  ["war-casualties", "analysis.sections.warCasualties"],
  ["naval-losses", "analysis.sections.navalLosses"],
  ["stockpile", "analysis.sections.stockpile"],
  ["economy", "economy.title"],
  ["production", "analysis.sections.production"],
  ["land-forces", "analysis.sections.landForces"],
] as const satisfies ReadonlyArray<readonly [AnalysisView, string]>;

const ANALYZER_VIEW_KEY: Record<AnalysisSection, string> = {
  overview: "overview",
  "war-casualties": "warCasualties",
  "naval-losses": "navalLosses",
  stockpile: "stockpile",
  production: "production",
  "land-forces": "landForces",
};

function AnalyzerViewContext({
  view,
  gameDate,
  actions,
  sectionRef,
}: {
  view: AnalysisView;
  gameDate: string;
  actions?: React.ReactNode;
  sectionRef?: React.Ref<HTMLElement>;
}) {
  const { t } = useAppTranslation();
  const prefix =
    view === "economy"
      ? "economy"
      : view === "country-comparison"
        ? "countryComparison"
        : view === "campaign-briefing"
          ? "briefing"
          : `analysis.views.${ANALYZER_VIEW_KEY[view]}`;
  return (
    <section className="analyzer-view-context" ref={sectionRef}>
      <div>
        <span>{t(`${prefix}.eyebrow`)}</span>
        <h2 tabIndex={sectionRef ? -1 : undefined}>{t(`${prefix}.title`)}</h2>
        <p>{t(`${prefix}.description`)}</p>
      </div>
      <div className="analyzer-view-side">
        <div className="analyzer-view-date">
          <span>{t("analysis.context.saveDate")}</span>
          <strong>{gameDate}</strong>
        </div>
        {actions}
      </div>
    </section>
  );
}

function SaveBrowser({
  onSelect,
  onUpload,
  onFileSelected,
  onBatchUpload,
  analyzing,
}: {
  onSelect: (p: string, n: string) => void;
  onUpload: (file: File) => void;
  onFileSelected: () => boolean;
  onBatchUpload: () => void;
  analyzing: boolean;
}) {
  const { t, i18n } = useAppTranslation();
  const fileInput = useRef<HTMLInputElement>(null);
  const selectedFileRef = useRef<File | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dir, setDir] = useState("");
  const [files, setFiles] = useState<SaveFile[]>([]);
  const [page, setPage] = useState(1);
  const [exists, setExists] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const PAGE_SIZE = 10;

  const loadDir = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    let reachedService = false;
    try {
      const response = await apiFetch("/api/saves");
      reachedService = true;
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok || !isSaveBrowserData(data))
        throw new Error("Local saves unavailable");
      setDir(data.dir);
      setExists(data.exists);
      setFiles([...data.files].reverse());
      setPage(1);
    } catch {
      setLoadError(
        reachedService
          ? t("analysis.localLoadFailed")
          : analyzerUnavailableMessage(),
      );
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    loadDir();
  }, [loadDir]);

  const fmt = (iso: string) => {
    const d = new Date(iso);
    return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  };

  return (
    <section
      id="analyze-one-save"
      className="panel analyzer-save-browser"
      aria-busy={analyzing}
    >
      <div className="panel-head analyzer-save-browser-head">
        <div className="analyzer-save-browser-copy">
          <span className="batch-analysis-eyebrow">{t("analysis.singleEyebrow")}</span>
          <h2>{t("analysis.singleTitle")}</h2>
          <p>{t("analysis.singleBody")}</p>
        </div>
        <button
          className="button button-primary analyzer-save-action"
          disabled={analyzing}
          onClick={() => {
            if (selectedFileRef.current) onUpload(selectedFileRef.current);
            else fileInput.current?.click();
          }}
        >
          {t("analysis.analyzeSave")}
        </button>
        {selectedFile && (
          <button
            className="button button-secondary analyzer-save-action"
            disabled={analyzing}
            onClick={() => fileInput.current?.click()}
          >
            {t("analysis.chooseAnother")}
          </button>
        )}
        <button
          className="button button-secondary analyzer-save-action"
          disabled={analyzing}
          onClick={onBatchUpload}
        >
          {t("analysis.importCampaign")}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".hoi4"
          aria-label={t("analysis.uploadAria")}
          disabled={analyzing}
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file && !analyzing && onFileSelected()) {
              selectedFileRef.current = file;
              setSelectedFile(file);
            }
            event.target.value = "";
          }}
        />
        <button
          className="button button-secondary analyzer-save-action"
          onClick={loadDir}
          disabled={loading}
        >
          ↻ {t("analysis.refresh")}
        </button>
      </div>
      {selectedFile && (
        <div className="analyzer-selected-file">
          <strong>{t("analysis.uploadProgress.selected", {
            name: selectedFile.name,
            size: formatFileSize(
              selectedFile.size,
              i18n.resolvedLanguage ?? i18n.language,
            ),
          })}</strong>
          <span>{t("analysis.uploadProgress.selectionHint")}</span>
        </div>
      )}
      <div className="analyzer-save-directory">
        <div className="analyzer-save-directory-label">
          {t("analysis.localDirectory")}
        </div>
        <div className="analyzer-save-directory-path">
          {dir || "…"}
        </div>
      </div>
      {loadError && (
        <div className="recovery-notice" role="alert">
          <span>{loadError}</span>
          <button
            className="button button-secondary"
            onClick={() => void loadDir()}
            disabled={loading}
          >
            {t("common.retry")}
          </button>
        </div>
      )}
      {loading && files.length === 0 ? (
        <div className="micro-copy" style={{ padding: "16px 0" }}>
          {t("analysis.scanning")}
        </div>
      ) : !loadError && !exists ? (
        <div className="micro-copy" style={{ padding: "16px 0" }}>
          {t("analysis.localDirectoryUnavailable")}
        </div>
      ) : !loadError && files.length === 0 ? (
        <div className="micro-copy" style={{ padding: "16px 0" }}>
          {t("analysis.noLocalFiles")}
        </div>
      ) : files.length > 0 ? (
        <>
          <div className="panel-head analyzer-save-pagination">
            <div />
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span className="micro-copy">
                {t("analysis.page", { page, total: Math.max(1, Math.ceil(files.length / PAGE_SIZE)) })}
              </span>
              <button
                className="button button-secondary"
                onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                disabled={page === 1}
                style={{ padding: "6px 12px" }}
              >
                ← {t("analysis.previous")}
              </button>
              <button
                className="button button-secondary"
                onClick={() =>
                  setPage((prev) =>
                    Math.min(
                      Math.max(1, Math.ceil(files.length / PAGE_SIZE)),
                      prev + 1,
                    ),
                  )
                }
                disabled={page >= Math.ceil(files.length / PAGE_SIZE)}
                style={{ padding: "6px 12px" }}
              >
                {t("analysis.next")} →
              </button>
            </div>
          </div>
          <div className="table-wrap">
            <table className="recent-table">
              <thead>
                <tr>
                  <th>{t("analysis.saveFile")}</th>
                  <th style={{ textAlign: "right" }}>{t("analysis.size")}</th>
                  <th style={{ textAlign: "right" }}>{t("analysis.lastModified")}</th>
                </tr>
              </thead>
              <tbody>
                {files
                  .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
                  .map((f) => (
                    <tr
                      key={f.path}
                      className="analyzer-save-row"
                      onClick={() => {
                        if (!analyzing) onSelect(f.path, f.name);
                      }}
                      tabIndex={analyzing ? -1 : 0}
                      aria-disabled={analyzing}
                      aria-label={t("analysis.analyzeFile", { name: f.name })}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          if (!analyzing) onSelect(f.path, f.name);
                        }
                      }}
                    >
                      <td>
                        <span
                          style={{
                            fontFamily: '"IBM Plex Mono",monospace',
                            fontSize: 13,
                          }}
                        >
                          {f.name}
                        </span>
                      </td>
                      <td className="numeric-cell analyzer-save-meta">
                        {f.size_mb} MB
                      </td>
                      <td className="numeric-cell analyzer-save-meta">
                        {fmt(f.modified)}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </section>
  );
}

export type AnalyzerDestination =
  | { target: "analyze" | "import" }
  | CampaignSnapshotNavigation;

type AnalyzerNavigationRequest = AnalyzerDestination & { request: number };

export function AnalyzerTab({
  readOnlyResult,
  onNavigateToCampaignTrends,
  navigationRequest,
}: {
  readOnlyResult?: AnalyzeResult;
  onNavigateToCampaignTrends?: () => void;
  navigationRequest?: AnalyzerNavigationRequest | null;
} = {}) {
  const { t } = useAppTranslation();
  const readOnly = readOnlyResult !== undefined;
  const accountId = useAuthenticatedAccountId();
  const BASE = { ...usePlotTheme(), autosize: true };
  const [status, setStatus] = useState<{
    type: "idle" | "loading" | "ok" | "error" | "busy" | "warning";
    msg: string;
    recovery?: AnalysisFailure["recovery"];
    reason?: AnalysisFailure["reason"];
  }>({ type: "idle", msg: "" });
  const analysisInFlight = useRef(false);
  const analysisRequest = useRef<AbortController | null>(null);
  const [uploadProgress, setUploadProgress] = useState<UploadMeasurement | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const lastAnalysis = useRef<{
    filePath: string;
    fileName: string;
    uploadedFile?: File;
  } | null>(null);
  const persistenceRetry = useRef<typeof lastAnalysis.current>(null);
  const [persistenceOutcome, setPersistenceOutcome] =
    useState<AnalysisPersistence | null>(null);
  const resultRequestVersion = useRef(0);
  const openingRequest = useRef<{ controller: AbortController; fromIntelligence: boolean } | null>(null);
  const [openingHash, setOpeningHash] = useState<string | null>(null);
  const [openError, setOpenError] = useState("");
  const [historyVersion, setHistoryVersion] = useState(0);
  const [comparisonState, setComparisonState] =
    useState<RecentComparisonState | null>(null);
  const [comparisonNavigation, setComparisonNavigation] = useState<
    Extract<AnalyzerNavigationRequest, { target: "comparison" }> | null
  >(null);
  const comparisonStartRef = useRef<HTMLDivElement>(null);
  const lastScrolledComparison = useRef(0);
  const handledSnapshotRequest = useRef(0);
  const onComparisonStateChange = useCallback(
    (next: RecentComparisonState) => setComparisonState(next),
    [],
  );
  const overviewStartRef = useRef<HTMLElement>(null);
  const openErrorRef = useRef<HTMLDivElement>(null);
  const [openDestination, setOpenDestination] = useState<{
    target: "result" | "error";
    version: number;
    focus: boolean;
  } | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const batchPanelRef = useRef<BatchAnalysisPanelHandle>(null);
  const [result, setResult] = useState<AnalyzeResult | null>(
    readOnlyResult ?? null,
  );
  const [resultSource, setResultSource] = useState<SingleSaveReportContext>({
    fileName: null,
    analysisHash: null,
    playerCountryTag: null,
  });
  const [reportOpen, setReportOpen] = useState(false);
  const [prevResult, setPrevResult] = useState<AnalyzeResult | null>(null);
  const [countryComparisonVersion, setCountryComparisonVersion] = useState(0);
  const [countryComparisonPreferences, setCountryComparisonPreferences] = useState(
    () => defaultComparisonPreferences(readOnlyResult?.by_country ?? []),
  );
  const [sortCol, setSortCol] = useState<SortCol>("manpowerInField");
  const [sortAsc, setSortAsc] = useState(false);
  const [filter, setFilter] = useState("");
  const [showEq, setShowEq] = useState(false);
  const [eqCountry, setEqCountry] = useState("");
  const [navalLossCountryTag, setNavalLossCountryTag] = useState<
    string | null | undefined
  >(undefined);
  const [navalKillCountryTag, setNavalKillCountryTag] = useState<
    string | undefined
  >(undefined);
  const [analysisView, setAnalysisView] =
    useState<AnalysisView>("overview");
  const viewId = useId();
  const viewTabListRef = useRef<HTMLDivElement>(null);
  const [economyCountryTag, setEconomyCountryTag] = useState<string | null>(null);
  const [productionCountryTag, setProductionCountryTag] = useState<
    string | null
  >(null);
  const [productionDefinitionName, setProductionDefinitionName] = useState<
    string | null
  >(null);
  const [landForcesCountryTag, setLandForcesCountryTag] = useState<
    string | null
  >(null);
  const [landForcesDivisionKey, setLandForcesDivisionKey] = useState<
    string | null
  >(null);

  const tabId = (view: AnalysisView) => `${viewId}-tab-${view}`;
  const panelId = (view: AnalysisView) => `${viewId}-panel-${view}`;

  const handleViewTabKey = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    let next: number;
    switch (event.key) {
      case "Home":
        next = 0;
        break;
      case "End":
        next = ANALYZER_TABS.length - 1;
        break;
      case "ArrowLeft":
      case "ArrowRight": {
        const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
        const step = (event.key === "ArrowRight") !== rtl ? 1 : -1;
        next = (index + step + ANALYZER_TABS.length) % ANALYZER_TABS.length;
        break;
      }
      default:
        return;
    }
    event.preventDefault();
    event.currentTarget.ownerDocument.getElementById(tabId(ANALYZER_TABS[next][0]))?.focus();
  };

  useLayoutEffect(() => {
    const tabList = viewTabListRef.current;
    if (!tabList) return;
    const focused = tabList.ownerDocument.activeElement;
    // A newly loaded result can change selection while a tab still has focus.
    if (focused?.parentElement === tabList && focused.matches('[role="tab"][aria-selected="false"]')) {
      tabList.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
    }
  }, [analysisView]);

  useEffect(() => {
    const hash = resultSource.analysisHash;
    if (readOnly || !result || !hash) return;
    void trackAnalysisEvent("analysis_opened", hash);
  }, [readOnly, result, resultSource.analysisHash]);

  useEffect(() => {
    const hash = resultSource.analysisHash;
    // Local views outside the existing telemetry section allowlist emit no event.
    if (readOnly || !result || !hash || analysisView === "economy" ||
        analysisView === "country-comparison" || analysisView === "campaign-briefing") return;
    void trackAnalysisEvent(
      "analysis_section_viewed",
      hash,
      analysisView,
    );
  }, [analysisView, readOnly, result, resultSource.analysisHash]);

  const cancelOpening = useCallback((intelligenceOnly = false) => {
    const request = openingRequest.current;
    if (!request || (intelligenceOnly && !request.fromIntelligence)) return;
    resultRequestVersion.current++;
    openingRequest.current = null;
    request.controller.abort();
    setOpeningHash(null);
  }, []);

  const invalidatePendingSnapshot = () => {
    if (navigationRequest?.target === "snapshot") {
      handledSnapshotRequest.current = navigationRequest.request;
    }
  };

  const refreshComparisonOptions = useEffectEvent(() => {
    // The initial history request already runs when the Analyzer first mounts.
    if (comparisonState !== null) setHistoryVersion((value) => value + 1);
  });

  useEffect(() => {
    if (!navigationRequest || readOnly) return;
    if (navigationRequest.target === "snapshot") {
      setReportOpen(false);
      return;
    }
    if (navigationRequest.target === "comparison") {
      cancelOpening();
      setReportOpen(false);
      refreshComparisonOptions();
      setComparisonNavigation(navigationRequest);
      return;
    }
    const section = document.getElementById(
      navigationRequest.target === "import"
        ? "import-campaign"
        : "analyze-one-save",
    );
    section?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    section?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [navigationRequest, readOnly, cancelOpening]);

  // A child may still be publishing the previous list when a new refresh starts.
  const historyRefreshPending = comparisonState?.settledRefreshVersion !== historyVersion;
  const comparisonVisible = !readOnly && comparisonState !== null && !reportOpen;
  useEffect(() => {
    if (!comparisonVisible || !comparisonNavigation ||
        lastScrolledComparison.current === comparisonNavigation.request) return;
    lastScrolledComparison.current = comparisonNavigation.request;
    comparisonStartRef.current?.focus({ preventScroll: true });
    comparisonStartRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [comparisonNavigation, comparisonVisible]);

  useEffect(() => {
    if (!openDestination || openDestination.version !== resultRequestVersion.current) return;
    const isResult = openDestination.target === "result";
    const section = isResult ? overviewStartRef.current : openErrorRef.current;
    if (!section || section.closest("[hidden]")) return;
    if (openDestination.focus) {
      // Respect focus the user has moved while the saved result was loading.
      if (document.activeElement !== document.body) return;
      const target = isResult ? section.querySelector("h2") : section;
      target?.focus({ preventScroll: true });
    }
    section.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [openDestination]);

  useEffect(
    () => () => {
      resultRequestVersion.current++;
      openingRequest.current?.controller.abort();
      openingRequest.current = null;
      analysisRequest.current?.abort();
      analysisRequest.current = null;
    },
    [],
  );

  const applyResult = (
    data: AnalyzeResult,
    source: SingleSaveReportContext,
  ) => {
    // Persisted hashes identify the same save across reopen requests. Temporary
    // results use object identity; ordinary rerenders never replace this key.
    const sameAnalysis = source.analysisHash
      ? source.analysisHash === resultSource.analysisHash
      : data === result;
    if (!sameAnalysis) {
      setCountryComparisonVersion((version) => version + 1);
      setCountryComparisonPreferences(defaultComparisonPreferences(data.by_country));
    }
    const initialEqCountry =
      resolvePreferredCountryTag(
        Object.keys(data.equipment_by_country).sort(),
        source.playerCountryTag,
      ) ??
      data.by_country[0]?.tag ??
      "";
    setPrevResult(result);
    setResult(data);
    setResultSource(source);
    setReportOpen(false);
    setAnalysisView("overview");
    setEconomyCountryTag(
      resolvePreferredCountryTag(
        data.economy?.countrySummaries.map(({ countryTag }) => countryTag) ?? [],
        source.playerCountryTag,
      ),
    );
    setEqCountry(initialEqCountry);
    setProductionCountryTag(
      resolvePreferredCountryTag(
        data.militaryProductionSummaries.map(({ countryTag }) => countryTag),
        source.playerCountryTag,
      ),
    );
    setProductionDefinitionName(null);
    setLandForcesCountryTag(
      resolvePreferredCountryTag(
        data.divisionSummaries.map(({ countryTag }) => countryTag),
        source.playerCountryTag,
      ),
    );
    setLandForcesDivisionKey(null);
    setShowEq(true);
  };

  const openResult = async (
    item: Pick<RecentAnalysis, "hash" | "fileName" | "playerCountryTag">,
    fromIntelligence = false,
  ) => {
    // Separate from the upload lock; a newer analysis can supersede this read.
    if (openingRequest.current || analysisInFlight.current) return;
    invalidatePendingSnapshot();
    const controller = new AbortController();
    const request = { controller, fromIntelligence };
    openingRequest.current = request;
    const version = ++resultRequestVersion.current;
    const active = () => openingRequest.current === request &&
      version === resultRequestVersion.current && !controller.signal.aborted;
    const showError = (message: string) => {
      setOpenError(message);
      if (fromIntelligence) setOpenDestination({ target: "error", version, focus: true });
    };
    setOpeningHash(item.hash);
    setOpenError("");
    try {
      const response = await apiFetch(
        `/api/analyze/recent/${encodeURIComponent(item.hash)}/result`,
        { signal: controller.signal },
      );
      if (!active()) return;
      if (response.status === 404 || response.status === 410) {
        showError(
          "The saved analysis result is no longer available. The original .hoi4 file was not stored; analyze it again to recreate the result.",
        );
        setHistoryVersion((value) => value + 1);
        return;
      }
      if (!response.ok) {
        showError(
          "Could not open the saved analysis. Your currently displayed result is unchanged. Try again.",
        );
        return;
      }
      const data: unknown = await response.json().catch(() => null);
      if (!active()) return;
      if (!isAnalyzeResult(data)) {
        showError(
          "Could not open the saved analysis because its stored result cannot be read. The original .hoi4 file was not stored; analyze it again to recreate the result.",
        );
        return;
      }
      applyResult(data, {
        fileName: item.fileName,
        analysisHash: item.hash,
        playerCountryTag: item.playerCountryTag ?? null,
      });
      setPersistenceOutcome("saved");
      persistenceRetry.current = null;
      setOpenDestination({ target: "result", version, focus: fromIntelligence });
      setStatus({
        type: "ok",
        msg: `✓ Opened analysis: ${item.fileName} — ${data.game_date} · Original parse: ${data.parse_seconds}s`,
      });
    } catch {
      if (active())
        showError(
          "Could not open the saved analysis. Cannot reach the analyzer service. Your currently displayed result is unchanged; check that the application is running and try again.",
        );
    } finally {
      if (openingRequest.current === request) {
        openingRequest.current = null;
        setOpeningHash(null);
      }
    }
  };

  const openSnapshot = useEffectEvent((snapshot: { hash: string; fileName: string }) => {
    document.getElementById("recent-analyses")?.scrollIntoView?.({
      behavior: "smooth",
      block: "start",
    });
    if (analysisInFlight.current || batchRunning) {
      setOpenError(t("intelligence.analyzerBusy"));
      setOpenDestination({ target: "error", version: resultRequestVersion.current, focus: true });
      return;
    }
    cancelOpening();
    const item = comparisonState?.items.find(({ hash }) => hash === snapshot.hash);
    void openResult(item ?? snapshot, true);
  });

  const historyLoaded = comparisonState !== null && !historyRefreshPending && !comparisonState.optionsLoading;
  useEffect(() => {
    if (readOnly || reportOpen || !historyLoaded || navigationRequest?.target !== "snapshot" ||
        handledSnapshotRequest.current === navigationRequest.request) return;
    handledSnapshotRequest.current = navigationRequest.request;
    openSnapshot(navigationRequest);
  }, [navigationRequest, readOnly, reportOpen, historyLoaded]);

  const analyze = async (
    filePath: string,
    fileName: string,
    uploadedFile?: File,
  ) => {
    // Guard synchronously: multiple events can arrive before React rerenders.
    if (analysisInFlight.current || batchRunning) return;
    invalidatePendingSnapshot();
    analysisInFlight.current = true;
    cancelOpening();
    lastAnalysis.current = { filePath, fileName, uploadedFile };
    const version = ++resultRequestVersion.current;
    const controller = new AbortController();
    analysisRequest.current = controller;
    const active = () =>
      version === resultRequestVersion.current && !controller.signal.aborted;
    setOpenError("");
    setUploadProgress(null);
    setIsUploading(false);
    setStatus({
      type: "loading",
      msg: `${uploadedFile ? `${t("analysis.uploadProgress.preparing")} ${fileName}` : t("analysis.analyzing", { name: fileName })}${result ? t("analysis.previousSafe") : ""}`,
    });
    try {
      if (uploadedFile) {
        try {
          // Force a bounded read before upload so a stale/unavailable browser
          // File is not misreported as an analyzer-service outage.
          await probeUploadFile(uploadedFile);
        } catch {
          if (!active()) return;
          lastAnalysis.current = null;
          setStatus(analysisFileReadError());
          return;
        }
      }
      if (!active()) return;
      const formData = new FormData();
      if (uploadedFile) formData.append("file", uploadedFile);
      const resp = await (uploadedFile
        ? apiAnalyzeUpload(formData, {
            signal: controller.signal,
            onUploading: () => {
              if (!active()) return;
              setIsUploading(true);
              setStatus({
                type: "loading",
                msg: `${t("analysis.uploadProgress.uploading")} ${fileName}${result ? t("analysis.previousSafe") : ""}`,
              });
            },
            onProgress: (progress) => {
              if (active()) setUploadProgress(progress);
            },
            onUploaded: () => {
              if (!active()) return;
              setIsUploading(false);
              setUploadProgress(null);
              setStatus({
                type: "loading",
                msg: `${t("analysis.uploadProgress.analyzing")} ${fileName}${result ? t("analysis.previousSafe") : ""}`,
              });
            },
          })
        : apiFetch("/api/analyze", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: filePath }),
            signal: controller.signal,
          }));
      if (!active()) return;
      if (!resp.ok) {
        const failure = await analysisError(resp);
        if (!active()) return;
        if (failure.recovery === "choose-file") lastAnalysis.current = null;
        setStatus(failure);
        return;
      }
      const data: unknown = await resp.json().catch(() => null);
      if (!active()) return;
      if (!isAnalyzeResult(data)) {
        setStatus({
          type: "error",
          msg: t("analysis.responseUnreadable"),
          recovery: "retry",
        });
        return;
      }
      const persistence = readAnalysisPersistence(resp.headers);
      applyResult(data, {
        fileName,
        analysisHash: persistence.savedHash,
        playerCountryTag: null,
      });
      setPersistenceOutcome(persistence.outcome);
      persistenceRetry.current =
        persistence.outcome === "saved"
          ? null
          : { filePath, fileName, uploadedFile };
      lastAnalysis.current = null;
      setHistoryVersion((value) => value + 1);
      setStatus({
        type: persistence.outcome === "saved" ? "ok" : "warning",
        msg: `${persistence.outcome === "saved" ? "✓ " : ""}${fileName} — ${data.parse_seconds}s · ${data.file_size_mb} MB · ${data.game_date}`,
      });
    } catch (error) {
      if (!active()) return;
      setStatus(
        error instanceof DOMException && error.name === "AbortError"
          ? {
              type: "error",
              msg: t("analysis.uploadProgress.cancelled"),
              recovery: "retry",
            }
          : analysisNetworkError(),
      );
    } finally {
      if (analysisRequest.current === controller) {
        analysisRequest.current = null;
        analysisInFlight.current = false;
        if (version === resultRequestVersion.current) {
          setUploadProgress(null);
          setIsUploading(false);
        }
      }
    }
  };

  // Keep the notice with the displayed result, even when a new file is selected
  // or a retry fails. Temporary results never receive a saved-action/telemetry hash.
  const persistenceNotice = !readOnly && result && persistenceOutcome && (
    <AnalysisPersistenceNotice
      outcome={persistenceOutcome}
      disabled={status.type === "loading" || batchRunning || !!openingHash}
      onRetry={
        persistenceRetry.current
          ? () => {
              const attempt = persistenceRetry.current;
              if (attempt)
                void analyze(attempt.filePath, attempt.fileName, attempt.uploadedFile);
            }
          : undefined
      }
    />
  );

  const sortedRows = useMemo(() => {
    if (!result) return [];
    const filterUpper = filter.toUpperCase();
    return [
      ...result.by_country.filter(
        (r) =>
          !filter ||
          r.tag.toUpperCase().includes(filterUpper) ||
          countryFullName(r.tag).toUpperCase().includes(filterUpper),
      ),
    ].sort((a, b) => {
      if (sortCol === "tag") {
        const na = countryFullName(String(a.tag));
        const nb = countryFullName(String(b.tag));
        return sortAsc ? na.localeCompare(nb) : nb.localeCompare(na);
      }
      if (sortCol === "effectiveMilitaryFactories" || sortCol === "effectiveCivilianFactories" || sortCol === "effectiveDockyards") {
        const va = industryMetricValue(a, sortCol);
        const vb = industryMetricValue(b, sortCol);
        if (va === null) return vb === null ? 0 : 1;
        if (vb === null) return -1;
        return sortAsc ? va - vb : vb - va;
      }
      const va = a[sortCol] ?? 0;
      const vb = b[sortCol] ?? 0;
      return sortAsc ? va - vb : vb - va;
    });
  }, [result, sortCol, sortAsc, filter]);

  const handleSort = (col: SortCol) => {
    if (sortCol === col) setSortAsc((p) => !p);
    else {
      setSortCol(col);
      setSortAsc(col === "tag");
    }
  };

  // Derived views — computed from CountryStats[], no duplication
  const mpRows = useMemo(
    () =>
      result?.by_country.filter((r) => r.manpowerInField > 0).slice(0, 30) ??
      [],
    [result],
  );
  const navyAirRows = useMemo(
    () =>
      [...(result?.by_country ?? [])]
        .filter((r) => r.ships > 0 || r.aircraft > 0)
        .sort((a, b) => b.ships + b.aircraft - (a.ships + a.aircraft))
        .slice(0, 25),
    [result],
  );
  const industryRows = useMemo(
    () =>
      [...(result?.by_country ?? [])]
        .filter(
          (r) =>
            (industryMetricValue(r, "effectiveMilitaryFactories") ?? 0) > 0 ||
            (industryMetricValue(r, "effectiveCivilianFactories") ?? 0) > 0 ||
            (industryMetricValue(r, "effectiveDockyards") ?? 0) > 0,
        )
        .sort(
          (a, b) =>
            (estimatedFactoryTotal(b) ?? -1) - (estimatedFactoryTotal(a) ?? -1),
        )
        .slice(0, 25),
    [result],
  );
  const industryLabels = useMemo(
    () => [...industryRows].reverse().map((r) => countryFullName(r.tag)),
    [industryRows],
  );
  const industryY = useMemo(
    () => industryLabels.map((_, idx) => idx),
    [industryLabels],
  );

  const topIndustry = useMemo(() => industryRows.filter((row) =>
    (estimatedFactoryTotal(row) ?? 0) > 0,
  ).slice(0, 10), [industryRows]);
  const topNavy = useMemo(
    () =>
      [...(result?.by_country ?? [])]
        .filter((r) => r.ships > 0)
        .sort((a, b) => b.ships - a.ships)
        .slice(0, 10),
    [result],
  );
  const topAir = useMemo(
    () =>
      [...(result?.by_country ?? [])]
        .filter((r) => r.aircraft > 0)
        .sort((a, b) => b.aircraft - a.aircraft)
        .slice(0, 10),
    [result],
  );
  const topDeployedManpower = useMemo(
    () =>
      [...(result?.by_country ?? [])]
        .filter((r) => r.manpowerInField > 0)
        .sort((a, b) => b.manpowerInField - a.manpowerInField)
        .slice(0, 10),
    [result],
  );
  const equipmentTotalsByCountry = useMemo(() => {
    if (!result) return [] as [string, number][];
    return Object.entries(result.equipment_by_country)
      .map(
        ([tag, equipment]) =>
          [
            tag,
            Object.values(equipment).reduce((sum, value) => sum + value, 0),
          ] as [string, number],
      )
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
  }, [result]);
  const topEquipmentLabels = useMemo(
    () => equipmentTotalsByCountry.map(([tag]) => countryFullName(tag)),
    [equipmentTotalsByCountry],
  );
  const topEquipmentValues = useMemo(
    () => equipmentTotalsByCountry.map(([, value]) => value),
    [equipmentTotalsByCountry],
  );

  // world_equipment is available on `result.totals` if needed later

  const prevTotals = prevResult?.totals;
  const diffTotals = useMemo(() => {
    if (!result || !prevTotals) return null;
    const previousIndustry = estimatedFactoryTotal(prevTotals);
    const currentIndustry = estimatedFactoryTotal(result.totals);
    return {
      industry: previousIndustry !== null && currentIndustry !== null &&
        result.industryAccountingVersion === prevResult?.industryAccountingVersion
        ? currentIndustry - previousIndustry : null,
      ships: result.totals.ships - prevTotals.ships,
      aircraft: result.totals.aircraft - prevTotals.aircraft,
      manpowerInField:
        result.totals.manpowerInField - prevTotals.manpowerInField,
    };
  }, [result, prevTotals, prevResult?.industryAccountingVersion]);

  const renderDelta = (value: number) =>
    `${value >= 0 ? "+" : ""}${value.toLocaleString()}`;

  const summaryCards = useMemo(() => {
    if (!result) return [];
    const cards = [
      {
        label: t("analysis.overview.gameDate"),
        value: result.game_date,
        sub: t("analysis.overview.fileSize", { size: result.file_size_mb }),
      },
      {
        label: t("analysis.overview.activeCountries"),
        value: result.active_countries,
        sub: t("analysis.overview.statesOwned"),
      },
      {
        label: t("analysis.overview.totalManpower"),
        value: fmtBig(result.totals.manpowerInField),
        sub: t("analysis.overview.divisionsCount", { count: result.totals.divisions.toLocaleString() }),
      },
      {
        label: t("analysis.overview.warIndustryCard"),
        value: formatOverviewNumber(industryMetricValue(result.totals, "effectiveMilitaryFactories")),
        sub: t("analysis.overview.industrySummary", {
          civ: formatOverviewNumber(industryMetricValue(result.totals, "effectiveCivilianFactories")),
          dockyards: formatOverviewNumber(industryMetricValue(result.totals, "effectiveDockyards")),
        }),
      },
    ];
    if (diffTotals) {
      if (diffTotals.industry !== null) {
        cards.push({
          label: t("industry.factoryDelta"),
          value: renderDelta(diffTotals.industry),
          sub: "vs previous save",
        });
      }
      cards.push(
        {
          label: `${t("analysis.overview.ships")} Δ`,
          value: renderDelta(diffTotals.ships),
          sub: "vs previous save",
        },
        {
          label: `${t("analysis.overview.aircraft")} Δ`,
          value: renderDelta(diffTotals.aircraft),
          sub: "vs previous save",
        },
        {
          label: `${t("analysis.overview.manpowerMetric")} Δ`,
          value: renderDelta(diffTotals.manpowerInField),
          sub: "vs previous save",
        },
      );
    }
    return cards;
  }, [result, diffTotals, t]);

  const eqCountries = useMemo(
    () =>
      Object.keys(result?.equipment_by_country ?? {}).sort((a, b) =>
        countryFullName(a).localeCompare(countryFullName(b)),
      ),
    [result],
  );
  const selectedEqCountry = useMemo(
    () =>
      eqCountry && eqCountries.includes(eqCountry)
        ? eqCountry
        : eqCountries[0] || "",
    [eqCountry, eqCountries],
  );

  const selectedProductionEffectiveMilitaryFactories = useMemo(
    () => industryMetricValue(
      result?.by_country.find(
        ({ tag }) => tag === productionCountryTag,
      ), "effectiveMilitaryFactories",
    ),
    [productionCountryTag, result],
  );

  useEffect(() => {
    if (result && eqCountries.length > 0 && !eqCountry) {
      setEqCountry(eqCountries[0]);
    } else if (eqCountry && !eqCountries.includes(eqCountry)) {
      setEqCountry(eqCountries[0] ?? "");
    }
  }, [eqCountry, eqCountries, result]);

  const eqEntries = useMemo(() => {
    if (!selectedEqCountry || !result?.equipment_by_country) return [];
    return Object.entries(result.equipment_by_country[selectedEqCountry] ?? {})
      .map((entry) => [entry[0], entry[1]] as [string, number])
      .filter(([, value]) => value > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 35);
  }, [result, selectedEqCountry]);
  const worldEntries = useMemo(
    () => Object.entries(result?.world_equipment ?? {}).slice(0, 20),
    [result],
  );

  const renderSortHeader = (col: SortCol, label: string) => (
    <th
      scope="col"
      aria-sort={sortCol === col ? (sortAsc ? "ascending" : "descending") : undefined}
      className={`sortable${sortCol === col ? (sortAsc ? " sort-asc" : " sort-desc") : ""}`}
    >
      <button type="button" className="analyzer-column-sort" onClick={() => handleSort(col)}>
        {label}<span className="analyzer-sort-indicator" aria-hidden="true" />
      </button>
    </th>
  );

  // Computed gradient color for manpower bar
  const mpColor = (r: CountryStats) => {
    const t = r.manpowerInField / (mpRows[0]?.manpowerInField || 1);
    return `rgb(${Math.round(11 + 206 * t)},${Math.round(122 - 43 * t)},${Math.round(117 - 74 * t)})`;
  };

  if (result && reportOpen)
    return (
      <div className="analyzer-shell">
        {persistenceNotice}
        <SingleSaveReport
          result={result}
          context={resultSource}
          onBack={() => setReportOpen(false)}
        />
      </div>
    );

  return (
    <div className="analyzer-shell">
      {!readOnly && (
        <>
          <SaveBrowser
            analyzing={status.type === "loading" || batchRunning}
            onSelect={analyze}
            onUpload={(file) => analyze("", file.name, file)}
            onFileSelected={() => {
              if (analysisInFlight.current || batchRunning) return false;
              lastAnalysis.current = null;
              setUploadProgress(null);
              setIsUploading(false);
              setStatus({ type: "idle", msg: "" });
              return true;
            }}
            onBatchUpload={() => batchPanelRef.current?.openPicker()}
          />

          <BatchAnalysisPanel
            key={accountId}
            ref={batchPanelRef}
            accountId={accountId ?? undefined}
            disabled={status.type === "loading"}
            onRunningChange={(running) => {
              if (running) {
                invalidatePendingSnapshot();
                cancelOpening(true);
              }
              setBatchRunning(running);
            }}
            onHistoryChanged={() => setHistoryVersion((value) => value + 1)}
            onNavigateToCampaignTrends={onNavigateToCampaignTrends}
          />

          <div role="status" aria-live="polite" aria-atomic="true">
            {status.type !== "idle" && (
              <div
                className={`panel analyzer-status ${status.type}${status.reason === "unsupported-binary-save" ? " binary-save-recovery-status" : ""}`}
                style={{ padding: "14px 20px" }}
              >
                {status.reason === "unsupported-binary-save" ? (
                  <BinarySaveRecovery
                    onChooseFile={() =>
                      document
                        .querySelector<HTMLInputElement>(
                          '#analyze-one-save input[type="file"]',
                        )
                        ?.click()
                    }
                  />
                ) : (
                  <>
                    {status.type === "loading" && (
                      <span className="spinner" aria-hidden="true" />
                    )}
                    <span>
                      {status.type === "warning" && persistenceOutcome
                        ? `${t(`analysis.persistence.${persistenceOutcome}`)} `
                        : ""}
                      {status.msg}
                    </span>
                    {status.type === "loading" && isUploading && (
                      <SaveUploadProgress progress={uploadProgress} />
                    )}
                    {status.recovery && status.type !== "loading" && (
                      <button
                        className="button button-secondary analyzer-status-action"
                        onClick={() => {
                          if (status.recovery === "choose-file") {
                            document
                              .querySelector<HTMLInputElement>(
                                '#analyze-one-save input[type="file"]',
                              )
                              ?.click();
                            return;
                          }
                          const attempt = lastAnalysis.current;
                          if (attempt)
                            void analyze(
                              attempt.filePath,
                              attempt.fileName,
                              attempt.uploadedFile,
                            );
                        }}
                      >
                        {status.recovery === "choose-file"
                          ? t("analysis.chooseAnother")
                          : t("analysis.retryAnalysis")}
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          <RecentAnalyses
            refreshVersion={historyVersion}
            onOpen={(item) => void openResult(item)}
            openingHash={openingHash}
            openError={openError}
            openErrorRef={openErrorRef}
            analyzing={status.type === "loading" || batchRunning}
            onAnalyzeSave={() =>
              document
                .querySelector<HTMLInputElement>(
                  '#analyze-one-save input[type="file"]',
                )
                ?.click()
            }
            onImportCampaign={() => batchPanelRef.current?.openPicker()}
            onComparisonStateChange={onComparisonStateChange}
          />
        </>
      )}

      {result && (
        <>
          {persistenceNotice}
          <div
            ref={viewTabListRef}
            className="tab-bar analyzer-view-tabs"
            role="tablist"
            aria-label={t("analysis.viewsLabel")}
          >
            {ANALYZER_TABS.map(([view, label], index) => {
              const selected = analysisView === view;
              return (
                <button
                  key={view}
                  id={tabId(view)}
                  type="button"
                  className={`tab-btn${selected ? " active" : ""}`}
                  role="tab"
                  aria-selected={selected}
                  aria-controls={panelId(view)}
                  tabIndex={selected ? 0 : -1}
                  onFocus={() => setAnalysisView(view)}
                  onClick={(event) => {
                    event.currentTarget.focus();
                    setAnalysisView(view);
                  }}
                  onKeyDown={(event) => handleViewTabKey(event, index)}
                >
                  {t(label)}
                </button>
              );
            })}
          </div>

          {ANALYZER_TABS.filter(([view]) => view !== analysisView).map(([view]) => (
            <div key={view} id={panelId(view)} role="tabpanel" aria-labelledby={tabId(view)} hidden />
          ))}
        </>
      )}

      {/* Keep one content subtree for the active panel and the shared comparison tools. */}
      {(result || comparisonVisible) && (
        <div
          className="analyzer-view-panel"
          id={result ? panelId(analysisView) : undefined}
          role={result ? "tabpanel" : undefined}
          aria-labelledby={result ? tabId(analysisView) : undefined}
          tabIndex={result ? 0 : undefined}
        >
          {result && (
          <>
          <AnalyzerViewContext
            view={analysisView}
            gameDate={result.game_date}
            sectionRef={overviewStartRef}
            actions={
              <>
                <button
                  type="button"
                  className="button button-primary"
                  onClick={() => setReportOpen(true)}
                >
                  {t("analysis.viewReport")}
                </button>
                <ExportControls
                  label={t("analysis.exportCurrent")}
                  createCsv={() => ({
                    content: singleSaveCsv(result, resultSource),
                    filename: singleSaveExportFilename(result.game_date, "csv"),
                  })}
                  createJson={() => ({
                    content: prettyJson(
                      buildSingleSaveExport(result, resultSource),
                    ),
                    filename: singleSaveExportFilename(result.game_date, "json"),
                  })}
                />
              </>
            }
          />

          <CountryComparisonDashboard
            key={countryComparisonVersion}
            preferences={countryComparisonPreferences}
            onPreferencesChange={setCountryComparisonPreferences}
            countries={result.by_country}
            active={analysisView === "country-comparison"}
          />
          {analysisView === "country-comparison" ? null : analysisView === "campaign-briefing" ? (
            <CampaignBriefing result={result} preferredCountryTag={resultSource.playerCountryTag} />
          ) : analysisView === "war-casualties" ? (
            <WarCasualtiesTab countries={result.by_country} />
          ) : analysisView === "naval-losses" ? (
            <NavalLossesTab
              summaries={result.navalLossSummaries}
              events={result.navalLosses}
              selectedTag={navalLossCountryTag}
              onSelect={setNavalLossCountryTag}
              killSummaries={result.navalKillSummaries}
              killerShips={result.navalKillerShipSummaries}
              selectedKillTag={navalKillCountryTag}
              onSelectKill={setNavalKillCountryTag}
            />
          ) : analysisView === "stockpile" ? (
            <StockpileTab
              summaries={result.stockpileSummaries ?? []}
              preferredCountryTag={resultSource.playerCountryTag}
            />
          ) : analysisView === "economy" ? (
            <EconomyTab
              economy={result.economy}
              preferredCountryTag={resultSource.playerCountryTag}
              selectedTag={economyCountryTag}
              onSelectedTagChange={setEconomyCountryTag}
            />
          ) : analysisView === "production" ? (
            <ProductionTab
              summaries={result.militaryProductionSummaries ?? []}
              selectedTag={productionCountryTag}
              selectedDefinitionName={productionDefinitionName}
              preferredCountryTag={resultSource.playerCountryTag}
              effectiveMilitaryFactories={
                selectedProductionEffectiveMilitaryFactories
              }
              onSelectedTagChange={setProductionCountryTag}
              onSelectedDefinitionChange={setProductionDefinitionName}
            />
          ) : analysisView === "land-forces" ? (
            <LandForcesTab
              summaries={result.divisionSummaries}
              templates={result.divisionTemplateCatalog}
              equipment={result.divisionEquipmentCatalog}
              fieldedEquipment={result.fieldedEquipmentSummaries}
              hierarchies={result.armyHierarchySummaries}
              selectedTag={landForcesCountryTag}
              selectedDivisionKey={landForcesDivisionKey}
              preferredCountryTag={resultSource.playerCountryTag}
              onSelectedTagChange={setLandForcesCountryTag}
              onSelectedDivisionKeyChange={setLandForcesDivisionKey}
            />
          ) : (
            <>
          {/* Summary cards — derived from totals: CountryTotals */}
          <SummaryGrid cards={summaryCards} />

          {/* Manpower + Navy/Air charts */}
          <div className="analyzer-charts-row">
            <section className="panel analyzer-chart-panel" style={{ flex: 2 }}>
              <div className="panel-head">
                <h2>{t("analysis.overview.manpower")}</h2>
                <div className="micro-copy">{t("analysis.overview.topTen")} · {mpRows.length}</div>
              </div>
              <Suspense
                fallback={<div style={{ minHeight: 520 }}>{t("analysis.overview.loading")}</div>}
              >
                <Plot
                  data={[
                    {
                      type: "bar",
                      orientation: "h",
                      x: [...mpRows].reverse().map((r) => r.manpowerInField),
                      y: [...mpRows]
                        .reverse()
                        .map((r) => countryFullName(r.tag)),
                      marker: {
                        color: [...mpRows].reverse().map(mpColor),
                        opacity: 0.88,
                      },
                      hovertemplate:
                        `<b>%{y}</b><br>${t("analysis.overview.manpowerMetric")}: %{x:,.0f}<extra></extra>`,
                    },
                  ]}
                  layout={{
                    ...BASE,
                    margin: { l: 56, r: 80, t: 8, b: 40 },
                    xaxis: {
                      title: t("analysis.overview.manpower"),
                      gridcolor: "rgba(23,34,38,0.08)",
                      tickformat: "~s",
                    },
                    yaxis: {
                      automargin: true,
                      tickfont: {
                        family: '"IBM Plex Mono",monospace',
                        size: 12,
                      },
                    },
                  }}
                  config={{ responsive: true, displaylogo: false }}
                  className="analyzer-overview-plot"
                  style={{ minHeight: 520 }}
                />
              </Suspense>
            </section>
            <section className="panel analyzer-chart-panel" style={{ flex: 1 }}>
              <div className="panel-head">
                <h2>{t("analysis.overview.navyAir")}</h2>
              </div>
              <Suspense
                fallback={<div style={{ minHeight: 520 }}>{t("analysis.overview.loading")}</div>}
              >
                <Plot
                  data={[
                    {
                      type: "bar",
                      orientation: "h",
                      name: t("analysis.overview.ships"),
                      x: [...navyAirRows].reverse().map((r) => r.ships),
                      y: [...navyAirRows]
                        .reverse()
                        .map((r) => countryFullName(r.tag)),
                      marker: { color: "#0b7a75", opacity: 0.85 },
                      hovertemplate: `<b>%{y}</b> ${t("analysis.overview.shipsMetric")}: %{x:,}<extra></extra>`,
                    },
                    {
                      type: "bar",
                      orientation: "h",
                      name: t("analysis.overview.aircraft"),
                      x: [...navyAirRows].reverse().map((r) => r.aircraft),
                      y: [...navyAirRows]
                        .reverse()
                        .map((r) => countryFullName(r.tag)),
                      marker: { color: "#f2a93b", opacity: 0.85 },
                      hovertemplate:
                        `<b>%{y}</b> ${t("analysis.overview.aircraftMetric")}: %{x:,}<extra></extra>`,
                    },
                  ]}
                  layout={{
                    ...BASE,
                    barmode: "stack",
                    margin: { l: 56, r: 20, t: 8, b: 40 },
                    legend: { orientation: "h", y: 1.08 },
                    xaxis: {
                      title: t("analysis.overview.count"),
                      gridcolor: "rgba(23,34,38,0.08)",
                      tickformat: "~s",
                    },
                    yaxis: {
                      automargin: true,
                      tickfont: {
                        family: '"IBM Plex Mono",monospace',
                        size: 12,
                      },
                    },
                  }}
                  config={{ responsive: true, displaylogo: false }}
                  className="analyzer-overview-plot"
                  style={{ minHeight: 520 }}
                />
              </Suspense>
            </section>
          </div>

          {/* Industry chart */}
          <section className="panel analyzer-chart-panel" style={{ marginTop: 18 }}>
            <div className="panel-head">
              <h2>{t("analysis.overview.warIndustry")}</h2>
              <div className="micro-copy">
                {t("analysis.overview.industryBreakdown")}
                {result.industryAccountingVersion !== 2 && ` ${t("industry.legacyEstimates")}`}
              </div>
            </div>
            <Suspense fallback={<div style={{ minHeight: 360 }}>{t("analysis.overview.loading")}</div>}>
              <Plot
                data={[
                  {
                    type: "bar",
                    orientation: "h",
                    name: t("analysis.overview.militaryFactoriesShort"),
                    x: [...industryRows]
                      .reverse()
                      .map((r) => industryMetricValue(r, "effectiveMilitaryFactories")),
                    y: industryY,
                    marker: { color: "#d94f2b", opacity: 0.85 },
                    hovertemplate:
                      `<b>%{text}</b> ${t("analysis.overview.militaryFactoriesShort")}: %{x}<extra></extra>`,
                    text: industryLabels,
                  },
                  {
                    type: "bar",
                    orientation: "h",
                    name: t("analysis.overview.civilianFactoriesShort"),
                    x: [...industryRows]
                      .reverse()
                      .map((r) => industryMetricValue(r, "effectiveCivilianFactories")),
                    y: industryY,
                    marker: { color: "#0b7a75", opacity: 0.85 },
                    hovertemplate:
                      `<b>%{text}</b> ${t("analysis.overview.civilianFactoriesShort")}: %{x}<extra></extra>`,
                    text: industryLabels,
                  },
                  {
                    type: "bar",
                    orientation: "h",
                    name: t("analysis.overview.dockyards"),
                    x: [...industryRows].reverse().map((r) => industryMetricValue(r, "effectiveDockyards")),
                    y: industryY,
                    marker: { color: "#7a8898", opacity: 0.85 },
                    hovertemplate:
                      `<b>%{text}</b> ${t("analysis.overview.dockyards")}: %{x}<extra></extra>`,
                    text: industryLabels,
                  },
                ]}
                layout={{
                  ...BASE,
                  barmode: "group",
                  margin: { l: 160, r: 20, t: 8, b: 40 },
                  legend: { orientation: "h", y: 1.08 },
                  xaxis: { title: t("analysis.overview.count"), gridcolor: "rgba(23,34,38,0.08)" },
                  yaxis: {
                    tickmode: "array",
                    tickvals: industryY,
                    ticktext: industryLabels,
                    automargin: true,
                    tickfont: {
                      family: '"IBM Plex Mono",monospace',
                      size: 12,
                    },
                  },
                }}
                config={{ responsive: true, displaylogo: false }}
                className="analyzer-overview-plot"
                style={{ minHeight: 360 }}
              />
            </Suspense>
          </section>

          {/* Thematic top-10 overview */}
          <section className="panel analyzer-chart-panel" style={{ marginTop: 18 }}>
            <div className="panel-head">
              <h2>{t("analysis.overview.thematicTop")}</h2>
              <div className="micro-copy">
                {t("analysis.overview.thematicLeaders")}
              </div>
            </div>
            <div className="analyzer-charts-row analyzer-thematic-charts">
              <section className="panel analyzer-chart-panel">
                <div className="panel-head">
                  <h3>{t("analysis.overview.industry")}</h3>
                  <div className="micro-copy">{t("analysis.overview.topFactories")}</div>
                </div>
                <Suspense
                  fallback={<div style={{ minHeight: 260 }}>{t("analysis.overview.loading")}</div>}
                >
                  <Plot
                    data={[
                      {
                        type: "bar",
                        orientation: "h",
                        x: topIndustry.map(estimatedFactoryTotal).reverse(),
                        y: topIndustry
                          .map((r) => countryFullName(r.tag))
                          .reverse(),
                        marker: { color: "#d94f2b", opacity: 0.85 },
                        hovertemplate:
                          `<b>%{y}</b><br>${t("analysis.overview.totalIndustry")}: %{x}<extra></extra>`,
                      },
                    ]}
                    layout={{
                      ...BASE,
                      margin: { l: 120, r: 20, t: 24, b: 40 },
                      xaxis: {
                        title: t("analysis.overview.total"),
                        gridcolor: "rgba(23,34,38,0.08)",
                      },
                      yaxis: {
                        automargin: true,
                        tickfont: {
                          family: '"IBM Plex Mono",monospace',
                          size: 11,
                        },
                      },
                    }}
                    config={{ responsive: true, displaylogo: false }}
                    className="analyzer-overview-plot"
                    style={{ minHeight: 260 }}
                  />
                </Suspense>
              </section>

              <section className="panel analyzer-chart-panel">
                <div className="panel-head">
                  <h3>{t("analysis.overview.navy")}</h3>
                  <div className="micro-copy">{t("analysis.overview.topShips")}</div>
                </div>
                <Suspense
                  fallback={<div style={{ minHeight: 260 }}>{t("analysis.overview.loading")}</div>}
                >
                  <Plot
                    data={[
                      {
                        type: "bar",
                        orientation: "h",
                        x: topNavy.map((r) => r.ships).reverse(),
                        y: topNavy.map((r) => countryFullName(r.tag)).reverse(),
                        marker: { color: "#0b7a75", opacity: 0.85 },
                        hovertemplate:
                          `<b>%{y}</b><br>${t("analysis.overview.shipsMetric")}: %{x}<extra></extra>`,
                      },
                    ]}
                    layout={{
                      ...BASE,
                      margin: { l: 120, r: 20, t: 24, b: 40 },
                      xaxis: {
                        title: t("analysis.overview.ships"),
                        gridcolor: "rgba(23,34,38,0.08)",
                      },
                      yaxis: {
                        automargin: true,
                        tickfont: {
                          family: '"IBM Plex Mono",monospace',
                          size: 11,
                        },
                      },
                    }}
                    config={{ responsive: true, displaylogo: false }}
                    className="analyzer-overview-plot"
                    style={{ minHeight: 260 }}
                  />
                </Suspense>
              </section>

              <section className="panel analyzer-chart-panel">
                <div className="panel-head">
                  <h3>{t("analysis.overview.air")}</h3>
                  <div className="micro-copy">{t("analysis.overview.topAircraft")}</div>
                </div>
                <Suspense
                  fallback={<div style={{ minHeight: 260 }}>{t("analysis.overview.loading")}</div>}
                >
                  <Plot
                    data={[
                      {
                        type: "bar",
                        orientation: "h",
                        x: topAir.map((r) => r.aircraft).reverse(),
                        y: topAir.map((r) => countryFullName(r.tag)).reverse(),
                        marker: { color: "#f2a93b", opacity: 0.85 },
                        hovertemplate:
                          `<b>%{y}</b><br>${t("analysis.overview.aircraftMetric")}: %{x}<extra></extra>`,
                      },
                    ]}
                    layout={{
                      ...BASE,
                      margin: { l: 120, r: 20, t: 24, b: 40 },
                      xaxis: {
                        title: t("analysis.overview.aircraft"),
                        gridcolor: "rgba(23,34,38,0.08)",
                      },
                      yaxis: {
                        automargin: true,
                        tickfont: {
                          family: '"IBM Plex Mono",monospace',
                          size: 11,
                        },
                      },
                    }}
                    config={{ responsive: true, displaylogo: false }}
                    className="analyzer-overview-plot"
                    style={{ minHeight: 260 }}
                  />
                </Suspense>
              </section>

              <section className="panel analyzer-chart-panel">
                <div className="panel-head">
                  <h3>{t("analysis.overview.deployedManpower")}</h3>
                  <div className="micro-copy">{t("analysis.overview.topDeployedManpower")}</div>
                </div>
                <Suspense
                  fallback={<div style={{ minHeight: 260 }}>{t("analysis.overview.loading")}</div>}
                >
                  <Plot
                    data={[
                      {
                        type: "bar",
                        orientation: "h",
                        x: topDeployedManpower
                          .map((r) => r.manpowerInField)
                          .reverse(),
                        y: topDeployedManpower
                          .map((r) => countryFullName(r.tag))
                          .reverse(),
                        marker: { color: "#7a8898", opacity: 0.85 },
                        hovertemplate:
                          `<b>%{y}</b><br>${t("analysis.overview.manpowerMetric")}: %{x}<extra></extra>`,
                      },
                    ]}
                    layout={{
                      ...BASE,
                      margin: { l: 120, r: 20, t: 24, b: 40 },
                      xaxis: {
                        title: t("analysis.overview.manpowerMetric"),
                        gridcolor: "rgba(23,34,38,0.08)",
                      },
                      yaxis: {
                        automargin: true,
                        tickfont: {
                          family: '"IBM Plex Mono",monospace',
                          size: 11,
                        },
                      },
                    }}
                    config={{ responsive: true, displaylogo: false }}
                    className="analyzer-overview-plot"
                    style={{ minHeight: 260 }}
                  />
                </Suspense>
              </section>

              <section className="panel analyzer-chart-panel">
                <div className="panel-head">
                  <h3>{t("analysis.overview.equipment")}</h3>
                  <div className="micro-copy">{t("analysis.overview.equipmentCountries")}</div>
                </div>
                <Suspense
                  fallback={<div style={{ minHeight: 260 }}>{t("analysis.overview.loading")}</div>}
                >
                  <Plot
                    data={[
                      {
                        type: "bar",
                        orientation: "h",
                        x: topEquipmentValues.reverse(),
                        y: topEquipmentLabels.reverse(),
                        marker: { color: "rgba(11,122,117,0.75)" },
                        hovertemplate:
                          `<b>%{y}</b><br>${t("analysis.overview.equipment")}: %{x}<extra></extra>`,
                      },
                    ]}
                    layout={{
                      ...BASE,
                      margin: { l: 120, r: 20, t: 24, b: 40 },
                      xaxis: {
                        title: t("analysis.overview.equipmentUnits"),
                        gridcolor: "rgba(23,34,38,0.08)",
                      },
                      yaxis: {
                        automargin: true,
                        tickfont: {
                          family: '"IBM Plex Mono",monospace',
                          size: 11,
                        },
                      },
                    }}
                    config={{ responsive: true, displaylogo: false }}
                    className="analyzer-overview-plot"
                    style={{ minHeight: 260 }}
                  />
                </Suspense>
              </section>
            </div>
          </section>
          {/* Full table */}
          {/* Equipment section */}
          {showEq && eqCountries.length > 0 && (
            <section className="panel analyzer-chart-panel" style={{ marginTop: 18 }}>
              <div className="panel-head">
                <h2>{t("analysis.overview.equipmentByCountry")}</h2>
                <label
                  className="field"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 14px",
                  }}
                >
                  <span>{t("common.country")}</span>
                  <select
                    value={eqCountry}
                    onChange={(e) => setEqCountry(e.target.value)}
                    style={{
                      border: "1px solid var(--line)",
                      borderRadius: 12,
                      padding: "8px 14px",
                      font: "inherit",
                    }}
                  >
                    {eqCountries.map((c) => (
                      <option key={c} value={c}>
                        {formatCountryDisplayName(c)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="analyzer-charts-row">
                <Suspense
                  fallback={
                    <div style={{ flex: 2, minHeight: 440 }}>{t("analysis.overview.loading")}</div>
                  }
                >
                  <Plot
                    data={[
                      {
                        type: "bar",
                        orientation: "h",
                        x: [...eqEntries].reverse().map(([, v]) => v),
                        y: [...eqEntries]
                          .reverse()
                          .map(([k]) => shortEqName(k)),
                        marker: { color: "rgba(11,122,117,0.75)" },
                        hovertemplate:
                          `<b>%{y}</b><br>${t("analysis.overview.amount")}: %{x:,.0f}<extra></extra>`,
                      },
                    ]}
                    layout={{
                      ...BASE,
                      margin: { l: 220, r: 60, t: 32, b: 40 },
                      title: {
                        text: t("analysis.overview.countryEquipmentBreakdown", { country: countryFullName(eqCountry) }),
                        font: { size: 15 },
                        y: 0.95,
                      },
                      xaxis: {
                        title: t("analysis.overview.count"),
                        gridcolor: "rgba(23,34,38,0.08)",
                        tickformat: ",.0f",
                      },
                      yaxis: {
                        automargin: true,
                        tickfont: {
                          family: '"IBM Plex Mono",monospace',
                          size: 11,
                        },
                      },
                    }}
                    config={{ responsive: true, displaylogo: false }}
                    className="analyzer-overview-plot"
                    style={{ flex: 2, minHeight: 440 }}
                  />
                </Suspense>
                <Suspense
                  fallback={
                    <div style={{ flex: 1, minHeight: 440 }}>{t("analysis.overview.loading")}</div>
                  }
                >
                  <Plot
                    data={[
                      {
                        type: "bar",
                        orientation: "h",
                        x: [...worldEntries].reverse().map(([, v]) => v),
                        y: [...worldEntries]
                          .reverse()
                          .map(([k]) => shortEqName(k)),
                        marker: { color: "rgba(217,79,43,0.72)" },
                        hovertemplate:
                          `<b>%{y}</b><br>${t("analysis.overview.world")}: %{x:,.0f}<extra></extra>`,
                      },
                    ]}
                    layout={{
                      ...BASE,
                      margin: { l: 200, r: 20, t: 32, b: 40 },
                      title: {
                        text: t("analysis.overview.worldTotalsTop", { count: 20 }),
                        font: { size: 15 },
                        y: 0.95,
                      },
                      xaxis: {
                        title: t("analysis.overview.worldTotal"),
                        gridcolor: "rgba(23,34,38,0.08)",
                        tickformat: "~s",
                      },
                      yaxis: {
                        automargin: true,
                        tickfont: {
                          family: '"IBM Plex Mono",monospace',
                          size: 11,
                        },
                      },
                    }}
                    config={{ responsive: true, displaylogo: false }}
                    className="analyzer-overview-plot"
                    style={{ flex: 1, minHeight: 440 }}
                  />
                </Suspense>
              </div>
            </section>
          )}
            </>
          )}
          </>
          )}

          {!readOnly && comparisonState && (
            <div ref={comparisonStartRef} tabIndex={comparisonNavigation ? -1 : undefined}>
              <AnalysisComparison
                key={comparisonNavigation?.request}
                initialPair={comparisonNavigation ?? undefined}
                items={comparisonState.items}
                busy={historyRefreshPending || comparisonState.busy}
                optionsLoading={historyRefreshPending || comparisonState.optionsLoading}
                optionsUnavailable={!historyRefreshPending && comparisonState.optionsUnavailable}
                onUnavailable={comparisonState.retryOptions}
                onRetryOptions={comparisonState.retryOptions}
                onAnalyzeSave={() =>
                  document
                    .querySelector<HTMLInputElement>(
                      '#analyze-one-save input[type="file"]',
                    )
                    ?.click()
                }
              />
            </div>
          )}

          {result && analysisView === "overview" && (
          <section className="panel" style={{ marginTop: 18 }}>
            <div className="panel-head analyzer-country-table-head">
              <h2>{t("analysis.overview.allCountries")}</h2>
              <div className="analyzer-table-controls">
                <input
                  type="text"
                  placeholder={t("analysis.overview.filterCountry")}
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  style={{
                    border: "1px solid var(--line)",
                    borderRadius: 12,
                    padding: "8px 14px",
                    font: "inherit",
                    width: 180,
                  }}
                />
                <span className="micro-copy">
                  {t("analysis.overview.showingCountries", { shown: sortedRows.length, total: result.by_country.length })}
                </span>
                <button
                  className="button button-secondary"
                  style={{ padding: "8px 16px", fontSize: 14 }}
                  onClick={() => setShowEq((v) => !v)}
                >
                  {showEq ? t("analysis.overview.hideEquipment") : t("analysis.overview.showEquipment")}
                </button>
              </div>
            </div>
            <div className="table-wrap">
              <table className="recent-table analyzer-table">
                <thead>
                  <tr>
                    {renderSortHeader("tag", t("common.country"))}
                    {renderSortHeader("manpowerInField", t("analysis.overview.manpowerMetric"))}
                    {renderSortHeader("divisions", t("analysis.overview.divisions"))}
                    {renderSortHeader("aircraft", t("analysis.overview.aircraft"))}
                    {renderSortHeader("ships", t("analysis.overview.ships"))}
                    {renderSortHeader("effectiveMilitaryFactories", t("analysis.overview.militaryFactoriesShort"))}
                    {renderSortHeader("effectiveCivilianFactories", t("analysis.overview.civilianFactoriesShort"))}
                    {renderSortHeader("effectiveDockyards", t("analysis.overview.dockyards"))}
                  </tr>
                </thead>
                <tbody>
                  {sortedRows.map((r, i) => (
                    <tr key={r.tag}>
                      <td className="country-cell analyzer-country-rank-cell">
                        <span style={{ color: "var(--muted)", marginRight: 8 }}>
                          {i + 1}
                        </span>
                        <CountryDisplay tag={r.tag} />
                      </td>
                      <td>
                        {formatOverviewNumber(r.manpowerInField)}
                      </td>
                      <td>
                        {formatOverviewNumber(r.divisions)}
                      </td>
                      <td>{formatOverviewNumber(r.aircraft)}</td>
                      <td>{formatOverviewNumber(r.ships)}</td>
                      <td>
                        {formatOverviewNumber(industryMetricValue(r, "effectiveMilitaryFactories"))}
                      </td>
                      <td>
                        {formatOverviewNumber(industryMetricValue(r, "effectiveCivilianFactories"))}
                      </td>
                      <td>
                        {formatOverviewNumber(industryMetricValue(r, "effectiveDockyards"))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          )}
        </div>
      )}
    </div>
  );
}
