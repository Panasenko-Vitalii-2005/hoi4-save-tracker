import { describe, expect, test } from "vitest";
import { buildCampaignTimeline } from "@/lib/campaign-timeline";
import type { CampaignTimelineSource } from "@/lib/campaign-timeline";
import { buildChangeHighlights, HIGHLIGHT_LIMIT } from "@/lib/change-highlights";
import type { CampaignTrendSnapshot, CountryTrendMetrics } from "@/types/campaign-trends";
import { variedComparison } from "./change-highlights-fixture";

const campaignId = "0731c3c7-035e-46b1-b07b-6c35b27e8dc2";

function country(tag: string, overrides: Partial<CountryTrendMetrics> = {}) {
  return {
    tag,
    metrics: {
      divisions: 10,
      manpowerInField: 10_000,
      aircraft: 10,
      ships: 10,
      militaryFactories: 10,
      civilianFactories: 10,
      dockyards: 10,
      calculatedCasualties: 0,
      ...overrides,
    },
  };
}

function snapshot(
  hash: string,
  gameDate: string,
  countries = [country("GER")],
): CampaignTrendSnapshot {
  return {
    hash,
    fileName: `${hash}.hoi4`,
    gameDate,
    analyzedAt: "2026-01-01T00:00:00.000Z",
    gameVersion: "1.19.2",
    metrics: {
      activeCountries: countries.length,
      divisions: 10,
      manpowerInField: 10_000,
      aircraft: 100,
      ships: 10,
      militaryFactories: 10,
      civilianFactories: 10,
      dockyards: 10,
    },
    countries,
  };
}

function source(...snapshots: CampaignTrendSnapshot[]): CampaignTimelineSource {
  return { campaignId, relationship: "known", snapshots };
}

