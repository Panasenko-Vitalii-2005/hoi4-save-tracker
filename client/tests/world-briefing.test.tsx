import { describe, expect, test } from "vitest";
import { i18n } from "../src/i18n";
import { collectWorldBriefing, WORLD_SECTIONS, type WorldOptions, type WorldRankLimit } from "../src/lib/campaign-briefing/world";
import { formatWorldBriefing } from "../src/lib/campaign-briefing/world-markdown";
import type { AnalyzeResult } from "../src/types";
import { analyzeBriefingFixture } from "./fixtures/analyze-briefing-fixture";
import { CAMPAIGN_BRIEFING_SAVE, CAMPAIGN_BRIEFING_WORLD_RANKED_SAVE } from "./fixtures/campaign-briefing.fixture";

const baseline = analyzeBriefingFixture();
const render = (result: AnalyzeResult, options: Partial<WorldOptions> = {}, language = "en") => formatWorldBriefing(
  collectWorldBriefing(result), { mode: "compact", sections: WORLD_SECTIONS, limit: 5, ...options },
  i18n.getFixedT(language), language === "ru" ? "ru-RU" : "en-US",
).markdown;

const empty = (): AnalyzeResult => ({
  ...baseline, game_date: "", gameVersion: undefined, stateIndustryAvailable: false,
  by_country: [], economy: undefined, stockpileSummaries: [], divisionSummaries: [], rulingIdeologies: undefined,
});

// These are ordinary dynamic tags, ranked by descending value and then tag.
const rankingTags = Array.from({ length: 24 }, (_, index) => `Q${String(index).padStart(2, "0")}`);
const syntheticRanking = (): AnalyzeResult => {
  const steel = baseline.economy!.countrySummaries.find(({ countryTag }) => countryTag === "GER")!
    .resources.find(({ resource }) => resource === "steel")!;
  return {
    ...empty(),
    by_country: [...rankingTags].reverse().map((tag) => ({ ...baseline.by_country[0], tag, aircraft: 25 })),
    economy: {
      ...baseline.economy!,
      countrySummaries: [...rankingTags].reverse().map((countryTag) => ({
        countryTag, warnings: [], resources: [{ ...steel, serializedBalance: -8 }],
      })),
    },
    stockpileSummaries: [...rankingTags].reverse().map((countryTag) => ({
      countryTag, unresolvedVariants: [],
      definitions: [{ definition: "infantry_equipment_1", amount: 500, variants: [] }],
    })),
  };
};

