import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AnalyzeResult, CountryStats, RecentAnalysis } from "@/types";
import { CountryComparisonDashboard } from "@/components/analyzer/CountryComparisonDashboard";
import { AnalyzerTab } from "@/components/analyzer/AnalyzerTab";
import { SharedAnalysisPage } from "@/components/analyzer/SharedAnalysisPage";
import { formatCountryDisplayName } from "@/lib/countryNames";
import {
  COUNTRY_COMPARISON_METRICS,
  comparisonCountryLookup,
  comparisonMetricValue,
  countryComparisonRows,
  defaultComparisonSelection,
  sortComparisonCountries,
  type CountryComparisonMetric,
} from "@/lib/country-comparison";
import { i18n } from "@/i18n";
import { seedCsrfCookie } from "./auth-fixture";
import { installUploadXhrUsingFetchFixtures } from "./xhr-fixture";

vi.mock("react-plotly.js", () => ({
  default: ({ data, layout }: { data: unknown[]; layout: Record<string, unknown> }) => (
    <div data-testid="comparison-plot" data-traces={JSON.stringify(data)} data-layout={JSON.stringify(layout)} />
  ),
}));

const country = (tag: string, fields: Partial<CountryStats> = {}): CountryStats => ({
  tag, divisions: 12, manpowerInField: 12000, manpowerCasualties: null, warCasualties: [],
  aircraft: 5, ships: 2, militaryFactories: 999, civilianFactories: 888, dockyards: 777,
  effectiveMilitaryFactories: 30, effectiveCivilianFactories: 40, effectiveDockyards: 8,
  dockyardAssignments: { production: 8, repair: 0 },
  occupiedMilitaryFactories: 0, subjectMilitaryFactories: 0, effectiveOwnMilitaryFactories: 0,
  subjectCivilianFactories: 0, occupiedCivilianFactories: 0, ownedCivilianFactories: 0,
  tradeCivilianFactories: 0, shipProductionDockyards: 0, repairDockyards: 0, ...fields,
});
const countries = () => [
  country("GER", { manpowerInField: 5000, divisions: 10 }),
  country("SOV", { manpowerInField: 9000, divisions: 2 }),
  country("ENG", { manpowerInField: 3000, divisions: 30 }),
  country("USA", { manpowerInField: 4000, divisions: 20 }),
  country("D04", { manpowerInField: 1000, divisions: 0 }),
];
const result = (rows = countries(), gameDate = "1941.7.1"): AnalyzeResult => ({
  game_date: gameDate, file_size_mb: 1, parse_seconds: 0.1, active_countries: rows.length,
  totals: country("TOT"), by_country: rows, equipment_by_country: {}, world_equipment: {},
  stockpileSummaries: [], militaryProductionSummaries: [], divisionSummaries: [],
  divisionTemplateCatalog: [], divisionEquipmentCatalog: [], armyHierarchySummaries: [],
  navalLosses: [], navalLossSummaries: [], navalKills: [], navalKillSummaries: [], navalKillerShipSummaries: [],
});

describe.each(COUNTRY_COMPARISON_METRICS)("comparison extraction: %s", (metric) => {
  test.each([17.25, 0, -2.5])("reads the exact approved field (%s)", (value) => {
    const row = metric === "effectiveDockyards"
      ? country("GER", { dockyardAssignments: { production: value, repair: 0 } })
      : country("GER", { [metric]: value });
    expect(comparisonMetricValue(row, metric)).toBe(
      metric === "effectiveDockyards" && (!Number.isInteger(value) || value < 0) ? null : value,
    );
  });
  test.each([null, undefined, NaN, Infinity, -Infinity, "12"])("keeps %s unavailable", (value) => {
    const row = { tag: "D04", [metric]: value } as unknown as CountryStats;
    expect(comparisonMetricValue(row, metric)).toBeNull();
  });
  test("handles missing fields and missing countries without a substitute", () => {
    expect(comparisonMetricValue({ tag: "GER" }, metric)).toBeNull();
    expect(comparisonMetricValue(undefined, metric)).toBeNull();
    expect(comparisonMetricValue(null, metric)).toBeNull();
  });
});