describe("campaign timeline", () => {
  test("orders consecutive snapshot intervals by numeric game date", () => {
    const first = snapshot("z", "1939.12.24", [country("GER", { divisions: 0 })]);
    const middle = snapshot("m", "1940.2.9", [country("GER", { divisions: 20 })]);
    const last = snapshot("a", "1940.10.1", [country("GER", { divisions: 10 })]);
    first.analyzedAt = "2026-01-03T00:00:00.000Z";
    middle.analyzedAt = "2026-01-02T00:00:00.000Z";

    const timeline = buildCampaignTimeline([source(last, first, middle)]);

    expect(timeline).toMatchObject({ state: "ready", campaignId, issues: [] });
    expect(timeline.intervals).toHaveLength(2);
    expect(timeline.intervals[0]).toMatchObject({
      before: { gameDate: first.gameDate, snapshotHashes: ["z"] },
      after: { gameDate: middle.gameDate, snapshotHashes: ["m"] },
      changes: [{ countryTag: "GER", category: "military", metric: "divisions", before: 0, after: 20, delta: 20, transition: "from_zero", percentage: null }],
    });
    expect(timeline.intervals[1]).toMatchObject({
      before: { gameDate: middle.gameDate, snapshotHashes: ["m"] },
      after: { gameDate: last.gameDate, snapshotHashes: ["a"] },
      changes: [{ before: 20, after: 10, delta: -10, direction: "decrease", percentage: -50 }],
    });
  });

  test("uses exactly the existing Compare highlights for equivalent observations", () => {
    const data = variedComparison();
    const project = (side: "before" | "after", hash: string, date: string) => {
      const result = snapshot(hash, date, data.countries.map((row) => country(row.tag, {
        divisions: row.divisions[side],
        manpowerInField: row.manpowerInField[side],
        ships: row.ships[side],
        militaryFactories: row.effectiveMilitaryFactories[side],
        civilianFactories: row.effectiveCivilianFactories[side],
        dockyards: row.effectiveDockyards[side],
        aircraft: side === "before" ? 0 : 50_000,
      })));
      result.metrics.aircraft = data.summary.aircraft[side];
      return result;
    };
    const first = project("before", data.baseHash, data.baseGameDate!);
    const last = project("after", data.targetHash, data.targetGameDate!);
    const [{ changes }] = buildCampaignTimeline([source(last, first)]).intervals;

    expect(changes).toHaveLength(HIGHLIGHT_LIMIT);
    expect(changes).toEqual(buildChangeHighlights(data).highlights.map((highlight) => ({
      ...highlight,
      category: expect.stringMatching(/^(military|industry)$/),
    })));
    expect(changes).toContainEqual(expect.objectContaining({
      metric: "effectiveMilitaryFactories", category: "industry", countryTag: "GER",
    }));
    expect(changes).toContainEqual(expect.objectContaining({
      metric: "aircraft", category: "military", countryTag: null, delta: 600,
    }));
    expect(new Set(changes.map(({ metric }) => metric)).size).toBe(HIGHLIGHT_LIMIT);
  });

  test("excludes missing metrics and absent countries without bridging a missing observation", () => {
    const first = snapshot("a", "1940.1.1", [country("GER"), country("OLD")]);
    const middle = snapshot("b", "1940.2.1", [country("GER", { divisions: null, ships: 0 }), country("NEW")]);
    const last = snapshot("c", "1940.3.1", [country("GER", { divisions: 200, ships: 0 }), country("NEW")]);
    middle.metrics.aircraft = null;

    const { intervals } = buildCampaignTimeline([source(first, middle, last)]);

    expect(intervals[0]).toMatchObject({
      state: "ready", comparableCount: 5, excludedCount: 14,
      changes: [{ metric: "ships", delta: -10, transition: "to_zero" }],
    });
    expect(intervals[0].changes).toHaveLength(1);
    expect(intervals[1]).toMatchObject({
      state: "no_changes", comparableCount: 11, excludedCount: 2, changes: [],
    });
  });

  test("distinguishes unavailable observations from unchanged values", () => {
    const first = snapshot("a", "1940.1.1", []);
    const last = snapshot("b", "1940.2.1", []);
    first.metrics.aircraft = null;
    last.metrics.aircraft = 0;
    expect(buildCampaignTimeline([source(first, last)]).intervals[0]).toMatchObject({
      state: "unavailable", changes: [], comparableCount: 0, excludedCount: 1,
    });
  });

  test("collapses duplicate hashes across campaign sources before constructing intervals", () => {
    const first = snapshot("a", "1940.1.1", [country("GER"), country("ENG")]);
    const duplicate = {
      ...first,
      gameDate: "1940.01.01",
      fileName: "duplicate.hoi4",
      countries: first.countries.toReversed(),
    };
    const last = snapshot("b", "1940.2.1", [country("GER", { divisions: 20 })]);
    const timeline = buildCampaignTimeline([source(first, last), source(duplicate)]);

    expect(timeline.intervals).toEqual(buildCampaignTimeline([source(first, last)]).intervals);
    expect(timeline.issues).toEqual([{ code: "duplicate_snapshot", snapshotHash: "a", count: 2 }]);
    expect(buildCampaignTimeline([source(duplicate, first)])).toMatchObject({
      state: "insufficient_snapshots", intervals: [],
    });
  });

  test("suppresses conflicting duplicate observations regardless of which copy came first", () => {
    const first = snapshot("a", "1940.1.1");
    const last = snapshot("b", "1940.2.1");
    const conflicted = snapshot("a", first.gameDate, [country("GER", { divisions: 20 })]);
    const timeline = buildCampaignTimeline([source(first, last, conflicted)]);

    expect(timeline).toMatchObject({
      state: "conflicting_duplicate", intervals: [],
      issues: [{ code: "conflicting_duplicate", snapshotHash: "a" }],
    });
    expect(buildCampaignTimeline([source(conflicted, last, first)])).toEqual(timeline);
  });

  test("keeps same-day saves unordered and suppresses both neighboring intervals", () => {
    const first = snapshot("a", "1940.1.1");
    const middle = snapshot("b", "1940.2.1", [country("GER", { divisions: 20 })]);
    const sameDay = snapshot("c", "1940.02.01", [country("GER", { divisions: 30 })]);
    const next = snapshot("d", "1940.3.1", [country("GER", { divisions: 40 })]);
    const last = snapshot("e", "1940.4.1", [country("GER", { divisions: 50 })]);
    const timeline = buildCampaignTimeline([source(sameDay, last, first, next, middle)]);
    const ambiguousDay = { gameDate: "1940.2.1", snapshotHashes: ["b", "c"] };

    expect(timeline.issues).toEqual([{ code: "same_date_chronology_unknown", day: ambiguousDay }]);
    expect(timeline.intervals.map(({ state }) => state)).toEqual(["ambiguous_date", "ambiguous_date", "ready"]);
    expect(timeline.intervals[0]).toMatchObject({ after: ambiguousDay, changes: [] });
    expect(timeline.intervals[1]).toMatchObject({ before: ambiguousDay, changes: [] });
    expect(timeline.intervals[2].changes[0]).toMatchObject({ before: 40, after: 50 });
    expect(buildCampaignTimeline([source(sameDay, middle)])).toMatchObject({
      state: "insufficient_snapshots", intervals: [], issues: timeline.issues,
    });
  });

  test("requires a single known campaign identity", () => {
    const first = snapshot("a", "1940.1.1");
    const last = snapshot("b", "1940.2.1");
    expect(buildCampaignTimeline([source(first), { ...source(last), campaignId: "different" }]))
      .toMatchObject({ state: "incompatible_campaigns", intervals: [] });
    expect(buildCampaignTimeline([source(first), { ...source(last), relationship: "unknown", campaignId: null }]))
      .toMatchObject({ state: "unknown_campaign", intervals: [] });
    expect(buildCampaignTimeline([source(first), source(last)]).state).toBe("ready");
  });

  test("reports unknown versions and rejects known version conflicts across undetermined versions", () => {
    const first = snapshot("a", "1940.1.1");
    const middle = { ...snapshot("b", "1940.2.1"), gameVersion: null };
    const last = { ...snapshot("c", "1940.3.1"), gameVersion: "1.20.0" };
    const unknown = { code: "unknown_game_version", snapshotHash: "b" };

    expect(buildCampaignTimeline([source(first, middle)])).toMatchObject({
      state: "ready", issues: [unknown],
    });
    expect(buildCampaignTimeline([source(first, middle, last)])).toMatchObject({
      state: "game_version_mismatch", intervals: [],
      issues: [unknown, { code: "game_version_mismatch", gameVersions: ["1.19.2", "1.20.0"] }],
    });
  });

  test("reports invalid dates and uses only observations with known game order", () => {
    const undated = snapshot("x", "1941.2.29", [country("GER", { divisions: 300 })]);
    const first = snapshot("a", "1940.1.1");
    const last = snapshot("b", "1940.2.1", [country("GER", { divisions: 20 })]);
    const timeline = buildCampaignTimeline([source(last, undated, first)]);

    expect(timeline.issues).toEqual([{ code: "invalid_game_date", snapshotHash: "x" }]);
    expect(timeline.intervals).toEqual(buildCampaignTimeline([source(first, last)]).intervals);
    expect(buildCampaignTimeline([])).toMatchObject({ state: "insufficient_snapshots", intervals: [] });
  });

  test("produces deterministic output under source and country permutations without mutating input", () => {
    const first = snapshot("c", "1940.1.1", [country("ZZZ"), country("AAA")]);
    const last = snapshot("a", "1940.2.1", [
      country("ZZZ", { divisions: 20 }),
      country("AAA", { divisions: 20 }),
    ]);
    const input = [source(last, first), source(first)];
    const original = structuredClone(input);
    const reverseCountries = (save: CampaignTrendSnapshot) => ({
      ...save,
      countries: save.countries.toReversed(),
      analyzedAt: "2026-02-01T00:00:00.000Z",
    });
    const result = buildCampaignTimeline(input);
    const reversed = buildCampaignTimeline([
      source(reverseCountries(first)), source(reverseCountries(first), reverseCountries(last)),
    ]);

    expect(reversed).toEqual(result);
    expect(result.intervals[0].changes[0].countryTag).toBe("AAA");
    expect(input).toEqual(original);
  });
});
