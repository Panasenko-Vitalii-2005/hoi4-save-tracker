import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildChangeHighlights, HIGHLIGHT_LIMIT, HIGHLIGHT_METRICS } from "../src/lib/change-highlights";
import { ChangeHighlights } from "../src/components/analyzer/ChangeHighlights";
import { AnalysisComparisonResults } from "../src/components/analyzer/AnalysisComparisonResults";
import { i18n } from "../src/i18n";
import type { AnalysisComparisonDto, NumericDiff } from "../src/types/analysis-comparison";
import { comparison, country, diff, variedComparison } from "./change-highlights-fixture";

const one = (value: NumericDiff) => comparison([country("GER", { divisions: value })]);

describe("pure change highlight selection", () => {
  test.each([[10, 15, 5, 50, "increase"], [20, 5, -15, -75, "decrease"]] as const)(
    "retains exact source values and Target − Base: %s → %s", (before, after, delta, percentage, direction) => {
      const result = buildChangeHighlights(one(diff(before, after)));
      expect(result.highlights[0]).toMatchObject({
        metric: "divisions", countryTag: "GER", before, after, delta, percentage, direction,
        labelKey: "changeHighlights.metrics.divisions",
      });
    });
  test("zero changes are omitted and do not invent activity from hasChanges", () => {
    expect(buildChangeHighlights(comparison())).toMatchObject({ state: "no_changes", highlights: [] });
  });
  test("ranks different units by explicit scales, not raw delta", () => {
    const data = comparison([country("GER", { manpowerInField: diff(100_000, 110_000), effectiveMilitaryFactories: diff(20, 30) })]);
    const result = buildChangeHighlights(data);
    expect(result.highlights.map(h => h.metric)).toEqual(["effectiveMilitaryFactories", "manpowerInField"]);
    expect(result.highlights[0].ranking).toEqual({scale: 5, absolute: 2, relative: 0.5, score: 2.5});
    expect(result.highlights[1].ranking).toEqual({scale: 10_000, absolute: 1, relative: 0.1, score: 1.1});
  });
  test("floors tiny baselines and caps percentage outliers", () => {
    const result = buildChangeHighlights(comparison([
      country("TINY", { divisions: diff(0.001, 1.001) }),
      country("LARGE", { divisions: diff(100, 110) }),
    ]));
    expect(result.candidates[0].countryTag).toBe("LARGE");
    expect(result.candidates[1].percentage).toBeCloseTo(100_000);
    expect(result.candidates[1].ranking.score).toBeCloseTo(0.4);
    const capped = buildChangeHighlights(one(diff(1, 1_001))).highlights[0];
    expect(capped.ranking).toEqual({scale: 5, absolute: 10, relative: 1, score: 11});
  });
  test("equal absolute changes consider the guarded relative change", () => {
    const result = buildChangeHighlights(comparison([
      country("BIG", { ships: diff(100, 105) }), country("SMALL", { ships: diff(5, 10) }),
    ]));
    expect(result.candidates.map(h => h.countryTag)).toEqual(["SMALL", "BIG"]);
  });
  test("ties use metric order and exact tag independent of input order", () => {
    const data = comparison([country("ZZZ", {divisions: diff(10, 15), ships: diff(10, 15)}), country("AAA", {divisions: diff(10, 15)})]);
    const expected = buildChangeHighlights(data);
    data.countries.reverse();
    expect(buildChangeHighlights(data)).toEqual(expected);
    expect(expected.highlights.map(h => [h.metric, h.countryTag])).toEqual([["divisions", "AAA"], ["ships", "ZZZ"]]);
  });
  test("raw magnitude breaks capped ties only inside one metric", () => {
    const result = buildChangeHighlights(comparison([country("AAA", {divisions: diff(1, 101)}), country("ZZZ", {divisions: diff(1, 201)})]));
    expect(result.highlights[0].countryTag).toBe("ZZZ");
  });
  test("limits cards and avoids world/country and repeated metric duplication", () => {
    const data = variedComparison();
    data.summary.manpowerInField = diff(100_000, 10_000_000);
    const result = buildChangeHighlights(data);
    expect(result.candidates).toHaveLength(9);
    expect(result.highlights).toHaveLength(HIGHLIGHT_LIMIT);
    expect(new Set(result.highlights.map(h => h.metric)).size).toBe(HIGHLIGHT_LIMIT);
    expect(result.candidates.filter(h => h.countryTag === null).map(h => h.metric)).toEqual(["aircraft"]);
    expect(new Set(result.candidates.map(h => h.id)).size).toBe(result.candidates.length);
  });
  test.each([[0, 10, null, "from_zero"], [10, 0, -100, "to_zero"]] as const)(
    "represents zero transition %s → %s explicitly", (before, after, percentage, transition) => {
      expect(buildChangeHighlights(one(diff(before, after))).highlights[0]).toMatchObject({before, after, delta: after-before, percentage, transition});
    });
  test.each([
    diff(null, 10), diff(10, null), diff(null, null), diff(NaN, 10),
    diff(10, Infinity), diff(-Infinity, 10), diff(-1, 10),
    {before: 1, after: 10, delta: null}, {before: 1, after: 10, delta: Infinity},
    {before: 1, after: 10, delta: -9}, {before: 1, after: 1, delta: 10},
  ])("excludes missing/nonfinite/inconsistent/negative count inputs: %j", value => {
    const result = buildChangeHighlights(one(value));
    expect(result.highlights).toEqual([]);
    expect(result.excludedCount).toBe(1);
  });
  test("unavailable differs from unchanged, including structurally missing metrics", () => {
    const data = comparison([]);
    data.summary.aircraft = undefined as unknown as NumericDiff;
    expect(buildChangeHighlights(data)).toMatchObject({state:"unavailable", comparableCount:0, highlights:[]});
  });
  test("overflowing percentage stays unavailable; finite source delta remains", () => {
    const result = buildChangeHighlights(one(diff(Number.MIN_VALUE, 10)));
    expect(result.highlights[0]).toMatchObject({delta:10, percentage:null});
    expect(Number.isFinite(result.highlights[0].ranking.score)).toBe(true);
  });
  test.each(["added", "removed"] as const)("never fabricates a baseline for %s countries", status => {
    const result = buildChangeHighlights(comparison([country("NEW", {status, divisions: diff(0, 100)})]));
    expect(result.highlights).toEqual([]);
    expect(result.excludedCount).toBe(6);
  });
  test("same analysis is authoritative even with contradictory changes", () => {
    const data = variedComparison(); data.context.sameAnalysis = true;
    expect(buildChangeHighlights(data)).toMatchObject({state:"same_analysis", candidates:[], highlights:[]});
    data.context.sameAnalysis = false; data.targetHash = data.baseHash;
    expect(buildChangeHighlights(data).state).toBe("same_analysis");
  });
  test("different identities on the same date retain actual changes", () => {
    const data = one(diff(10, 15)); data.targetGameDate = data.baseGameDate; data.context.chronology = "same_date";
    expect(buildChangeHighlights(data).highlights[0].delta).toBe(5);
  });
  test("reverse chronology preserves signed source values", () => {
    const data = one(diff(15, 10)); data.context.chronology = "target_before_base";
    expect(buildChangeHighlights(data).highlights[0]).toMatchObject({before:15, after:10, delta:-5, direction:"decrease"});
  });
  test.each(["different", "unknown"] as const)("%s campaign/version evidence does not alter raw deltas", compatibility => {
    const data = one(diff(15, 10)); data.context.campaignCompatibility = compatibility; data.context.gameVersionCompatibility = compatibility;
    expect(buildChangeHighlights(data).highlights[0].delta).toBe(-5);
  });
  test("does not mutate the DTO or depend on locale", async () => {
    const data = variedComparison(); const copy = structuredClone(data);
    const english = buildChangeHighlights(data);
    await i18n.changeLanguage("ru");
    expect(buildChangeHighlights(data)).toEqual(english);
    expect(data).toEqual(copy);
    await i18n.changeLanguage("en");
  });
});

