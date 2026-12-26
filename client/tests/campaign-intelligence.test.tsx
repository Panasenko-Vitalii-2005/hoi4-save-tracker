import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CampaignTrends } from "../src/components/chart/CampaignTrends";
import { CampaignIntelligence } from "../src/components/chart/CampaignIntelligence";
import App from "../src/App";
import { seedCsrfCookie } from "./auth-fixture";
import {
  defaultIntelligenceWindow,
  intelligenceDay,
  isCampaignIntelligenceDto,
} from "../src/lib/campaign-intelligence";
import { rawEconomyValue } from "../src/lib/economy-display";
import { formatEquipmentDefinition } from "../src/lib/utils";
import { i18n } from "../src/i18n";
import { enIntelligence, ruIntelligence } from "../src/i18n/intelligence";
import {
  INSIGHT_FAMILIES,
  type CampaignIntelligenceDto,
} from "../src/types/campaign-intelligence";
import type { CampaignIntelligenceDto as BackendContract } from "../../server/src/analyze/intelligence/intelligence.types";
import {
  campaignFixture,
  intelligenceFixture,
  trendsFixture,
  hash,
  acceptanceFixture,
} from "./fixtures/campaign-intelligence.fixture";
import {
  groupCoverage,
  generalLimits,
} from "../src/lib/intelligence-presentation";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
const exactContract: Equal<CampaignIntelligenceDto, BackendContract> = true;
vi.mock("react-plotly.js", () => ({
  default: () => <div data-testid="plot" />,
}));

