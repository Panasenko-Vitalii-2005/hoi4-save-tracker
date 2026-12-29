import type { EconomyAnalysis } from "./economy";

export interface RecentAnalysis {
  hash: string;
  fileName: string;
  fileSizeBytes: number | null;
  analyzedAt: string;
  gameDate: string;
  countryCount: number;
  divisionCount: number;
  shipCount: number;
  navalLossCount: number;
  manpowerInField?: number | null;
  aircraftCount?: number | null;
  hasPersistedResult: boolean;
  pinned: boolean;
  campaignId?: string | null;
  playerCountryTag?: string | null;
}

export interface AnalysisStorageCampaign {
  campaignId: string;
  playerCountryTag: string | null;
  analysisCount: number;
  persistedAnalysisCount: number;
  pinnedAnalysisCount: number;
  sharedAnalysisCount: number;
  resultBytes: number;
  firstGameDate: string | null;
  latestGameDate: string | null;
}

export type AnalysisStorageUserUsage =
  | {
      status: "available";
      logicalBytes: number;
      artifactCount: number;
      missingCount: number;
    }
  | { status: "unavailable" };

export type UnpinnedDeletionPreview = Pick<
  AnalysisStorageCampaign,
  "analysisCount" | "pinnedAnalysisCount" | "sharedAnalysisCount"
> & { confirmation: string; shareStatusReliable: boolean };

export type CampaignDeletionPreview = Omit<
  AnalysisStorageCampaign,
  "persistedAnalysisCount" | "resultBytes"
> & UnpinnedDeletionPreview;

export interface AnalysisStorageStatus {
  storageAccounting: "owned_logical_artifacts";
  storageLimitScope: "global_physical_artifacts";
  recentAnalysisCount: number;
  persistedAnalysisCount: number;
  persistedResultBytes: number;
  userUsage?: AnalysisStorageUserUsage;
  maxPersistedResultBytes: number;
  knownCampaignCount: number;
  unknownCampaignAnalysisCount: number;
  pinnedAnalysisCount: number;
  unpinnedAnalysisCount: number;
  sharedAnalysisCount: number;
  cleanupEligibleCount: number;
  shareStatusReliable: boolean;
  campaigns: AnalysisStorageCampaign[];
}

export interface AnalysisStorageMutationResult {
  deletedCount: number;
  items: RecentAnalysis[];
  storage: AnalysisStorageStatus | null;
}

export interface SaveRecord {
  real_time: string;
  game_date: string | null;
  file_size_bytes: number;
  file_size_mb: number;
  write_duration_seconds: number;
  write_speed_mb_per_sec: number | null;
  cpu_avg: number | null;
  cpu_max: number | null;
  ram_avg: number | null;
  ram_max: number | null;
  resource_samples: number;
  divisions: number;
  army_groups: number;
  ships: number;
  planes: number;
  active_countries: number;
  parse_seconds: number;
  interval_seconds: number | null;
  interval_human: string | null;
  game_days_passed: number | null;
  seconds_per_game_day: number | null;
  soldiers_by_country?: Record<string, SoldiersEntry> | null;
}
export interface SoldiersEntry {
  divisions: number;
  manpower: number;
  avg_manpower: number;
}
export interface SoldiersApiResponse {
  tags: string[];
  timeline: SoldiersTimelineEntry[];
  latest_ranked: (SoldiersEntry & { tag: string })[];
}
export interface SoldiersTimelineEntry {
  game_date: string | null;
  real_time: string | null;
  [tag: string]: SoldiersEntry | string | null;
}

/**
 * Single source-of-truth model for per-country statistics.
 * Adding a new metric: add it here → fill in the parser → consume in UI.
 */
export interface CountryWarCasualties {
  opponentTag: string;
  startDate: string | null;
  role: "first" | "second";
  casualties: number;
}

