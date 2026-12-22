import { useEffect, useMemo, useRef, useState, type Ref } from "react";
import type { RecentAnalysis } from "@/types";
import { apiFetch } from "@/lib/api-client";
import { appLocale, useAppTranslation } from "@/i18n";
import { AnalysisComparison } from "./AnalysisComparison";
import {
  ShareAnalysisDialog,
  type PublicShareLink,
} from "./ShareAnalysisDialog";
import { AnalysisStorageManagement } from "./AnalysisStorageManagement";

type SortOrder =
  | "newest"
  | "oldest"
  | "name-asc"
  | "name-desc"
  | "game-newest"
  | "game-oldest";

export interface RecentComparisonState {
  items: RecentAnalysis[];
  busy: boolean;
  optionsLoading: boolean;
  optionsUnavailable: boolean;
  settledRefreshVersion: number | null;
  retryOptions: () => void;
}

function gameDateKey(date: string): number | null {
  if (typeof date !== "string" || !/^\d+\.\d{1,2}\.\d{1,2}$/.test(date))
    return null;
  const [year, month, day] = date.split(".").map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const key = year * 372 + (month - 1) * 31 + day;
  return year > 0 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= days[month - 1] &&
    Number.isSafeInteger(key)
    ? key
    : null;
}

function compareDates(
  a: number | null,
  b: number | null,
  ascending: boolean,
): number {
  // Invalid dates stay last in either direction; stable ties retain fetched order.
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  return ascending ? a - b : b - a;
}

function fileSize(bytes: number | null, locale: string): string {
  if (bytes === null) return "—";
  const unit = bytes >= 1024 ** 2 ? "MiB" : bytes >= 1024 ? "KiB" : "B";
  const divisor = unit === "MiB" ? 1024 ** 2 : unit === "KiB" ? 1024 : 1;
  return `${(bytes / divisor).toLocaleString(locale, { maximumFractionDigits: 1 })} ${unit}`;
}

type RecentIconName =
  | "history"
  | "search"
  | "calendar"
  | "clock"
  | "manpower"
  | "aircraft"
  | "available"
  | "unavailable"
  | "open"
  | "share"
  | "pin"
  | "delete";

function RecentIcon({ name }: { name: RecentIconName }) {
  return (
    <svg
      className="recent-icon"
      data-recent-icon={name}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {name === "history" && (
        <>
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5M12 7v5l3 2" />
        </>
      )}
      {name === "search" && (
        <>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-4-4" />
        </>
      )}
      {name === "calendar" && (
        <>
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M16 3v4M8 3v4M3 10h18" />
        </>
      )}
      {name === "clock" && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </>
      )}
      {name === "manpower" && (
        <>
          <circle cx="9" cy="8" r="3" />
          <path d="M3.5 20v-2a5.5 5.5 0 0 1 11 0v2M16 5.3a3 3 0 0 1 0 5.4M17 14a5 5 0 0 1 3.5 4.8V20" />
        </>
      )}
      {name === "aircraft" && (
        <path d="m22 16-9-5.5V4.8c0-1.4-.4-2.8-1-2.8s-1 1.4-1 2.8v5.7L2 16v2l9-2.8V20l-2 1.5V23l3-1 3 1v-1.5L13 20v-4.8l9 2.8Z" />
      )}
      {name === "available" && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m8 12 2.5 2.5L16 9" />
        </>
      )}
      {name === "unavailable" && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M9 9l6 6M15 9l-6 6" />
        </>
      )}
      {name === "open" && (
        <>
          <path d="M5 12h14M14 7l5 5-5 5" />
          <path d="M5 5H3v14h2" />
        </>
      )}
      {name === "share" && (
        <>
          <circle cx="18" cy="5" r="2.5" />
          <circle cx="6" cy="12" r="2.5" />
          <circle cx="18" cy="19" r="2.5" />
          <path d="m8.2 10.8 7.6-4.5M8.2 13.2l7.6 4.5" />
        </>
      )}
      {name === "pin" && (
        <>
          <path d="m14 4 6 6-3 1-4 4-1 4-2-2-2-2 4-1 4-4Z" />
          <path d="m9 15-5 5" />
        </>
      )}
      {name === "delete" && (
        <>
          <path d="M4 7h16M9 7V4h6v3M6.5 7l1 14h9l1-14M10 11v6M14 11v6" />
        </>
      )}
    </svg>
  );
}

