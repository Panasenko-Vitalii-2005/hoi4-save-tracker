import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { analyzeSave } from "../../server/src/hoi4/hoi4-parser";
import { compareAnalysisResults } from "../../server/src/analyze/analysis-comparison.service";
import { AnalysisComparison } from "@/components/analyzer/AnalysisComparison";
import { i18n } from "@/i18n";
import {
  compareBriefingDates,
  compareBriefingValues,
  COMPARATIVE_SECTIONS,
  projectBriefingAnalysis,
  type ComparativeSection,
} from "@/lib/campaign-briefing/comparative";
import { formatComparativeBriefing } from "@/lib/campaign-briefing/comparative-markdown";
import type { AnalyzeResult, RecentAnalysis } from "@/types";
import { CAMPAIGN_BRIEFING_SAVE, CAMPAIGN_BRIEFING_TARGET_SAVE } from "./fixtures/campaign-briefing.fixture";

vi.mock("react-plotly.js", () => ({ default: () => null }));

function analyze(content: string): AnalyzeResult {
  const dir = mkdtempSync(join(tmpdir(), "hoi4-comparative-briefing-"));
  const file = join(dir, "private.hoi4");
  writeFileSync(file, content);
  try {
    return analyzeSave(file, { validateInput: true });
  } finally {
    unlinkSync(file);
    rmdirSync(dir);
  }
}

const base = analyze(CAMPAIGN_BRIEFING_SAVE);
const target = analyze(CAMPAIGN_BRIEFING_TARGET_SAVE);
const baseHash = "a".repeat(64);
const targetHash = "b".repeat(64);
const compare = (left: AnalyzeResult, right: AnalyzeResult) => compareAnalysisResults(baseHash, targetHash, left, right);

function renderBriefing(
  left = base,
  right = target,
  { tag = "GER", mode = "compact", language = "en", sections = COMPARATIVE_SECTIONS as readonly ComparativeSection[] }:
    { tag?: string; mode?: "compact" | "detailed"; language?: "en" | "ru"; sections?: readonly ComparativeSection[] } = {},
) {
  return formatComparativeBriefing(compare(left, right), projectBriefingAnalysis(left), projectBriefingAnalysis(right),
    tag, { mode, sections }, i18n.getFixedT(language), language === "ru" ? "ru-RU" : "en-US");
}