describe("comparison selection and sorting", () => {
  test("defaults to the top four finite manpower values without mutating input", () => {
    const rows = Object.freeze(countries().map((row) => Object.freeze(row)));
    expect(defaultComparisonSelection(rows)).toEqual(["SOV", "GER", "USA", "ENG"]);
    expect(rows.map(({ tag }) => tag)).toEqual(["GER", "SOV", "ENG", "USA", "D04"]);
  });
  test("supports empty, one-country, and fewer-than-four collections", () => {
    expect(defaultComparisonSelection([])).toEqual([]);
    expect(defaultComparisonSelection([country("D04")])).toEqual(["D04"]);
    expect(defaultComparisonSelection(countries().slice(0, 2))).toEqual(["SOV", "GER"]);
  });
  test("places unavailable manpower after finite zero and resolves ties by exact tag", () => {
    const rows = [country("ZZZ", { manpowerInField: NaN }), country("BBB", { manpowerInField: 0 }),
      country("AAA", { manpowerInField: 0 }), { tag: "CCC" } as CountryStats, country("DDD", { manpowerInField: Infinity })];
    expect(defaultComparisonSelection(rows)).toEqual(["AAA", "BBB", "CCC", "DDD"]);
  });
  test("deduplicates exact tags and retains distinct tags with the same display name", () => {
    expect([...comparisonCountryLookup([country("DEN"), country("DNK"), country("DEN")]).keys()]).toEqual(["DEN", "DNK"]);
  });
  test.each(["name-asc", "name-desc"] as const)("sorts names with tag tie-breaking: %s", (sort) => {
    const rows = [country("GER"), country("DNK"), country("DEN"), country("ENG")];
    expect(sortComparisonCountries(rows, "divisions", sort).map(({ tag }) => tag)).toEqual(
      sort === "name-asc" ? ["DEN", "DNK", "GER", "ENG"] : ["ENG", "GER", "DEN", "DNK"],
    );
    expect(rows.map(({ tag }) => tag)).toEqual(["GER", "DNK", "DEN", "ENG"]);
  });
  test.each(["value-asc", "value-desc"] as const)("sorts numerically with unavailable last: %s", (sort) => {
    const rows = [country("ZZZ", { divisions: NaN }), country("BBB", { divisions: 2 }),
      country("AAA", { divisions: 2 }), country("CCC", { divisions: 10 }), country("DDD", { divisions: 0 }),
      { tag: "YYY" } as CountryStats];
    expect(sortComparisonCountries(Object.freeze(rows), "divisions", sort).map(({ tag }) => tag)).toEqual(
      sort === "value-asc" ? ["DDD", "AAA", "BBB", "CCC", "YYY", "ZZZ"] : ["CCC", "AAA", "BBB", "DDD", "YYY", "ZZZ"],
    );
    expect(rows[0].tag).toBe("ZZZ");
  });
  test("extracts one shared matrix/chart model and protects exact country identities", () => {
    const rows = countries();
    const selected = Object.freeze(["GER", "SOV", "GER", "absent"]);
    const model = countryComparisonRows(comparisonCountryLookup(rows), selected, "divisions", "value-asc");
    expect(model.map(({ tag }) => tag)).toEqual(["SOV", "GER"]);
    expect(model[1].values).toEqual({ manpowerInField: 5000, divisions: 10,
      effectiveMilitaryFactories: 30, effectiveCivilianFactories: 40, effectiveDockyards: 8 });
  });
});