function recentCount(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value.toLocaleString()
    : "—";
}

function analyzedDate(
  value: string,
  locale: string,
): { date: string; time: string } {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return { date: "—", time: "" };
  return {
    date: date.toLocaleDateString(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
    }),
    time: date.toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
    }),
  };
}

export function RecentAnalyses({
  refreshVersion,
  onOpen,
  openingHash = null,
  openError = "",
  openErrorRef,
  analyzing = false,
  onAnalyzeSave,
  onImportCampaign,
  onComparisonStateChange,
}: {
  refreshVersion: number;
  onOpen: (item: RecentAnalysis) => void;
  openingHash?: string | null;
  openError?: string;
  openErrorRef?: Ref<HTMLDivElement>;
  analyzing?: boolean;
  onAnalyzeSave?: () => void;
  onImportCampaign?: () => void;
  onComparisonStateChange?: (state: RecentComparisonState) => void;
}) {
  const { t, i18n } = useAppTranslation();
  const locale = appLocale(i18n.resolvedLanguage);
  const [items, setItems] = useState<RecentAnalysis[]>([]);
  const [loading, setLoading] = useState(true);
  const [settledRefreshVersion, setSettledRefreshVersion] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [failureMessage, setFailureMessage] = useState("");
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState("");
  const [sortOrder, setSortOrder] = useState<SortOrder>("newest");
  const [mutation, setMutation] = useState<{
    hash: string;
    action: "delete" | "pin";
  } | null>(null);
  const [actionMessage, setActionMessage] = useState<{ key: string; count?: number } | null>(null);
  const [storageBusy, setStorageBusy] = useState(false);
  const [shareItem, setShareItem] = useState<RecentAnalysis | null>(null);
  const [knownShares, setKnownShares] = useState<
    ReadonlyMap<string, PublicShareLink>
  >(new Map());
  const mutationInFlight = useRef(false);
  const mounted = useRef(false);
  const shareTrigger = useRef<HTMLButtonElement>(null);
  const historyHeading = useRef<HTMLHeadingElement>(null);

  const optionsLoading = loading || settledRefreshVersion !== refreshVersion;
  const comparisonState = useMemo<RecentComparisonState>(
    () => ({
      items,
      busy:
        optionsLoading ||
        failed ||
        mutation !== null ||
        storageBusy ||
        openingHash !== null ||
        analyzing,
      optionsLoading,
      optionsUnavailable: !optionsLoading && failed,
      settledRefreshVersion,
      retryOptions: () => setRetry((value) => value + 1),
    }),
    [items, optionsLoading, failed, settledRefreshVersion, mutation, storageBusy, openingHash, analyzing],
  );

  useEffect(() => {
    onComparisonStateChange?.(comparisonState);
  }, [comparisonState, onComparisonStateChange]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    // Cancel stale lists while a mutation is running; refetch after it settles,
    // including any analysis completion that happened in the meantime.
    if (mutation || storageBusy) return;
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    setFailureMessage("");
    void (async () => {
      let reachedService = false;
      try {
        const response = await apiFetch("/api/analyze/recent", {
          signal: controller.signal,
        });
        if (!active) return;
        reachedService = true;
        if (!response.ok) throw new Error("History unavailable");
        const data = (await response.json()) as { items: RecentAnalysis[] };
        if (!Array.isArray(data.items))
          throw new Error("Invalid history response");
        if (active) setItems(data.items);
      } catch {
        if (active) {
          setFailed(true);
          setFailureMessage(
            reachedService
              ? "history.loadFailed"
              : "analysis.errors.unavailable",
          );
        }
      } finally {
        if (active) {
          setSettledRefreshVersion(refreshVersion);
          setLoading(false);
        }
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [refreshVersion, retry, mutation, storageBusy]);

  const visibleItems = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    return items
      .filter(
        (item) =>
          !search ||
          item.fileName.toLocaleLowerCase().includes(search) ||
          (item.gameDate ?? "").includes(search),
      )
      .sort((a, b) => {
        const pinned = Number(b.pinned === true) - Number(a.pinned === true);
        if (pinned) return pinned;
        if (sortOrder === "name-asc" || sortOrder === "name-desc")
          return (
            a.fileName.localeCompare(b.fileName, undefined, {
              sensitivity: "base",
            }) * (sortOrder === "name-asc" ? 1 : -1)
          );
        if (sortOrder === "game-newest" || sortOrder === "game-oldest")
          return compareDates(
            gameDateKey(a.gameDate),
            gameDateKey(b.gameDate),
            sortOrder === "game-oldest",
          );
        const analyzed = (value: string) => {
          const key = Date.parse(value);
          return Number.isFinite(key) ? key : null;
        };
        return compareDates(
          analyzed(a.analyzedAt),
          analyzed(b.analyzedAt),
          sortOrder === "oldest",
        );
      });
  }, [items, query, sortOrder]);

  const manage = async (item: RecentAnalysis, action: "delete" | "pin") => {
    if (
      mutationInFlight.current ||
      openingHash !== null ||
      shareItem ||
      storageBusy
    )
      return;
    if (
      action === "delete" &&
      !window.confirm(t("history.deleteConfirm", { name: item.fileName }))
    )
      return;
    mutationInFlight.current = true;
    setMutation({ hash: item.hash, action });
    setLoading(false);
    setActionMessage(null);
    try {
      const response = await apiFetch(
        `/api/analyze/recent/${encodeURIComponent(item.hash)}`,
        action === "delete"
          ? { method: "DELETE" }
          : {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ pinned: !item.pinned }),
            },
      );
      if (!response.ok) throw new Error("History update failed");
      const data = (await response.json()) as { items: RecentAnalysis[] };
      if (!Array.isArray(data.items))
        throw new Error("Invalid history response");
      if (mounted.current) {
        setItems(data.items);
        setActionMessage({ key: action === "delete" ? "history.deleted" : item.pinned ? "history.unpinned" : "history.pinned" });
      }
    } catch {
      if (mounted.current)
        setActionMessage({ key: action === "delete" ? "history.deleteFailed" : "history.pinFailed" });
    } finally {
      mutationInFlight.current = false;
      if (mounted.current) setMutation(null);
    }
  };

  return (
    <>
      <section
        id="recent-analyses"
        className="panel analyzer-recent"
        aria-label={t("history.title")}
        aria-busy={loading || mutation !== null || storageBusy}
      >
        <div className="analyzer-recent-header">
          <div className="analyzer-recent-heading">
            <span className="analyzer-recent-heading-icon">
              <RecentIcon name="history" />
            </span>
            <div>
              <h2 ref={historyHeading} tabIndex={-1}>{t("history.title")}</h2>
              <p className="micro-copy">{t("history.reopenBody")}</p>
            </div>
          </div>
        </div>
        <AnalysisStorageManagement
          items={items}
          refreshVersion={refreshVersion}
          disabled={
            loading ||
            mutation !== null ||
            openingHash !== null ||
            analyzing ||
            shareItem !== null
          }
          onBusyChange={setStorageBusy}
          onChanged={(next, deletedCount) => {
            setItems(next);
            setActionMessage({ key: "storage.deleted", count: deletedCount });
          }}
        />
        {failed && (
          <div className="recovery-notice" role="alert">
            <div>
              <strong>
                {t(items.length ? "history.refreshFailed" : "history.unavailableTitle")}
              </strong>
              <span>
                {t(failureMessage)}
                {t(items.length ? "history.listKept" : "history.canAnalyze")}
              </span>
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
        {items.length > 0 && (
          <>
            <div className="analyzer-recent-controls">
              <label htmlFor="recent-analysis-search">
                {t("history.searchLabel")}
                <span className="analyzer-recent-control">
                  <RecentIcon name="search" />
                  <input
                    id="recent-analysis-search"
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("history.searchHint")}
                  />
                </span>
              </label>
              <label htmlFor="recent-analysis-sort">
                {t("history.sort")}
                <select
                  id="recent-analysis-sort"
                  value={sortOrder}
                  onChange={(event) =>
                    setSortOrder(event.target.value as SortOrder)
                  }
                >
                  <option value="newest">{t("history.newest")}</option>
                  <option value="oldest">{t("history.oldest")}</option>
                  <option value="name-asc">{t("history.filenameAsc")}</option>
                  <option value="name-desc">{t("history.filenameDesc")}</option>
                  <option value="game-newest">{t("history.gameNewest")}</option>
                  <option value="game-oldest">{t("history.gameOldest")}</option>
                </select>
              </label>
            </div>
            <p className="micro-copy">{t("history.pinnedFirst")}</p>
          </>
        )}
        <div className="analyzer-recent-statuses">
          <div className="micro-copy" role="status" aria-live="polite">
            {loading
              ? t("history.loading")
              : items.length === 0
                ? ""
                : visibleItems.length === 0
                  ? t("history.noMatches")
                  : t("history.showing", {
                      shown: visibleItems.length,
                      total: items.length,
                    })}
          </div>
          <div className="micro-copy" role="status" aria-live="polite">
            {openingHash ? t("history.opening") : ""}
          </div>
          <div className="micro-copy" role="status" aria-live="polite">
            {mutation
              ? mutation.action === "delete"
                ? t("history.deleting")
                : t("history.updatingPin")
              : actionMessage ? t(actionMessage.key, { count: actionMessage.count, value: actionMessage.count?.toLocaleString(locale) }) : ""}
          </div>
        </div>
        {openError && (
          <div className="recovery-notice" role="alert" ref={openErrorRef} tabIndex={openErrorRef ? -1 : undefined}>
            <div>
              <strong>{t("history.savedUnavailable")}</strong>
              <span>{openError}</span>
            </div>
            {onAnalyzeSave && (
              <button
                className="button button-secondary"
                onClick={onAnalyzeSave}
                disabled={analyzing || openingHash !== null}
              >
                {t("history.analyzeAgain")}
              </button>
            )}
          </div>
        )}
        {!loading && !failed && items.length === 0 && (
          <div className="product-empty-state">
            <div>
              <h3>{t("history.emptyTitle")}</h3>
              <p>{t("history.emptyBody")}</p>
            </div>
            {(onAnalyzeSave || onImportCampaign) && (
              <div className="product-empty-actions">
                {onAnalyzeSave && (
                  <button
                    className="button button-primary"
                    onClick={onAnalyzeSave}
                  >
                    {t("analysis.analyzeSave")}
                  </button>
                )}
                {onImportCampaign && (
                  <button
                    className="button button-secondary"
                    onClick={onImportCampaign}
                  >
                    {t("analysis.importCampaign")}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {visibleItems.length > 0 && (
          <div
            className="table-wrap analyzer-recent-scroll"
            role="region"
            aria-label={t("history.tableLabel")}
            tabIndex={0}
          >
            <table className="recent-table analyzer-recent-table">
              <thead>
                <tr>
                  <th>{t("history.saveFile")}</th>
                  <th>{t("common.gameDate")}</th>
                  <th>{t("common.analyzed")}</th>
                  <th className="numeric-cell">{t("history.manpower")}</th>
                  <th className="numeric-cell">{t("history.aircraft")}</th>
                  <th>{t("common.result")}</th>
                  <th className="analyzer-recent-action">
                    {t("common.actions")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((item) => {
                  const analyzed = analyzedDate(item.analyzedAt, locale);
                  return (
                    <tr
                      key={item.hash}
                      aria-busy={
                        openingHash === item.hash ||
                        mutation?.hash === item.hash
                      }
                    >
                      <td>
                        <div className="analyzer-recent-name-line">
                          <span className="analyzer-recent-name">
                            {item.fileName}
                          </span>
                          {item.pinned && (
                            <span
                              className="analyzer-recent-pin-state"
                              aria-label={t("history.pinnedState")}
                              title={t("history.pinnedState")}
                            >
                              <RecentIcon name="pin" />
                            </span>
                          )}
                        </div>
                        <div className="micro-copy">
                          {fileSize(item.fileSizeBytes, locale)}
                        </div>
                      </td>
                      <td>
                        <span className="analyzer-recent-meta">
                          <RecentIcon name="calendar" />
                          <span>{item.gameDate || "—"}</span>
                        </span>
                      </td>
                      <td>
                        <time dateTime={item.analyzedAt}>
                          <span className="analyzer-recent-meta">
                            <RecentIcon name="clock" />
                            <span>
                              <span className="analyzer-recent-date">
                                {analyzed.date}
                              </span>
                              {analyzed.time && (
                                <span className="micro-copy">
                                  {analyzed.time}
                                </span>
                              )}
                            </span>
                          </span>
                        </time>
                      </td>
                      <td className="numeric-cell analyzer-recent-manpower">
                        <span className="analyzer-recent-metric">
                          <RecentIcon name="manpower" />
                          <span>{recentCount(item.manpowerInField)}</span>
                        </span>
                      </td>
                      <td className="numeric-cell analyzer-recent-aircraft">
                        <span className="analyzer-recent-metric">
                          <RecentIcon name="aircraft" />
                          <span>{recentCount(item.aircraftCount)}</span>
                        </span>
                      </td>
                      <td>
                        <span
                          className={`analyzer-recent-result ${item.hasPersistedResult ? "available" : "unavailable"}`}
                          title={
                            item.hasPersistedResult
                              ? t("history.resultAvailableHint")
                              : t("history.resultUnavailableHint")
                          }
                        >
                          <RecentIcon
                            name={
                              item.hasPersistedResult
                                ? "available"
                                : "unavailable"
                            }
                          />
                          {item.hasPersistedResult
                            ? t("common.available")
                            : t("common.unavailable")}
                        </span>
                      </td>
                      <td className="analyzer-recent-action">
                        <div className="analyzer-recent-actions">
                          {item.hasPersistedResult === true ? (
                            <>
                              <button
                                className="button analyzer-recent-open"
                                aria-label={`${t(openingHash === item.hash ? "history.openingShort" : "history.openResult")} ${item.fileName}`}
                                disabled={
                                  openingHash !== null ||
                                  analyzing ||
                                  mutation !== null ||
                                  storageBusy ||
                                  shareItem !== null
                                }
                                onClick={() => {
                                  if (!mutationInFlight.current) onOpen(item);
                                }}
                              >
                                <RecentIcon name="open" />
                                {openingHash === item.hash
                                  ? t("history.openingShort")
                                  : t("history.openResult")}
                              </button>
                              <button
                                className="button button-secondary"
                                aria-label={t("history.shareAction", { name: item.fileName })}
                                disabled={
                                  openingHash !== null ||
                                  analyzing ||
                                  mutation !== null ||
                                  storageBusy ||
                                  shareItem !== null
                                }
                                onClick={(event) => {
                                  shareTrigger.current = event.currentTarget;
                                  setShareItem(item);
                                }}
                              >
                                <RecentIcon name="share" />
                                {t("common.share")}
                              </button>
                            </>
                          ) : null}
                          <button
                            className="button button-secondary"
                            aria-label={`${t(mutation?.hash === item.hash && mutation.action === "pin" ? "history.updating" : item.pinned ? "history.unpin" : "history.pin")} ${item.fileName}`}
                            aria-pressed={item.pinned === true}
                            disabled={
                              mutation !== null ||
                              storageBusy ||
                              openingHash !== null ||
                              shareItem !== null
                            }
                            onClick={() => void manage(item, "pin")}
                          >
                            <RecentIcon name="pin" />
                            {mutation?.hash === item.hash &&
                            mutation.action === "pin"
                              ? t("history.updating")
                              : item.pinned
                                ? t("history.unpinShort")
                                : t("history.pinShort")}
                          </button>
                          <button
                            className="button button-secondary analyzer-recent-delete"
                            aria-label={`${t(mutation?.hash === item.hash && mutation.action === "delete" ? "history.deleting" : "history.delete")} ${item.fileName}`}
                            disabled={
                              mutation !== null ||
                              storageBusy ||
                              openingHash !== null ||
                              shareItem !== null
                            }
                            onClick={() => void manage(item, "delete")}
                          >
                            <RecentIcon name="delete" />
                            {mutation?.hash === item.hash &&
                            mutation.action === "delete"
                              ? t("history.deleting")
                              : t("common.delete")}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {!onComparisonStateChange && (
        <AnalysisComparison
          items={comparisonState.items}
          busy={comparisonState.busy}
          optionsLoading={comparisonState.optionsLoading}
          optionsUnavailable={comparisonState.optionsUnavailable}
          onUnavailable={comparisonState.retryOptions}
          onRetryOptions={comparisonState.retryOptions}
          onAnalyzeSave={onAnalyzeSave}
        />
      )}
      {shareItem && (
        <ShareAnalysisDialog
          item={shareItem}
          initialLink={knownShares.get(shareItem.hash)}
          trigger={shareTrigger}
          fallback={historyHeading}
          onClose={() => setShareItem(null)}
          onCreated={(link) =>
            setKnownShares((current) => {
              const next = new Map(current);
              next.set(shareItem.hash, link);
              return next;
            })
          }
          onRevoked={() => {
            setKnownShares((current) => {
              const next = new Map(current);
              next.delete(shareItem.hash);
              return next;
            });
            setActionMessage({ key: "history.linkRevoked" });
          }}
        />
      )}
    </>
  );
}
