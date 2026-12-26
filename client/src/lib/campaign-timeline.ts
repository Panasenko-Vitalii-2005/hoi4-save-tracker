import { intelligenceDay } from "@/lib/campaign-intelligence";
import { selectChangeHighlights } from "@/lib/change-highlights";
import type { ChangeHighlight, HighlightMetric } from "@/lib/change-highlights";
import type { NumericDiff } from "@/types/analysis-comparison";
import type {
  CampaignTrend,
  CampaignTrendSnapshot,
  CountryTrendMetrics,
} from "@/types/campaign-trends";

export type CampaignTimelineSource = Pick<CampaignTrend, "campaignId" | "relationship"> & {
  snapshots: readonly CampaignTrendSnapshot[];
};

export type TimelineMetricCategory = "military" | "industry";
export type TimelineChange = ChangeHighlight & { category: TimelineMetricCategory };

export interface TimelineDay {
  gameDate: string;
  snapshotHashes: readonly string[];
}

export type CampaignTimelineInterval = { before: TimelineDay; after: TimelineDay } & (
  | { state: "ambiguous_date"; changes: readonly [] }
  | {
      state: "ready" | "no_changes" | "unavailable";
      changes: readonly TimelineChange[];
      comparableCount: number;
      excludedCount: number;
    }
);

export type CampaignTimelineIssue =
  | { code: "duplicate_snapshot"; snapshotHash: string; count: number }
  | { code: "conflicting_duplicate" | "invalid_game_date" | "unknown_game_version"; snapshotHash: string }
  | { code: "same_date_chronology_unknown"; day: TimelineDay }
  | { code: "game_version_mismatch"; gameVersions: readonly string[] };

export interface CampaignTimeline {
  campaignId: string | null;
  state: "ready" | "insufficient_snapshots" | "unknown_campaign" |
    "incompatible_campaigns" | "game_version_mismatch" | "conflicting_duplicate";
  days: readonly TimelineDay[];
  intervals: readonly CampaignTimelineInterval[];
  issues: readonly CampaignTimelineIssue[];
}

// Trends renames the effective factory fields. Aircraft uses the world total,
// as in Compare. The metric order, scales and selection live in Change Highlights.
const COUNTRY_METRICS = {
  manpowerInField: { key: "manpowerInField", category: "military" },
  divisions: { key: "divisions", category: "military" },
  ships: { key: "ships", category: "military" },
  effectiveMilitaryFactories: { key: "militaryFactories", category: "industry" },
  effectiveCivilianFactories: { key: "civilianFactories", category: "industry" },
  effectiveDockyards: { key: "dockyards", category: "industry" },
} as const satisfies Record<Exclude<HighlightMetric, "aircraft">, {
  key: keyof CountryTrendMetrics;
  category: TimelineMetricCategory;
}>;

const countryMetricKeys = Object.values(COUNTRY_METRICS).map(({ key }) => key);
const textOrder = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/** Compare only observations and metadata that can affect the timeline. */
function snapshotSignature(snapshot: CampaignTrendSnapshot): string {
  return JSON.stringify([
    intelligenceDay(snapshot.gameDate),
    snapshot.gameVersion,
    snapshot.metrics.aircraft,
    snapshot.countries
      .toSorted((a, b) => textOrder(a.tag, b.tag))
      .map(({ tag, metrics }) => [tag, ...countryMetricKeys.map((key) => metrics[key])]),
  ]);
}

function observedDiff(before: number | null, after: number | null): NumericDiff {
  return {
    before,
    after,
    delta: before !== null && after !== null ? after - before : null,
  };
}

