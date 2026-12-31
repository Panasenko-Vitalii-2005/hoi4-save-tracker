# Campaign Briefing V1

**Save Analyzer → Campaign Briefing** converts the currently open analysis into Markdown. The tab works with new results, reopened results and analyses opened through an existing share link. Settings control the selected country, section list and detail level. The preview and clipboard use the same text in the current interface language.

Compact shows core counts, the same factory estimates and dockyard assignments as War Industry, saved resource balances and up to five named stockpile entries ranked by absolute balance. Detailed adds physical industry in owned states, dockyard and division breakdowns, saved resource-ledger contributions and all stockpile entries with catalog names. Unavailable sections are listed below the preview. Some fields within an available section may also be absent.

## Metric sources

| Metric | Analysis source | Unit and meaning | Availability |
| --- | --- | --- | --- |
| Game date | `game_date` | In-game calendar date | Recognized dates only |
| Country name and tag | Tags in the country, division, economy, stockpile or ideology summaries, plus the app's country-name catalog | Tag and standard catalog name | Unmapped countries show their tag |
| Game version | Root `version`, already read into `SaveComparisonContext` | Numeric version components | On new analyses and reopened private results with recognized version metadata |
| Physical factories and dockyards in owned states | `by_country.{civilianFactories,militaryFactories,dockyards}` from parsed state buildings by owner | Building levels including damaged levels. Total is the sum of the three counts | Detailed, or when Compact has no capacity figures. A zero requires evidence that state industry was read |
| Effective civilian and military factories | `by_country.{effectiveCivilianFactories,effectiveMilitaryFactories}` | Factory estimates from the analyzer's effective-industry calculation | Present estimates, including confirmed zeroes |
| Dockyard assignments | `by_country.dockyardAssignments` | Saved slots assigned to production and refit, or used for repair | Combined count with both components known. Detailed shows each known component |
| Divisions | `divisionSummaries[].divisionCount`, with `by_country.divisions` as fallback | Recorded divisions in that country scope | Structured count when present, otherwise the positive legacy count |
| Aircraft and ships | `by_country.{aircraft,ships}` | Aircraft counted in serialized air wings and ships counted in task forces | Positive counts. Legacy zeroes lack coverage information |
| Personnel in divisions listed under this country | `divisionSummaries[].currentManpowerTotal` | People in divisions under `countries.<tag>.units`, including personnel contributed by other countries | Shown when all recorded divisions for the tag have a current value. A confirmed zero is preserved |
| Personnel contributed by this country | `by_country.manpowerInField` | People credited to this tag in `army_manpower_value.value.tag` across recorded divisions. This is the `manpowerInField` value in the analysis JSON export | Shown independently when positive. The legacy aggregate uses zero for missing contributors, so its zero is ambiguous |
| Required personnel, staffing and shortfalls | `divisionSummaries[].{requiredManpowerTotal,currentManpowerTotal,missingManpowerTotal}` | People required, current ÷ required as a percentage, and sum of shortages across individual divisions | Detailed, with complete coverage for each value. Staffing requires positive total need. Rounded percentages carry `≈` |
| Ruling ideology group | Direct `countries.<tag>.politics.ruling_party` in the existing structural country index | Recognized base-game ideology group | For new analyses with a recognized value |
| Resource balance | `economy.countrySummaries[].resources[].serializedBalance` | Signed balance in saved resource units for aluminium, rubber, tungsten, steel, chromium and coal | Present values, including zero |
| Resource ledger contributions | `serializedAvailableBeforeDemand`, `serializedProjectDemand`, `serializedProductionDemand` | Saved availability and demand in resource units | Detailed, independently for each present field |
| National stockpile | `stockpileSummaries[].definitions[].amount`, with app catalog labels | Signed equipment units by definition, including fractional values | Present finite amounts. Unnamed types and unresolved entries contribute counts of omitted records |