export interface CountryStats {
  tag: string;
  // Land forces
  divisions: number;
  manpowerInField: number; // active manpower from army_manpower_value
  manpowerCasualties: number | null;
  warCasualties: CountryWarCasualties[];
  calculatedWarCasualtiesTotal?: number;
  // Air force
  aircraft: number; // planes in air_wing_pool
  // Navy
  ships: number; // ship= entries in task_forces
  // Industry
  militaryFactories: number;
  civilianFactories: number;
  dockyards: number;

  occupiedMilitaryFactories: number;
  subjectMilitaryFactories: number;
  effectiveOwnMilitaryFactories: number;
  effectiveMilitaryFactories: number;

  subjectCivilianFactories: number;
  occupiedCivilianFactories: number;
  ownedCivilianFactories: number;
  tradeCivilianFactories: number;
  effectiveCivilianFactories: number;

  shipProductionDockyards: number;
  repairDockyards: number;
  dockyardAssignments?: { production: number | null; repair: number | null };
  industryEstimatesAvailable?: boolean;
  effectiveDockyards: number;
}

export interface ParsedWarCasualties {
  firstTag: string | null;
  secondTag: string | null;
  startDate: string | null;
  firstCasualties: number | null;
  secondCasualties: number | null;
  parentTag: string | null;
  sourceOffset: number;
  wargoalIds: number[];
}

export interface NavalLossTypeCount {
  definition: string;
  count: number;
}

export interface NavalLossAttribution {
  role: "primary_observed" | "assistant" | "alternative" | "unresolved";
  killerName: string | null;
  killerCountryTag: string | null;
}

export interface NavalLossEvent {
  sunkShip: {
    name: string | null;
    countryTag: string | null;
    definition: string | null;
  };
  event: {
    date: string | null;
  };
  attributions: NavalLossAttribution[];
}

export interface CountryNavalLossSummary {
  countryTag: string | null;
  totalLost: number;
  byType: NavalLossTypeCount[];
}

export interface CreditedKillerShipIdentity {
  id: number;
  type: number;
}

export interface CreditedKillerShip {
  name: string | null;
  definition: string | null;
  identity: CreditedKillerShipIdentity | null;
}

export interface CreditedNavalKill {
  eventId: string;
  sunkShip: {
    countryTag: string | null;
    name: string | null;
    definition: string | null;
  };
  event: {
    date: string | null;
  };
  killerCountryTag: string;
  killerShip: CreditedKillerShip | null;
  shipCreditResolved: boolean;
}

export interface CountryNavalKillSummary {
  countryTag: string;
  creditedKills: number;
  byVictimType: NavalLossTypeCount[];
}

export interface NavalKillerShipSummary {
  countryTag: string;
  shipId: CreditedKillerShipIdentity;
  shipName: string | null;
  shipDefinition: string | null;
  creditedKills: number;
}

export interface EquipmentRef {
  id: number;
  type: number;
}

export interface StockpileVariantSummary {
  equipmentRef: EquipmentRef;
  definition: string;
  variantName: string | null;
  amount: number;
  version: number | null;
  creatorTag: string | null;
  originTag: string | null;
  obsolete: boolean;
}

export interface UnresolvedStockpileVariantSummary {
  equipmentRef: EquipmentRef | null;
  amount: number;
}

export interface StockpileDefinitionSummary {
  definition: string;
  amount: number;
  variants: StockpileVariantSummary[];
}

export interface CountryStockpileSummary {
  countryTag: string;
  definitions: StockpileDefinitionSummary[];
  unresolvedVariants: UnresolvedStockpileVariantSummary[];
}

/** Legacy positive-saved-need diagnostic, not an authoritative shortage. */
export interface ProductionResourceShortage {
  resource: string | null;
  /** Saved nominal demand, not current supply. */
  amount: number | null;
  /** Raw saved diagnostic; runtime meaning is unverified. */
  need: number;
}