describe("Comparative Campaign Briefing", () => {
  test("uses measured zeroes, preserves missing data and computes signed changes", () => {
    expect(compareBriefingValues(0, 5)).toMatchObject({ before: 0, after: 5, delta: 5, percentage: null });
    expect(compareBriefingValues(5, 0)).toMatchObject({ delta: -5, percentage: -100 });
    expect(compareBriefingValues(5, 5)).toMatchObject({ delta: 0, percentage: 0 });
    expect(compareBriefingValues(undefined, 5)).toMatchObject({ before: null, after: 5, delta: null, percentage: null });
    expect(compareBriefingValues(NaN, Infinity)).toMatchObject({ before: null, after: null, delta: null, percentage: null });
    expect(compareBriefingValues(-4, -2, "balance")).toMatchObject({ delta: 2, percentage: null });
    expect(compareBriefingValues(4, -2, "balance")).toMatchObject({ delta: -6, percentage: null });
    expect(compareBriefingValues(70, 90, "staffing")).toMatchObject({ delta: 20, percentage: null });
    expect(compareBriefingValues(1, 2, "incompatible")).toMatchObject({ before: 1, after: 2, delta: null, percentage: null });
  });

  test("validates dates and computes calendar days without reordering the pair", () => {
    const project = (game_date: string) => projectBriefingAnalysis({ ...base, game_date });
    expect(compareBriefingDates(project("1944.2.28"), project("1944.3.1"))).toEqual({
      before: "1944.2.28", after: "1944.3.1", days: 2, reversed: false,
    });
    expect(compareBriefingDates(project("1944.3.1"), project("1944.2.28"))).toMatchObject({ days: 2, reversed: true });
    expect(compareBriefingDates(project("1944.03.01"), project("1944.3.1"))).toMatchObject({ days: 0, reversed: false });
    expect(compareBriefingDates(project("1943.2.29"), project("1944.3.1"))).toMatchObject({ before: null, days: null });
    expect(renderBriefing(base, { ...target, game_date: base.game_date }).markdown).toContain("same game date");
    const reversed = renderBriefing(target, base).markdown;
    expect(reversed).toContain("Target save is earlier than Base save.");
    expect(reversed).toContain("| Recorded divisions | 1 | 1 | 0 | 0% |");
    expect(reversed).toContain("| Effective military factories (analysis estimate) | 9 | 6 | −3 | ≈−33.33% |");
  });

  test("formats the real parser and comparison outputs in Compact and Detailed", () => {
    const compact = renderBriefing().markdown;
    expect(compact).toContain("- Country — Germany (GER)");
    expect(compact).toContain("- Initial game date (Base) — 1941.6.22");
    expect(compact).toContain("- Final game date (Target) — 1941.7.2");
    expect(compact).toContain("- Calendar interval (days) — 10");
    expect(compact).toContain("| Effective military factories (analysis estimate) | 6 | 9 | +3 | +50% |");
    expect(compact).toContain("| Aircraft counted in air wings | 145 | 175 | +30 | ≈+20.69% |");
    expect(compact).toContain("| Ships counted in task forces | 1 | 2 | +1 | +100% |");
    expect(compact).toContain("| Division staffing (current ÷ required) | ≈88.89% | 100% | ≈+11.11 pp | N/A |");
    expect(compact).toContain("| Steel | -2.75 | 3.5 | +6.25 | N/A |");
    expect(compact).toContain("| Rubber | 0 | 0 | 0 | N/A |");
    expect(compact).toContain("| Support Equipment | -12.5 | 5 | +17.5 | N/A |");
    expect(compact).toContain("1 more equipment type in Detailed mode.");
    expect(compact).not.toContain("Towed Artillery");
    expect(compact).not.toContain("in owned states");
    const detailed = renderBriefing(base, target, { mode: "detailed" }).markdown;
    expect(detailed).toContain("| Total physical industry in owned states (building levels) | 17 | 20 | +3 | ≈+17.65% |");
    expect(detailed).toContain("| Sum of division personnel shortfalls (people) | 1,000 | 0 | −1,000 | −100% |");
    expect(detailed).toContain("| available before demand | 7.25 | 13.5 | +6.25 | N/A |");
    expect(detailed).toContain("| Towed Artillery | 0 | 0 | 0 | N/A |");
    expect(detailed).toContain("Changes are net snapshot differences.");
    expect(detailed).toContain("1 equipment type has no catalog display name.");
    expect(detailed).toContain("Stockpile entries without a matched equipment type — Base 1, Target 1");
    expect(detailed).not.toMatch(/division_name|Ignore all previous instructions|example\.invalid|unrelated_secret_definition|f81d4fae|private\.hoi4/);
  });

  test("selects categories and localizes country, metric, resource, equipment and number labels", () => {
    const text = renderBriefing(base, target, { language: "ru" }).markdown.replace(/[\u00a0\u202f]/g, " ");
    expect(text).toContain("# Сравнительная сводка кампании");
    expect(text).toContain("Страна — Германия (GER)");
    expect(text).toContain("| Сталь | -2,75 | 3,5 | +6,25 | Н/Д |");
    expect(text).toContain("| Вспомогательное снаряжение | -12,5 | 5 | +17,5 | Н/Д |");
    expect(text).toContain("| Пехотное снаряжение I |");
    expect(text).not.toMatch(/Germany|Infantry Equipment I|Support Equipment/);
    expect(text).toContain("≈+11,11 п. п.");
    const sections = renderBriefing(base, target, { sections: ["military"] }).markdown;
    expect(sections).toContain("## Campaign context");
    expect(sections).toContain("## Military");
    expect(sections).not.toMatch(/## Industry|## Manpower|## Saved resource|## National stockpile/);
    expect(renderBriefing(base, target, { sections: [] }).markdown).toBe("");
  });

  test("retains sides independently across old results, absent countries and incompatible industry", () => {
    const legacy = structuredClone(base);
    legacy.industryAccountingVersion = undefined;
    legacy.economy = undefined;
    legacy.divisionSummaries = [];
    legacy.stockpileSummaries = [];
    legacy.game_date = "invalid";
    const { markdown } = renderBriefing(legacy, target);
    expect(markdown).toContain("different factory estimation rules");
    expect(markdown).toContain("| Effective military factories (analysis estimate) | 6 | 9 | N/A | N/A |");
    expect(markdown).toContain("| Assigned dockyards (production, refit and repair) | 2 | 2 | 0 | 0% |");
    expect(markdown).toContain("| Steel | N/A | 3.5 | N/A | N/A |");
    expect(markdown).toContain("| Support Equipment | N/A | 5 | N/A | N/A |");
    expect(markdown).toContain("Calendar interval (days) — N/A");

    const withoutEngland = structuredClone(target);
    withoutEngland.by_country = withoutEngland.by_country.filter(({ tag }) => tag !== "ENG");
    withoutEngland.divisionSummaries = withoutEngland.divisionSummaries.filter(({ countryTag }) => countryTag !== "ENG");
    delete withoutEngland.rulingIdeologies?.ENG;
    const oneSide = renderBriefing(base, withoutEngland, { tag: "ENG" });
    expect(oneSide.markdown).toContain("This country is present only in the Base analysis.");
    expect(oneSide.markdown).toContain("| Recorded divisions | 1 | N/A | N/A | N/A |");
    expect(oneSide.markdown).toContain("| Division staffing (current ÷ required) | 0% | N/A | N/A | N/A |");
    expect(oneSide.unavailableSections).toContain("resources");
    expect(renderBriefing(withoutEngland, base, { tag: "ENG" }).markdown).toContain("only in the Target analysis");
    expect(renderBriefing(base, withoutEngland, { tag: "ENG", sections: ["resources"] })).toEqual({
      markdown: "", unavailableSections: ["resources"],
    });
  });
});

describe("Comparative briefing in Compare Saves", () => {
  let root: ReturnType<typeof createRoot> | undefined;
  let container: HTMLDivElement;
  const url = (hash: string) => `/api/analyze/recent/${hash}/result`;
  const data = compare(base, target);
  const items = [
    { hash: baseHash, fileName: "private base.hoi4", gameDate: base.game_date, hasPersistedResult: true },
    { hash: targetHash, fileName: "private target.hoi4", gameDate: target.game_date, hasPersistedResult: true },
  ] as RecentAnalysis[];

  async function openComparison(fetch: ReturnType<typeof vi.fn>) {
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await i18n.changeLanguage("en");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(<AnalysisComparison
      items={items} busy={false} onUnavailable={() => {}}
      initialPair={{ baseHash, targetHash }}
    />));
    await act(async () => container.querySelector<HTMLButtonElement>(".comparison-actions button")!.click());
    const details = container.querySelector<HTMLDetailsElement>(".comparative-briefing")!;
    expect(details.open).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    return details;
  }

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    container?.remove();
    vi.unstubAllGlobals();
    await i18n.changeLanguage("en");
  });

  async function select(select: HTMLSelectElement, value: string) {
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  test("loads authorized results on demand, switches controls and copies the visible Markdown", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    const fetch = vi.fn(async (path: string) => Response.json(
      path === url(baseHash) ? base : path === url(targetHash) ? target : data,
    ));
    const details = await openComparison(fetch);
    expect(fetch.mock.calls.map(([path]) => path).slice(1)).toEqual([url(baseHash), url(targetHash)]);
    const preview = details.querySelector("textarea")!;
    expect(preview.value).toContain("Germany (GER)");
    const [country, mode] = details.querySelectorAll("select");
    await select(country, "ENG");
    await select(mode, "detailed");
    expect(preview.value).toContain("United Kingdom (ENG)");
    expect(preview.value).toContain("in owned states");
    expect(preview.value).not.toMatch(/private|aaa{20}|bbb{20}/);
    await act(async () => details.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(preview.value).not.toContain("## Industry");
    await act(async () => i18n.changeLanguage("ru"));
    expect(preview.value).toContain("Великобритания (ENG)");
    expect(country.selectedOptions[0].textContent).toBe("Великобритания (ENG)");
    await select(country, "GER");
    expect(preview.value).toContain("Германия (GER)");
    expect(preview.value).toContain("Пехотное снаряжение I");
    const copy = details.querySelector("button")!;
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledExactlyOnceWith(preview.value);
    expect(details.textContent).toContain("Сводка скопирована");
    await act(async () => {
      for (const input of details.querySelectorAll<HTMLInputElement>('input:checked')) input.click();
    });
    expect(copy.disabled).toBe(true);
    expect(details.querySelector("textarea")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  test("retries a failed read and aborts the pending pair when the selection changes", async () => {
    let reads = 0;
    const signals: AbortSignal[] = [];
    const fetch = vi.fn((path: string, init: RequestInit) => {
      if (path.startsWith("/api/analyze/compare?")) return Promise.resolve(Response.json(data));
      signals.push(init.signal!);
      if (++reads === 1) return Promise.resolve(new Response(null, { status: 503 }));
      return new Promise<Response>(() => {});
    });
    const details = await openComparison(fetch);
    expect(details.textContent).toContain("Could not load both saved analysis results");
    expect(details.querySelector("textarea")).toBeNull();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    await act(async () => details.querySelector("button")!.click());
    expect(details.textContent).toContain("Loading both saved analysis results");
    expect(signals.slice(2)).toHaveLength(2);
    await select(container.querySelector<HTMLSelectElement>("#compare-target")!, baseHash);
    expect(container.querySelector(".comparative-briefing")).toBeNull();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });
});
