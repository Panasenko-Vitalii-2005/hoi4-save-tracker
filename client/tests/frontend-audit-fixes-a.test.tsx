import { act, type CSSProperties } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AnalyzerTab } from "@/components/analyzer/AnalyzerTab";
import { i18n } from "@/i18n";
import type { AnalyzeResult, CountryStats } from "@/types";

vi.mock("react-plotly.js", () => ({
  default: ({ data, layout, config, className, style }: {
    data: unknown[];
    layout: unknown;
    config?: { responsive?: boolean };
    className?: string;
    style?: CSSProperties;
  }) => (
    <div
      className={className}
      style={style}
      data-plot
      data-traces={JSON.stringify(data)}
      data-layout={JSON.stringify(layout)}
      data-responsive={String(config?.responsive)}
    />
  ),
}));

const columns = ["manpowerInField", "divisions", "aircraft", "ships",
  "effectiveMilitaryFactories", "effectiveCivilianFactories", "effectiveDockyards"] as const;
const country = (tag: string, value = 12): CountryStats => ({
  tag, manpowerInField: value, divisions: value, aircraft: value, ships: value,
  militaryFactories: 999, civilianFactories: 888, dockyards: 777,
  effectiveMilitaryFactories: value, effectiveCivilianFactories: value, effectiveDockyards: value,
  dockyardAssignments: { production: value, repair: 0 },
  manpowerCasualties: null, warCasualties: [], occupiedMilitaryFactories: 0,
  subjectMilitaryFactories: 0, effectiveOwnMilitaryFactories: 0, subjectCivilianFactories: 0,
  occupiedCivilianFactories: 0, ownedCivilianFactories: 0, tradeCivilianFactories: 0,
  shipProductionDockyards: 0, repairDockyards: 0,
});
const result = (rows: CountryStats[]): AnalyzeResult => ({
  game_date: "1941.7.1", file_size_mb: 1, parse_seconds: 0.1, active_countries: rows.length,
  totals: country("TOT"), by_country: rows, equipment_by_country: {}, world_equipment: {},
  stockpileSummaries: [], militaryProductionSummaries: [], divisionSummaries: [],
  divisionTemplateCatalog: [], divisionEquipmentCatalog: [], armyHierarchySummaries: [],
  navalLosses: [], navalLossSummaries: [], navalKills: [], navalKillSummaries: [], navalKillerShipSummaries: [],
});