export interface MilitaryProductionLineSummary {
  countryTag: string;
  lineRef: EquipmentRef | null;
  equipmentRef: EquipmentRef | null;
  equipmentDefinition: string | null;
  variantName: string | null;
  version: number | null;
  creatorTag: string | null;
  originTag: string | null;
  obsolete: boolean | null;
  priority: number | null;
  requestedFactories: number | null;
  activeFactories: number | null;
  queuedFactories: number | null;
  damagedFactories: number | null;
  effectiveActiveFactories: number;
  effectiveQueuedFactories: number;
  effectiveDamagedFactories: number;
  /** Legacy name: saved speed / cost, not verified realized output. */
  currentItemsPerDay: number | null;
  progressFraction: number | null;
  activeEfficiencyAverage: number | null;
  activeEfficiencyMin: number | null;
  activeEfficiencyMax: number | null;
  /** Legacy flag: any positive saved need entry, not runtime shortage. */
  hasResourceShortage: boolean;
  resourceShortages: ProductionResourceShortage[];
  industrialManufacturerRef: EquipmentRef | null;
  complete: boolean;
  warnings: string[];
}

export interface MilitaryProductionDefinitionSummary {
  equipmentDefinition: string;
  lineCount: number;
  requestedFactories: number;
  activeFactories: number;
  queuedFactories: number;
  damagedFactories: number;
  /** Complete sum of saved-derived rates; null if any line rate is unknown. */
  currentItemsPerDay: number | null;
  knownCurrentItemsPerDay: number;
  /** Saved-rate coverage only, not verified runtime output. */
  outputComplete: boolean;
  resourceShortageLineCount: number;
  lines: MilitaryProductionLineSummary[];
}

export interface CountryMilitaryProductionSummary {
  countryTag: string;
  lineCount: number;
  definitionCount: number;
  requestedFactories: number;
  activeFactories: number;
  queuedFactories: number;
  damagedFactories: number;
  resourceShortageLineCount: number;
  definitions: MilitaryProductionDefinitionSummary[];
  unresolvedLines: MilitaryProductionLineSummary[];
}

export interface DivisionEquipmentOccurrence {
  equipmentRef: EquipmentRef | null;
  amount: number | null;
}

export interface DivisionTemplateUnitSlot {
  unitType: string;
  x: number | null;
  y: number | null;
}

export interface DivisionTemplateCatalogEntry {
  templateRef: EquipmentRef;
  name: string | null;
  countryTag: string | null;
  originalTag: string | null;
  foreignTemplateTag: string | null;
  role: string | null;
  obsolete: boolean;
  obsoleteChangeDate: string | null;
  regiments: DivisionTemplateUnitSlot[];
  supportCompanies: DivisionTemplateUnitSlot[];
  regimentalSupport: DivisionTemplateUnitSlot[];
  complete: boolean;
}

export interface DivisionEquipmentCatalogEntry {
  equipmentRef: EquipmentRef;
  definition: string;
  name: string | null;
  version: number | null;
  maxVersion: number | null;
  parentEquipmentRef: EquipmentRef | null;
  creatorTag: string | null;
  originTag: string | null;
  obsolete: boolean;
  isFrame: boolean | null;
  designTeamRef: EquipmentRef | null;
}

export interface DivisionSummary {
  countryTag: string;
  divisionRef: EquipmentRef | null;
  logicalCountryTag: string | null;
  expeditionaryOwnerTag: string | null;
  overrideName: string | null;
  nameType: number | null;
  nameOrder: number | null;
  divisionTemplateRef: EquipmentRef | null;
  currentManpower: number | null;
  requiredManpower: number | null;
  currentManpowerTag: string | null;
  requiredManpowerTag: string | null;
  missingManpower: number | null;
  manpowerCompleteness: number | null;
  strength: number | null;
  organization: number | null;
  experience: number | null;
  equipment: DivisionEquipmentOccurrence[];
  provinceId: number | null;
  supply: {
    current: number | null;
    max: number | null;
    gain: number | null;
    outOfSupplyDays: number | null;
    disrupted: number | null;
  };
  supplyRatio: number | null;
  fuel: number | null;
  fuelRequested: number | null;
  status: {
    strategicRedeployment: boolean | null;
    retreat: boolean | null;
    supportAttack: number | null;
  };
  complete: boolean;
}

