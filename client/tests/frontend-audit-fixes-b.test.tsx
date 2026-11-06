import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SingleSaveReport } from "@/components/reports/SingleSaveReport";
import { RecentAnalyses } from "@/components/analyzer/RecentAnalyses";
import { AnalysisStorageManagement } from "@/components/analyzer/AnalysisStorageManagement";
import { AuthenticatedAccount } from "@/components/auth/authenticated-account";
import { STORAGE_ACCOUNT_BOUND_HEADER } from "@/lib/api-client";
import { DivisionTable } from "@/components/analyzer/DivisionTable";
import { i18n } from "@/i18n";
import type { AnalyzeResult, CountryStats, RecentAnalysis, DivisionSummary, DivisionTemplateCatalogEntry } from "@/types";
import { seedCsrfCookie } from "./auth-fixture";

vi.mock("react-plotly.js", () => ({ default: () => <div /> }));
const country = (tag: string, fields: Partial<CountryStats> = {}): CountryStats => ({
  tag, divisions: 12, manpowerInField: 12000, manpowerCasualties: null, warCasualties: [],
  aircraft: 5, ships: 2, militaryFactories: 999, civilianFactories: 888, dockyards: 777,
  effectiveMilitaryFactories: 30, effectiveCivilianFactories: 40, effectiveDockyards: 8,
  occupiedMilitaryFactories: 0, subjectMilitaryFactories: 0, effectiveOwnMilitaryFactories: 0,
  subjectCivilianFactories: 0, occupiedCivilianFactories: 0, ownedCivilianFactories: 0,
  tradeCivilianFactories: 0, shipProductionDockyards: 0, repairDockyards: 0, ...fields,
});

const result = (rows: CountryStats[], gameDate = "1941.7.1"): AnalyzeResult => ({
  game_date: gameDate, file_size_mb: 1, parse_seconds: 0.1, active_countries: rows.length,
  totals: country("TOT"), by_country: rows, equipment_by_country: {}, world_equipment: {},
  stockpileSummaries: [], militaryProductionSummaries: [], divisionSummaries: [],
  divisionTemplateCatalog: [], divisionEquipmentCatalog: [], armyHierarchySummaries: [],
  navalLosses: [], navalLossSummaries: [], navalKills: [], navalKillSummaries: [], navalKillerShipSummaries: [],
});
const campaignId = "0731c3c7-035e-46b1-b07b-6c35b27e8dc2";
const account = "11111111-1111-4111-8111-111111111111";
const bound = { headers: { [STORAGE_ACCOUNT_BOUND_HEADER]: "1" } };
const storageStatus = {
  storageAccounting: "owned_logical_artifacts",
  storageLimitScope: "global_physical_artifacts",
  recentAnalysisCount: 2,
  persistedAnalysisCount: 2,
  persistedResultBytes: 86 * 1024 * 1024,
  maxPersistedResultBytes: 128 * 1024 * 1024,
  knownCampaignCount: 1,
  unknownCampaignAnalysisCount: 0,
  pinnedAnalysisCount: 1,
  unpinnedAnalysisCount: 1,
  sharedAnalysisCount: 1,
  cleanupEligibleCount: 1,
  shareStatusReliable: true,
  campaigns: [
    {
      campaignId,
      playerCountryTag: "GER",
      analysisCount: 2,
      persistedAnalysisCount: 2,
      pinnedAnalysisCount: 1,
      sharedAnalysisCount: 1,
      resultBytes: 86 * 1024 * 1024,
      firstGameDate: "1936.2.1",
      latestGameDate: "1950.11.1",
    },
  ],
};

const fileName = "RAW_保存_42.hoi4";
const entry: RecentAnalysis = { hash: "a".repeat(64), fileName, fileSizeBytes: 1024,
  analyzedAt: "2026-10-20T10:00:00Z", gameDate: "1941.7.1", countryCount: 1,
  divisionCount: 1, shipCount: 0, navalLossCount: 0, hasPersistedResult: true, pinned: false };