describe("Package A Overview regressions", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network request"); }));
    await i18n.changeLanguage("en");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    await i18n.changeLanguage("en");
    vi.unstubAllGlobals();
  });
  const render = async (rows: CountryStats[]) => {
    await act(async () => root.render(<AnalyzerTab readOnlyResult={result(rows)} />));
  };
  const headers = () => [...container.querySelectorAll<HTMLTableCellElement>(".analyzer-table thead th")];
  const tags = () => [...container.querySelectorAll(".analyzer-table tbody .country-display-tag")]
    .map(element => element.textContent);

  test.each([0, 12345, 12345.5, -2, null, undefined, NaN, Infinity, -Infinity, "12"])(
    "all seven numeric columns distinguish %s from unavailable", async value => {
      const row = country("GER");
      for (const col of columns) Object.assign(row, { [col]: value });
      row.dockyardAssignments = { production: typeof value === "number" ? value : null, repair: 0 };
      Object.freeze(row);
      await render([row]);
      const cells = [...container.querySelectorAll(".analyzer-table tbody td")].slice(1);
      const expected = typeof value === "number" && Number.isFinite(value) ? value.toLocaleString() : "—";
      const assigned = typeof value === "number" && Number.isSafeInteger(value) && value >= 0
        ? value.toLocaleString() : "—";
      expect(cells.map(cell => cell.textContent)).toEqual([...columns.slice(0, -1).map(() => expected), assigned]);
      expect(fetch).not.toHaveBeenCalled();
    },
  );
  test("absent numeric properties stay unavailable", async () => {
    const row = country("GER");
    for (const col of columns) delete (row as Partial<CountryStats>)[col];
    delete row.dockyardAssignments;
    await render([row]);
    expect([...container.querySelectorAll(".analyzer-table tbody td")].slice(1)
      .map(cell => cell.textContent)).toEqual(columns.map(() => "—"));
  });

  test.each(Array.from({ length: 8 }, (_, index) => index))(
    "column %s is a focusable native button, sorts twice and retains focus", async index => {
      await render([country("GER", 30), country("ENG", 10), country("USA", 20)]);
      expect(headers()).toHaveLength(8);
      expect(headers().filter(header => header.hasAttribute("aria-sort"))).toHaveLength(1);
      expect(headers()[1].getAttribute("aria-sort")).toBe("descending");
      const header = headers()[index];
      const button = header.querySelector("button")!;
      expect(header.getAttribute("scope")).toBe("col");
      expect(button.type).toBe("button");
      expect(button.tabIndex).toBe(0);
      expect(button.textContent?.trim()).toBeTruthy();
      expect(button.querySelector("[aria-hidden='true']")).not.toBeNull();
      button.focus();
      expect(document.activeElement).toBe(button);
      await act(async () => button.click());
      const firstAscending = index === 0 || index === 1;
      expect(header.getAttribute("aria-sort")).toBe(firstAscending ? "ascending" : "descending");
      expect(headers().filter(cell => cell.hasAttribute("aria-sort"))).toEqual([header]);
      expect(tags()).toEqual(index === 0 ? ["GER", "ENG", "USA"] :
        firstAscending ? ["ENG", "USA", "GER"] : ["GER", "USA", "ENG"]);
      expect(document.activeElement).toBe(button);
      await act(async () => button.click());
      expect(header.getAttribute("aria-sort")).toBe(firstAscending ? "descending" : "ascending");
      expect(tags()).toEqual(index === 0 ? ["USA", "ENG", "GER"] :
        firstAscending ? ["GER", "USA", "ENG"] : ["ENG", "USA", "GER"]);
      expect(document.activeElement).toBe(button);
      // jsdom does not implement native Enter/Space activation or Tab traversal.
      // These checks preserve native semantics; real keyboard checks use the browser.
    },
  );

  test.each([
    ["en", "Land manpower in field", "Top 10 by deployed land personnel"],
    ["ru", "Личный состав сухопутных сил", "Топ-10 по личному составу в сухопутных войсках"],
  ])("%s chart labels describe deployed land personnel without changing data", async (language, title, description) => {
    await i18n.changeLanguage(language);
    await render([country("GER", 300), country("ENG", 100)]);
    const panel = [...container.querySelectorAll(".analyzer-chart-panel")]
      .find(element => element.querySelector("h3")?.textContent === title)!;
    expect(panel).toBeDefined();
    expect(panel.querySelector(".micro-copy")?.textContent).toBe(description);
    const plot = panel.querySelector<HTMLElement>("[data-plot]")!;
    const traces = JSON.parse(plot.dataset.traces!);
    const layout = JSON.parse(plot.dataset.layout!);
    expect(traces[0].x).toEqual([100, 300]);
    expect(traces[0].hovertemplate).toContain(title);
    expect(layout.xaxis.title).toBe(title);
    expect(container.textContent).not.toMatch(/manpower pools|mobilization|мобилизаци/i);
    expect(headers()[1].querySelector("button")?.textContent).toBe(title);
  });

  test("Overview plots are configured for fluid sizing, including optional equipment", async () => {
    const equipment = { infantry_equipment_1: 120 };
    const data = {
      ...result([country("GER")]),
      equipment_by_country: { GER: equipment },
      world_equipment: equipment,
    };
    await act(async () => root.render(<AnalyzerTab readOnlyResult={data} />));
    await act(async () => container.querySelector<HTMLButtonElement>(".analyzer-table-controls button")!.click());

    const panel = container.querySelector('[role="tabpanel"]:not([hidden])')!;
    const thematicCards = panel.querySelectorAll<HTMLElement>(".analyzer-thematic-charts > .analyzer-chart-panel");
    expect(thematicCards).toHaveLength(5);
    for (const card of thematicCards) expect(card.style.minWidth).toBe("");
    const plots = Array.from(panel.querySelectorAll<HTMLElement>("[data-plot]"));
    expect(plots).toHaveLength(10);
    for (const plot of plots) {
      expect(plot.classList.contains("analyzer-overview-plot")).toBe(true);
      expect(plot.dataset.responsive).toBe("true");
      const layout = JSON.parse(plot.dataset.layout!);
      expect(layout.autosize).toBe(true);
      expect(layout.width).toBeUndefined();
      expect(layout.height).toBeUndefined();
    }
    expect(declarations(".analyzer-overview-plot")).toMatchObject({ width: "100%", "max-width": "100%" });
    expect(panel.querySelector(".table-wrap .analyzer-table")).not.toBeNull();
  });
});