Markdown uses the current interface locale for punctuation and number grouping. Most values use up to two decimal places. Values smaller than `0.01` use significant digits so nonzero balances remain visible. Very small numbers use scientific notation. `≈` identifies meaningful display rounding. The stored values, sorting and calculations retain their original precision.

### Personnel attribution on the Soviet control save

The division summary groups by the enclosing country block and reads the first direct `army_manpower_value.value` record per parsed division. The JSON aggregate scans the recorded manpower entries by contributor tag across countries. On the control save, the whole difference for each country is accounted for by divisions with a foreign `expeditionary_owner` matching their manpower contributor tag.

| Country | Personnel in its listed divisions | JSON `manpowerInField` | Foreign contributors to its listed divisions |
| --- | ---: | ---: | --- |
| GER | 2,609,035 | 2,600,035 | SLO 9,000 in 1 division |
| SOV | 3,868,455 | 3,492,540 | SIK 194,480 in 19 divisions, MON 6,000 in 2, FIN 175,435 in 15 |
| SWI | 194,800 | 194,800 | None recorded |

## Data requiring more coverage

- The saved version number has no accompanying validated list of active mods in the analysis result. The country picker and Markdown use standard country and equipment names in the interface language. When a Russian translation is unavailable, the English catalog name is used.
- Stability, war support, free manpower, national mobilization potential and national fuel require validated country-level save fields and unit semantics. The existing division fuel values describe individual divisions.
- The result has no current-war roster, faction membership or authoritative list of allies and enemies. Bilateral casualties describe recorded war relations and do not establish current participation.
- A negative resource or stockpile balance is reported as a signed saved value. Runtime industrial shortages, replenishment needs and equipment production or consumption require independently validated metrics.
- Older results can lack ideology, Economy data or metadata. Where legacy fields conflate unavailable values with zero, the briefing omits the ambiguous values.

The clipboard export uses validated tags, dates and versions, numeric fields and catalog labels. Free-form save text and internal references are excluded. Generating the preview and copying it run in the browser against the authorized analysis result already displayed.

## Local acceptance