export interface CountryDivisionSummary {
  countryTag: string;
  divisionCount: number;
  resolvedTemplateCount: number;
  unresolvedTemplateCount: number;
  currentManpowerTotal: number;
  requiredManpowerTotal: number;
  missingManpowerTotal: number;
  fullManpowerDivisionCount: number;
  underManpowerDivisionCount: number;
  divisions: DivisionSummary[];
}

export interface FieldedEquipmentVariantSummary {
  equipmentRef: EquipmentRef;
  definition: string;
  variantName: string | null;
  amount: number;
  version: number | null;
  creatorTag: string | null;
  originTag: string | null;
  obsolete: boolean;
}

export interface FieldedEquipmentDefinitionSummary {
  definition: string;
  amount: number;
  variants: FieldedEquipmentVariantSummary[];
}

export interface CountryFieldedEquipmentSummary {
  countryTag: string;
  definitions: FieldedEquipmentDefinitionSummary[];
  unresolvedOccurrences: Array<{
    equipmentRef: EquipmentRef | null;
    amount: number | null;
  }>;
}

export interface DivisionReference {
  countryTag: string;
  divisionRef: EquipmentRef | null;
}

export interface CommanderSummary {
  commanderRef: EquipmentRef | null;
  name: string | null;
  countryTag: string | null;
  role: "corps_commander" | "field_marshal";
  skill: number | null;
  traits: string[];
}

export interface ArmySummary {
  armyRef: EquipmentRef | null;
  name: string | null;
  commander: CommanderSummary | null;
  divisions: DivisionReference[];
  unresolvedDivisionRefs: EquipmentRef[];
  ambiguousDivisionRefs: EquipmentRef[];
  complete: boolean;
}

export interface ArmyGroupSummary {
  armyGroupRef: EquipmentRef | null;
  name: string | null;
  commander: CommanderSummary | null;
  armies: ArmySummary[];
  unresolvedArmyRefs: EquipmentRef[];
  ambiguousArmyRefs: EquipmentRef[];
  complete: boolean;
}

export interface CountryArmyHierarchySummary {
  countryTag: string;
  armyGroups: ArmyGroupSummary[];
  grouplessArmies: ArmySummary[];
  linkedDivisionCount: number;
  unassignedDivisionCount: number;
  unassignedDivisions: DivisionReference[];
}

/** World totals — same shape as CountryStats minus the tag. */
export type CountryTotals = Omit<CountryStats, "tag">;

export type RulingIdeology = "communism" | "democratic" | "fascism" | "neutrality";

export interface AnalyzeResult {
  game_date: string;
  gameVersion?: string;
  stateIndustryAvailable?: boolean;
  industryAccountingVersion?: 2;
  rulingIdeologies?: Partial<Record<string, RulingIdeology>>;
  file_size_mb: number;
  parse_seconds: number;
  active_countries: number;
  totals: CountryTotals;
  by_country: CountryStats[];
  equipment_by_country: Record<string, Record<string, number>>;
  world_equipment: Record<string, number>;
  stockpileSummaries: CountryStockpileSummary[];
  /** Older persisted analyses may not contain serialized Economy data. */
  economy?: EconomyAnalysis;
  militaryProductionSummaries: CountryMilitaryProductionSummary[];
  divisionSummaries: CountryDivisionSummary[];
  divisionTemplateCatalog: DivisionTemplateCatalogEntry[];
  divisionEquipmentCatalog: DivisionEquipmentCatalogEntry[];
  /** Older persisted analyses predate this derived summary. */
  fieldedEquipmentSummaries?: CountryFieldedEquipmentSummary[];
  armyHierarchySummaries: CountryArmyHierarchySummary[];
  navalLosses: NavalLossEvent[];
  navalLossSummaries: CountryNavalLossSummary[];
  navalKills: CreditedNavalKill[];
  navalKillSummaries: CountryNavalKillSummary[];
  navalKillerShipSummaries: NavalKillerShipSummary[];
  calculatedWarCasualtiesTotal?: number;
  warCasualties?: ParsedWarCasualties[];
}

export type TabId = "chart" | "soldiers" | "analyzer";