describe("Package B rendered localization", () => {
  let root: Root;
  let container: HTMLDivElement;
  let entries: RecentAnalysis[];
  let failStorage: boolean;
  let failCleanup: boolean;
  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    seedCsrfCookie();
    entries = [{ ...entry }];
    failStorage = false;
    failCleanup = false;
    await i18n.changeLanguage("en");
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      const path = String(url);
      if (path === "/api/analyze/recent") return Response.json({ items: entries });
      if (path === "/api/analyze/storage") return failStorage ? new Response(null, { status: 503, ...bound }) : Response.json(storageStatus, bound);
      if (path === `/api/analyze/storage/campaign/${campaignId}/preview`)
        return Response.json({ ...storageStatus.campaigns[0], confirmation: "f".repeat(64), shareStatusReliable: true }, bound);
      if (path === "/api/analyze/storage/unpinned/preview")
        return Response.json({ analysisCount: 1, pinnedAnalysisCount: 1, sharedAnalysisCount: 0, confirmation: "f".repeat(64), shareStatusReliable: true }, bound);
      if (path.startsWith("/api/analyze/storage/") && init?.method === "DELETE") {
        if (failCleanup) return new Response(null, { status: 503 });
        entries = [];
        return Response.json({ deletedCount: 2, items: [], storage: storageStatus }, bound);
      }
      if (path === `/api/analyze/recent/${entry.hash}` && init?.method === "PATCH") {
        entries = entries.map(item => ({ ...item, pinned: JSON.parse(String(init.body)).pinned }));
        return Response.json({ items: entries });
      }
      throw new Error(`Unexpected request ${path}`);
    }));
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
  const language = async (value: string) => { await act(async () => i18n.changeLanguage(value)); };
  const click = async (selector: string) => { await act(async () => container.querySelector<HTMLElement>(selector)!.click()); };
  const renderHistory = async (openingHash: string | null = null) => {
    await act(async () => root.render(<AuthenticatedAccount.Provider value={account}><RecentAnalyses refreshVersion={0} onOpen={() => {}} openingHash={openingHash} /></AuthenticatedAccount.Provider>));
  };
  const renderStorage = async () => {
    await act(async () => root.render(<AuthenticatedAccount.Provider value={account}><AnalysisStorageManagement items={entries} refreshVersion={0} disabled={false}
      onBusyChange={() => {}} onChanged={() => {}} /></AuthenticatedAccount.Provider>));
  };

  test.each(["en", "ru"])("%s report translates headings, notes, metrics and keeps save data", async locale => {
    await language(locale);
    const data = result([country("GER")]);
    const original = JSON.stringify(data);
    await act(async () => root.render(<SingleSaveReport result={data}
      context={{ fileName, analysisHash: entry.hash, playerCountryTag: "GER" }} onBack={() => {}} />));
    const headings = [...container.querySelectorAll("h1,h2")].map(element => element.textContent);
    expect(headings).toContain(locale === "ru" ? "Germany — отчёт о сохранении" : "Germany Save Report");
    expect(headings).toContain(locale === "ru" ? "Сводка снимка" : "Snapshot summary");
    expect(headings).toContain(locale === "ru" ? "Обзор мира" : "World Overview");
    expect(headings).toContain(locale === "ru" ? "Промышленность" : "Industry");
    expect(container.textContent).toContain(fileName);
    expect(container.textContent).toContain("GER");
    expect(container.textContent).toContain(data.game_date);
    expect(JSON.stringify(data)).toBe(original);
    await language(locale === "ru" ? "en" : "ru");
    expect(container.querySelector("#world-overview-title")!.textContent).toBe(locale === "ru" ? "World Overview" : "Обзор мира");
    expect(container.textContent).toContain(fileName);
  });
  test("report fallbacks translate without inferring a player country", async () => {
    await act(async () => root.render(<SingleSaveReport result={result([country("GER")])}
      context={{ fileName, analysisHash: null, playerCountryTag: null }} onBack={() => {}} />));
    expect(container.querySelector("h1")!.textContent).toBe("Save Analysis Report");
    await language("ru");
    expect(container.querySelector("h1")!.textContent).toBe("Отчёт об анализе сохранения");
    expect(container.textContent).toContain("Страна игрока недоступна");
    expect(container.textContent).toContain("показаны мировые итоги");
  });
  test("recent actions, hints and storage summary switch language with filenames unchanged", async () => {
    await renderHistory();
    for (const locale of ["en", "ru", "en"]) {
      await language(locale);
      expect(container.textContent).toContain(locale === "ru" ? "Недавние анализы" : "Recent Analyses");
      expect(container.textContent).toContain(locale === "ru" ? "2 сохранённых результата" : "2 stored results");
      expect(container.textContent).toContain(locale === "ru" ? "1 известная кампания" : "1 known campaign");
      const actions = [...container.querySelectorAll<HTMLButtonElement>(".analyzer-recent-actions button")];
      expect(actions).toHaveLength(4);
      for (const button of actions) {
        expect(button.getAttribute("aria-label")!.startsWith(button.textContent!.trim())).toBe(true);
        expect(button.getAttribute("aria-label")).toContain(fileName);
      }
      expect(container.querySelector(".analyzer-recent-name")!.textContent).toBe(fileName);
      expect(container.querySelector(".analyzer-recent-result")!.getAttribute("title"))
        .toBe(locale === "ru" ? "Сохранённый анализ можно открыть." : "Saved analysis can be opened.");
    }
  });
  test("opening and pin/unpin accessible names follow visible state and messages update with language", async () => {
    await renderHistory(entry.hash);
    await language("ru");
    const open = container.querySelector<HTMLButtonElement>(".analyzer-recent-open")!;
    expect(open.disabled).toBe(true);
    expect(open.getAttribute("aria-label")).toBe(`Открываем… ${fileName}`);
    await renderHistory();
    await click('button:has([data-recent-icon="pin"])');
    expect(container.textContent).toContain("Анализ закреплён.");
    const pin = container.querySelector<HTMLButtonElement>('button:has([data-recent-icon="pin"])')!;
    expect(pin.textContent).toBe("Открепить");
    expect(pin.getAttribute("aria-label")).toBe(`Открепить анализ ${fileName}`);
    await language("en");
    expect(container.textContent).toContain("Analysis pinned.");
    expect(pin.getAttribute("aria-label")).toBe(`Unpin analysis ${fileName}`);
    expect(vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "PATCH")?.[1]?.body)
      .toBe(JSON.stringify({ pinned: true }));
  });
  test("storage confirmation localizes pins, public links and acknowledgement without changing dates", async () => {
    await renderStorage();
    await click('.analyzer-storage-management summary');
    await click('.analyzer-storage-actions button');
    const dialog = container.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("2 analyses");
    expect(dialog.textContent).toContain("1 active public link will remain available");
    await language("ru");
    expect(dialog.textContent).toContain("2 анализа");
    expect(dialog.textContent).toContain("1 активная публичная ссылка останется доступной");
    expect(dialog.textContent).toContain("также будет удалён 1 закреплённый анализ");
    expect(dialog.textContent).toContain("1936.2.1 → 1950.11.1");
    expect(dialog.textContent).toContain("Germany (GER)");
  });
  test("storage load failure updates language after failure", async () => {
    failStorage = true;
    await renderStorage();
    expect(container.textContent).toContain("Local storage information could not be loaded");
    await language("ru");
    expect(container.textContent).toContain("Не удалось загрузить сведения о локальном хранилище");
    expect(container.querySelector("[role='alert'] button")!.textContent).toBe("Повторить");
  });
  test("storage cleanup failure updates language and preserves the confirmation", async () => {
    failCleanup = true;
    await renderStorage();
    await click('.analyzer-storage-management summary');
    await click('.analyzer-storage-actions button:last-child');
    await click('.storage-confirm-actions .analyzer-storage-destructive');
    expect(container.querySelector('[role="dialog"]')!.textContent).toContain("Stored analyses could not be deleted");
    await language("ru");
    expect(container.querySelector('[role="dialog"]')!.textContent).toContain("Не удалось удалить сохранённые анализы");
  });
  test.each([0, 1, 2, 5, 21])("Russian storage plural forms reflect count %s", async count => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ ...storageStatus, persistedAnalysisCount: count }, bound));
    await language("ru");
    await renderStorage();
    const ending = count === 1 || count === 21 ? "сохранённый результат" : count === 2 ? "сохранённых результата" : "сохранённых результатов";
    expect(container.textContent).toContain(`${count} ${ending}`);
  });
  test("division browser updates its placeholder, count and accessible row name while preserving raw names", async () => {
    const division = { countryTag: "GER", divisionRef: { type: 1, id: 42 }, divisionTemplateRef: { type: 2, id: 7 },
      overrideName: "Division_RAW_42", currentManpower: 0, requiredManpower: 0, missingManpower: 0,
      provinceId: 7, supplyRatio: 1, expeditionaryOwnerTag: "D04", complete: true } as DivisionSummary;
    const template = { name: "Template_RAW_7", role: "infantry_RAW" } as DivisionTemplateCatalogEntry;
    await act(async () => root.render(<DivisionTable divisions={[division]} templateByRef={new Map([["2:7", template]])}
      assignedRefs={new Set()} selectedDivisionKey={null} onSelectDivision={() => {}} />));
    expect(container.querySelector("input")!.placeholder).toBe("Division or template name");
    await language("ru");
    expect(container.querySelector("input")!.placeholder).toBe("Название дивизии или шаблона");
    expect(container.textContent).toContain("Показано дивизий: 1 из 1");
    expect(container.querySelector("tbody tr")!.getAttribute("aria-label")).toBe("Просмотреть Division_RAW_42");
    for (const raw of ["Division_RAW_42", "Template_RAW_7", "infantry_RAW", "D04"]) expect(container.textContent).toContain(raw);
    await act(async () => {
      const input = container.querySelector("input")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "missing");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("Нет дивизий, соответствующих текущим фильтрам.");
    await language("en");
    expect(container.textContent).toContain("No divisions match the current filters.");
  });
});
