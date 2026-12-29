# Industrial metrics

## Sources and units

| Metric | Source | Meaning and availability |
| --- | --- | --- |
| Physical industry in owned states | State `owner` and `buildings.{industrial_complex,arms_factory,dockyard}.level` | Building levels by state owner, including damaged levels and states under another country's control. Country-level building entries are separate. Campaign Briefing shows physical counts in Detailed and when no capacity figures are available. |
| Physical industry in controlled states | State `controller`, defaulting to `owner` when omitted, and the same building levels | Building levels by controller, across own and foreign states. Useful for diagnosing occupation. Control alone does not establish access to every level. |
| Effective civilian and military factories | Existing `effectiveCivilianFactories` and `effectiveMilitaryFactories` | Factory-count estimates. The model uses controlled industry, healthy levels, occupation access, subject and other modeled contributions. Civilian estimates also include saved incoming trade factories. Both views display these estimates with their basis. |
| Owned contribution to factory estimates | Core industry under own control plus weighted industry in annexed non-core states under own control | State-level `owner`, `controller`, `cores`, occupation law and compliance. `ownedCivilianFactories` is the nominal own contribution. The effective estimate uses its healthy counterpart. |
| Foreign occupation and other building credits | Controlled foreign states, and separately `countries.<tag>.buildings` | Estimated foreign occupation access and saved country-level building credits. The legacy DTO fields `occupiedCivilianFactories` and `occupiedMilitaryFactories` also include country-level entries. |
| Trade contribution | Saved outbound export records' `lended_cic` | Incoming civilian factory assignments recorded with resource exports. This is a contribution to estimated capacity. |
| Damage | Building `healthy_levels` when present. The parser uses `level` when `healthy_levels` is omitted | Physical building counts use all levels. Healthy CIV/MIL levels feed estimated industrial capacity. |
| Assigned dockyards | Direct `production.{naval_lines,ship_refit_lines}.active_factories` and `strategic_navy.num_used_dockyards` | Saved slots assigned to construction, refit and repair. An explicit zero or an observed empty production queue is valid. A missing or unreadable component leaves the combined total unavailable. |

Occupation law precedence is `occupation_law_list[state]` followed by `occupation_status.default_law`. The model retains its base access, compliance, threshold bonus and rounding rules. The base game's `common/occupation_laws/occupation_laws.txt` confirms `local_factories = 0.2` for Liberated Workers and confirms the zero modifiers encoded for the supported laws. A named law with an unverified coefficient suppresses the affected capacity estimates. Game installation data was used for verification. Runtime parsing uses the save and the app's supported coefficients.

## Soviet control save

The save header records **1941.7.12.4**, version **1.20.2.1**. A fresh run of the Task 11 parser reproduced the initial application values.

| Metric | Task 11 War Industry | Task 11 Briefing Compact | Updated War Industry and Compact | HOI4 Factories tooltip | Updated Briefing Detailed physical counts |
| --- | ---: | ---: | ---: | ---: | ---: |
| Civilian factories | 230 | 223 | 242 estimated | 242/242 | 223 |
| Military factories | 226 | 244 | 231 estimated | 231/231 | 244 |
| Dockyards | 7 | 8 | 7 assigned | 7/7 | 8 |

- The 223 civilian building levels comprise 162 core levels under Soviet control, 59 annexed non-core levels under Soviet control and 2 levels controlled by another country. Physical levels are intact in the inspected states. The country-wide law is Liberated Workers, with no state-level Soviet overrides in the file. Applying its saved-default modifier changes the estimated annexed contribution from 22 to 34. The recalculated own contribution is `162 + 34 = 196`. The 8 country-level civilian building credits and 38 factories recorded from trade bring the estimate to `196 + 8 + 38 = 242`. The 8 saved credits are under the country block. They should not be interpreted as a count of foreign state buildings.
- The 244 military building levels comprise 216 Soviet-controlled core levels, 27 Soviet-controlled annexed non-core levels and 1 level under foreign control. Applying the default law changes the model's annexed contribution from 10 to 15, yielding `216 + 15 = 231`. Independently, the 12 saved military production lines report 231 active factories in total.
- Eight physical dockyard levels are in Soviet-owned states, including two in annexed non-core states. The direct naval lines report seven assigned slots and the repair counter is explicitly zero. This confirms the tooltip's in-use count. The game's available dockyard denominator has not been independently derived.
- The saved `production.energy_production_cost` confirms 482 coal. Applying the installed game's 9 energy per coal to 482, plus the displayed base 10, is consistent with 4,348 generated. Energy demand and the effect of arbitrary modifiers on the game's live tooltip have not been reconstructed. Factory totals are still labeled as estimates.

## Existing analyses and downstream consumers

War Industry, the overview table, country comparison, briefings, reports, trends and curated exports use the same metric projection. The factory ranking uses estimated CIV plus estimated MIL. Assigned dockyards are a separate series. The historical `effectiveDockyards` key in DTOs and exports is preserved. Curated views derive its value from saved assignments, with positive assignment counters recoverable from older analyses. The raw parser field still carries its legacy fallback for existing API consumers.

For curated JSON and CSV exports, `effectiveDockyards` uses units of assigned dockyards for naval production, refit and repair. This applies to country rows and world totals. In comparison exports it describes each endpoint and its delta. In trend exports the corresponding columns are `globalDockyards` and `countryDockyards`. Unknown assignment totals remain null in JSON and blank in CSV. JSON exports include a `metricDefinitions` entry with the label **Assigned dockyards**. Existing keys, CSV headers, values and export format version are preserved. The available dockyard maximum is a separate game metric.

The updated parser tags newly computed results with `industryAccountingVersion: 2`. Earlier analyses remain readable with their original factory estimates. The overview and briefing identify legacy estimates. Comparing old and new methods displays both estimates with no factory delta. Trends show mixed-method factory estimates as separate points, and intelligence avoids deriving factory changes across the method boundary. Exports include the method version where available. A fresh upload or analysis of the original file is required to recalculate an older result. Opening history and copying a briefing reuse the stored result.

## Local performance check

The same 80,744,374-byte Soviet file was parsed with validation enabled three times per revision in one Node process, alternating the revision order. Task 11 took 3.850, 3.509 and 3.696 seconds. Task 11A took 3.986, 3.597 and 3.849 seconds. The median changed from 3.696 to 3.849 seconds, an increase of about 4%. The ranges overlap. The input checksum and modification time matched before and after the runs.

## Repeat local acceptance

1. Open the local app on the Task 11A branch. Use **Save Analyzer → Analyze Save** to upload the supplied Soviet `.hoi4` again and select **Soviet Union (SOV)**. Verify the analyzed date is `1941.7.12`.
2. In **War Industry**, verify SOV has **242 civilian** and **231 military** in the estimate series, with **7 assigned dockyards**. In **Campaign Briefing → Compact**, verify the same three numbers and copy the text.
3. Switch to **Detailed**. Verify the additional physical counts **223 / 244 / 8** and repair assignments **0**. Check Country Comparison and the current-analysis export for the same estimate and assignment values.
4. Reopen a separately retained analysis made with Task 11, if available. Verify the legacy explanation and compare it with the freshly analyzed result. The comparison displays both factory estimates without treating the difference in methods as a campaign change.
