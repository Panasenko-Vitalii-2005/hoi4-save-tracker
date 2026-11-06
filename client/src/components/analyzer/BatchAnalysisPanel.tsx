import {
  forwardRef,
  useImperativeHandle,
  useMemo,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  analyzerUnavailableMessage,
  analysisError,
} from "@/lib/analysis-error";
import {
  apiAnalyzeUpload,
  apiFetch,
  EXPECTED_BATCH_ACCOUNT_HEADER,
  type SaveUploadProgress as UploadMeasurement,
} from "@/lib/api-client";
import { SaveUploadProgress } from "./SaveUploadProgress";
import { rateLimitMessage } from "@/lib/rate-limit";
import { useAppTranslation } from "@/i18n";
import {
  BATCH_SESSION_TTL_MS,
  readBatchSession,
  writeBatchSession,
} from "@/lib/batch-session";
import {
  filterSnapshotFolderFiles,
  formatFileSize,
  sampleSnapshotFiles,
  type SnapshotSampleTarget,
  sortSnapshotFiles,
  totalFileSize,
} from "@/lib/snapshot-folder";

type BatchStatus =
  | "identifying"
  | "already_analyzed"
  | "queued"
  | "preparing"
  | "uploading"
  | "analyzing"
  | "completed"
  | "failed"
  | "invalid"
  | "duplicate"
  | "missing"
  | "cancelled";

interface BatchItem {
  id: number;
  file: File | null;
  name: string;
  hash: string | null;
  status: BatchStatus;
  error: string | null;
  gameDate: string | null;
}

interface BatchAcknowledgement {
  hash: string;
  gameDate: string;
  campaignId: string | null;
}

function checkpointItems(items: BatchItem[]) {
  return items.filter((item): item is BatchItem & { hash: string } =>
    !!item.hash && item.status !== "invalid" && item.status !== "duplicate",
  );
}

function hasConfirmedResult(item: BatchItem) {
  return item.status === "already_analyzed" || item.status === "completed";
}

const PREFLIGHT_CHUNK_SIZE = 200;
type ResultStatus = "readable" | "missing" | "invalid" | "uncertain";

function readVerifiedResults(value: unknown, hashes: readonly string[]) {
  if (!value || typeof value !== "object" || !("results" in value) ||
      !Array.isArray(value.results) || value.results.length !== hashes.length) return null;
  const requested = new Set(hashes);
  const results = new Map<string, ResultStatus>();
  for (const entry of value.results as unknown[]) {
    if (!entry || typeof entry !== "object" || !("hash" in entry) || !("status" in entry) ||
        typeof entry.hash !== "string" || !requested.delete(entry.hash) ||
        (entry.status !== "readable" && entry.status !== "missing" &&
          entry.status !== "invalid" && entry.status !== "uncertain")) return null;
    results.set(entry.hash, entry.status);
  }
  return results;
}
export const SNAPSHOTTER_GUI_DOWNLOAD_URL =
  "https://github.com/Panasenko-Vitalii-2005/hoi4-save-tracker/releases/latest/download/Snapshotter.Gui.exe";
export const SNAPSHOTTER_DOWNLOAD_PATH = "/downloads/hoi4-save-snapshotter.ps1";
const STATUS_COPY = {
  identifying: { symbol: "…", labelKey: "batch.statuses.identifying" },
  already_analyzed: { symbol: "✓", labelKey: "batch.statuses.alreadyAnalyzed" },
  queued: { symbol: "○", labelKey: "batch.statuses.queued" },
  preparing: { symbol: "…", labelKey: "analysis.uploadProgress.preparing" },
  uploading: { symbol: "↑", labelKey: "analysis.uploadProgress.uploading" },
  analyzing: { symbol: "→", labelKey: "batch.statuses.analyzing" },
  completed: { symbol: "✓", labelKey: "batch.statuses.completed" },
  failed: { symbol: "!", labelKey: "batch.statuses.failed" },
  invalid: { symbol: "!", labelKey: "batch.statuses.invalid" },
  duplicate: { symbol: "↷", labelKey: "batch.statuses.duplicate" },
  missing: { symbol: "○", labelKey: "batch.resume.missing" },
  cancelled: { symbol: "–", labelKey: "batch.statuses.cancelled" },
};

async function hashSaveFile(file: File): Promise<string> {
  // Web Crypto has no streaming SHA-256 API. Files are therefore hashed one at
  // a time so the batch never retains multiple raw save buffers concurrently.
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await file.arrayBuffer(),
  );
  return Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}

function validAcknowledgement(
  value: unknown,
  expectedHash: string,
): value is BatchAcknowledgement {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    record.hash === expectedHash &&
    typeof record.gameDate === "string" &&
    (record.campaignId === null || typeof record.campaignId === "string")
  );
}

export interface BatchAnalysisPanelHandle {
  openPicker: () => void;
}

export const BatchAnalysisPanel = forwardRef<
  BatchAnalysisPanelHandle,
  {
    accountId?: string;
    disabled?: boolean;
    onRunningChange?: (running: boolean) => void;
    onHistoryChanged?: () => void;
    onNavigateToCampaignTrends?: () => void;
  }
