export interface CampaignTrendMetrics {
  activeCountries: number | null;
  divisions: number | null;
  manpowerInField: number | null;
  aircraft: number | null;
  ships: number | null;
  militaryFactories: number | null;
  civilianFactories: number | null;
  dockyards: number | null;
}

export interface CountryTrendMetrics {
  divisions: number | null;
  manpowerInField: number | null;
  aircraft: number | null;
  ships: number | null;
  militaryFactories: number | null;
  civilianFactories: number | null;
  dockyards: number | null;
  calculatedCasualties: number | null;
}

export interface CampaignTrendSnapshot {
  hash: string;
  fileName: string;
  gameDate: string;
  analyzedAt: string;
  gameVersion: string | null;
  industryAccountingVersion?: 2;
  metrics: CampaignTrendMetrics;
  countries: {
    tag: string;
    metrics: CountryTrendMetrics;
    economy?: import("./economy").EconomyLedger;
  }[];
}

export type CampaignSnapshotNavigation =
  | { target: "snapshot"; hash: string; fileName: string }
  | { target: "comparison"; baseHash: string; targetHash: string };

export interface CampaignTrend {
  key: string;
  campaignId: string | null;
  playerCountryTag: string | null;
  relationship: "known" | "unknown";
  snapshotCount: number;
  firstGameDate: string | null;
  latestGameDate: string | null;
  gameVersions: string[];
  snapshots: CampaignTrendSnapshot[];
}

export interface CampaignTrendsDto {
  snapshotCount: number;
  campaigns: CampaignTrend[];
}

export interface CampaignEquipmentTrendDefinition {
  equipmentDefinition: string;
  stockpileBalance: (number | null)[];
  activeFactories: (number | null)[];
  /** Legacy ID: saved-derived speed/cost rates, not realized output. */
  currentItemsPerDay: (number | null)[];
  /** Saved-rate data coverage, not runtime validation. */
  productionRateComplete: (boolean | null)[];
}

export interface CampaignEquipmentTrendsDto {
  campaignKey: string;
  countryTag: string;
  snapshotHashes: string[];
  definitions: CampaignEquipmentTrendDefinition[];
}

export type EquipmentTrendMetric =
  "stockpileBalance" | "activeFactories" | "currentItemsPerDay";

export type GlobalTrendMetric = keyof CampaignTrendMetrics;
export type CountryTrendMetric = keyof CountryTrendMetrics;
export type TrendMetric =
  | GlobalTrendMetric
  | CountryTrendMetric
  | import("./economy").EconomyTrendMetric;