describe("Country Comparison dashboard and analyzer integration", () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    sessionStorage.clear();
    seedCsrfCookie();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network request"); }));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    await i18n.changeLanguage("en");
  });
  const render = async (rows = countries(), active = true) => {
    await act(async () => root.render(<CountryComparisonDashboard countries={rows} active={active} />));
  };
  const headers = () => [...container.querySelectorAll<HTMLTableCellElement>(".country-comparison-matrix thead [data-country]")]
    .map((cell) => cell.dataset.country);
  const cell = (metric: CountryComparisonMetric, tag: string) => container.querySelector(
    `.country-comparison-matrix tr[data-metric="${metric}"] td[data-country="${tag}"]`,
  )!.textContent;
  const checkbox = (tag: string) => [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    .find((input) => input.getAttribute("aria-label") === `Select ${formatCountryDisplayName(tag)}`)!;
  const removeButton = (tag: string) => [...container.querySelectorAll<HTMLButtonElement>(".country-comparison-selected button")]
    .find((button) => button.getAttribute("aria-label")?.endsWith(formatCountryDisplayName(tag)))!;
  const select = (prefix: string) => [...container.querySelectorAll<HTMLLabelElement>("label")]
    .find((label) => label.htmlFor && label.textContent?.startsWith(prefix))!.control as HTMLSelectElement;
  const changeSelect = async (prefix: string, value: string) => {
    await act(async () => {
      const input = select(prefix);
      input.value = value;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  const search = async (value: string) => {
    await act(async () => {
      const input = container.querySelector<HTMLInputElement>('.country-comparison input[type="search"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const chart = () => {
    const plot = container.querySelector<HTMLElement>('.country-comparison-chart [data-testid="comparison-plot"]')!;
    return { data: JSON.parse(plot.dataset.traces!), layout: JSON.parse(plot.dataset.layout!) };
  };
  const tab = async (label: string) => {
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find((button) => button.textContent === label)!.click());
  };
  const navigateTab = async (key: "ArrowLeft" | "ArrowRight") => {
    const list = container.querySelector(".analyzer-view-tabs")!;
    const previous = list.querySelector<HTMLButtonElement>('[aria-selected="true"]')!;
    await act(async () => {
      previous.focus();
      previous.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
    const selected = list.querySelector<HTMLButtonElement>('[aria-selected="true"]')!;
    expect(document.activeElement).toBe(selected);
    expect(selected.tabIndex).toBe(0);
    expect(previous.tabIndex).toBe(-1);
    const panel = document.getElementById(selected.getAttribute("aria-controls")!);
    expect(panel?.getAttribute("aria-labelledby")).toBe(selected.id);
    expect(panel?.hidden).toBe(false);
    return selected;
  };

  test("renders five rows with countries as columns and their direct effective values", async () => {
    await render();
    expect(headers()).toEqual(["SOV", "GER", "USA", "ENG"]);
    expect(container.querySelectorAll(".country-comparison-matrix tbody tr")).toHaveLength(5);
    expect(cell("manpowerInField", "GER")).toBe("5,000");
    expect(cell("divisions", "SOV")).toBe("2");
    expect(cell("effectiveMilitaryFactories", "GER")).toBe("30");
    expect(cell("effectiveCivilianFactories", "GER")).toBe("40");
    expect(cell("effectiveDockyards", "GER")).toBe("8");
    expect(container.querySelector('th[scope="row"][title*="naval production"]')).not.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  test("adds, removes and re-adds countries without duplicates and supports no selection", async () => {
    await render();
    await act(async () => checkbox("D04").click());
    expect(headers()).toHaveLength(5);
    await act(async () => removeButton("GER").click());
    expect(headers()).not.toContain("GER");
    await act(async () => checkbox("GER").click());
    expect(headers().filter((tag) => tag === "GER")).toHaveLength(1);
    for (const tag of headers()) await act(async () => removeButton(tag!).click());
    expect(container.textContent).toContain("Select at least one country");
    expect(container.querySelector(".country-comparison-chart")).toBeNull();
  });
  test("enforces eight countries and re-enables additions after removal", async () => {
    await render(Array.from({ length: 10 }, (_, i) => country(`D${String(i).padStart(2, "0")}`, { manpowerInField: i })));
    for (const tag of ["D00", "D01", "D02", "D03"]) await act(async () => checkbox(tag).click());
    expect(headers()).toHaveLength(8);
    expect(checkbox("D04").disabled).toBe(true);
    expect(container.textContent).toContain("Eight-country limit reached (8/8)");
    await act(async () => checkbox("D04").click());
    expect(headers()).toHaveLength(8);
    await act(async () => removeButton("D00").click());
    expect(checkbox("D04").disabled).toBe(false);
  });
  test("searches names and exact dynamic tags case-insensitively without changing selections", async () => {
    await render();
    await search("gErMaNy");
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    expect(checkbox("GER")).toBeDefined();
    await search("d04");
    await act(async () => checkbox("D04").click());
    expect(headers()).toContain("D04");
    await search("not a country");
    expect(container.textContent).toContain("No countries match");
    expect(headers()).toHaveLength(5);
  });
  test("keeps countries with identical names distinct in controls, headers and chart labels", async () => {
    await render([country("DEN"), country("DNK")]);
    expect(headers()).toEqual(["DEN", "DNK"]);
    expect(chart().data[0].y).toEqual(["Denmark (DEN)", "Denmark (DNK)"]);
    await act(async () => removeButton("DEN").click());
    expect(headers()).toEqual(["DNK"]);
  });
  test("preserves metric and sort mode while synchronizing numeric column and chart ordering", async () => {
    await render();
    await changeSelect("Chart metric", "divisions");
    expect(headers()).toEqual(["ENG", "USA", "GER", "SOV"]);
    expect(chart().data[0].x).toEqual([30, 20, 10, 2]);
    await changeSelect("Country order", "value-asc");
    expect(headers()).toEqual(["SOV", "GER", "USA", "ENG"]);
    expect(chart().data[0].x).toEqual([2, 10, 20, 30]);
    expect(chart().data[0].y).toEqual(headers().map((tag) => formatCountryDisplayName(tag)));
    expect(chart().layout.yaxis).toMatchObject({ autorange: "reversed", categoryorder: "array", categoryarray: chart().data[0].y });
    await changeSelect("Chart metric", "manpowerInField");
    expect(select("Country order").value).toBe("value-asc");
    expect(headers()).toEqual(["ENG", "USA", "GER", "SOV"]);
    await changeSelect("Country order", "name-asc");
    expect(headers()).toEqual(["GER", "SOV", "ENG", "USA"]);
    await changeSelect("Country order", "name-desc");
    expect(headers()).toEqual(["USA", "ENG", "SOV", "GER"]);
    expect(fetch).not.toHaveBeenCalled();
  });
  test.each(COUNTRY_COMPARISON_METRICS)("keeps matrix and chart aligned for %s", async (metric) => {
    const example = metric === "effectiveDockyards" ? 42 : 42.5;
    const fields = (value: number) => metric === "effectiveDockyards"
      ? { dockyardAssignments: { production: value, repair: 0 } }
      : { [metric]: value };
    await render([country("GER", fields(example)), country("SOV", fields(0))]);
    await changeSelect("Chart metric", metric);
    expect(cell(metric, "GER")).toBe(String(example));
    expect(cell(metric, "SOV")).toBe("0");
    expect(chart().data[0].x).toEqual([example, 0]);
  });
  test("retains legacy countries in the matrix but excludes unavailable chart values", async () => {
    await render([country("GER", { divisions: 0 }), country("SOV", { divisions: Infinity }),
      { tag: "D04", manpowerInField: 1, divisions: null } as unknown as CountryStats]);
    await changeSelect("Chart metric", "divisions");
    expect(headers()).toEqual(["GER", "D04", "SOV"]);
    expect(cell("divisions", "GER")).toBe("0");
    expect(cell("divisions", "D04")).toBe("Unavailable");
    expect(cell("effectiveMilitaryFactories", "D04")).toBe("Unavailable");
    expect(chart().data[0].x).toEqual([0]);
    expect(chart().data[0].y).toEqual(["Germany (GER)"]);
    await act(async () => removeButton("GER").click());
    expect(container.textContent).toContain("No available numeric values");
    expect(container.querySelector(".country-comparison-chart")).toBeNull();
    expect(headers()).toEqual(["D04", "SOV"]);
  });
  test("handles no countries and a single country normally", async () => {
    await render([]);
    expect(container.textContent).toContain("No countries are available");
    await act(async () => root.render(<CountryComparisonDashboard key="single" countries={[country("D04", { manpowerInField: 0 })]} />));
    expect(headers()).toEqual(["D04"]);
    expect(cell("manpowerInField", "D04")).toBe("0");
    expect(chart().data[0].x).toEqual([0]);
  });
  test("keeps local controls across inactive renders without mounting a hidden chart", async () => {
    const rows = Object.freeze(countries().map((row) => Object.freeze(row)));
    await render(rows);
    await act(async () => removeButton("SOV").click());
    await changeSelect("Chart metric", "divisions");
    await changeSelect("Country order", "name-asc");
    await render(rows, false);
    expect(container.innerHTML).toBe("");
    await render(rows);
    expect(headers()).toEqual(["GER", "ENG", "USA"]);
    expect(select("Chart metric").value).toBe("divisions");
    expect(select("Country order").value).toBe("name-asc");
  });
  test("supports a 100-country collection with eight selected and no network requests", async () => {
    await render(Array.from({ length: 100 }, (_, i) => country(`X${String(i).padStart(2, "0")}`, { manpowerInField: i })));
    expect(headers()).toEqual(["X99", "X98", "X97", "X96"]);
    await search("x00");
    await act(async () => checkbox("X00").click());
    await changeSelect("Country order", "value-asc");
    expect(headers()[0]).toBe("X00");
    expect(fetch).not.toHaveBeenCalled();
  });
  test("localizes all controls and exposes labelled native, focusable selection/removal", async () => {
    await render([country("GER", { divisions: 0 })]);
    const input = checkbox("GER");
    input.focus();
    expect(document.activeElement).toBe(input);
    expect(input.type).toBe("checkbox");
    const button = removeButton("GER");
    expect(button.type).toBe("button");
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(container.querySelector<HTMLLabelElement>('label[for$="-search"]')?.control?.getAttribute("type")).toBe("search");
    expect(container.querySelector("table caption")?.textContent).toBe("Country comparison matrix");
    await act(async () => i18n.changeLanguage("ru"));
    expect(container.textContent).toContain("Выбор стран");
    expect(container.textContent).toContain("Личный состав сухопутных сил");
    expect(container.querySelector('input[aria-label="Выбрать: Germany (GER)"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Убрать: Germany (GER)"]')).not.toBeNull();
    await act(async () => removeButton("GER").click());
    expect(container.textContent).toContain("Выберите хотя бы одну страну");
  });
  test("integrates with read-only analyzer tabs and preserves state during rerenders and navigation", async () => {
    const data = result();
    await act(async () => root.render(<AnalyzerTab readOnlyResult={data} />));
    await tab("Country Comparison");
    expect(container.querySelector(".analyzer-view-date strong")?.textContent).toBe("1941.7.1");
    await act(async () => removeButton("GER").click());
    await changeSelect("Chart metric", "divisions");
    await changeSelect("Country order", "name-asc");
    await tab("Overview");
    expect(container.textContent).toContain("Strategic overview");
    await tab("Economy & Trade");
    await tab("Land Forces");
    await tab("Country Comparison");
    await act(async () => root.render(<AnalyzerTab readOnlyResult={data} />));
    expect(headers()).toEqual(["SOV", "ENG", "USA"]);
    expect(select("Chart metric").value).toBe("divisions");
    expect(select("Country order").value).toBe("name-asc");
    expect(fetch).not.toHaveBeenCalled();
  });
  test("all comparison preferences survive a full report round trip and regular navigation", async () => {
    const data = result([...countries(), country("FRA"), country("ITA"), country("JAP")]);
    await act(async () => root.render(<AnalyzerTab readOnlyResult={data} />));
    await tab("Country Comparison");
    for (const { tag } of data.by_country) {
      if (!checkbox(tag).checked) await act(async () => checkbox(tag).click());
    }
    await changeSelect("Chart metric", "effectiveDockyards");
    await changeSelect("Country order", "value-asc");
    await search("GER");
    await act(async () => {
      container.querySelector<HTMLElement>(".country-comparison-help summary")!.click();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    const selected = headers();
    const assertPreferences = () => {
      expect(headers()).toEqual(selected);
      expect(headers()).toHaveLength(8);
      expect(select("Chart metric").value).toBe("effectiveDockyards");
      expect(select("Country order").value).toBe("value-asc");
      expect(container.querySelector<HTMLInputElement>('.country-comparison input[type="search"]')!.value).toBe("GER");
      expect(container.querySelector<HTMLDetailsElement>(".country-comparison-help")!.open).toBe(true);
    };
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find(button => button.textContent === "View Report")!.click());
    expect(container.querySelector(".analysis-report")).not.toBeNull();
    expect(container.querySelector(".country-comparison")).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>(".report-actions button")!.click());
    assertPreferences();
    await tab("Overview");
    await tab("Economy & Trade");
    await tab("Country Comparison");
    await act(async () => root.render(<AnalyzerTab readOnlyResult={data} />));
    assertPreferences();
    expect(fetch).not.toHaveBeenCalled();
  });
  test("public shared flow remains locally interactive after its single result request", async () => {
    const publicId = "p".repeat(22);
    vi.mocked(fetch).mockResolvedValue(Response.json(result()));
    await act(async () => root.render(<SharedAnalysisPage publicId={publicId} />));
    expect(fetch).toHaveBeenCalledTimes(1);
    await tab("Country Comparison");
    await act(async () => checkbox("D04").click());
    await act(async () => removeButton("GER").click());
    await changeSelect("Chart metric", "divisions");
    await changeSelect("Country order", "value-asc");
    const selection = headers();
    expect(selection).toContain("D04");
    expect((await navigateTab("ArrowLeft")).textContent).toBe("Overview");
    expect(container.querySelector(".country-comparison")).toBeNull();
    expect((await navigateTab("ArrowRight")).textContent).toBe("Country Comparison");
    expect(headers()).toEqual(selection);
    expect(select("Chart metric").value).toBe("divisions");
    expect(select("Country order").value).toBe("value-asc");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });
  test("reopened result identities preserve the same analysis and reset a different save, even on the same date", async () => {
    const entries: RecentAnalysis[] = ["a", "b"].map((letter) => ({
      hash: letter.repeat(64), fileName: `${letter}.hoi4`, fileSizeBytes: 1,
      analyzedAt: `2026-10-20T0${letter === "a" ? 1 : 2}:00:00Z`, gameDate: "1941.7.1",
      countryCount: 5, divisionCount: 10, shipCount: 2, navalLossCount: 0,
      hasPersistedResult: true, pinned: false,
    }));
    vi.mocked(fetch).mockImplementation(async (url) => {
      const path = String(url);
      if (path === "/api/saves") return Response.json({ exists: true, files: [], dir: "/saves" });
      if (path === "/api/analyze/recent") return Response.json({ items: entries });
      if (path === "/api/analyze/storage") return Response.json({ campaigns: [], recentAnalysisCount: 2 });
      if (path === "/api/product-events/client") return Response.json({});
      if (path.endsWith("/result")) return Response.json(result(path.includes(entries[1].hash)
        ? [country("D04", { manpowerInField: 10 }), country("DEN", { manpowerInField: 20 })] : countries()));
      throw new Error(`Unexpected URL ${path}`);
    });
    await act(async () => root.render(<AnalyzerTab />));
    const open = async (name: string) => {
      await act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="Open result ${name}"]`)!.click());
      await tab("Country Comparison");
    };
    await open("a.hoi4");
    expect(headers()).toEqual(["SOV", "GER", "USA", "ENG"]);
    await act(async () => removeButton("GER").click());
    await changeSelect("Chart metric", "divisions");
    await changeSelect("Country order", "name-desc");
    const requests = vi.mocked(fetch).mock.calls.length;
    await act(async () => checkbox("D04").click());
    expect(fetch).toHaveBeenCalledTimes(requests);
    await search("D04");
    await act(async () => {
      container.querySelector<HTMLElement>(".country-comparison-help summary")!.click();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect((await navigateTab("ArrowLeft")).textContent).toBe("Overview");
    expect(container.querySelector('[role="tabpanel"]:not([hidden]) .analyzer-table')).not.toBeNull();
    expect((await navigateTab("ArrowRight")).textContent).toBe("Country Comparison");
    expect(container.querySelector<HTMLInputElement>('.country-comparison input[type="search"]')!.value).toBe("D04");
    expect(container.querySelector<HTMLDetailsElement>(".country-comparison-help")!.open).toBe(true);
    expect(headers()).toContain("D04");
    expect(headers()).not.toContain("GER");
    expect(select("Chart metric").value).toBe("divisions");
    expect(select("Country order").value).toBe("name-desc");
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find(button => button.textContent === "View Report")!.click());
    await act(async () => container.querySelector<HTMLButtonElement>(".report-actions button")!.click());
    expect(select("Country order").value).toBe("name-desc");
    expect(container.querySelector<HTMLDetailsElement>(".country-comparison-help")!.open).toBe(true);
    await open("a.hoi4");
    expect(container.querySelector<HTMLInputElement>('.country-comparison input[type="search"]')!.value).toBe("D04");
    expect(container.querySelector<HTMLDetailsElement>(".country-comparison-help")!.open).toBe(true);
    expect(headers()).not.toContain("GER");
    expect(headers()).toContain("D04");
    expect(select("Chart metric").value).toBe("divisions");
    await open("b.hoi4");
    expect(headers()).toEqual(["DEN", "D04"]);
    expect(container.querySelector<HTMLInputElement>('.country-comparison input[type="search"]')!.value).toBe("");
    expect(container.querySelector<HTMLDetailsElement>(".country-comparison-help")!.open).toBe(false);
    expect(select("Chart metric").value).toBe("manpowerInField");
    expect(select("Country order").value).toBe("value-desc");
  });
  test("a successful temporary analysis resets comparison state without relying on a saved hash", async () => {
    installUploadXhrUsingFetchFixtures();
    let data = result();
    vi.mocked(fetch).mockImplementation(async (url) => {
      const path = String(url);
      if (path === "/api/saves") return Response.json({ exists: true, files: [{ name: "save.hoi4", path: "/saves/save.hoi4", size_mb: 1, modified: "2026-10-20" }], dir: "/saves" });
      if (path === "/api/analyze/recent") return Response.json({ items: [] });
      if (path === "/api/analyze/storage") return Response.json({ campaigns: [] });
      if (path === "/api/analyze") return Response.json(data, { headers: { "X-Analysis-Persistence": "temporary" } });
      throw new Error(`Unexpected URL ${path}`);
    });
    await act(async () => root.render(<AnalyzerTab />));
    const analyze = async () => {
      await act(async () => container.querySelector<HTMLTableRowElement>(".analyzer-save-row")!.click());
      await tab("Country Comparison");
    };
    await analyze();
    await act(async () => removeButton("GER").click());
    await changeSelect("Chart metric", "divisions");
    await changeSelect("Country order", "value-asc");
    await search("GER");
    data = result([country("D04")]);
    await analyze();
    expect(headers()).toEqual(["D04"]);
    expect(select("Chart metric").value).toBe("manpowerInField");
    expect(select("Country order").value).toBe("value-desc");
    expect(container.querySelector<HTMLInputElement>('.country-comparison input[type="search"]')!.value).toBe("");
  });
});