1. Start the development stack with `docker compose up --build` from the repository root. Open [localhost:8081](http://localhost:8081) and sign in with a local test account or register one.
2. In **Save Analyzer**, upload a text `.hoi4` save and wait for its result. To use the synthetic integration fixture, save the contents of the template literal in [campaign-briefing.fixture.ts](../client/tests/fixtures/campaign-briefing.fixture.ts) as `briefing.hoi4`.
3. Open **Campaign Briefing**. With the fixture, check `GER` has factory estimates of 8 civilian and 6 military, two assigned dockyards, zero rubber balance and a signed steel balance. Switch to `ENG` and verify zero military factories and zero deployed division personnel.
4. Switch to **Detailed**. For `GER`, verify 17 physical building levels in owned states, `≈88.89%` division staffing and the separate steel availability and demand values. Deselect **Industry** and verify its heading and counts disappear from the preview.
5. Choose **Copy Briefing** and paste into a text editor. Compare with the preview and verify the confirmation. Select only **International situation** and verify the unavailable state with Copy disabled.
6. Reopen the result from **Recent Analyses** and repeat the copy. Switch to Russian and check the translated controls and Markdown at a narrow viewport.

The [integration snapshot](../client/tests/campaign-briefing.test.tsx) contains the full generated Compact Markdown for the synthetic save.

See [Industrial metrics](industrial-metrics.md) for definitions and the Soviet control save acceptance steps.

## Comparative Campaign Briefing (V2)

Open **Save Analyzer → Compare Saves**, run a comparison, then expand **Comparative Campaign Briefing** in the results. Choose a country, detail level and categories. The initial country follows the comparison selection. The briefing picker includes countries found in either saved analysis. Dates, interval, country and comparison context accompany the selected categories.

Compact includes effective factories, assigned dockyards, divisions, aircraft, ships, personnel, staffing, resource balances and up to five named equipment balances. Equipment is ranked by the greatest absolute magnitude across its two balances and their difference. Detailed adds physical industry, separate dockyard assignments, required personnel and shortfalls, saved resource-ledger contributions and all named equipment balances. Physical industry is also available in Compact when capacity figures are missing or factory estimation rules differ.

| Case | Markdown behavior |
| --- | --- |
| Reverse order, same date or unknown date | Columns keep the selected Base and Target order. Changes use Target − Base. The interval is the unsigned difference between validated calendar dates. Same dates have a zero-day interval. With an unrecognized date, the interval is unavailable. |
| Missing data, legacy coverage or country in only one analysis | Known values are shown on their own side. N/A marks missing values and inapplicable changes. Legacy zeroes without evidence of coverage are treated as unavailable. |
| Zero baseline | The change in original units is available when both values are known. Relative change requires a positive baseline and nonnegative target. |
| Staffing | The displayed values are current ÷ required personnel, with complete coverage and positive required personnel. Changes are in percentage points. |
| Different factory estimation rules | The two estimates are displayed with no calculated difference. Dockyard assignments and physical industry use their existing metrics. |
| Signed resource and stockpile balances | Differences use the original units. Stockpile values are matched by exact equipment definition using Save Comparison. An absent definition has an unavailable balance. A negative stockpile balance marks a deficit in the saved data. Production, consumption and losses require independent data. |

The briefing loads the two authorized saved results when expanded and generates Markdown in the browser. Dates, rounded values and standard catalog labels are exported. The export excludes analysis hashes, file names, paths, raw equipment definitions and free-form save text. Country and equipment labels use the standard catalogs in English and Russian. Unmapped countries show their validated country tag. Equipment without a standard name is counted among the omitted entries.

### Local acceptance for V2

1. Start the local development stack with `docker compose up --build` and sign in at [localhost:8081](http://localhost:8081).
2. Create the two synthetic saves from the repository root with Node 22 and PowerShell. The script prints the temporary directory containing the files.

   ```powershell
   @'
   import { mkdtempSync, writeFileSync } from "node:fs";
   import { tmpdir } from "node:os";
   import { join } from "node:path";
   import { CAMPAIGN_BRIEFING_SAVE, CAMPAIGN_BRIEFING_TARGET_SAVE } from "./client/tests/fixtures/campaign-briefing.fixture.ts";

   const directory = mkdtempSync(join(tmpdir(), "hoi4-briefing-v2-"));
   writeFileSync(join(directory, "briefing-base.hoi4"), CAMPAIGN_BRIEFING_SAVE);
   writeFileSync(join(directory, "briefing-target.hoi4"), CAMPAIGN_BRIEFING_TARGET_SAVE);
   console.log(directory);
   '@ | node --disable-warning=ExperimentalWarning --input-type=module
   ```

3. Analyze both files. In **Compare Saves**, select `briefing-base.hoi4` as Base and `briefing-target.hoi4` as Target, then click **Compare**. Open the briefing and select Germany. Check the 10-day interval, military factories `6 → 9` with `+3` and `+50%`, aircraft `145 → 175`, ships `1 → 2`, and division staffing `≈88.89% → 100%` with `≈+11.11 pp`. Check steel `-2.75 → 3.5` and support equipment `-12.5 → 5`. Their relative changes should be N/A.
4. Switch to **Detailed**. Check physical industry `17 → 20`, personnel shortfall `1,000 → 0` and the towed artillery row `0 → 0`. Disable Industry and confirm its heading and rows disappear. Change the country and interface language, then copy and paste the Markdown into a text editor. It should match the preview and exclude the save filenames.
5. Swap the saves and compare again. Check that the interval stays at 10 days, the chronology warning appears and the military-factory change becomes `−3`. Compare the same save against itself and check the zero-day interval and same-analysis note.
6. Open either save through **Recent Analyses** and check the existing single-save **Campaign Briefing** tab and copy action.

Run the automated coverage from `client` with `npm test -- tests/comparative-briefing.test.tsx tests/campaign-briefing.test.tsx tests/analysis-comparison.test.tsx tests/change-highlights.test.tsx`.
