import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useModalFocus } from "@/hooks/useModalFocus";
import { formatCountryDisplayName } from "@/lib/countryNames";
import { apiFetch, EXPECTED_STORAGE_ACCOUNT_HEADER, STORAGE_ACCOUNT_BOUND_HEADER } from "@/lib/api-client";
import { useAuthenticatedAccountId } from "../auth/authenticated-account";
import type {
  AnalysisStorageCampaign,
  AnalysisStorageMutationResult,
  AnalysisStorageStatus,
  AnalysisStorageUserUsage,
  CampaignDeletionPreview,
  RecentAnalysis,
  UnpinnedDeletionPreview,
} from "@/types";
import { appLocale, useAppTranslation } from "@/i18n";

type CleanupAction =
  | { kind: "campaign"; preview: CampaignDeletionPreview }
  | { kind: "unpinned"; preview: UnpinnedDeletionPreview };

function formatBytes(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB"];
  let value = Math.max(0, bytes);
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toLocaleString(appLocale(), {
    maximumFractionDigits: index === 0 ? 0 : 1,
  })} ${units[index]}`;
}

function countLabel(value: number, key: string, t: ReturnType<typeof useAppTranslation>["t"]) {
  return t(`storage.${key}`, { count: value, value: value.toLocaleString(appLocale()) });
}

function campaignName(campaign: Pick<AnalysisStorageCampaign, "playerCountryTag">, t: ReturnType<typeof useAppTranslation>["t"]): string {
  return campaign.playerCountryTag
    ? formatCountryDisplayName(campaign.playerCountryTag)
    : t("storage.knownCampaign");
}

function campaignRange(campaign: Pick<AnalysisStorageCampaign, "firstGameDate" | "latestGameDate">, t: ReturnType<typeof useAppTranslation>["t"]): string {
  if (campaign.firstGameDate && campaign.latestGameDate)
    return `${campaign.firstGameDate} → ${campaign.latestGameDate}`;
  return (
    campaign.firstGameDate ?? campaign.latestGameDate ?? t("storage.dateUnavailable")
  );
}

function validStatus(value: unknown): value is AnalysisStorageStatus {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const status = value as Record<string, unknown>;
  return (
    [
      "recentAnalysisCount",
      "persistedAnalysisCount",
      "persistedResultBytes",
      "maxPersistedResultBytes",
      "knownCampaignCount",
      "unknownCampaignAnalysisCount",
      "pinnedAnalysisCount",
      "unpinnedAnalysisCount",
      "sharedAnalysisCount",
      "cleanupEligibleCount",
    ].every(
      (key) =>
        typeof status[key] === "number" &&
        Number.isSafeInteger(status[key]) &&
        status[key] >= 0,
    ) &&
    status.storageAccounting === "owned_logical_artifacts" &&
    status.storageLimitScope === "global_physical_artifacts" &&
    typeof status.shareStatusReliable === "boolean" &&
    Array.isArray(status.campaigns)
  );
}

function validAvailableUsage(
  value: unknown,
): value is Extract<AnalysisStorageUserUsage, { status: "available" }> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const usage = value as Record<string, unknown>;
  return (
    usage.status === "available" &&
    [usage.logicalBytes, usage.artifactCount, usage.missingCount].every(
      (count) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0,
    )
  );
}

function validMutation(value: unknown): value is AnalysisStorageMutationResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  return (
    typeof result.deletedCount === "number" &&
    Number.isSafeInteger(result.deletedCount) &&
    result.deletedCount >= 0 &&
    Array.isArray(result.items) &&
    (result.storage === null || validStatus(result.storage))
  );
}

function validPreview(value: unknown): value is UnpinnedDeletionPreview {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const preview = value as Record<string, unknown>;
  const count = preview.analysisCount;
  return (
    typeof preview.confirmation === "string" &&
    preview.confirmation.length === 64 &&
    /^[a-f0-9]{64}$/.test(preview.confirmation) &&
    typeof preview.shareStatusReliable === "boolean" &&
    typeof count === "number" && Number.isSafeInteger(count) && count >= 0 &&
    typeof preview.pinnedAnalysisCount === "number" && Number.isSafeInteger(preview.pinnedAnalysisCount) && preview.pinnedAnalysisCount >= 0 &&
    typeof preview.sharedAnalysisCount === "number" && Number.isSafeInteger(preview.sharedAnalysisCount) &&
    preview.sharedAnalysisCount >= 0 && preview.sharedAnalysisCount <= count
  );
}

function validCampaignPreview(value: UnpinnedDeletionPreview, campaignId: string): value is CampaignDeletionPreview {
  const preview = value as UnpinnedDeletionPreview & Record<string, unknown>;
  return (
    preview.campaignId === campaignId && preview.pinnedAnalysisCount <= preview.analysisCount &&
    [preview.playerCountryTag, preview.firstGameDate, preview.latestGameDate].every(
      (field) => field === null || typeof field === "string",
    )
  );
}

function StorageConfirmationDialog({
  action,
  busy,
  error,
  trigger,
  fallback,
  onCancel,
  onConfirm,
}: {
  action: CleanupAction;
  busy: boolean;
  error: string;
  trigger: RefObject<HTMLButtonElement | null>;
  fallback: RefObject<HTMLElement | null>;
  onCancel: () => void;
  onConfirm: (includePinned: boolean) => void;
}) {
  const { t } = useAppTranslation();
  const [acknowledgedPins, setAcknowledgedPins] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const modal = useModalFocus({ initialFocus: cancel, trigger, fallback, busy, onDismiss: onCancel });
  const campaign = action.kind === "campaign" ? action.preview : null;
  const { shareStatusReliable, analysisCount: count, sharedAnalysisCount: shared } = action.preview;
  const pinned = campaign?.pinnedAnalysisCount ?? 0;

  return (
    <dialog
      ref={modal.dialogRef}
      className="share-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="storage-confirm-title"
      aria-describedby="storage-confirm-description"
      aria-busy={busy}
      onKeyDown={modal.onKeyDown}
      onCancel={modal.onCancel}
    >
      <section className="panel storage-confirm-dialog">
        <h2 ref={modal.titleRef} id="storage-confirm-title" tabIndex={-1}>
          {action.kind === "campaign"
            ? t("storage.confirmCampaign")
            : t("storage.confirmUnpinned")}
        </h2>
        {campaign && (
          <div className="storage-confirm-campaign">
            <strong>{campaignName(campaign, t)}</strong>
            <span>{campaignRange(campaign, t)}</span>
            <span>
              {countLabel(campaign.analysisCount, "analyses", t)}
            </span>
          </div>
        )}
        <p id="storage-confirm-description">
          {t("storage.confirmBody", { count })}
        </p>
        {action.kind === "unpinned" && (
          <p className="micro-copy">
            {countLabel(action.preview.pinnedAnalysisCount, "pinnedProtected", t)}
          </p>
        )}
        {shared > 0 && shareStatusReliable && (
          <p className="micro-copy">
            {countLabel(shared, "linksRemain", t)}
          </p>
        )}
        {!shareStatusReliable && (
          <p className="micro-copy">
            {t("storage.linkStatusUnavailable")}
          </p>
        )}
        {pinned > 0 && (
          <label className="storage-pin-acknowledgement">
            <input
              type="checkbox"
              checked={acknowledgedPins}
              disabled={busy}
              onChange={(event) => setAcknowledgedPins(event.target.checked)}
            />
            <span>
              {countLabel(pinned, "pinsAcknowledged", t)}
            </span>
          </label>
        )}
        {error && (
          <div className="recovery-notice" role="alert">
            <div>
              <strong>{t("storage.cleanupFailed")}</strong>
              <span>{error}</span>
            </div>
          </div>
        )}
        <div className="storage-confirm-actions">
          <button
            ref={cancel}
            className="button button-secondary"
            onClick={onCancel}
            disabled={busy}
          >
            {t("common.cancel")}
          </button>
          <button
            className="button analyzer-storage-destructive"
            onClick={() => onConfirm(pinned > 0)}
            disabled={busy || (pinned > 0 && !acknowledgedPins)}
          >
            {busy ? t("storage.deleting") : t("storage.deleteStored")}
          </button>
        </div>
      </section>
    </dialog>
  );
}

interface StorageManagementProps {
  items: readonly RecentAnalysis[];
  refreshVersion: number;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onChanged: (items: RecentAnalysis[], deletedCount: number) => void;
}

export function AnalysisStorageManagement(props: StorageManagementProps) {
  const accountId = useAuthenticatedAccountId();
  return accountId ? <AccountStorage key={accountId} accountId={accountId} {...props} /> : null;
}

function AccountStorage({
  accountId,
  items,
  refreshVersion,
  disabled,
  onBusyChange,
  onChanged,
}: StorageManagementProps & { accountId: string }) {
  const { t } = useAppTranslation();
  const [status, setStatus] = useState<AnalysisStorageStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [selectedCampaign, setSelectedCampaign] = useState("");
  const [action, setAction] = useState<CleanupAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const confirmationTrigger = useRef<HTMLButtonElement>(null);
  const storageSummary = useRef<HTMLElement>(null);
  const lifecycle = useRef<AbortController | null>(null);
  const finishMutation = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    return () => {
      controller.abort();
      finishMutation.current?.();
      finishMutation.current = null;
    };
  }, []);

  const itemKey = useMemo(
    () => items.map((item) => `${item.hash}:${Number(item.pinned)}`).join("|"),
    [items],
  );

  useEffect(() => {
    if (busy) return;
    let active = true;
    const accountSignal = lifecycle.current?.signal;
    const controller = new AbortController();
    const abort = () => controller.abort();
    accountSignal?.addEventListener("abort", abort, { once: true });
    setLoading(true);
    setLoadError("");
    void (async () => {
      try {
        const response = await apiFetch("/api/analyze/storage", {
          headers: { [EXPECTED_STORAGE_ACCOUNT_HEADER]: accountId },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok || response.headers.get(STORAGE_ACCOUNT_BOUND_HEADER) !== "1")
          throw new Error("Storage unavailable");
        const value: unknown = await response.json();
        if (!validStatus(value)) throw new Error("Invalid storage response");
        if (active && !accountSignal?.aborted) setStatus(value);
      } catch {
        if (active && !accountSignal?.aborted)
          setLoadError(
            "storage.loadFailed",
          );
      } finally {
        if (active && !accountSignal?.aborted) setLoading(false);
      }
    })();
    return () => {
      active = false;
      accountSignal?.removeEventListener("abort", abort);
      controller.abort();
    };
  }, [accountId, busy, itemKey, refreshVersion, retry]);

  const execute = async (includePinned: boolean) => {
    const signal = lifecycle.current?.signal;
    if (!action || finishMutation.current || !signal || signal.aborted) return;
    setBusy(true);
    setActionError("");
    onBusyChange(true);
    finishMutation.current = () => onBusyChange(false);
    try {
      const response = await apiFetch(
        action.kind === "campaign"
          ? `/api/analyze/storage/campaign/${encodeURIComponent(action.preview.campaignId)}`
          : "/api/analyze/storage/unpinned",
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json", [EXPECTED_STORAGE_ACCOUNT_HEADER]: accountId },
          body: JSON.stringify(action.kind === "campaign"
            ? { includePinned, confirmation: action.preview.confirmation }
            : { confirmation: action.preview.confirmation }),
          signal,
        },
      );
      if (signal.aborted) return;
      if (response.headers.get(STORAGE_ACCOUNT_BOUND_HEADER) !== "1") throw new Error("Storage unavailable");
      if (response.status === 409) {
        setAction(null);
        setPreviewError(action.kind === "campaign" ? "storage.campaignScopeChanged" : "storage.unpinnedScopeChanged");
        return;
      }
      if (!response.ok) throw new Error("Cleanup unavailable");
      const value: unknown = await response.json();
      if (signal.aborted) return;
      if (!validMutation(value)) throw new Error("Invalid cleanup response");
      setStatus(value.storage);
      if (value.storage === null) setLoadError("storage.loadFailed");
      setAction(null);
      onChanged(
        value.items,
        value.deletedCount,
      );
    } catch {
      if (signal.aborted) return;
      setActionError(
        "storage.deleteFailed",
      );
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        finishMutation.current?.();
        finishMutation.current = null;
      }
    }
  };

  const previewDeletion = async (trigger: HTMLButtonElement, campaignId?: string) => {
    const signal = lifecycle.current?.signal;
    if (!signal || signal.aborted || previewLoading || busy) return;
    setPreviewLoading(true);
    setPreviewError("");
    try {
      const scope = campaignId ? `campaign/${encodeURIComponent(campaignId)}` : "unpinned";
      const response = await apiFetch(`/api/analyze/storage/${scope}/preview`, {
        headers: { [EXPECTED_STORAGE_ACCOUNT_HEADER]: accountId },
        cache: "no-store",
        signal,
      });
      if (!response.ok || response.headers.get(STORAGE_ACCOUNT_BOUND_HEADER) !== "1")
        throw new Error("Campaign preview unavailable");
      const value: unknown = await response.json();
      if (signal.aborted) return;
      if (!validPreview(value)) throw new Error("Invalid deletion preview");
      if (value.analysisCount === 0) {
        setPreviewError("storage.noCleanupTargets");
        return;
      }
      setActionError("");
      confirmationTrigger.current = trigger;
      if (campaignId) {
        if (!validCampaignPreview(value, campaignId)) throw new Error("Invalid campaign preview");
        setAction({ kind: "campaign", preview: value });
      } else setAction({ kind: "unpinned", preview: value });
    } catch {
      if (!signal.aborted) setPreviewError("storage.cleanupPreviewFailed");
    } finally {
      if (!signal.aborted) setPreviewLoading(false);
    }
  };

  const managementStatus = loadError ? null : status;
  const campaignChoices = managementStatus
    ? managementStatus.campaigns.map((campaign) => [campaign.campaignId,
        `${campaignName(campaign, t)} · ${campaignRange(campaign, t)} · ${campaign.analysisCount.toLocaleString()}`] as const)
    : [...new Map(items.flatMap((item) => item.campaignId
        ? [[item.campaignId, `${campaignName({ playerCountryTag: item.playerCountryTag ?? null }, t)} · ${item.gameDate}`] as const]
        : []))];
  const selected = campaignChoices.find(([id]) => id === selectedCampaign)?.[0] ?? campaignChoices[0]?.[0];
  const canPreviewUnpinned = managementStatus ? managementStatus.cleanupEligibleCount > 0 : Boolean(loadError) || items.some((item) => !item.pinned);
  const usage = validAvailableUsage(status?.userUsage) ? status.userUsage : null;
  const storedCount = status?.userUsage === undefined
    ? status?.persistedAnalysisCount
    : usage?.artifactCount;

  if (!loading && !status && !loadError) return null;
  return (
    <section className="analyzer-storage" aria-label={t("storage.title")}>
      <div className="analyzer-storage-summary">
        <div>
          <strong ref={storageSummary} tabIndex={-1}>{t("storage.title")}</strong>
          {status ? (
            <span>
              {!loading && !loadError && storedCount !== undefined && (
                <>{countLabel(storedCount, "storedResults", t)} ·{" "}</>
              )}
              {countLabel(status.knownCampaignCount, "knownCampaigns", t)}
            </span>
          ) : (
            <span>
              {loading ? t("storage.checking") : t("storage.unavailable")}
            </span>
          )}
        </div>
        {status && (
          <div className="analyzer-storage-usage">
            <span aria-live="polite">
              {loading
                ? t("storage.checking")
                : loadError || (!usage && status.userUsage !== undefined)
                  ? t("storage.userUsageUnavailable")
                  : usage
                    ? t("storage.userUsage", { size: formatBytes(usage.logicalBytes) })
                    : t("storage.logicalData", { size: formatBytes(status.persistedResultBytes) })}
            </span>
            {!loading && !loadError && usage && usage.missingCount > 0 && (
              <span className="micro-copy">
                {countLabel(usage.missingCount, "missingResults", t)}
              </span>
            )}
            <span className="micro-copy">
              {t("storage.limit", { size: formatBytes(status.maxPersistedResultBytes) })}
            </span>
          </div>
        )}
      </div>
      <p className="micro-copy analyzer-storage-copy">
        {t("storage.explanation")}
      </p>
      {loadError && (
        <div className="recovery-notice" role="alert">
          <div>
            <strong>{t("storage.unavailable")}</strong>
            <span>{t(loadError)}</span>
          </div>
          <button
            className="button button-secondary"
            onClick={() => setRetry((value) => value + 1)}
            disabled={loading}
          >
            {t("common.retry")}
          </button>
        </div>
      )}
      {previewError && <p role="alert">{t(previewError)}</p>}
      {(canPreviewUnpinned || selected) && (
          <details className="analyzer-storage-management">
            <summary>{t("storage.manage")}</summary>
            <div className="analyzer-storage-controls">
              {selected && (
                <label htmlFor="storage-campaign-select">
                  {t("storage.knownCampaign")}
                  <select
                    id="storage-campaign-select"
                    value={selected}
                    onChange={(event) =>
                      setSelectedCampaign(event.target.value)
                    }
                    disabled={disabled || busy || previewLoading}
                  >
                    {campaignChoices.map(([id, label]) => (
                      <option key={id} value={id}>{label}</option>
                    ))}
                  </select>
                </label>
              )}
              <div className="analyzer-storage-actions">
                {selected && (
                  <button
                    className="button button-secondary analyzer-storage-destructive"
                    onClick={(event) => void previewDeletion(event.currentTarget, selected)}
                    disabled={disabled || busy}
                    aria-disabled={previewLoading || undefined}
                  >
                    {t(previewLoading ? "storage.checking" : "storage.deleteCampaign")}
                  </button>
                )}
                {canPreviewUnpinned && (
                  <button
                    className="button button-secondary analyzer-storage-destructive"
                    onClick={(event) => void previewDeletion(event.currentTarget)}
                    disabled={disabled || busy}
                    aria-disabled={previewLoading || undefined}
                  >
                    {managementStatus ? t("storage.deleteUnpinned", { count: managementStatus.cleanupEligibleCount.toLocaleString() })
                      : t("storage.reviewUnpinned")}
                  </button>
                )}
              </div>
              <p className="micro-copy">
                {t("storage.protected")}
              </p>
            </div>
          </details>
        )}
      {action && (
        <StorageConfirmationDialog
          action={action}
          busy={busy}
          error={actionError ? t(actionError) : ""}
          trigger={confirmationTrigger}
          fallback={storageSummary}
          onCancel={() => {
            if (!busy) {
              setAction(null);
              setActionError("");
            }
          }}
          onConfirm={(includePinned) => void execute(includePinned)}
        />
      )}
    </section>
  );
}