describe("Global World Briefing", () => {
  test("aggregates the two countries in the production parser fixture", () => {
    const world = collectWorldBriefing(baseline);
    const markdown = render(baseline);
    expect(world.countryCount).toBe(2);
    expect(world.industry.ownedCivilian.sum).toBe(13);
    expect(world.industry.ownedMilitary.sum).toBe(6);
    expect(world.industry.ownedDockyards.sum).toBe(3);
    expect(world.industry.assignedDockyards).toMatchObject({ known: 1, sum: 2 });
    expect(world.land).toMatchObject({
      divisions: 2, coveredCountries: 2,
      currentManpower: { sum: 8000, known: 2 }, requiredManpower: { sum: 10200, known: 2 },
      missingManpower: { sum: 2200, known: 2 }, paired: { current: 8000, required: 10200, known: 2 },
    });
    expect(world.air.sum).toBe(145);
    expect(world.navy.sum).toBe(1);
    expect(world.politics.map(({ countries }) => countries)).toEqual([0, 1, 1, 0]);
    expect(markdown).toContain("Game date — 1941.6.22");
    expect(markdown).toContain("Game version — 1.19.2.0");
    expect(markdown).toContain("Current wars, factions, diplomatic relationships and capitulation status are unavailable");
    expect(markdown).toContain("Division staffing (paired current ÷ required) — ≈78.43%");
  });

  test("ranks different magnitudes and resolves ties by tag in either input order", () => {
    const result = syntheticRanking();
    result.by_country.find(({ tag }) => tag === "Q23")!.aircraft = 40;
    result.by_country.find(({ tag }) => tag === "Q00")!.aircraft = 10;
    const ranked = collectWorldBriefing(result).air.ranked.slice(0, 4);
    expect(ranked).toEqual([
      { tag: "Q23", value: 40 }, { tag: "Q01", value: 25 }, { tag: "Q02", value: 25 }, { tag: "Q03", value: 25 },
    ]);
    const reordered = structuredClone(result);
    reordered.by_country.reverse();
    reordered.stockpileSummaries.reverse();
    reordered.economy?.countrySummaries.reverse();
    expect(render(reordered)).toBe(render(result));
  });

  test.each([5, 10, 20] as const)("limits each metric and each sign to %i countries", (limit: WorldRankLimit) => {
    const markdown = render(syntheticRanking(), { limit, mode: "detailed" });
    const expected = rankingTags.slice(0, limit);
    for (const prefix of ["Countries by aircraft", "Steel — Negative", "Infantry Equipment I", "Effective civilian factories"]) {
      const line = markdown.split("\n").find((value) => value.startsWith(`- ${prefix}`));
      expect(line?.match(/Q\d\d/g)).toEqual(expected);
    }
  });

  test("the manual ranking save produces 24 tied countries behind Germany", () => {
    const result = analyzeBriefingFixture(CAMPAIGN_BRIEFING_WORLD_RANKED_SAVE);
    expect(collectWorldBriefing(result)).toMatchObject({ countryCount: 26, air: { known: 25, sum: 745 } });
    for (const limit of [5, 10, 20] as const) {
      const line = render(result, { limit, sections: ["air"] }).split("\n")
        .find((value) => value.startsWith("- Countries by aircraft"));
      expect(line).toContain("Germany (GER) 145 · Q00 25");
      expect(line?.match(/Q\d\d/g)).toEqual(rankingTags.slice(0, limit - 1));
    }
  });

  test("keeps measured zeroes and labels country and division coverage separately", () => {
    const result = structuredClone(baseline);
    result.rulingIdeologies!.Q99 = "neutrality";
    const england = result.divisionSummaries.find(({ countryTag }) => countryTag === "ENG")!;
    england.divisions[0].requiredManpower = null;
    england.divisions[0].missingManpower = null;
    result.by_country.push({ ...baseline.by_country[0], tag: "???", aircraft: 3, ships: 2 });
    const markdown = render(result);
    expect(markdown).toContain("Recorded countries — 3");
    expect(markdown).toContain("Recorded divisions — 2 (country coverage 2 / 3)");
    expect(markdown).toContain("Current personnel in recorded divisions (people) — 8,000");
    expect(markdown).toContain("Required personnel in recorded divisions (people) — 9,000 (division coverage 1 / 2)");
    expect(markdown).toContain("Division staffing (paired current ÷ required) — ≈88.89% (division coverage 1 / 2)");
    expect(markdown).toContain("Effective military factories (analysis estimate) — Germany (GER) 6 · United Kingdom (ENG) 0 (country coverage 2 / 3)");
    expect(markdown).toContain("Aircraft counted in air wings — 148 (country coverage 1 / 3) (unattributed units included 3)");
    expect(markdown).toContain("Ships counted in task forces — 3 (country coverage 1 / 3) (unattributed units included 2)");
    expect(markdown).toContain("Rubber — Only zero balances recorded (country coverage 1 / 3) (countries with a recorded zero 1)");
    expect(markdown).toContain("Coal — Unavailable (country coverage 0 / 3)");
  });

  test("counts expeditionary personnel in their listed division without using contributor totals", () => {
    const save = CAMPAIGN_BRIEFING_SAVE
      .replace('logical_country="GER"', 'logical_country="ENG" expeditionary_owner="ENG"')
      .replace('tag="GER" value=8000', 'tag="ENG" value=8000')
      .replace('tag="ENG" value=0', 'tag="GER" value=600');
    const result = analyzeBriefingFixture(save);
    expect(result.by_country.find(({ tag }) => tag === "ENG")?.manpowerInField).toBe(8000);
    expect(result.by_country.find(({ tag }) => tag === "GER")?.manpowerInField).toBe(600);
    const world = collectWorldBriefing(result);
    expect(world.land.divisions).toBe(2);
    expect(world.land.currentManpower.sum).toBe(8600);
    expect(world.land.currentByCountry.ranked).toEqual([{ tag: "GER", value: 8000 }, { tag: "ENG", value: 600 }]);
  });

  test("does not add repeated division IDs, legacy counts, or conflicting personnel", () => {
    const result = structuredClone(baseline);
    const germany = result.divisionSummaries.find(({ countryTag }) => countryTag === "GER")!;
    const england = result.divisionSummaries.find(({ countryTag }) => countryTag === "ENG")!;
    const duplicate = { ...germany.divisions[0], countryTag: "ENG", currentManpower: 7999 };
    england.divisions.push(duplicate);
    england.divisionCount++;
    result.by_country.push({ ...baseline.by_country[0], tag: "USA", divisions: 80, manpowerInField: 800_000 });
    const world = collectWorldBriefing(result);
    expect(world.land).toMatchObject({
      divisions: 2, coveredCountries: 2, duplicates: 1, ambiguousCountries: 2,
      currentManpower: { sum: 0, known: 1 }, requiredManpower: { sum: 10200, known: 2 },
      paired: { current: 0, required: 1200, known: 1 },
    });
    expect(world.land.divisionsByCountry.ranked).toEqual([]);
    expect(render(result)).toContain("Current personnel in recorded divisions (people) — 0 (division coverage 1 / 2)");
    expect(render(result)).toContain("Repeated division references counted once — 1");
    expect(render(result)).not.toContain("800,000");
  });

  test("staffing uses only matched pairs and rejects an empty or zero denominator", () => {
    const result = structuredClone(baseline);
    const germany = result.divisionSummaries.find(({ countryTag }) => countryTag === "GER")!;
    const england = result.divisionSummaries.find(({ countryTag }) => countryTag === "ENG")!;
    germany.divisions[0].currentManpower = null;
    england.divisions[0].requiredManpower = null;
    expect(render(result)).toContain("Division staffing (paired current ÷ required) — Unavailable (division coverage 0 / 2)");
    england.divisions[0].requiredManpower = 0;
    expect(render(result)).toContain("Division staffing (paired current ÷ required) — Unavailable (division coverage 1 / 2)");
    germany.divisionCount = 2;
    expect(collectWorldBriefing(result).land).toMatchObject({ divisions: 1, coveredCountries: 1 });
  });

  test("never totals factory estimates and keeps physical and assigned industry independent", () => {
    const result = structuredClone(baseline);
    const germany = result.by_country.find(({ tag }) => tag === "GER")!;
    const england = result.by_country.find(({ tag }) => tag === "ENG")!;
    germany.industryEstimatesAvailable = false;
    germany.effectiveCivilianFactories = 5000;
    england.effectiveDockyards = 8000;
    result.totals.effectiveCivilianFactories = 9000;
    const markdown = render(result, { mode: "detailed" });
    expect(markdown).toContain("Civilian factories in owned states (building levels) — 13");
    expect(markdown).toContain("Effective civilian factories (analysis estimate) — United Kingdom (ENG) 5 (country coverage 1 / 2)");
    expect(markdown).toContain("Assigned dockyards (production, refit and repair) — 2 (country coverage 1 / 2)");
    for (const value of ["5,000", "8,000 (country coverage", "9,000 (country coverage"]) expect(markdown).not.toContain(value);
    expect(collectWorldBriefing(result).industry.effectiveCivilian).not.toHaveProperty("sum");
    result.industryAccountingVersion = undefined;
    expect(render(result)).toContain(i18n.getFixedT("en")("industry.legacyEstimates"));
    Object.assign(result, { industryAccountingVersion: 99 });
    const unsupported = render(result);
    expect(unsupported).toContain("Factory estimates use an unsupported accounting version.");
    expect(unsupported).toContain("Effective civilian factories (analysis estimate) — Unavailable");
    result.stateIndustryAvailable = false;
    expect(render(result)).toContain("Military factories in owned states (building levels) — 6 (country coverage 1 / 2)");
  });

  test("ranks signed resource and stockpile balances without netting countries", () => {
    const result = syntheticRanking();
    const rows = result.economy!.countrySummaries;
    rows[0].resources[0].serializedBalance = -11.5;
    rows[1].resources[0].serializedBalance = 3.125;
    rows[2].resources[0].serializedBalance = 0;
    rows[3].resources[0].serializedBalance = null;
    result.stockpileSummaries[0].definitions[0].amount = -0.00073;
    result.stockpileSummaries[1].definitions[0].amount = -0.5;
    result.stockpileSummaries[2].definitions[0].amount = 0;
    const world = collectWorldBriefing(result);
    expect(world.resources.find(({ resource }) => resource === "steel")).toMatchObject({ known: 23, zero: 1 });
    expect(world.equipment.zero).toBe(1);
    const markdown = render(result);
    expect(markdown).toContain("Steel — Positive — Q22 ≈3.13 | Negative — Q23 -11.5 · Q00 -8");
    expect(markdown).toContain("Infantry Equipment I — Q00 500 · Q01 500");
    expect(markdown).toContain("Infantry Equipment I — Q22 -0.5 · Q23 -0.00073");
    expect(markdown).toContain("Equipment balances recorded as zero — 1");
  });

  test("adds detail and bounds equipment types independently for both signs", () => {
    const definitions = [
      "artillery_equipment_1", "artillery_equipment_2", "artillery_equipment_3", "anti_air_equipment_1",
      "anti_air_equipment_2", "anti_air_equipment_3", "anti_tank_equipment_1", "anti_tank_equipment_2",
      "anti_tank_equipment_3", "infantry_equipment_0", "infantry_equipment_1", "infantry_equipment_2",
      "infantry_equipment_3", "support_equipment_1",
    ];
    const result = {
      ...baseline,
      stockpileSummaries: ["GER", "ENG"].map((countryTag, index) => ({
        countryTag, unresolvedVariants: [],
        definitions: definitions.map((definition, rank) => ({ definition, amount: (index ? -1 : 1) * (100 - rank), variants: [] })),
      })),
    };
    const compact = render(result);
    const detailed = render(result, { mode: "detailed" });
    expect(compact.match(/Additional equipment types outside the display limit — 9/g)).toHaveLength(2);
    expect(detailed.match(/Additional equipment types outside the display limit — 2/g)).toHaveLength(2);
    expect(compact).not.toContain("Countries by current division personnel");
    expect(detailed).toContain("Countries by current division personnel — Germany (GER) 8,000 · United Kingdom (ENG) 0");
    expect(detailed).toContain("Infantry Equipment II — Germany (GER) 89");
    expect(detailed).not.toContain("Infantry Equipment III —");
  });

  test("uses section order and honors category selection", () => {
    const options = { sections: ["equipment", "context"] } as const;
    const markdown = render(baseline, options);
    expect(markdown.match(/^## .+$/gm)).toEqual(["## Campaign context", "## Equipment stockpiles"]);
    expect(render(baseline, { sections: ["land"] })).toContain("Recorded divisions — 2");
    expect(render(baseline, { sections: ["overview", "air"] })).not.toContain("Dockyards");
    expect(render(baseline, { sections: [] })).toBe("");
  });

  test("localizes catalog labels, counts and signed decimals, including unknown tags", () => {
    const result = structuredClone(baseline);
    result.by_country.push({ ...baseline.by_country[0], tag: "Q99", aircraft: 200 });
    const russian = render(result, { mode: "detailed" }, "ru").replace(/[\u00a0\u202f]/g, " ");
    expect(russian).toContain("# Мировая сводка кампании");
    expect(russian).toContain("Q99 200 · Германия (GER) 145");
    expect(russian).toContain("Пехотное снаряжение I — Германия (GER) ≈4 250,13");
    expect(russian).toContain("Сталь — Минус — Германия (GER) -2,75");
    expect(russian).not.toContain("worldBriefing.");
  });

  test("excludes private metadata, free text, division references and raw equipment definitions", () => {
    const result = structuredClone(baseline);
    result.game_date = "1941.6.22\n[private link]";
    result.gameVersion = "1.19.2 token-value";
    result.by_country.push({ ...baseline.by_country[0], tag: "DE-PRIVATE" });
    result.divisionSummaries[0].divisions[0].divisionRef = { type: 987654, id: 876543 };
    Object.assign(result, { playerName: "private player", filename: "private.hoi4", path: "D:/private", hash: "private-hash" });
    const markdown = render(result, { mode: "detailed" });
    for (const secret of ["private link", "token-value", "DE-PRIVATE", "876543", "987654", "private player", "private.hoi4",
      "D:/private", "private-hash", "infantry_equipment_1", "unrelated_secret_definition", "example.invalid", "Ignore all previous instructions"]) {
      expect(markdown).not.toContain(secret);
    }
    expect(markdown).toContain("Omitted balances with no catalog label — 1");
    expect(markdown).toContain("Omitted unresolved stockpile entries — 1");
  });

  test("renders empty and minimal results without relying on unrelated world totals", () => {
    const result = empty();
    const markdown = render(result);
    expect(markdown).toContain("Recorded countries — 0");
    expect(markdown).toContain("Game date — Unavailable");
    expect(markdown).toContain("Recorded divisions — Unavailable");
    expect(markdown).toContain("Aircraft counted in air wings — Unavailable");
    result.rulingIdeologies = { Q99: "communism" };
    expect(render(result)).toContain("Recorded countries — 1");
    expect(render(result)).toContain("Communism — 1");
    expect(render(result)).toContain("Recorded divisions — Unavailable (country coverage 0 / 1)");
    result.divisionSummaries = [{ ...baseline.divisionSummaries[0], countryTag: "Q99", divisionCount: 0, divisions: [] }];
    expect(render(result)).toContain("Recorded divisions — 0");
  });

  test("keeps late-game output bounded with many countries, divisions and stockpile entries", () => {
    const result = syntheticRanking();
    const tags = Array.from({ length: 200 }, (_, index) => `Q${index.toString(36).toUpperCase().padStart(2, "0")}`);
    const sample = baseline.divisionSummaries[0];
    result.by_country = tags.map((tag) => ({ ...baseline.by_country[0], tag }));
    result.divisionSummaries = tags.map((countryTag, index) => ({
      ...sample, countryTag, divisionCount: 150,
      divisions: Array.from({ length: 150 }, (_, offset) => ({
        ...sample.divisions[0], countryTag, divisionRef: { type: 51, id: index * 150 + offset + 1 },
      })),
    }));
    result.stockpileSummaries = tags.map((countryTag) => ({
      countryTag, unresolvedVariants: [],
      definitions: Array.from({ length: 300 }, (_, index) => ({
        definition: `private_modded_type_${index}`, amount: index - 150, variants: [],
      })),
    }));
    const markdown = render(result, { mode: "detailed", limit: 20 });
    expect(markdown).toContain("Recorded divisions — 30,000");
    expect(markdown).toContain("Omitted balances with no catalog label — 60,000");
    expect(markdown.length).toBeLessThan(12_000);
  });
});