>(function BatchAnalysisPanel(
  {
    accountId,
    disabled = false,
    onRunningChange,
    onHistoryChanged,
    onNavigateToCampaignTrends,
  },
  ref,
) {
  const { t, i18n } = useAppTranslation();
  const preflightUnavailable = t("analysis.errors.unavailable");
  const inputRef = useRef<HTMLInputElement>(null);
  const importButtonRef = useRef<HTMLButtonElement>(null);
  const discardedButton = useRef<HTMLButtonElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const [checkpoint, setCheckpoint] = useState(() => readBatchSession(accountId));
  const expiresAt = useRef(checkpoint.session?.expiresAt ?? null);
  const [recovering, setRecovering] = useState(checkpoint.session !== null);
  const [unmatched, setUnmatched] = useState(0);
  const [items, setItems] = useState<BatchItem[]>(() =>
    checkpoint.session?.items.map(({ hash, name }, id) => ({
      id, hash, name, file: null, status: "missing", error: null, gameDate: null,
    })) ?? [],
  );
  const itemsRef = useRef(items);
  const generationRef = useRef(0);
  const cancelRef = useRef(false);
  const mounted = useRef(true);
  const runningRef = useRef(false);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const runningCallback = useRef(onRunningChange);
  runningCallback.current = onRunningChange;
  const activeRequest = useRef<AbortController | null>(null);
  const [uploadProgress, setUploadProgress] =
    useState<UploadMeasurement | null>(null);
  const nextId = useRef(items.length);
  const [phase, setPhase] = useState<
    "idle" | "identifying" | "review" | "running" | "complete"
  >(checkpoint.session ? "review" : "idle");
  const [identifyProgress, setIdentifyProgress] = useState({
    done: 0,
    total: 0,
  });
  const [preflightError, setPreflightError] = useState("");
  const [filter, setFilter] = useState<"all" | BatchStatus>("all");
  const [folderSelectionMade, setFolderSelectionMade] = useState(false);
  const [snapshotFiles, setSnapshotFiles] = useState<File[]>([]);
  const [sampleTarget, setSampleTarget] = useState<SnapshotSampleTarget>(25);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generationRef.current += 1;
      cancelRef.current = true;
      activeRequest.current?.abort();
      activeRequest.current = null;
      if (runningRef.current) runningCallback.current?.(false);
      runningRef.current = false;
    };
  }, []);

  useImperativeHandle(ref, () => ({
    openPicker: () => inputRef.current?.click(),
  }));

  const updateItems = (
    update: BatchItem[] | ((current: BatchItem[]) => BatchItem[]),
  ) => {
    if (!mounted.current) return;
    const next = typeof update === "function" ? update(itemsRef.current) : update;
    itemsRef.current = next;
    setItems(next);
  };

  const forgetCheckpoint = () => {
    if (accountId && !writeBatchSession(accountId, null)) {
      setCheckpoint((current) => ({ ...current, issue: "unavailable" }));
      return false;
    }
    expiresAt.current = null;
    setCheckpoint({ session: null, issue: null });
    return true;
  };

  const saveProgress = () => {
    if (!accountId || expiresAt.current === null) return;
    const tracked = checkpointItems(itemsRef.current).map((item) => ({
      hash: item.hash, name: item.name, confirmed: hasConfirmedResult(item),
    }));
    if (!tracked.length) return;
    const session = { expiresAt: expiresAt.current, items: tracked };
    if (writeBatchSession(accountId, session)) setCheckpoint({ session, issue: null });
    else setCheckpoint((current) => ({ ...current, issue: "unavailable" }));
  };

  const isCurrent = (generation: number) => mounted.current && generation === generationRef.current;
  const invalidate = () => {
    const generation = ++generationRef.current;
    activeRequest.current?.abort();
    activeRequest.current = null;
    return generation;
  };

  const resetQueue = () => {
    invalidate();
    if (runningRef.current) {
      runningRef.current = false;
      onRunningChange?.(false);
    }
    updateItems([]);
    setRecovering(false);
    setUnmatched(0);
    setFilter("all");
    setPhase("idle");
    setPreflightError("");
    setUploadProgress(null);
    setFolderSelectionMade(false);
    setSnapshotFiles([]);
  };

  const checkExpiration = () => {
    if (expiresAt.current === null || Date.now() < expiresAt.current) return true;
    expiresAt.current = null;
    setCheckpoint({ session: null, issue: "expired" });
    resetQueue();
    return false;
  };

  const expireCheckpoint = useEffectEvent(() => { checkExpiration(); });
  const deadline = checkpoint.session?.expiresAt;
  useEffect(() => {
    if (deadline === undefined) return;
    const timer = window.setTimeout(() => expireCheckpoint(), Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [deadline]);

  useLayoutEffect(() => {
    const button = discardedButton.current;
    discardedButton.current = null;
    if (button && (document.activeElement === button || document.activeElement === document.body))
      importButtonRef.current?.focus();
  });

  const beginCheck = () => {
    const generation = invalidate();
    setPreflightError("");
    setPhase("identifying");
    return generation;
  };

  const counts = useMemo(() => {
    const count = (status: BatchStatus) =>
      items.filter((item) => item.status === status).length;
    return {
      selected: items.length,
      known: count("already_analyzed"),
      queued: count("queued"),
      analyzing: count("preparing") + count("uploading") + count("analyzing"),
      completed: count("completed"),
      failed: count("failed"),
      invalid: count("invalid"),
      duplicates: count("duplicate"),
      missing: count("missing"),
      cancelled: count("cancelled"),
    };
  }, [items]);
  const sampledSnapshotFiles = useMemo(
    () => sampleSnapshotFiles(snapshotFiles, sampleTarget),
    [sampleTarget, snapshotFiles],
  );
  const snapshotFolderSummary = useMemo(
    () => ({
      found: snapshotFiles.length,
      selected: sampledSnapshotFiles.length,
      skipped: snapshotFiles.length - sampledSnapshotFiles.length,
      selectedSize: totalFileSize(sampledSnapshotFiles),
      totalSize: totalFileSize(snapshotFiles),
    }),
    [sampledSnapshotFiles, snapshotFiles],
  );
  const failureGroups = useMemo(() => {
    const groups = new Map<string, number>();
    for (const item of items) {
      if (item.status !== "failed" || !item.error) continue;
      groups.set(item.error, (groups.get(item.error) ?? 0) + 1);
    }
    return [...groups].map(([message, count]) => ({ message, count }));
  }, [items]);
  const completionSummary = useMemo(
    () =>
      [
        `${t("batch.selected")}: ${counts.selected}`,
        counts.known ? `${t("batch.alreadyAnalyzed")}: ${counts.known}` : "",
        `${t("batch.statuses.completed")}: ${counts.completed}`,
        `${t("batch.statuses.failed")}: ${counts.failed}`,
        counts.cancelled
          ? `${t("batch.statuses.cancelled")}: ${counts.cancelled}`
          : "",
        counts.invalid ? `${t("batch.invalid")}: ${counts.invalid}` : "",
        counts.duplicates
          ? `${t("batch.duplicates")}: ${counts.duplicates}`
          : "",
      ]
        .filter(Boolean)
        .join(" · "),
    [counts, t],
  );

  const visibleItems = useMemo(
    () =>
      filter === "all" ? items : items.filter((item) => item.status === filter),
    [filter, items],
  );
  const current = items.find(
    (item) =>
      item.status === "preparing" ||
      item.status === "uploading" ||
      item.status === "analyzing",
  );
  const processed = items.filter((item) =>
    [
      "already_analyzed",
      "completed",
      "failed",
      "invalid",
      "duplicate",
      "cancelled",
    ].includes(item.status),
  ).length;

  const reconcileResults = async (generation: number, hashes: string[], notifyKnown = false) => {
    if (!isCurrent(generation) || !checkExpiration()) return null;
    const results = new Map<string, ResultStatus>();
    if (!hashes.length) return results;
    setIdentifyProgress({ done: 0, total: 0 });
    const controller = new AbortController();
    activeRequest.current = controller;
    const current = () => isCurrent(generation) && !controller.signal.aborted && checkExpiration();
    let errorMessage = analyzerUnavailableMessage();
    try {
      for (let index = 0; index < hashes.length; index += PREFLIGHT_CHUNK_SIZE) {
        const chunk = hashes.slice(index, index + PREFLIGHT_CHUNK_SIZE);
        const headers = new Headers({ "Content-Type": "application/json" });
        if (accountId) headers.set(EXPECTED_BATCH_ACCOUNT_HEADER, accountId);
        const response = await apiFetch("/api/analyze/batch/preflight", {
          method: "POST",
          headers,
          body: JSON.stringify({ hashes: chunk, verifyResults: true }),
          signal: controller.signal,
        });
        if (!current()) return null;
        errorMessage = response.status === 429 ? rateLimitMessage(response) : preflightUnavailable;
        if (!response.ok) throw new Error(errorMessage);
        const value: unknown = await response.json();
        if (!current()) return null;
        const verified = readVerifiedResults(value, chunk);
        if (!verified) throw new Error(errorMessage);
        for (const [hash, status] of verified) {
          if (status === "uncertain") {
            errorMessage = t("batch.resume.uncertainResult");
            throw new Error(errorMessage);
          }
          results.set(hash, status);
        }
        errorMessage = analyzerUnavailableMessage();
      }
      updateItems((currentItems) => currentItems.map((item) => {
        const result = item.hash ? results.get(item.hash) : undefined;
        if (!result || item.status === "duplicate" || item.status === "invalid") return item;
        if (result === "readable") {
          return { ...item, status: item.status === "completed" ? "completed" : "already_analyzed", error: null };
        }
        const error = result === "invalid"
          ? t("batch.resume.invalidResult")
          : hasConfirmedResult(item) ? t("history.savedUnavailable") : null;
        return {
          ...item,
          status: item.file ? "queued" : "missing",
          error,
          gameDate: null,
        };
      }));
      saveProgress();
      if (notifyKnown && [...results.values()].includes("readable")) onHistoryChanged?.();
      return results;
    } catch {
      if (current()) setPreflightError(errorMessage);
      return null;
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null;
    }
  };

  const finalizeCheckpoint = async (generation: number, evidence?: ReadonlyMap<string, ResultStatus>) => {
    if (!isCurrent(generation) || !checkExpiration()) return false;
    const tracked = checkpointItems(itemsRef.current);
    if (!accountId || expiresAt.current === null || !tracked.length || !tracked.every(hasConfirmedResult)) return true;

    const hashes = tracked.map(({ hash }) => hash);
    const allReadable = (results: ReadonlyMap<string, ResultStatus>) =>
      hashes.every((hash) => results.get(hash) === "readable");
    // Reuse a strict response only when this pass covered the entire checkpoint.
    if (!evidence || !allReadable(evidence)) {
      setPhase("identifying");
      const refreshed = await reconcileResults(generation, hashes);
      if (!refreshed || !allReadable(refreshed)) return false;
    }
    if (!isCurrent(generation) || !checkExpiration()) return false;
    if (forgetCheckpoint()) setRecovering(false);
    return true;
  };

  const reviewPreflight = async (generation: number, notifyKnown = false) => {
    const hashes = itemsRef.current.flatMap(({ status, hash }) =>
      status === "identifying" && hash ? [hash] : [],
    );
    const results = await reconcileResults(generation, hashes, notifyKnown);
    const ready = results !== null && await finalizeCheckpoint(generation, results);
    if (!isCurrent(generation)) return false;
    setPhase("review");
    return ready;
  };

  const prepare = async (files: File[]) => {
    if (runningRef.current || disabled || !checkExpiration()) return;
    setFolderSelectionMade(false);
    setSnapshotFiles([]);
    const generation = beginCheck();
    cancelRef.current = false;
    setUnmatched(0);
    setFilter("all");
    setIdentifyProgress({ done: 0, total: files.length });
    const prepared: BatchItem[] = files.map((file) => ({
      id: nextId.current++,
      file,
      name: file.name,
      hash: null,
      status:
        !file.name.toLowerCase().endsWith(".hoi4") || file.size === 0
          ? "invalid"
          : "identifying",
      error: !file.name.toLowerCase().endsWith(".hoi4")
        ? t("analysis.errors.UNSUPPORTED_FILE_TYPE")
        : file.size === 0
          ? t("analysis.errors.EMPTY_FILE")
          : null,
      gameDate: null,
    }));
    if (!recovering) {
      expiresAt.current = null;
      forgetCheckpoint();
      updateItems([...prepared]);
    }

    const seen = new Set<string>();
    for (let index = 0; index < prepared.length; index++) {
      const item = prepared[index];
      if (!isCurrent(generation)) return;
      if (item.status === "identifying" && item.file) {
        try {
          const hash = await hashSaveFile(item.file);
          if (!isCurrent(generation) || !checkExpiration()) return;
          prepared[index] = { ...item, hash, status: seen.has(hash) ? "duplicate" : "identifying" };
          seen.add(hash);
        } catch {
          if (!isCurrent(generation) || !checkExpiration()) return;
          prepared[index] = { ...item, status: "invalid", error: t("analysis.errors.fileRead") };
        }
      }
      setIdentifyProgress({ done: index + 1, total: prepared.length });
      if (!recovering) updateItems([...prepared]);
    }

    if (recovering) {
      const expected = new Set(itemsRef.current.map(({ hash }) => hash));
      const matches = new Map<string, File>();
      let unmatchedFiles = 0;
      for (const { hash, file } of prepared) {
        if (hash && file && expected.has(hash)) matches.set(hash, file);
        else unmatchedFiles++;
      }
      setUnmatched(unmatchedFiles);
      updateItems((current) => current.map((item) => {
        const file = item.hash ? matches.get(item.hash) : undefined;
        if (file) return { ...item, file, name: file.name, status: "identifying", error: null, gameDate: null };
        if (item.status === "already_analyzed" || item.status === "completed")
          return { ...item, file: null };
        return { ...item, file: null, status: "missing", error: null, gameDate: null };
      }));
    } else {
      expiresAt.current = Date.now() + BATCH_SESSION_TTL_MS;
      saveProgress();
    }
    await reviewPreflight(generation, recovering);
  };

  const retryPreflight = () => {
    if (disabled || runningRef.current || !checkExpiration()) return;
    void reviewPreflight(beginCheck(), true);
  };

  const processIds = async (ids: number[]) => {
    if (!ids.length || runningRef.current || !mounted.current || disabledRef.current || !checkExpiration()) return;
    const generation = generationRef.current;
    runningRef.current = true;
    cancelRef.current = false;
    setUploadProgress(null);
    setPhase("running");
    onRunningChange?.(true);
    let completedThisRun = 0;
    let finished = false;
    try {
      for (const id of ids) {
        if (cancelRef.current || !isCurrent(generation) || !checkExpiration()) break;
        const item = itemsRef.current.find((entry) => entry.id === id);
        if (!item?.file || !item.hash || item.status !== "queued") continue;
        updateItems((currentItems) =>
          currentItems.map((entry) =>
            entry.id === id
              ? { ...entry, status: "preparing", error: null }
              : entry,
          ),
        );
        let failureMessage = analyzerUnavailableMessage();
        const controller = new AbortController();
        activeRequest.current = controller;
        const current = () => isCurrent(generation) && !controller.signal.aborted &&
          activeRequest.current === controller && checkExpiration();
        setUploadProgress(null);
        try {
          const formData = new FormData();
          formData.append("file", item.file);
          const response = await apiAnalyzeUpload(formData, {
            batch: true,
            expectedAccountId: accountId,
            signal: controller.signal,
            beforeSend: () => {
              if (!current()) throw new DOMException("Batch is no longer active", "AbortError");
            },
            onUploading: () => {
              if (!current()) return;
              updateItems((entries) =>
                entries.map((entry) =>
                  entry.id === id ? { ...entry, status: "uploading" } : entry,
                ),
              );
            },
            onProgress: (progress) => {
              if (current()) setUploadProgress(progress);
            },
            onUploaded: () => {
              if (!current()) return;
              setUploadProgress(null);
              updateItems((currentItems) =>
                currentItems.map((entry) =>
                  entry.id === id ? { ...entry, status: "analyzing" } : entry,
                ),
              );
            },
          });
          if (!current()) break;
          if (!response.ok) {
            const safe = await analysisError(response);
            if (!current()) break;
            failureMessage = safe.msg;
            throw new Error(safe.msg);
          }
          failureMessage = t("analysis.responseUnreadable");
          const acknowledgement: unknown = await response.json();
          if (!current()) break;
          if (!validAcknowledgement(acknowledgement, item.hash)) {
            throw new Error(failureMessage);
          }
          completedThisRun++;
          updateItems((currentItems) =>
            currentItems.map((entry) =>
              entry.id === id
                ? {
                    ...entry,
                    status: "completed",
                    gameDate: acknowledgement.gameDate,
                  }
                : entry,
            ),
          );
          saveProgress();
        } catch (error) {
          if (!current()) break;
          if (error instanceof DOMException && error.name === "AbortError")
            failureMessage = t("analysis.uploadProgress.cancelled");
          updateItems((currentItems) =>
            currentItems.map((entry) =>
              entry.id === id
                ? {
                    ...entry,
                    status: "failed",
                    error: failureMessage,
                  }
                : entry,
            ),
          );
        } finally {
          if (current()) setUploadProgress(null);
          if (activeRequest.current === controller)
            activeRequest.current = null;
        }
        // Yield between files. The backend remains the authoritative admission
        // boundary, while this prevents a browser batch from flooding requests.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      if (isCurrent(generation) && cancelRef.current) {
        updateItems((currentItems) =>
          currentItems.map((entry) =>
            entry.status === "queued"
              ? { ...entry, status: "cancelled" }
              : entry,
          ),
        );
      }
      finished = await finalizeCheckpoint(generation);
    } finally {
      if (isCurrent(generation)) {
        runningRef.current = false;
        setPhase(finished ? "complete" : "review");
        setUploadProgress(null);
        onRunningChange?.(false);
        if (completedThisRun > 0) onHistoryChanged?.();
      }
    }
  };

  const start = async () => {
    if (disabled || runningRef.current || preflightError || !checkExpiration()) return;
    const queued = () => itemsRef.current
      .filter((item) => item.status === "queued")
      .map((item) => item.id);
    if (recovering) {
      const generation = beginCheck();
      updateItems((current) => current.map((item) =>
        item.status === "queued" ? { ...item, status: "identifying" } : item,
      ));
      if (!(await reviewPreflight(generation, true)) || !isCurrent(generation)) return;
    }
    void processIds(queued());
  };

  const retryFailed = async () => {
    if (disabled || runningRef.current || !checkExpiration()) return;
    const failedIds = itemsRef.current.filter((item) => item.status === "failed").map(({ id }) => id);
    if (!failedIds.length) return;
    const generation = beginCheck();
    updateItems((currentItems) =>
      currentItems.map((item) =>
        item.status === "failed"
          ? { ...item, status: "identifying", error: null }
          : item,
      ),
    );
    if (!(await reviewPreflight(generation, true)) || !isCurrent(generation)) return;
    const queued = itemsRef.current.some((item) => item.status === "queued" && failedIds.includes(item.id));
    if (queued) void processIds(failedIds);
    else setPhase("complete");
  };

  const discard = (button: HTMLButtonElement) => {
    if (runningRef.current || !forgetCheckpoint()) return;
    if (document.activeElement === button) discardedButton.current = button;
    resetQueue();
  };

  const cancel = () => {
    cancelRef.current = true;
    updateItems((currentItems) =>
      currentItems.map((item) =>
        item.status === "queued" ? { ...item, status: "cancelled" } : item,
      ),
    );
  };

  return (
    <section
      id="import-campaign"
      className="panel batch-analysis-panel"
      aria-labelledby="batch-analysis-title"
      data-phase={phase}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        if (!disabled && phase !== "running")
          void prepare(Array.from(event.dataTransfer.files));
      }}
    >
      <div className="panel-head batch-analysis-head">
        <div>
          <span className="batch-analysis-eyebrow">{t("batch.eyebrow")}</span>
          <h2 id="batch-analysis-title">{t("batch.title")}</h2>
          <p>{t("batch.body")}</p>
        </div>
        <div className="batch-analysis-source-actions">
          <button
            ref={importButtonRef}
            className="button button-secondary"
            disabled={
              disabled || phase === "running" || phase === "identifying"
            }
            onClick={() => inputRef.current?.click()}
          >
            {t(recovering ? "batch.resume.reselect" : "analysis.importCampaign")}
          </button>
          <button
            className="button button-secondary"
            disabled={
              disabled || recovering || phase === "running" || phase === "identifying"
            }
            onClick={() => folderInputRef.current?.click()}
          >
            {t("batch.selectSnapshotFolder")}
          </button>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept=".hoi4"
          multiple
          hidden
          aria-label={t("batch.title")}
          disabled={disabled || phase === "running"}
          onChange={(event) => {
            const selected = Array.from(event.target.files ?? []);
            if (selected.length) void prepare(selected);
            event.target.value = "";
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          accept=".hoi4"
          multiple
          hidden
          aria-label={t("batch.snapshotFolderPickerAria")}
          disabled={disabled || recovering || phase === "running"}
          {...({ webkitdirectory: "" } as Record<string, string>)}
          onChange={(event) => {
            const selected = Array.from(event.target.files ?? []);
            if (selected.length && !disabled && !recovering && !runningRef.current) {
              invalidate();
              forgetCheckpoint();
              updateItems([]);
              setPhase("idle");
              setPreflightError("");
              setFilter("all");
              setSnapshotFiles(
                sortSnapshotFiles(filterSnapshotFolderFiles(selected)),
              );
              setSampleTarget(25);
              setFolderSelectionMade(true);
            }
            event.target.value = "";
          }}
        />
      </div>

      {(checkpoint.session || checkpoint.issue) && (
        <div className="batch-analysis-complete">
          <div role="status">
            {checkpoint.session && (
              <>
                <strong>{t(recovering ? "batch.resume.title" : "batch.resume.saved")}</strong>
                <span>{t(recovering ? "batch.resume.body" : "batch.resume.savedBody")}</span>
                {recovering && preflightError && (
                  <span>{t("batch.resume.lastConfirmed", {
                    confirmed: checkpoint.session.items.filter((item) => item.confirmed).length,
                    total: checkpoint.session.items.length,
                  })}</span>
                )}
                {recovering && counts.missing > 0 && phase !== "identifying" && (
                  <span>{t("batch.resume.waiting", { count: counts.missing })}</span>
                )}
                {recovering && unmatched > 0 && (
                  <span>{t("batch.resume.unmatched", { count: unmatched })}</span>
                )}
              </>
            )}
            {checkpoint.issue && <span>{t(`batch.resume.${checkpoint.issue}`)}</span>}
          </div>
          <button
            className="button button-secondary"
            disabled={runningRef.current}
            onClick={(event) => discard(event.currentTarget)}
          >
            {t("batch.resume.discard")}
          </button>
        </div>
      )}

      <aside
        className="snapshotter-onboarding"
        aria-labelledby="snapshotter-onboarding-title"
      >
        <div className="snapshotter-onboarding-intro">
          <div>
            <span className="batch-analysis-eyebrow">
              {t("batch.snapshotter.eyebrow")}
            </span>
            <h3 id="snapshotter-onboarding-title">
              {t("batch.snapshotter.title")}
            </h3>
            <p>{t("batch.snapshotter.explanation")}</p>
          </div>
          <a
            className="button button-primary"
            href={SNAPSHOTTER_GUI_DOWNLOAD_URL}
          >
            {t("batch.snapshotter.guiDownload")}
          </a>
        </div>
        <ol className="snapshotter-gui-steps">
          <li>{t("batch.snapshotter.guiSteps.download")}</li>
          <li>{t("batch.snapshotter.guiSteps.run")}</li>
          <li>{t("batch.snapshotter.guiSteps.saveFolder")}</li>
          <li>{t("batch.snapshotter.guiSteps.snapshotFolder")}</li>
          <li>{t("batch.snapshotter.guiSteps.start")}</li>
          <li>{t("batch.snapshotter.guiSteps.keepRunning")}</li>
          <li>{t("batch.snapshotter.guiSteps.return")}</li>
        </ol>
        <p className="snapshotter-security-note">
          {t("batch.snapshotter.smartScreen")}
        </p>
        <details className="snapshotter-quick-start">
          <summary>{t("batch.snapshotter.advancedTitle")}</summary>
          <div className="snapshotter-quick-start-body">
            <a
              className="button button-secondary"
              href={SNAPSHOTTER_DOWNLOAD_PATH}
              download="hoi4-save-snapshotter.ps1"
            >
              {t("batch.snapshotter.download")}
            </a>
            <ol>
              <li>{t("batch.snapshotter.steps.download")}</li>
              <li>{t("batch.snapshotter.steps.openPowerShell")}</li>
              <li>{t("batch.snapshotter.steps.unblock")}</li>
              <li>{t("batch.snapshotter.steps.findSaveFolder")}</li>
              <li>{t("batch.snapshotter.steps.replacePath")}</li>
              <li>{t("batch.snapshotter.steps.chooseOutput")}</li>
              <li>{t("batch.snapshotter.steps.start")}</li>
              <li>{t("batch.snapshotter.steps.keepRunning")}</li>
              <li>{t("batch.snapshotter.steps.return")}</li>
            </ol>
            <div className="snapshotter-setup-alert">
              <strong>{t("batch.snapshotter.blockingTitle")}</strong>
              <p>{t("batch.snapshotter.blockingNote")}</p>
              <code>{t("batch.snapshotter.unblockCommand")}</code>
              <p>{t("batch.snapshotter.unblockGui")}</p>
            </div>
            <p>{t("batch.snapshotter.saveFolderLocation")}</p>
            <p>{t("batch.snapshotter.pathNote")}</p>
            <div className="snapshotter-setup-alert">
              <strong>{t("batch.snapshotter.replacePathTitle")}</strong>
              <p>{t("batch.snapshotter.replacePathNote")}</p>
            </div>
            <pre aria-label={t("batch.snapshotter.commandAria")}>
              <code>{t("batch.snapshotter.command")}</code>
            </pre>
            <p>{t("batch.snapshotter.outputNote")}</p>
            <p>{t("batch.snapshotter.workflow")}</p>
          </div>
        </details>
      </aside>

      {folderSelectionMade && (
        <div className="snapshot-folder-review" aria-live="polite">
          {snapshotFiles.length === 0 ? (
            <p className="snapshot-folder-empty">
              {t("batch.noSnapshotsFound")}
            </p>
          ) : (
            <>
              <div className="snapshot-folder-controls">
                <label>
                  <span>{t("batch.sampleDensity")}</span>
                  <select
                    value={sampleTarget}
                    onChange={(event) =>
                      setSampleTarget(
                        event.target.value === "all"
                          ? "all"
                          : (Number(
                              event.target.value,
                            ) as SnapshotSampleTarget),
                      )
                    }
                  >
                    <option value={10}>10</option>
                    <option value={25}>25 — {t("batch.recommended")}</option>
                    <option value={50}>50</option>
                    <option value="all">{t("batch.allSnapshots")}</option>
                  </select>
                </label>
                <button
                  className="button button-primary"
                  onClick={() => void prepare(sampledSnapshotFiles)}
                >
                  {t("batch.useSelectedSnapshots")}
                </button>
              </div>
              <dl className="snapshot-folder-summary">
                <div>
                  <dt>{t("batch.snapshotsFound")}</dt>
                  <dd>{snapshotFolderSummary.found}</dd>
                </div>
                <div>
                  <dt>{t("batch.snapshotsSelected")}</dt>
                  <dd>{snapshotFolderSummary.selected}</dd>
                </div>
                <div>
                  <dt>{t("batch.snapshotsSkipped")}</dt>
                  <dd>{snapshotFolderSummary.skipped}</dd>
                </div>
                <div>
                  <dt>{t("batch.selectedUploadSize")}</dt>
                  <dd>
                    {formatFileSize(
                      snapshotFolderSummary.selectedSize,
                      i18n.resolvedLanguage ?? i18n.language,
                    )}
                  </dd>
                </div>
                <div>
                  <dt>{t("batch.totalSnapshotSize")}</dt>
                  <dd>
                    {formatFileSize(
                      snapshotFolderSummary.totalSize,
                      i18n.resolvedLanguage ?? i18n.language,
                    )}
                  </dd>
                </div>
              </dl>
              <p className="snapshot-folder-note">
                {t("batch.snapshotSamplingNote")}
              </p>
            </>
          )}
        </div>
      )}

      {phase === "idle" ? (
        folderSelectionMade ? null : (
          <div className="batch-analysis-drop-hint">{t("batch.body")}</div>
        )
      ) : (
        <>
          <div className="batch-analysis-summary" aria-live="polite">
            <div>
              <strong>{counts.selected}</strong>
              <span>{t("batch.selected")}</span>
            </div>
            <div>
              <strong>{counts.known}</strong>
              <span>{t("batch.alreadyAnalyzed")}</span>
            </div>
            <div>
              <strong>{counts.queued}</strong>
              <span>{t("batch.new")}</span>
            </div>
            <div>
              <strong>{counts.invalid}</strong>
              <span>{t("batch.invalid")}</span>
            </div>
            <div>
              <strong>{counts.duplicates}</strong>
              <span>{t("batch.duplicates")}</span>
            </div>
          </div>

          {phase === "identifying" && (
            <div className="batch-analysis-progress" role="status">
              <span className="spinner" aria-hidden="true" />
              {identifyProgress.total > 0
                ? `${t("batch.analyzing")} ${identifyProgress.done} / ${identifyProgress.total}…`
                : t("batch.resume.checking")}
            </div>
          )}

          {phase === "running" && (
            <div className="batch-analysis-progress" role="status">
              <span className="spinner" aria-hidden="true" />
              <div>
                <strong>
                  {t(
                    current?.status === "preparing"
                      ? "analysis.uploadProgress.preparing"
                      : current?.status === "uploading"
                        ? "analysis.uploadProgress.uploading"
                        : "analysis.uploadProgress.analyzing",
                  )}
                </strong>
                <span>
                  {t("batch.processed", { processed, total: items.length })}
                </span>
                {current && (
                  <span>{t("batch.current", { name: current.name })}</span>
                )}
                {current?.status === "uploading" && (
                  <SaveUploadProgress progress={uploadProgress} />
                )}
              </div>
            </div>
          )}

          {preflightError && (
            <div className="batch-analysis-error" role="alert">
              <span>{preflightError}</span>
              <button
                className="button button-secondary"
                onClick={() => void retryPreflight()}
              >
                {t("common.retry")}
              </button>
            </div>
          )}

          {phase === "complete" && (
            <div className="batch-analysis-complete" role="status">
              <div>
                <strong>{t(recovering && counts.missing ? "batch.resume.partial" : "batch.complete")}</strong>
                <span>{completionSummary}</span>
              </div>
              <div className="batch-analysis-actions">
                {counts.failed > 0 && (
                  <button
                    className="button button-secondary"
                    onClick={retryFailed}
                  >
                    {t("batch.retryFailed")}
                  </button>
                )}
                <button
                  className="button button-secondary"
                  onClick={() =>
                    document
                      .getElementById("recent-analyses")
                      ?.scrollIntoView({ behavior: "smooth", block: "start" })
                  }
                >
                  {t("batch.viewRecent")}
                </button>
                {onNavigateToCampaignTrends && (
                  <button
                    className="button button-primary"
                    onClick={onNavigateToCampaignTrends}
                  >
                    {t("batch.viewTrends")}
                  </button>
                )}
              </div>
            </div>
          )}

          {phase === "complete" && failureGroups.length > 0 && (
            <div className="batch-failure-summary" role="alert">
              <strong>{t("batch.attention")}</strong>
              <ul>
                {failureGroups.map(({ message, count }) => (
                  <li key={message}>
                    {t("batch.files", { count })}: {message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {items.length > 0 && (
            <>
              <div className="batch-analysis-toolbar">
                <label>
                  {t("batch.status")}
                  <select
                    value={filter}
                    onChange={(event) =>
                      setFilter(event.target.value as "all" | BatchStatus)
                    }
                  >
                    <option value="all">
                      {t("batch.allFiles", { count: items.length })}
                    </option>
                    <option value="queued">
                      {t("batch.queuedCount", { count: counts.queued })}
                    </option>
                    <option value="completed">
                      {t("batch.completedCount", { count: counts.completed })}
                    </option>
                    <option value="already_analyzed">
                      {t("batch.knownCount", { count: counts.known })}
                    </option>
                    <option value="failed">
                      {t("batch.failedCount", { count: counts.failed })}
                    </option>
                    <option value="invalid">
                      {t("batch.invalidCount", { count: counts.invalid })}
                    </option>
                  </select>
                </label>
                <div className="batch-analysis-toolbar-actions">
                  {(phase === "review" || phase === "complete") &&
                    counts.queued > 0 &&
                    !preflightError && (
                      <button className="button button-primary" onClick={start}>
                        {t(recovering ? "batch.resume.continue" : "batch.analyzeNew", { count: counts.queued })}
                      </button>
                    )}
                  {phase === "running" && counts.queued > 0 && (
                    <button
                      className="button button-secondary"
                      onClick={cancel}
                    >
                      {t("batch.cancelRemaining")}
                    </button>
                  )}
                </div>
              </div>
              <div
                className="batch-analysis-list"
                tabIndex={0}
                aria-label={t("batch.listAria")}
              >
                <table>
                  <thead>
                    <tr>
                      <th>{t("batch.save")}</th>
                      <th>{t("batch.size")}</th>
                      <th>{t("batch.status")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleItems.map((item) => {
                      const copy = STATUS_COPY[item.status];
                      return (
                        <tr key={item.id}>
                          <td>
                            <strong>{item.name}</strong>
                            {item.gameDate && <span>{item.gameDate}</span>}
                          </td>
                          <td className="num">
                            {item.file ? formatFileSize(
                              item.file.size,
                              i18n.resolvedLanguage ?? i18n.language,
                            ) : "—"}
                          </td>
                          <td>
                            <span
                              className={`batch-status batch-status-${item.status}`}
                            >
                              <span aria-hidden="true">{copy.symbol}</span>{" "}
                              {t(copy.labelKey)}
                            </span>
                            {item.error && <small>{item.error}</small>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
});