function interval(
  before: TimelineDay,
  after: TimelineDay,
  snapshots: ReadonlyMap<string, CampaignTrendSnapshot>,
): CampaignTimelineInterval {
  if (before.snapshotHashes.length !== 1 || after.snapshotHashes.length !== 1) {
    return { before, after, state: "ambiguous_date", changes: [] };
  }

  const left = snapshots.get(before.snapshotHashes[0])!;
  const right = snapshots.get(after.snapshotHashes[0])!;
  const leftCountries = new Map(left.countries.map(({ tag, metrics }) => [tag, metrics]));
  const rightCountries = new Map(right.countries.map(({ tag, metrics }) => [tag, metrics]));
  const tags = new Set([...leftCountries.keys(), ...rightCountries.keys()]);
  const { state, comparableCount, excludedCount, highlights } = selectChangeHighlights(
    observedDiff(left.metrics.aircraft, right.metrics.aircraft),
    Array.from(tags, (tag) => {
      const first = leftCountries.get(tag);
      const second = rightCountries.get(tag);
      return {
        tag,
        diff: (metric) => {
          if (!first || !second) return undefined;
          const { key } = COUNTRY_METRICS[metric];
          return observedDiff(first[key], second[key]);
        },
      };
    }),
  );
  const changes = highlights.map((highlight): TimelineChange => ({
    ...highlight,
    category: highlight.metric === "aircraft" ? "military" : COUNTRY_METRICS[highlight.metric].category,
  }));
  return { before, after, state, changes, comparableCount, excludedCount };
}

/** Build intervals from the dated observations of one known campaign. A match
 * on campaign identity does not establish branch continuity or event timing. */
export function buildCampaignTimeline(sources: readonly CampaignTimelineSource[]): CampaignTimeline {
  const issues: CampaignTimelineIssue[] = [];
  const knownIds = new Set(sources.map(({ campaignId }) => campaignId).filter(Boolean));
  const empty = { campaignId: null, days: [], intervals: [], issues };
  if (knownIds.size > 1) return { ...empty, state: "incompatible_campaigns" };
  if (sources.some(({ relationship, campaignId }) => relationship !== "known" || !campaignId)) {
    return { ...empty, state: "unknown_campaign" };
  }
  const campaignId = sources[0]?.campaignId ?? null;
  const byHash = new Map<string, CampaignTrendSnapshot[]>();
  for (const { snapshots } of sources) {
    for (const snapshot of snapshots) {
      const matches = byHash.get(snapshot.hash);
      if (matches) matches.push(snapshot);
      else byHash.set(snapshot.hash, [snapshot]);
    }
  }

  const unique = new Map<string, CampaignTrendSnapshot>();
  const byDay = new Map<number, { gameDate: string; snapshotHashes: string[] }>();
  const versions = new Set<string>();
  for (const hash of [...byHash.keys()].sort()) {
    const matches = byHash.get(hash)!;
    const snapshot = matches[0];
    if (matches.length > 1) {
      const signature = snapshotSignature(snapshot);
      if (matches.slice(1).some((match) => snapshotSignature(match) !== signature)) {
        issues.push({ code: "conflicting_duplicate", snapshotHash: hash });
        continue;
      }
      issues.push({ code: "duplicate_snapshot", snapshotHash: hash, count: matches.length });
    }
    const date = intelligenceDay(snapshot.gameDate);
    if (date === null) {
      issues.push({ code: "invalid_game_date", snapshotHash: hash });
      continue;
    }
    if (snapshot.gameVersion === null) {
      issues.push({ code: "unknown_game_version", snapshotHash: hash });
    } else {
      versions.add(snapshot.gameVersion);
    }
    unique.set(hash, snapshot);
    const day = byDay.get(date);
    if (day) {
      day.snapshotHashes.push(hash);
    } else {
      const gameDate = snapshot.gameDate.split(".").map(Number).join(".");
      byDay.set(date, { gameDate, snapshotHashes: [hash] });
    }
  }

  const days = [...byDay].sort(([a], [b]) => a - b).map(([, day]) => day);
  const base = { ...empty, campaignId, days };
  for (const day of days) {
    if (day.snapshotHashes.length > 1) issues.push({ code: "same_date_chronology_unknown", day });
  }
  if (versions.size > 1) {
    issues.push({ code: "game_version_mismatch", gameVersions: [...versions].sort() });
  }
  if (issues.some(({ code }) => code === "conflicting_duplicate")) {
    return { ...base, state: "conflicting_duplicate" };
  }
  if (versions.size > 1) return { ...base, state: "game_version_mismatch" };
  if (days.length < 2) return { ...base, state: "insufficient_snapshots" };
  const intervals = days.slice(1).map((day, index) => interval(days[index], day, unique));
  return { ...base, state: "ready", intervals };
}