// Read actual authored CSS colors, so the thresholds fail on color regressions.
const css = readFileSync(resolve("src/index.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const comparisonCss = readFileSync(resolve("src/components/analyzer/CountryComparisonDashboard.css"), "utf8");
function declarations(selector: string, source = css): Record<string, string> {
  const blocks = [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(match => match[1].trim() === selector).map(match => match[2]);
  if (!blocks.length) throw new Error(`Missing CSS rule: ${selector}`);
  return Object.fromEntries(blocks.join(";").split(";").filter(part => part.includes(":"))
    .map(part => { const colon = part.indexOf(":"); return [part.slice(0, colon).trim(), part.slice(colon + 1).trim()]; }));
}
type Rgb = [number, number, number];
function rgb(value: string): Rgb {
  if (value === "white") return [255, 255, 255];
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.slice(1).match(/../g)!.map(part => parseInt(part, 16)) as Rgb;
  throw new Error(`Unexpected opaque color: ${value}`);
}
function composite(value: string, background: Rgb): Rgb {
  if (value.startsWith("#")) return rgb(value);
  const parts = value.match(/[\d.]+/g)!.map(Number);
  const alpha = parts[3] ?? 1;
  return parts.slice(0, 3).map((channel, i) => channel * alpha + background[i] * (1 - alpha)) as Rgb;
}
function contrast(a: Rgb, b: Rgb): number {
  const luminance = (color: Rgb) => color.map(channel => channel / 255)
    .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i], 0);
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

describe.each(["light", "dark"])("Package A %s contrast", theme => {
  const tokens = { ...declarations(":root"), ...(theme === "dark" ? declarations('[data-theme="dark"]') : {}) };
  const resolveColor = (value: string) => value.replace(/var\((--[\w-]+)\)/g, (_, token) => tokens[token]);
  test("white primary text stays at least 4.5:1 across the gradient and analyzer solid fill", () => {
    const primary = declarations(".button-primary");
    const gradient = resolveColor(primary.background).match(/#[0-9a-f]{6}/gi)!.map(rgb);
    expect(gradient).toHaveLength(2);
    const text = rgb(primary.color);
    for (let step = 0; step <= 1000; step++) {
      const color = gradient[0].map((channel, i) => channel + (gradient[1][i] - channel) * step / 1000) as Rgb;
      expect(contrast(text, color)).toBeGreaterThanOrEqual(4.5);
    }
    // Each RGB channel is monotonic, bounding luminance throughout the gradient.
    expect(gradient[1].every((channel, i) => channel >= gradient[0][i])).toBe(true);
    expect(contrast(text, rgb(resolveColor(declarations(".analyzer-shell .button-primary").background))))
      .toBeGreaterThanOrEqual(4.5);
  });
  test("comparison controls and sort buttons have a 3:1 ring against adjacent surfaces", () => {
    const surface = { ...declarations(".analyzer-shell"), ...(theme === "dark" ? declarations('[data-theme="dark"] .analyzer-shell') : {}) };
    const body = rgb(tokens["--bg"]);
    const panel = composite(surface["--intel-surface"], body);
    const adjacent = [body, panel, ...["--intel-surface-raised", "--intel-surface-deep", "--intel-table-head", "--intel-row-hover", "--intel-selected"]
      .map(token => composite(surface[token], panel))];
    for (const rule of [
      declarations(".analyzer-shell .analyzer-column-sort:focus-visible"),
      declarations(".country-comparison :is(input, select, button, summary, [tabindex]):focus-visible", comparisonCss),
    ]) {
      const outline = resolveColor(rule.outline);
      expect(outline).toMatch(/^2px solid #[0-9a-f]{6}$/i);
      const color = rgb(outline.match(/#[0-9a-f]{6}/i)![0]);
      for (const background of adjacent) expect(contrast(color, background)).toBeGreaterThanOrEqual(3);
    }
  });
});