describe("Campaign Intelligence frontend", () => {
  let container: HTMLDivElement, root: Root;
  let data: CampaignIntelligenceDto,
    campaign: ReturnType<typeof campaignFixture>;
  let status: number, failed: boolean;
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    localStorage.clear();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    data = intelligenceFixture();
    campaign = campaignFixture();
    status = 200;
    failed = false;
    fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/intelligence?")) {
        if (failed) throw new Error("private path should not leak");
        const query = new URL(String(input), "http://localhost").searchParams;
        return Response.json(
          {
            ...data,
            window: {
              ...data.window,
              campaignKey: query.get("campaignKey"),
              countryTag: query.get("countryTag"),
              baseHash: query.get("baseHash"),
              targetHash: query.get("targetHash"),
            },
          },
          { status },
        );
      }
      return Response.json(trendsFixture());
    });
    vi.stubGlobal("fetch", fetchMock);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });
  const render = async (countryTag = "GER") =>
    act(async () =>
      root.render(
        <CampaignIntelligence campaign={campaign} countryTag={countryTag} />,
      ),
    );
  const text = () => container.textContent ?? "";
  const requests = () =>
    fetchMock.mock.calls.filter((call) =>
      String(call[0]).includes("/intelligence?"),
    );
  const change = async (select: HTMLSelectElement, value: string) =>
    act(async () => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  const click = async (button: HTMLElement) => act(async () => button.click());

  const button = (label: string, within: ParentNode = container) =>
    [...within.querySelectorAll("button")].find((node) => node.textContent?.trim() === label)!;

  const viewTab = (view: "insights" | "timeline") => button(i18n.t(`intelligence.views.${view}`));
  const viewPanel = (view: "insights" | "timeline") =>
    document.getElementById(viewTab(view).getAttribute("aria-controls")!)!;
  const openTimeline = () => click(viewTab("timeline"));

  const savedSnapshots = (snapshots = campaign.snapshots) => Response.json({
    items: snapshots.map((snapshot) => ({
      ...snapshot, hasPersistedResult: true, pinned: false, fileSizeBytes: 1024,
    })),
  });

  const analysisResult = (gameDate: string) => ({
    game_date: gameDate, file_size_mb: 1, parse_seconds: 0.1, active_countries: 0,
    totals: {
      divisions: 0, manpowerInField: 0, ships: 0, aircraft: 0,
      effectiveMilitaryFactories: 0, effectiveCivilianFactories: 0, effectiveDockyards: 0,
    },
    by_country: [], equipment_by_country: {}, world_equipment: {},
    stockpileSummaries: [], militaryProductionSummaries: [], divisionSummaries: [],
    divisionTemplateCatalog: [], divisionEquipmentCatalog: [], armyHierarchySummaries: [],
    navalLosses: [], navalLossSummaries: [], navalKills: [], navalKillSummaries: [],
    navalKillerShipSummaries: [],
  });

  const renderDashboard = async (respond?: (path: string) => Response | Promise<Response> | undefined) => {
    const intelligence = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const overridden = respond?.(path);
      if (overridden) return overridden;
      if (path.includes("/intelligence?")) return intelligence(input, init);
      if (path === "/api/auth/me") return Response.json({
        user: { id: "test-user", email: "test@example.com", createdAt: "2026-01-01T00:00:00Z" },
      });
      if (path === "/api/analyze/trends") return Response.json({
        snapshotCount: campaign.snapshots.length, campaigns: [campaign],
      });
      if (path === "/api/analyze/recent") return savedSnapshots();
      if (path.startsWith("/api/records?")) return Response.json({ records: [] });
      if (path === "/api/saves") return Response.json({ dir: "/saves", exists: true, files: [] });
      if (path === "/api/analyze/storage") return new Response(null, { status: 503 });
      if (path === "/api/product-events/client") return new Response(null, { status: 202 });
      throw new Error(`Unexpected request: ${path}`);
    });
    await act(async () => root.render(<App />));
  };

  const openSource = async (fileName: string) => {
    const card = container.querySelector(".intelligence-card")!;
    await click(button(enIntelligence.showEvidence, card));
    await click(button(enIntelligence.showTechnical, card));
    const source = [...card.querySelectorAll<HTMLButtonElement>(".intelligence-sources button")]
      .find((node) => node.getAttribute("aria-label")?.includes(fileName))!;
    source.focus();
    await click(source);
  };

  test("opens the exact source and focuses its result or unavailable alert", async () => {
    data.evidence[0].sources[0].snapshotHash = hash("b");
    const openedPath = `/api/analyze/recent/${hash("b")}/result`;
    const deletedPath = `/api/analyze/recent/${hash("c")}/result`;
    await renderDashboard((path) => {
      if (path === deletedPath) return new Response(null, { status: 410 });
      if (path !== openedPath) return;
      return Response.json(analysisResult("1941.6.15"));
    });
    await openSource("1.hoi4");
    expect(fetchMock.mock.calls.filter(([path]) => path === openedPath)).toHaveLength(1);
    expect(button("Save Analyzer").getAttribute("aria-current")).toBe("page");
    expect(text()).toContain("Opened analysis: 1.hoi4 — 1941.6.15");
    expect(document.activeElement).toBe(container.querySelector(".analyzer-view-context h2"));

    await click(button("Campaign Trends"));
    await openSource("2.hoi4");
    expect(fetchMock.mock.calls.filter(([path]) => path === deletedPath)).toHaveLength(1);
    expect(document.activeElement?.getAttribute("role")).toBe("alert");
    expect(document.activeElement?.textContent)
      .toContain("The saved analysis result is no longer available");
    expect(text()).toContain("Opened analysis: 1.hoi4 — 1941.6.15");
  });

  test.each(["history", "result body"])("a delayed %s cannot replace a newer completed analysis", async (stage) => {
    seedCsrfCookie();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const savedPath = `/api/analyze/recent/${hash("a")}/result`;
    const readResult = vi.fn(async () => {
      await gate;
      return analysisResult("1941.1.1");
    });
    await renderDashboard((path) => {
      if (path === "/api/analyze/recent" && stage === "history") {
        return gate.then(() => savedSnapshots());
      }
      if (path === savedPath) {
        const response = Response.json(analysisResult("1941.1.1"));
        if (stage === "result body") response.json = readResult;
        return response;
      }
      if (path === "/api/saves") return Response.json({
        dir: "/saves", exists: true,
        files: [{ name: "new.hoi4", path: "/saves/new.hoi4", size_mb: 1, modified: "2026-01-01T00:00:00Z" }],
      });
      if (path === "/api/analyze") return Response.json(analysisResult("1943.1.1"), {
        status: 201,
        headers: { "X-Analysis-Persistence": "saved", "X-Analysis-Hash": hash("d") },
      });
    });
    await openSource("0.hoi4");
    if (stage === "result body") expect(readResult).toHaveBeenCalledOnce();

    await click(container.querySelector<HTMLElement>('[aria-label="Analyze new.hoi4"]')!);
    expect(text()).toContain("new.hoi4 — 0.1s · 1 MB · 1943.1.1");
    await act(async () => release());

    expect(text()).toContain("new.hoi4 — 0.1s · 1 MB · 1943.1.1");
    expect(text()).not.toContain("Opened analysis: 0.hoi4");
    const resultRequests = fetchMock.mock.calls.filter(([path]) => path === savedPath);
    expect(resultRequests).toHaveLength(stage === "history" ? 0 : 1);
    if (stage === "result body") expect(resultRequests[0][1].signal.aborted).toBe(true);
  });

  test("shows a missing evidence source without an open action", async () => {
    data.evidence[0].sources[0].snapshotHash = hash("f");
    await renderDashboard();
    const card = container.querySelector(".intelligence-card")!;
    await click(button(enIntelligence.showEvidence, card));
    await click(button(enIntelligence.showTechnical, card));
    const source = card.querySelector(".intelligence-sources > li")!;
    expect(source.textContent).toContain(enIntelligence.sourceUnavailable);
    expect(source.querySelector("button")).toBeNull();
    expect(source.querySelector("code")?.textContent).toBe("ffffffff");
  });

  test("validates the pair, preserves its direction through navigation and retries an unavailable comparison", async () => {
    let respondHistory!: (response: Response) => void;
    const history = new Promise<Response>((resolve) => { respondHistory = resolve; });
    let attempts = 0;
    await renderDashboard((path) => {
      if (path === "/api/analyze/recent") return history;
      if (!path.startsWith("/api/analyze/compare?")) return;
      if (++attempts === 1) return new Response(null, { status: 503 });
      const unchanged = { before: 1, after: 1, delta: 0 };
      return Response.json({
        baseHash: hash("c"), targetHash: hash("b"),
        baseGameDate: "1942.1.1", targetGameDate: "1941.6.15", hasChanges: false,
        context: {
          chronology: "target_before_base", sameAnalysis: false,
          campaignCompatibility: "same", gameVersionCompatibility: "same",
        },
        summary: {
          activeCountries: unchanged, divisions: unchanged, manpowerInField: unchanged,
          aircraft: unchanged, ships: unchanged, navalLossCount: unchanged,
        },
        countries: [], equipmentProduction: [],
      });
    });
    const [from, to] = container.querySelectorAll<HTMLSelectElement>(".intelligence-window select");
    const openComparison = button(enIntelligence.openComparison);
    await change(from, hash("c"));
    expect(openComparison.disabled).toBe(true);
    expect(text()).toContain(enIntelligence.chooseDistinctSnapshots);
    await change(to, "");
    expect(openComparison.disabled).toBe(true);
    await change(to, hash("b"));
    expect(openComparison.disabled).toBe(false);
    await click(openComparison);
    expect(button("Save Analyzer").getAttribute("aria-current")).toBe("page");
    expect(container.querySelector(".analysis-comparison-controls")?.getAttribute("aria-busy")).toBe("true");
    await act(async () => respondHistory(savedSnapshots()));
    expect(container.querySelector<HTMLSelectElement>("#compare-base")?.value).toBe(hash("c"));
    expect(container.querySelector<HTMLSelectElement>("#compare-target")?.value).toBe(hash("b"));
    const compareCalls = () => fetchMock.mock.calls.filter(([path]) => String(path).startsWith("/api/analyze/compare?"));
    expect(compareCalls()).toHaveLength(0);
    const comparison = container.querySelector(".analysis-comparison-controls")!;
    await click(button("Compare", comparison));
    expect(comparison.querySelector("[role=alert]")?.textContent).toContain("Could not compare saved analyses");
    await click(button(i18n.t("common.retry"), comparison));
    expect(compareCalls().map(([path]) => path)).toEqual(Array(2).fill(
      `/api/analyze/compare?base=${hash("c")}&target=${hash("b")}`,
    ));
    expect(container.querySelector(".analysis-comparison-results")?.textContent).toContain("2.hoi4");
  });

  test("Timeline opens Compare with exactly the selected interval boundary hashes", async () => {
    campaign.snapshots = campaign.snapshots.toReversed();
    await renderDashboard();
    await openTimeline();
    const intervals = viewPanel("timeline").querySelectorAll(".intelligence-timeline-interval");
    const compareAction = button(enIntelligence.openComparison, intervals[1]);
    expect(document.getElementById(compareAction.getAttribute("aria-describedby")!)?.textContent)
      .toBe("15 June 1941 to 1 January 1942");

    await click(compareAction);

    expect(button("Save Analyzer").getAttribute("aria-current")).toBe("page");
    expect(container.querySelector<HTMLSelectElement>("#compare-base")?.value).toBe(hash("b"));
    expect(container.querySelector<HTMLSelectElement>("#compare-target")?.value).toBe(hash("c"));
    expect(fetchMock.mock.calls.some(([path]) => String(path).startsWith("/api/analyze/compare?"))).toBe(false);
  });

  test.each([
    ["en", ["1 January 1941", "15 June 1941", "1 January 1942"], "World total", "Industry"],
    ["ru", ["1 января 1941", "15 июня 1941", "1 января 1942"], "Мировой итог", "Промышленность"],
  ] as const)("renders chronological country and world changes in %s", async (language, dates, world, industry) => {
    await i18n.changeLanguage(language);
    const [first, middle, last] = campaign.snapshots;
    middle.metrics.aircraft = 101;
    middle.countries = middle.countries.map((country) => country.tag === "GER"
      ? { ...country, metrics: { ...country.metrics, militaryFactories: 25 } }
      : country);
    campaign.snapshots = [last, first, middle];
    await render("USA");
    await openTimeline();

    const panel = viewPanel("timeline");
    const days = [...panel.querySelectorAll(".intelligence-timeline-day")];
    expect(days.map((day) => day.querySelector("h3")?.textContent)).toEqual(dates);
    expect(days.map((day) => day.querySelector("ul li")?.textContent)).toEqual([
      "0.hoi4 aaaaaaaa", "1.hoi4 bbbbbbbb", "2.hoi4 cccccccc",
    ]);
    const intervals = panel.querySelectorAll(".intelligence-timeline-interval");
    expect(intervals).toHaveLength(2);
    const [countryChange, worldChange] = intervals[0].querySelectorAll(".intelligence-timeline-change");
    expect(countryChange.textContent).toContain("Germany (GER)");
    expect(countryChange.textContent).toContain(industry);
    expect([...countryChange.querySelectorAll("dd")].map((value) => value.textContent))
      .toEqual(["10", "25", "+15"]);
    expect(worldChange.textContent).toContain(world);
    expect([...worldChange.querySelectorAll("dd")].map((value) => value.textContent))
      .toEqual(["1", "101", "+100"]);
    expect(intervals[1].textContent).toContain("−15");
    expect(panel.textContent).toContain(i18n.t("intelligence.timeline.before"));
    expect(panel.textContent).not.toMatch(/intelligence\.timeline\.|changeHighlights\./);
  });

  test("identifies same-date snapshots and disables chronological changes and Compare on both ambiguous intervals", async () => {
    const middle = campaign.snapshots[1];
    campaign.snapshots.push({ ...middle, hash: hash("d"), fileName: "same-day.hoi4", gameDate: "1941.06.15" });
    await renderDashboard();
    await openTimeline();

    const panel = viewPanel("timeline");
    const sharedDay = panel.querySelectorAll(".intelligence-timeline-day")[1];
    expect(sharedDay.textContent).toContain("same-day.hoi4");
    expect(sharedDay.textContent).toContain("1.hoi4");
    expect(sharedDay.textContent).toContain(enIntelligence.timeline.sameDay);
    const intervals = [...panel.querySelectorAll(".intelligence-timeline-interval")];
    expect(intervals).toHaveLength(2);
    for (const interval of intervals) {
      expect(interval.textContent).toContain(enIntelligence.timeline.intervals.ambiguous_date);
      expect(interval.querySelector("button, .intelligence-timeline-change")).toBeNull();
    }
  });

  test("distinguishes unavailable observations, partial coverage and unchanged metrics", async () => {
    const [first, middle, last] = campaign.snapshots;
    first.metrics.aircraft = null;
    middle.metrics.aircraft = 0;
    last.metrics.aircraft = 0;
    first.countries = [];
    await render();
    await openTimeline();

    const panel = viewPanel("timeline");
    const [unavailable, unchanged] = panel.querySelectorAll(".intelligence-timeline-interval");
    expect(unavailable.textContent).toContain(enIntelligence.timeline.intervals.unavailable);
    expect(unchanged.textContent).toContain(enIntelligence.timeline.intervals.no_changes);
    expect(panel.querySelector(".intelligence-timeline-change")).toBeNull();

    await click(viewTab("insights"));
    campaign = { ...campaign, snapshots: [first, middle, { ...last, metrics: { ...last.metrics, aircraft: null } }] };
    await render();
    await openTimeline();
    const partial = viewPanel("timeline").querySelectorAll(".intelligence-timeline-interval")[1];
    expect(partial.textContent).toContain(enIntelligence.timeline.intervals.no_changes);
    expect(partial.textContent).toContain(enIntelligence.timeline.partial);
    expect(partial.querySelector("dd")).toBeNull();
  });

  test.each([
    ["empty", enIntelligence.timeline.empty, 0],
    ["single", enIntelligence.timeline.states.insufficient_snapshots, 1],
    ["unknown", enIntelligence.timeline.states.unknown_campaign, 0],
    ["version conflict", enIntelligence.timeline.states.game_version_mismatch, 3],
  ] as const)("explains the %s timeline state", async (scenario, message, dayCount) => {
    switch (scenario) {
      case "empty": campaign.snapshots = []; break;
      case "single": campaign.snapshots = campaign.snapshots.slice(0, 1); break;
      case "unknown":
        campaign.relationship = "unknown";
        campaign.campaignId = null;
        break;
      case "version conflict": campaign.snapshots[1].gameVersion = "1.20.0"; break;
    }
    await render();
    await openTimeline();
    const panel = viewPanel("timeline");
    expect(panel.querySelector('[role="status"]')?.textContent).toBe(message);
    expect(panel.querySelectorAll(".intelligence-timeline-day")).toHaveLength(dayCount);
    expect(panel.querySelector(".intelligence-timeline-interval")).toBeNull();
  });

  test("provides keyboard tab navigation and preserves the selected Insights window", async () => {
    await render();
    const insights = viewTab("insights");
    const timeline = viewTab("timeline");
    const from = container.querySelector<HTMLSelectElement>(".intelligence-window select")!;
    await change(from, hash("b"));
    const requestCount = requests().length;
    const press = (tab: HTMLButtonElement, key: string) => act(async () => {
      tab.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });

    await act(async () => insights.focus());
    expect(insights.closest('[role="tablist"]')?.getAttribute("aria-label")).toBe(enIntelligence.viewsLabel);
    expect(insights.tabIndex).toBe(0);
    expect(timeline.tabIndex).toBe(-1);
    await press(insights, "ArrowRight");
    expect(document.activeElement).toBe(timeline);
    expect(timeline.getAttribute("aria-selected")).toBe("true");
    expect(viewPanel("timeline").getAttribute("aria-labelledby")).toBe(timeline.id);
    expect(viewPanel("timeline").hidden).toBe(false);
    expect(viewPanel("timeline").tabIndex).toBe(0);
    expect(viewPanel("insights").hidden).toBe(true);

    await press(timeline, "Home");
    expect(document.activeElement).toBe(insights);
    expect(from.value).toBe(hash("b"));
    expect(viewPanel("timeline").hidden).toBe(true);
    await press(insights, "End");
    expect(document.activeElement).toBe(timeline);
    await press(timeline, "ArrowLeft");
    expect(document.activeElement).toBe(insights);
    expect(requests()).toHaveLength(requestCount);
  });

  test("reports a comparison endpoint deleted since the Trends list was loaded", async () => {
    await renderDashboard((path) => {
      if (path === "/api/analyze/recent") return savedSnapshots(campaign.snapshots.slice(0, 2));
    });
    await click(button(enIntelligence.openComparison));
    const comparison = container.querySelector(".analysis-comparison-controls")!;
    expect(comparison.querySelector("[role=alert]")?.textContent).toContain("A selected result is no longer available");
    expect(button("Compare", comparison).disabled).toBe(true);
    expect(fetchMock.mock.calls.some(([path]) => String(path).startsWith("/api/analyze/compare?"))).toBe(false);
  });

  test.each([200, 503])("refreshes cached comparison options after navigation (first refresh HTTP %i)", async (status) => {
    const oldSnapshots = campaign.snapshots.slice(0, 2);
    let reads = 0;
    let resolveRefresh!: (response: Response) => void;
    const refresh = new Promise<Response>((resolve) => { resolveRefresh = resolve; });
    await renderDashboard((path) => {
      if (path !== "/api/analyze/recent") return;
      reads++;
      if (reads === 1) return savedSnapshots(oldSnapshots);
      return reads === 2 ? refresh : savedSnapshots();
    });
    await click(button("Save Analyzer"));
    expect(reads).toBe(1);
    await click(button("Campaign Trends"));
    const [from, to] = container.querySelectorAll<HTMLSelectElement>(".intelligence-window select");
    await change(from, hash("c"));
    await change(to, hash("a"));
    await click(button(enIntelligence.openComparison));
    expect(reads).toBe(2);
    expect(container.querySelector(".analysis-comparison-controls")?.getAttribute("aria-busy")).toBe("true");

    await act(async () => resolveRefresh(status === 200 ? savedSnapshots() : new Response(null, { status })));
    if (status === 503) {
      const panel = container.querySelector(".analysis-comparison-controls")!;
      expect(panel.textContent).toContain("Comparison options unavailable");
      expect(panel.textContent).not.toContain("A selected result is no longer available");
      await click(button(i18n.t("common.retry"), panel));
      expect(reads).toBe(3);
    }

    expect(container.querySelector<HTMLSelectElement>("#compare-base")?.value).toBe(hash("c"));
    expect(container.querySelector<HTMLSelectElement>("#compare-target")?.value).toBe(hash("a"));
    expect(button("Compare", container.querySelector(".analysis-comparison-controls")!).disabled).toBe(false);
    expect(fetchMock.mock.calls.some(([path]) => String(path).startsWith("/api/analyze/compare?"))).toBe(false);
  });

  test("translates a deleted comparison selection when fewer than two snapshots remain", async () => {
    await renderDashboard((path) => {
      if (path === "/api/analyze/recent") return savedSnapshots(campaign.snapshots.slice(0, 1));
    });
    await click(button(enIntelligence.openComparison));
    const alert = () => container.querySelector(".analysis-comparison-controls [role=alert]")?.textContent;
    expect(alert()).toBe("A selected result is no longer available. Choose another analysis.");
    await act(async () => i18n.changeLanguage("ru"));
    expect(alert()).toBe("Один из выбранных результатов больше недоступен. Выберите другой анализ.");
  });

  test("public contract matches accepted backend exactly", () => {
    expect(exactContract).toBe(true);
    expect(isCampaignIntelligenceDto(data)).toBe(true);
  });
  test("inside Campaign Trends with no new top-level navigation", async () => {
    await act(async () =>
      root.render(
        <CampaignTrends
          telemetry={[]}
          telemetryLoading={false}
          telemetryError={null}
          reloadTelemetry={() => {}}
        />,
      ),
    );
    expect(
      container.querySelector(".campaign-trends .campaign-intelligence"),
    ).not.toBeNull();
    expect(container.querySelector("nav")).toBeNull();
    expect(container.querySelector('[data-testid="plot"]')).not.toBeNull();
  });
  test("default window uses real hashes and session-aware API", async () => {
    await render();
    const [url, init] = requests()[0];
    const query = new URL(String(url), "http://localhost").searchParams;
    expect(Object.fromEntries(query)).toEqual({
      campaignKey: campaign.key,
      countryTag: "GER",
      baseHash: hash("a"),
      targetHash: hash("c"),
    });
    expect(init.credentials).toBe("include");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  test("manual endpoints are not automatically swapped", async () => {
    await render();
    const selects = container.querySelectorAll("select");
    await change(selects[0], hash("c"));
    await change(selects[1], hash("a"));
    const query = new URL(String(requests().at(-1)![0]), "http://localhost")
      .searchParams;
    expect(query.get("baseHash")).toBe(hash("c"));
    expect(query.get("targetHash")).toBe(hash("a"));
  });
  test("country change updates request", async () => {
    await render();
    await render("USA");
    expect(String(requests().at(-1)![0])).toContain("countryTag=USA");
  });
  test("shared Trends country selector drives Intelligence even in global chart mode", async () => {
    await act(async () =>
      root.render(
        <CampaignTrends
          telemetry={[]}
          telemetryLoading={false}
          telemetryError={null}
          reloadTelemetry={() => {}}
        />,
      ),
    );
    const selector = container.querySelector<HTMLSelectElement>(
      ".campaign-country-field select",
    )!;
    await change(selector, "USA");
    expect(String(requests().at(-1)![0])).toContain("countryTag=USA");
    expect(
      container.querySelector(".campaign-intelligence")?.textContent,
    ).toContain("United States");
  });
  test.each(["country", "campaign", "snapshot"])(
    "missing %s prerequisite issues no request",
    async (missing) => {
      if (missing === "campaign") campaign.relationship = "unknown";
      if (missing === "snapshot")
        campaign.snapshots = campaign.snapshots.slice(0, 1);
      await render(missing === "country" ? "" : "GER");
      expect(requests()).toHaveLength(0);
    },
  );
  test("loading state is visible", async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    await render();
    expect(text()).toContain("Loading Campaign Intelligence");
  });
  test.each([400, 404, 503])(
    "HTTP %s is a clear failure, not an empty pattern",
    async (code) => {
      status = code;
      await render();
      expect(container.querySelector('[role="alert"]')).not.toBeNull();
      expect(text()).not.toContain(enIntelligence.empty);
    },
  );
  test("network error is generic and retry works", async () => {
    failed = true;
    await render();
    expect(text()).not.toContain("private path");
    failed = false;
    await click(button(i18n.t("common.retry")));
    expect(container.querySelectorAll(".intelligence-card")).toHaveLength(6);
  });
  test("late response from superseded window cannot replace current country", async () => {
    let resolve!: (value: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    await render();
    await render("USA");
    await act(async () => resolve(Response.json(data)));
    expect(text()).toContain("United States");
    expect(text()).not.toContain("could not be loaded");
  });
  test("valid empty is neutral, not nothing changed", async () => {
    data.insights = [];
    await render();
    expect(text()).toContain(enIntelligence.empty);
    expect(text()).not.toMatch(/nothing changed/i);
  });
  test("legacy missing data is distinct from no match", async () => {
    data.insights = [];
    data.summaries[0].startValue = null;
    data.coverageIssues.push({
      code: "metric_legacy",
      metric: data.summaries[0].metric,
    });
    await render();
    expect(text()).toContain(enIntelligence.incomplete);
    expect(text()).toContain(enIntelligence.quality.metric_legacy);
  });
  test.each([
    "same_date_chronology_unknown",
    "reversed_temporal_window",
    "game_version_mismatch",
    "invalid_game_date",
  ])("suppression %s remains explicit", async (reason) => {
    data.window.temporalEligible = false;
    data.window.suppressionReasons = [reason];
    await render();
    expect(text()).toContain(enIntelligence.ineligible);
    expect(container.querySelector(".intelligence-card")).toBeNull();
    expect(text()).not.toContain(enIntelligence.empty);
  });
  test.each(["en", "ru"])(
    "all six families and both severities localize in %s",
    async (language) => {
      await i18n.changeLanguage(language);
      await render();
      const resource = language === "ru" ? ruIntelligence : enIntelligence;
      expect(container.querySelectorAll(".intelligence-card")).toHaveLength(6);
      for (const id of INSIGHT_FAMILIES)
        expect(text()).toContain(resource.titles[id]);
      expect(text()).toContain(resource.severity.informational);
      expect(text()).toContain(resource.severity.attention);
      expect(text()).toContain(resource.disclaimer);
      expect(text()).not.toMatch(
        /intelligence\.(titles|quality|operations)|caused|critical|severe|collapse/i,
      );
    },
  );
  test.each(["catalog", "message", "causal"])(
    "unknown/unsafe %s fails closed",
    async (variant) => {
      const wire = JSON.parse(JSON.stringify(data));
      if (variant === "catalog")
        wire.insights[0].catalogId = "NEW_UNSUPPORTED_RULE";
      if (variant === "message")
        wire.insights[0].messageKey = "arbitrary.prose";
      if (variant === "causal") wire.insights[0].causalClaim = true;
      data = wire;
      await render();
      expect(text()).toContain(enIntelligence.unsupportedTitle);
      expect(text()).not.toContain("arbitrary.prose");
    },
  );
  test("signed balances and fractional values keep raw precision without fake percentages", async () => {
    await render();
    expect(text()).toContain("43 → -71");
    expect(text()).toContain("Change: -114");
    expect(text()).toContain("9.57792");
    expect(text()).not.toContain("%");
    expect(rawEconomyValue(5.57792)).toBe("5.57792");
    expect(rawEconomyValue(null)).toBe("—");
    expect(rawEconomyValue(0)).toBe("0");
  });
  test("evidence expansion is accessible and exposes exact values and source snapshots", async () => {
    await render();
    const button = container.querySelector<HTMLButtonElement>(
      '[aria-expanded="false"]',
    )!;
    expect(container.querySelector(".intelligence-evidence")).toBeNull();
    await click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(
      document.getElementById(button.getAttribute("aria-controls")!),
    ).not.toBeNull();
    expect(container.querySelector(".intelligence-evidence-record")).toBeNull();
    await click(container.querySelector(".intelligence-evidence button")!);
    expect(text()).toContain(hash("a"));
    expect(text()).toContain(hash("c"));
    expect(text()).toContain("121 → 164 → 43");
    expect(text()).toContain("01.01.1941");
    await click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector(".intelligence-evidence")).toBeNull();
  });
  test("missing evidence and explicit zero stay different", async () => {
    data.evidence[0].rawValues = [null, 0, 5.57792];
    await render();
    await click(button(enIntelligence.showEvidence));
    await click(container.querySelector(".intelligence-evidence button")!);
    expect(text()).toContain("— → 0 → 5.57792");
  });
  test("crossing shows backend snapshot bracket, never invented intermediate crossing date", async () => {
    await render();
    const crossing = container.querySelector(".intelligence-crossing")!;
    expect(crossing.textContent).toContain("01.01.1941");
    expect(crossing.textContent).toContain("01.01.1942");
    expect(crossing.textContent).not.toContain("15.06.1941");
  });
  test("equipment definitions remain distinct even when display names coincide", async () => {
    const extra = structuredClone(data.insights[4]);
    extra.id = "second-definition";
    extra.signalIds = ["second-allocation"];
    const signal = structuredClone(
      data.signals.find((s) => s.id === "equipment-allocation")!,
    );
    signal.id = "second-allocation";
    signal.metric.equipmentDefinition = "modded_tank";
    data.signals.push(signal);
    data.insights.push(extra);
    await render();
    expect(text()).toContain("modded__tank");
    expect(text()).toContain("modded_tank");
  });
  test("backend card ordering is preserved", async () => {
    data.insights.reverse();
    await render();
    expect(
      [...container.querySelectorAll(".intelligence-card")].map((card) =>
        card.getAttribute("data-catalog-id"),
      ),
    ).toEqual(data.insights.map((x) => x.catalogId));
  });
  test("chart transformations do not change intelligence request or output", async () => {
    await act(async () =>
      root.render(
        <CampaignTrends
          telemetry={[]}
          telemetryLoading={false}
          telemetryError={null}
          reloadTelemetry={() => {}}
        />,
      ),
    );
    const before = container.querySelector(
      ".campaign-intelligence",
    )!.textContent;
    const count = requests().length;
    const normalize = [...container.querySelectorAll("label")]
      .find((label) => label.textContent?.includes("Normalize"))!
      .querySelector("input")!;
    await click(normalize);
    const moving = [...container.querySelectorAll("label")]
      .find((label) => label.textContent?.includes("Moving average"))!
      .querySelector("select")!;
    await change(moving, "3");
    expect(requests()).toHaveLength(count);
    expect(container.querySelector(".campaign-intelligence")!.textContent).toBe(
      before,
    );
  });
  test("malformed response is rejected safely", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ ...data, evidence: [null] })),
    );
    await render();
    expect(text()).toContain(enIntelligence.errors.failed);
  });
  test("deterministic defaults ignore analyzedAt and same-day identities stay visible", async () => {
    campaign.snapshots[1].gameDate = campaign.snapshots[0].gameDate;
    campaign.snapshots.reverse();
    await render();
    const options = [
      ...container.querySelectorAll("select:first-of-type option"),
    ]
      .map((o) => o.textContent)
      .join(" ");
    expect(options).toContain("aaaaaaaa");
    expect(options).toContain("bbbbbbbb");
    expect(defaultIntelligenceWindow(campaign)).toEqual({
      baseHash: hash("a"),
      targetHash: hash("c"),
    });
  });
  test("same-day or known-version conflict has no fabricated default", () => {
    campaign.snapshots.forEach((s) => {
      s.gameDate = "1941.1.1";
    });
    expect(defaultIntelligenceWindow(campaign).baseHash).toBe("");
    campaign = campaignFixture();
    campaign.snapshots[1].gameVersion = "1.19.3";
    expect(defaultIntelligenceWindow(campaign).baseHash).toBe("");
    expect(intelligenceDay("1941.2.29")).toBeNull();
    expect(intelligenceDay("1944.2.29")).not.toBeNull();
  });
  test("acceptance first expansion is concise, second retains nine proof records in backend order", async () => {
    ({ data, campaign } = acceptanceFixture());
    await render();
    const card = container.querySelector(".intelligence-card")!;
    expect(card.textContent).toContain("280 → 286");
    expect(card.textContent).toContain("Change: +6");
    expect(card.textContent).toContain("285 → 292");
    expect(card.textContent).toContain("Change: +7");
    await click(card.querySelector("button")!);
    expect(card.textContent).toContain(enIntelligence.bothIncreased);
    expect(card.textContent).toContain("01.04.1944");
    expect(card.textContent).toContain("01.05.1944");
    expect(card.querySelectorAll(".intelligence-evidence-record")).toHaveLength(
      0,
    );
    const button = card.querySelector<HTMLButtonElement>(
      ".intelligence-evidence button",
    )!;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(
      document.getElementById(button.getAttribute("aria-controls")!),
    ).not.toBeNull();
    expect(
      [
        ...card.querySelectorAll(
          ".intelligence-evidence-record > code:first-child",
        ),
      ].map((el) => el.textContent?.split(" · ")[0]),
    ).toEqual(data.evidence.map((entry) => entry.id));
    expect(card.textContent).toContain("280 → 286 → 6");
    expect(card.textContent).toContain(
      "recorded.industry.effectiveMilitaryFactories",
    );
    expect(card.textContent).toContain("allocation_is_not_realized_output");
    await click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(card.querySelectorAll(".intelligence-evidence-record")).toHaveLength(
      0,
    );
  });
  test.each([1, 2])(
    "legacy endpoint count %s groups exact observations without claiming global absence",
    async (endpoints) => {
      ({ data, campaign } = acceptanceFixture(endpoints));
      await render();
      const groups = groupCoverage(data.coverageIssues);
      expect(
        groups.find((group) => group.domain === "production")?.definitions.size,
      ).toBe(11);
      expect(
        groups.find((group) => group.domain === "stockpile")?.definitions.size,
      ).toBe(14);
      expect(
        groups.find((group) => group.domain === "economy")?.issues,
      ).toHaveLength(endpoints * 12);
      const coverage = container.querySelector(".intelligence-coverage")!;
      expect(coverage.textContent).toContain(enIntelligence.legacyEconomy);
      expect(coverage.textContent).toContain(
        `Affected metric observations: ${endpoints * 12}`,
      );
      expect(coverage.textContent).not.toContain("modded__tank");
      expect(coverage.textContent).not.toContain("Steel · 0");
      const button = coverage.querySelector("button")!;
      await click(button);
      expect(button.getAttribute("aria-expanded")).toBe("true");
      expect(
        document.getElementById(button.getAttribute("aria-controls")!),
      ).not.toBeNull();
      expect(
        coverage.querySelectorAll(".intelligence-affected > ul > li"),
      ).toHaveLength(data.coverageIssues.length);
      expect(coverage.textContent).toContain("modded__tank");
      expect(coverage.textContent).toContain("modded_tank");
      expect(coverage.textContent).toContain("01.04.1944");
      await click(button);
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(coverage.querySelector(".intelligence-affected")).toBeNull();
    },
  );
  test("general limits deduplicate across proof records and stay separate from metric coverage", async () => {
    ({ data, campaign } = acceptanceFixture());
    await render();
    const general = container.querySelector(".intelligence-general")!;
    expect(general.querySelectorAll("li")).toHaveLength(
      generalLimits(data).length,
    );
    expect(
      general.textContent?.split(
        enIntelligence.quality.serialized_state_at_save_time,
      ),
    ).toHaveLength(2);
    expect(general.textContent).not.toContain(
      enIntelligence.quality.metric_absent,
    );
    expect(
      container.querySelectorAll(".intelligence-coverage-group"),
    ).toHaveLength(3);
    expect(
      groupCoverage(data.coverageIssues)[0].definitions.has("modded__tank"),
    ).toBe(true);
    expect(
      groupCoverage(data.coverageIssues)[0].definitions.has("modded_tank"),
    ).toBe(true);
  });
  test.each(["en", "ru"])(
    "all six compact evidence summaries and disclosures localize in %s",
    async (language) => {
      await i18n.changeLanguage(language);
      await render();
      const messages = language === "en" ? enIntelligence : ruIntelligence;
      for (const card of container.querySelectorAll(".intelligence-card")) {
        await click(card.querySelector("button")!);
        expect(
          card.querySelectorAll(".intelligence-summary > div"),
        ).toHaveLength(2);
        expect(card.textContent).toContain(messages.showTechnical);
        expect(
          card.querySelectorAll(".intelligence-evidence-record"),
        ).toHaveLength(0);
        expect(card.textContent).not.toMatch(
          /caused|fully utilized|losses exceeded|trade failed/i,
        );
      }
      expect(text()).toContain(messages.generalLimits);
      expect(text()).toContain(messages.showAffected);
    },
  );
  test("compact summary trusts backend null, zero and exact decimals without recomputing delta", async () => {
    const summary = data.signals[0].summary;
    summary.startValue = null;
    summary.endValue = 0;
    summary.delta = null;
    await render();
    await click(container.querySelector(".intelligence-card button")!);
    const compact = container.querySelector(".intelligence-summary")!;
    expect(compact.textContent).toContain(" · —");
    expect(compact.textContent).toContain(" · 0");
    expect(compact.textContent).toContain("Change: —");
    expect(text()).toContain("9.57792");
  });
  test("reopening human evidence leaves technical disclosure collapsed", async () => {
    await render();
    const button = container.querySelector<HTMLButtonElement>(
      ".intelligence-card button",
    )!;
    await click(button);
    await click(container.querySelector(".intelligence-evidence button")!);
    await click(button);
    await click(button);
    expect(container.querySelector(".intelligence-technical")).toBeNull();
  });
  test("grouping preserves inputs and ignores display labels and property order", () => {
    ({ data } = acceptanceFixture());
    const before = JSON.stringify(data);
    const groups = groupCoverage(data.coverageIssues);
    expect(groups.map((group) => group.domain)).toEqual([
      "production",
      "stockpile",
      "economy",
    ]);
    expect(groups[2].identities.size).toBe(12);
    expect(formatEquipmentDefinition("modded__tank")).toBe(
      formatEquipmentDefinition("modded_tank"),
    );
    const duplicate = {
      code: "metric_legacy",
      metric: {
        resource: "steel" as const,
        countryTag: "GER",
        id: "economy.productionDemand" as const,
      },
      snapshotHash: hash("a"),
    };
    expect(
      groupCoverage([...data.coverageIssues, duplicate])[2].identities.size,
    ).toBe(12);
    expect(JSON.stringify(data)).toBe(before);
  });
  test.each(["en", "ru"])(
    "coverage counts and legacy explanation localize in %s",
    async (language) => {
      ({ data, campaign } = acceptanceFixture());
      await i18n.changeLanguage(language);
      await render();
      const messages = language === "en" ? enIntelligence : ruIntelligence;
      expect(text()).toContain(messages.legacyEconomy);
      expect(text()).toContain(
        messages.observationCount.replace("{{count}}", "24"),
      );
      expect(text()).toContain(
        messages.definitionCount.replace("{{count}}", "11"),
      );
      expect(text()).toContain(
        messages.definitionCount.replace("{{count}}", "14"),
      );
      expect(text()).toContain(messages.metricCoverage);
      expect(text()).not.toContain("intelligence.");
    },
  );
  test("technical detail preserves per-record repeated and unknown qualifiers", async () => {
    data.evidence[0].qualifiers = [
      "serialized_state_at_save_time",
      "serialized_state_at_save_time",
      "future_limit_code",
    ];
    await render();
    await click(container.querySelector(".intelligence-card button")!);
    await click(container.querySelector(".intelligence-evidence button")!);
    const record = container.querySelector(".intelligence-evidence-record")!;
    expect(
      record.textContent?.split("serialized_state_at_save_time"),
    ).toHaveLength(3);
    expect(record.textContent).toContain("future_limit_code");
    expect(record.textContent).toContain(enIntelligence.unknownQualifier);
  });
});
