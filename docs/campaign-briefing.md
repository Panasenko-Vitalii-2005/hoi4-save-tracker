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
| Deployed land personnel | `divisionSummaries[].currentManpowerTotal`, with `by_country.manpowerInField` as fallback | People in the recorded divisions when every current value is known. The fallback reports recorded manpower by contributing country | Structured values preserve true zeroes. The contributor fallback requires a positive count |
| Required personnel, staffing and shortfalls | `divisionSummaries[].{requiredManpowerTotal,currentManpowerTotal,missingManpowerTotal}` | People required, current ÷ required as a percentage, and sum of shortages across individual divisions | Detailed, with complete coverage for each value. Staffing requires positive total need. Rounded percentages carry `≈` |
| Ruling ideology group | Direct `countries.<tag>.politics.ruling_party` in the existing structural country index | Recognized base-game ideology group | For new analyses with a recognized value |
| Resource balance | `economy.countrySummaries[].resources[].serializedBalance` | Signed balance in saved resource units for aluminium, rubber, tungsten, steel, chromium and coal | Present values, including zero |
| Resource ledger contributions | `serializedAvailableBeforeDemand`, `serializedProjectDemand`, `serializedProductionDemand` | Saved availability and demand in resource units | Detailed, independently for each present field |
| National stockpile | `stockpileSummaries[].definitions[].amount`, with app catalog labels | Signed equipment units by definition, including fractional values | Present finite amounts. Unnamed types and unresolved entries contribute counts of omitted records |

## Data requiring more coverage

- The saved version number has no accompanying validated list of active mods in the analysis result. Country and equipment names come from the existing app catalog.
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