describe("rendered change highlights", () => {
  let root: Root; let container: HTMLDivElement;
  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await i18n.changeLanguage("en");
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); await i18n.changeLanguage("en"); vi.unstubAllGlobals(); });
  const render = async (data: AnalysisComparisonDto, full = false) => act(async () => root.render(full
    ? <AnalysisComparisonResults data={data} baseName="Raw_База.hoi4" targetName="Raw_Target.hoi4" onViewReport={() => {}} />
    : <ChangeHighlights data={data} />));
  const card = (metric: string) => container.querySelector<HTMLLIElement>(`.change-highlights-list > [data-metric="${metric}"]`)!;

  test("shows signed values, basis, relative changes and neutral directions", async () => {
    await render(comparison([country("GER", {manpowerInField: diff(100_000, 50_000), effectiveMilitaryFactories: diff(20, 30)})]));
    expect(card("manpowerInField").textContent).toContain("−50,000 (-50%)");
    expect(card("manpowerInField").textContent).toContain("Base: 100,000 → Target: 50,000");
    expect(card("manpowerInField").textContent).toContain("Target lower");
    expect(card("effectiveMilitaryFactories").textContent).toContain("+10 (+50%)");
    expect(container.textContent).not.toMatch(/soldiers died|ships sunk|bombed|encirclement/);
    expect(container.querySelectorAll(".increase, .decrease")).toHaveLength(2);
  });
  test("language switch updates labels, numbers and accessible section while preserving raw identities", async () => {
    await render(comparison([country("RAW_D04", {manpowerInField: diff(100_000, 50_000)})]), true);
    expect(container.querySelector('[aria-label="Change Highlights"]')).not.toBeNull();
    expect(card("manpowerInField").textContent).toContain("Deployed land manpower");
    await act(async () => { await i18n.changeLanguage("ru"); });
    expect(container.querySelector('[aria-label="Главные изменения"]')).not.toBeNull();
    expect(card("manpowerInField").textContent).toContain("Личный состав сухопутных сил");
    expect(card("manpowerInField").textContent).toContain("В цели меньше");
    expect(card("manpowerInField").textContent).toContain("RAW_D04");
    expect(card("manpowerInField").textContent).toContain("База: 100 000 → Цель: 50 000");
    expect(container.textContent).toContain("Raw_База.hoi4");
    expect(container.textContent).toContain("Raw_Target.hoi4");
    expect(container.querySelector("summary")!.textContent).toBe("Как отбираются изменения");
    await act(async () => { await i18n.changeLanguage("en"); });
    expect(card("manpowerInField").textContent).toContain("Deployed land manpower");
  });
  test.each(["en", "ru"])("renders all metric labels, directions and zero transitions in %s", async language => {
    await act(async () => { await i18n.changeLanguage(language); });
    for (const {id} of HIGHLIGHT_METRICS) {
      const data = comparison([country("GER", id === "aircraft" ? {} : {[id]:diff(0,10)})]);
      if(id === "aircraft") data.summary.aircraft = diff(0,10);
      await render(data);
      expect(card(id).querySelector("h4")!.textContent).toBe(i18n.t(`changeHighlights.metrics.${id}`));
      expect(card(id).textContent).toContain(i18n.t("changeHighlights.from_zero"));
      expect(card(id).textContent).not.toContain("%");
    }
    await render(one(diff(10,0)));
    expect(card("divisions").textContent).toContain(i18n.t("changeHighlights.to_zero"));
    expect(card("divisions").textContent).toContain("-100");
  });
  test.each(["en", "ru"])("renders honest unchanged, unavailable, same-analysis and partial states in %s", async language => {
    await act(async () => { await i18n.changeLanguage(language); });
    await render(comparison());
    expect(container.querySelector('[role="status"]')!.textContent).toBe(i18n.t("changeHighlights.states.no_changes"));
    const empty = comparison([]); empty.summary.aircraft = diff(null,null); await render(empty);
    expect(container.querySelector('[role="status"]')!.textContent).toBe(i18n.t("changeHighlights.states.unavailable"));
    expect(container.textContent).toContain(i18n.t("changeHighlights.excluded"));
    empty.context.sameAnalysis = true; await render({...empty});
    expect(container.querySelector('[role="status"]')!.textContent).toBe(i18n.t("changeHighlights.states.same_analysis"));
  });
  test("keeps comparison warnings and detailed tables beside highlights", async () => {
    const data = one(diff(15,10));
    data.context.chronology = "target_before_base"; data.context.campaignCompatibility = "different"; data.context.gameVersionCompatibility = "different";
    await render(data,true);
    expect(container.textContent).toContain(i18n.t("compare.targetEarlier"));
    expect(container.textContent).toContain(i18n.t("compare.differentCampaign"));
    expect(container.textContent).toContain(i18n.t("compare.differentVersion"));
    expect(container.querySelector('[role="note"]')!.textContent).toBe(i18n.t("changeHighlights.limitations"));
    expect(container.querySelector(".comparison-country-table tbody tr")!.textContent).toContain("GER");
    expect(card("divisions").textContent).toContain("−5");
    expect(container.querySelectorAll(".comparison-metric-card")).toHaveLength(6);
    data.context.campaignCompatibility = "unknown"; await render({...data},true);
    expect(container.textContent).toContain(i18n.t("compare.campaignUnknown"));
  });
  test("renders changed same-date values without a chronology story", async () => {
    const data=one(diff(10,15)); data.context.chronology="same_date"; data.targetGameDate=data.baseGameDate;
    await render(data,true);
    expect(container.textContent).toContain(i18n.t("compare.sameDate"));
    expect(card("divisions").textContent).toContain("+5");
    expect(container.textContent).not.toContain(i18n.t("compare.targetEarlier"));
  });
  test("recomputes for a new completed DTO and removes old cards", async () => {
    await render(one(diff(10,15)));
    expect(card("divisions")).not.toBeNull();
    const next = comparison([country("ENG", {ships:diff(20,10)})]); next.targetHash="c".repeat(64);
    await render(next);
    expect(card("divisions")).toBeNull();
    expect(card("ships").dataset.country).toBe("ENG");
    expect(card("ships").textContent).toContain("−10 (-50%)");
  });
});
